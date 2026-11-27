"""Immutable scrap batches; generation never changes inventory ownership or quantity."""
from __future__ import annotations

from datetime import date, datetime
from urllib.parse import quote
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import and_, func, or_, select, text, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .database import get_db
from .models import Bottle, BottleOutbound, BottleSource, ScrapReport, ScrapReportCancellation, ScrapReportDailyCounter, ScrapReportLine, User
from .security import current_user, require
from .scrap_report_word import render_scrap_report_word, repair_scrap_report_word

router = APIRouter()


class ScrapReportCreate(BaseModel):
    source_id: int
    date_from: date
    date_to: date
    body_code: str | None = None
    is_outbound: bool | None = None
    expected_bottle_ids: list[int] = Field(min_length=1)

    @model_validator(mode="after")
    def validate_range(self):
        if self.date_from > self.date_to:
            raise ValueError("开始日期不能晚于结束日期")
        if len(set(self.expected_bottle_ids)) != len(self.expected_bottle_ids):
            raise ValueError("钢瓶列表不能重复")
        return self


def scrap_bottles_stmt(payload: ScrapReportCreate):
    stmt = select(Bottle).where(
        Bottle.source_id == payload.source_id,
        Bottle.coding_date >= payload.date_from,
        Bottle.coding_date <= payload.date_to,
        or_(Bottle.zone == "SCRAP", and_(Bottle.zone == "OUTBOUND",
            Bottle.outbound_origin_zone == "SCRAP",
            Bottle.outbound_id.in_(select(BottleOutbound.id).where(BottleOutbound.status == "POSTED")))),
        ~Bottle.id.in_(select(ScrapReportLine.bottle_id)),
    )
    if payload.body_code and payload.body_code.strip():
        stmt = stmt.where(Bottle.body_code.ilike(f"%{payload.body_code.strip()}%"))
    if payload.is_outbound is not None:
        stmt = stmt.where(Bottle.zone == "OUTBOUND" if payload.is_outbound else Bottle.zone != "OUTBOUND")
    return stmt.order_by(Bottle.id.desc())


def report_out(report: ScrapReport):
    data = {key: getattr(report, key) for key in (
        "id", "report_no", "source_id", "source_name", "date_from", "date_to", "report_date",
        "quantity", "filters", "creator_name", "created_at",
    )}
    cancellation = report.cancellation
    return {**data, "status": report.status,
            "voided_by_name": cancellation.operator_name if cancellation else None,
            "voided_at": cancellation.created_at if cancellation else None}


def next_report_number(db: Session, report_date: date) -> str:
    db.execute(text("INSERT INTO scrap_report_daily_counters (report_date, last_number) VALUES (:day, 0) "
                    "ON CONFLICT (report_date) DO NOTHING"), {"day": report_date})
    # Atomic UPDATE locks the date counter on both SQLite and PostgreSQL. The
    # counter and report are committed together, so failed exports use no number.
    number = db.scalar(update(ScrapReportDailyCounter).where(ScrapReportDailyCounter.report_date == report_date)
                       .values(last_number=ScrapReportDailyCounter.last_number + 1)
                       .returning(ScrapReportDailyCounter.last_number))
    if number > 9999:
        raise HTTPException(409, "当天报废报告编号已达 9999 份上限")
    return f"JA-{report_date:%y}-0{report_date:%m%d}{number:04d}"


@router.post("/scrap-reports", status_code=201)
def create_scrap_report(payload: ScrapReportCreate, user: User = Depends(require("inspection:create")), db: Session = Depends(get_db)):
    source = db.get(BottleSource, payload.source_id)
    if not source:
        raise HTTPException(404, "供瓶单位不存在")
    # Lock in ascending ID order; UNIQUE(bottle_id) is the final concurrency guard.
    bottles = list(db.scalars(scrap_bottles_stmt(payload).order_by(None).order_by(Bottle.id).with_for_update()))
    if {b.id for b in bottles} != set(payload.expected_bottle_ids):
        raise HTTPException(409, "查询结果已变化或部分钢瓶已出报废报告，请重新查询")
    bottles.reverse()
    today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
    report_no = next_report_number(db, today)
    snapshots = [{
        "bottle_id": b.id, "body_code": b.body_code,
        "manufacture_date": b.manufacture_date.isoformat() if b.manufacture_date else "",
        "coding_date": b.coding_date.isoformat(), "manufacturer": b.manufacturer or "",
        "spec_name": b.spec.name, "source_name": source.name, "inspection_note": b.inspection_note or "",
        "is_outbound": b.zone == "OUTBOUND",
    } for b in bottles]
    try:
        content = render_scrap_report_word(source.name, today, report_no, snapshots)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(400, f"报废报告模板不可用：{exc}") from exc
    report = ScrapReport(
        report_no=report_no, source_id=source.id, source_name=source.name,
        date_from=payload.date_from, date_to=payload.date_to, report_date=today, quantity=len(bottles),
        filters={"body_code": payload.body_code, "is_outbound": payload.is_outbound},
        created_by=user.id, creator_name=user.name, word_content=content,
        lines=[ScrapReportLine(bottle_id=b.id, sequence=i, snapshot=snapshot)
               for i, (b, snapshot) in enumerate(zip(bottles, snapshots), 1)],
    )
    db.add(report)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "部分钢瓶已出报废报告，请重新查询") from exc
    return report_out(report)


@router.get("/scrap-reports")
def list_scrap_reports(source_id: int | None = None, date_from: date | None = None, date_to: date | None = None,
                      status: str | None = Query(None, pattern="^(ACTIVE|VOID)$"),
                      page: int = Query(1, ge=1), page_size: int = Query(20, ge=1, le=100),
                      _: User = Depends(require("inspection:view")), db: Session = Depends(get_db)):
    stmt = select(ScrapReport)
    if status:
        cancelled = ScrapReport.cancellation.has()
        stmt = stmt.where(cancelled if status == "VOID" else ~cancelled)
    if source_id is not None:
        stmt = stmt.where(ScrapReport.source_id == source_id)
    # Filter by overlap with the recorded coding-date interval.
    if date_from:
        stmt = stmt.where(ScrapReport.date_to >= date_from)
    if date_to:
        stmt = stmt.where(ScrapReport.date_from <= date_to)
    total = db.scalar(select(func.count()).select_from(stmt.subquery()))
    items = db.scalars(stmt.order_by(ScrapReport.id.desc()).offset((page - 1) * page_size).limit(page_size))
    return {"items": [report_out(item) for item in items], "total": total, "page": page, "page_size": page_size}


def get_report(db: Session, report_id: int):
    report = db.get(ScrapReport, report_id)
    if not report:
        raise HTTPException(404, "报废报告不存在")
    return report


@router.get("/scrap-reports/{report_id}")
def scrap_report_detail(report_id: int, _: User = Depends(require("inspection:view")), db: Session = Depends(get_db)):
    report = get_report(db, report_id)
    items = report.cancellation.bottle_snapshots if report.cancellation else [{"sequence": line.sequence, **line.snapshot} for line in report.lines]
    return {**report_out(report), "items": items}


@router.post("/scrap-reports/{report_id}/void")
def void_scrap_report(report_id: int, user: User = Depends(require("inspection:delete")), db: Session = Depends(get_db)):
    # Serialize retries and deletion against this report. The bottle locks also
    # serialize release with generation and quality/inventory operations.
    db.execute(update(ScrapReport).where(ScrapReport.id == report_id).values(report_no=ScrapReport.report_no))
    report = db.scalar(select(ScrapReport).where(ScrapReport.id == report_id).with_for_update())
    if not report:
        raise HTTPException(404, "报废报告不存在")
    if report.cancellation:
        result = report_out(report)
        db.rollback()
        return result
    lines = list(report.lines)
    bottle_ids = sorted(line.bottle_id for line in lines)
    if bottle_ids:
        list(db.scalars(select(Bottle).where(Bottle.id.in_(bottle_ids)).order_by(Bottle.id).with_for_update()))
    report.cancellation = ScrapReportCancellation(
        bottle_snapshots=[{"sequence": line.sequence, **line.snapshot} for line in lines],
        created_by=user.id, operator_name=user.name,
    )
    # Delete only this report's unique claims; archived snapshots keep history.
    report.lines.clear()
    db.commit()
    return report_out(report)


@router.delete("/scrap-reports/{report_id}", status_code=204)
def delete_scrap_report(report_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not user.is_superadmin:
        raise HTTPException(403, "只有超级管理员可以彻底删除已撤销的报废报告")
    db.execute(update(ScrapReport).where(ScrapReport.id == report_id).values(report_no=ScrapReport.report_no))
    report = db.scalar(select(ScrapReport).where(ScrapReport.id == report_id).with_for_update())
    if not report:
        raise HTTPException(404, "报废报告不存在")
    if not report.cancellation:
        raise HTTPException(400, "只能彻底删除已撤销的报废报告，请先撤销")
    db.delete(report)
    db.commit()


@router.get("/scrap-reports/{report_id}/word")
def download_scrap_report(report_id: int, _: User = Depends(require("inspection:view")), db: Session = Depends(get_db)):
    report = get_report(db, report_id)
    if report.cancellation:
        raise HTTPException(400, "报废报告已撤销，不能下载有效 Word 报告")
    filename = quote(f"报废报告-{report.source_name}-{report.report_no}.docx", safe="")
    try:
        content = repair_scrap_report_word(report.word_content, [line.snapshot for line in report.lines])
    except ValueError as exc:
        raise HTTPException(400, f"报废报告附表无法修正：{exc}") from exc
    return Response(content, media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                    headers={"Content-Disposition": f"attachment; filename*=UTF-8''{filename}"})
