"""Owner-specific stock projection and reversible business-event history."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, datetime, timezone
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, StrictInt, model_validator
from sqlalchemy import event, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, object_session

from .database import get_db
from .models import (Bottle, BottleInbound, BottleInboundLine, BottleOutbound,
                     BottleOutboundLine, BottleInventoryAdjustment, BottleSource, BottleSpec,
                     FactoryTwinConfiguration, FactoryTwinConfigurationLog,
                     FactoryTwinBottleHistory, FactoryTwinDocumentHistory, User)
from .security import require, require_any

router = APIRouter()
ZONES = ("PENDING", "GOOD", "BAD", "SCRAP", "TEMPORARY")
SCRAP_ZONES = ("INBOUND_SCRAP", "INSPECTION_SCRAP")
CHINA = ZoneInfo("Asia/Shanghai")
STATE_FIELDS = ("source_id", "spec_id", "inbound_id", "zone", "outbound_id",
                "outbound_origin_zone", "coding_date", "coded_at", "inspected_at")


def today():
    return datetime.now(CHINA).date()


def state_dict(values):
    return {key: value.isoformat() if isinstance(value, (date, datetime)) else value
            for key in STATE_FIELDS for value in [values[key]]}


def state_of(bottle):
    return state_dict({key: getattr(bottle, key) for key in STATE_FIELDS})


def business_day(value):
    if not value:
        return None
    if len(value) == 10:
        return date.fromisoformat(value)
    instant = datetime.fromisoformat(value)
    return (instant.replace(tzinfo=timezone.utc) if instant.tzinfo is None else instant).astimezone(CHINA).date()


def remember(connection, bottle_id, old, new, day):
    connection.execute(FactoryTwinBottleHistory.__table__.insert().values(
        bottle_id=bottle_id, old_state=old, new_state=new, business_date=day))


@event.listens_for(Bottle, "after_insert")
def remember_insert(mapper, connection, target):
    new = state_of(target)
    remember(connection, target.id, None, new, business_day(new["coding_date"] or new["coded_at"]))


@event.listens_for(Bottle, "before_update")
def remember_update(mapper, connection, target):
    old = state_dict(connection.execute(select(Bottle.__table__).where(Bottle.id == target.id)).mappings().one())
    new = state_of(target)
    if old == new:
        return
    day = today()
    if new["outbound_id"] and new["outbound_id"] != old["outbound_id"]:
        day = connection.scalar(select(BottleOutbound.business_date).where(BottleOutbound.id == new["outbound_id"])) or day
    remember(connection, target.id, old, new, day)


@event.listens_for(Bottle, "before_delete")
def remember_delete(mapper, connection, target):
    remember(connection, target.id, state_of(target), None, today())


DOCUMENT_FIELDS = {
    BottleInbound: ("business_date", "status", "source_id"),
    BottleOutbound: ("business_date", "status", "source_id"),
    BottleInboundLine: ("inbound_id", "spec_id", "pending_quantity", "temporary_quantity", "scrap_quantity"),
    BottleOutboundLine: ("outbound_id", "spec_id", "good_quantity", "bad_quantity", "temporary_quantity", "scrap_quantity", "inspected_scrap_quantity"),
    BottleInventoryAdjustment: ("business_date", "source_id", "spec_id", "zone", "quantity", "scrap_stock_kind"),
}


def document_state(model, values):
    return {key: value.isoformat() if isinstance(value, date) else value
            for key in DOCUMENT_FIELDS[model] for value in [values[key]]}


def remember_document(mapper, connection, target, operation):
    model = type(target)
    old = None if operation == "insert" else document_state(model, connection.execute(
        select(model.__table__).where(model.id == target.id)).mappings().one())
    new = None if operation == "delete" else document_state(model, {key: getattr(target, key) for key in DOCUMENT_FIELDS[model]})
    if old == new:
        return
    day = today()
    if operation == "insert" or (new and new.get("status") == "POSTED" and old.get("status") == "DRAFT"):
        if "business_date" in new:
            day = date.fromisoformat(new["business_date"])
        else:
            parent, key = (BottleInbound, "inbound_id") if model is BottleInboundLine else (BottleOutbound, "outbound_id")
            session = object_session(target)
            # Replacement lines on an existing document are edits made today;
            # newly created documents use their business date.
            if any(isinstance(item, parent) and item.id == new[key] for item in session.new):
                day = connection.scalar(select(parent.business_date).where(parent.id == new[key])) or day
    connection.execute(FactoryTwinDocumentHistory.__table__.insert().values(
        entity=model.__tablename__, record_id=target.id, old_state=old, new_state=new, business_date=day))


def document_insert(mapper, connection, target):
    remember_document(mapper, connection, target, "insert")


def document_update(mapper, connection, target):
    remember_document(mapper, connection, target, "update")


def document_delete(mapper, connection, target):
    remember_document(mapper, connection, target, "delete")


for model in DOCUMENT_FIELDS:
    event.listen(model, "after_insert", document_insert)
    event.listen(model, "before_update", document_update)
    event.listen(model, "before_delete", document_delete)


def bottle_states_at(db: Session, day: date):
    states = {row["id"]: state_dict(row) for row in db.execute(
        select(Bottle.id, *(getattr(Bottle, key) for key in STATE_FIELDS))).mappings()}
    for history in db.scalars(select(FactoryTwinBottleHistory).where(
        FactoryTwinBottleHistory.business_date > day).order_by(FactoryTwinBottleHistory.id.desc())):
        if history.old_state is None:
            states.pop(history.bottle_id, None)
        else:
            states[history.bottle_id] = history.old_state
    return states


def document_records_at(db: Session, day: date):
    records = {model.__tablename__: {row["id"]: document_state(model, row)
                for row in db.execute(select(model.id, *(getattr(model, key) for key in fields))).mappings()}
                for model, fields in DOCUMENT_FIELDS.items()}
    for history in db.scalars(select(FactoryTwinDocumentHistory).where(
        FactoryTwinDocumentHistory.business_date > day).order_by(FactoryTwinDocumentHistory.id.desc())):
        if history.old_state is None:
            records[history.entity].pop(history.record_id, None)
        else:
            records[history.entity][history.record_id] = history.old_state
    return records


def stock_at(db: Session, day: date, *, source_as_of: date | None = None,
             corrected_quantities_as_of: date | None = None, included_adjustment_ids=()):
    """Rebuild signed balances at Shanghai day-end; never write business data."""
    counts = defaultdict(int)
    records = document_records_at(db, day)
    if corrected_quantities_as_of is not None:
        corrected = document_records_at(db, corrected_quantities_as_of)
        for parent, lines, parent_key in (
            (BottleInbound, BottleInboundLine, "inbound_id"),
            (BottleOutbound, BottleOutboundLine, "outbound_id"),
        ):
            parents = corrected[parent.__tablename__]
            # Old-document quantity corrections repair the opening ledger;
            # they are not another receipt, shipment or physical zone transfer.
            # Keep historical statuses so an actual void still reverses stock.
            records[lines.__tablename__] = {
                key: row for key, row in records[lines.__tablename__].items()
                if row[parent_key] not in parents
            }
            records[lines.__tablename__].update(corrected[lines.__tablename__])
            for key, row in records[parent.__tablename__].items():
                if key in parents:
                    row = dict(row, source_id=parents[key]["source_id"], business_date=parents[key]["business_date"])
                    records[parent.__tablename__][key] = row
    inbounds, outbounds = records[BottleInbound.__tablename__], records[BottleOutbound.__tablename__]
    def posted(document):
        return document and document["status"] == "POSTED" and date.fromisoformat(document["business_date"]) <= day
    for line in records[BottleInboundLine.__tablename__].values():
        document = inbounds.get(line["inbound_id"])
        if posted(document):
            for zone, field in (("PENDING", "pending_quantity"), ("TEMPORARY", "temporary_quantity"), ("SCRAP", "scrap_quantity")):
                counts[document["source_id"], line["spec_id"], zone] += line[field]
                if zone == "SCRAP":
                    counts[document["source_id"], line["spec_id"], "INBOUND_SCRAP"] += line[field]
    for adjustment_id, adjustment in records[BottleInventoryAdjustment.__tablename__].items():
        if adjustment_id in included_adjustment_ids:
            continue  # This historical supplement is already in the physical baseline.
        if adjustment["source_id"] is None or date.fromisoformat(adjustment["business_date"]) > day:
            continue  # Historical unassigned quantities require explicit reconciliation.
        zone = adjustment["zone"]
        if zone == "SCRAP" and adjustment.get("scrap_stock_kind") != "TEMPORARY":
            continue  # Quality mirrors are already represented by numbered bottles.
        if zone in {"GOOD", "BAD", "TEMPORARY", "SCRAP"}:
            counts[adjustment["source_id"], adjustment["spec_id"], zone] += adjustment["quantity"]
            if zone == "SCRAP":
                counts[adjustment["source_id"], adjustment["spec_id"], "INBOUND_SCRAP"] += adjustment["quantity"]
    states = bottle_states_at(db, day)
    # Compare opening and closing balances using the same corrected ownership.
    # A source correction is not another coding or physical stock movement.
    owners = bottle_states_at(db, source_as_of) if source_as_of is not None else states
    named_out = defaultdict(int)
    for bottle_id, state in states.items():
        coded = business_day(state["coding_date"] or state["coded_at"])
        if not coded or coded > day:
            continue
        inbound = inbounds.get(state["inbound_id"])
        if state["inbound_id"] and not posted(inbound):
            continue
        source, spec = owners.get(bottle_id, state)["source_id"], state["spec_id"]
        counts[source, spec, "PENDING"] -= 1
        outbound = outbounds.get(state["outbound_id"])
        zone = state["zone"]
        if posted(outbound):
            origin = state["outbound_origin_zone"] or zone
            named_out[state["outbound_id"], spec, origin] += 1
            continue
        if zone == "OUTBOUND":
            if not state["outbound_origin_zone"]:
                continue
            zone = state["outbound_origin_zone"]
        inspected = business_day(state["inspected_at"])
        # Legacy data has no transition history before this feature was added.
        if zone in {"BAD", "SCRAP"} and inspected and inspected > day:
            zone = "GOOD"
        if zone in ZONES and zone != "PENDING":
            counts[source, spec, zone] += 1
            if zone == "SCRAP":
                counts[source, spec, "INSPECTION_SCRAP"] += 1
    # Named bottles are already removed. Deduct only anonymous remainders,
    # preserving original ownership even when the outbound customer differs.
    for line in records[BottleOutboundLine.__tablename__].values():
        document = outbounds.get(line["outbound_id"])
        if not posted(document) or document["source_id"] is None:
            continue
        for zone, field in (("GOOD", "good_quantity"), ("BAD", "bad_quantity"),
                            ("TEMPORARY", "temporary_quantity"), ("SCRAP", "scrap_quantity")):
            bound = named_out.get((line["outbound_id"], line["spec_id"], zone), 0)
            if zone == "SCRAP":
                # New lines persist the split even if a linked bottle is removed.
                # Old history snapshots lack the field; retain their named-bottle fallback.
                bound = max(bound, line.get("inspected_scrap_quantity", 0))
            remainder = line[field] - bound
            counts[document["source_id"], line["spec_id"], zone] -= max(remainder, 0)
            if zone == "SCRAP":
                # Unnumbered scrap outbounds have no per-bottle inspection link.
                # Keep them with the unnumbered inbound scrap balance.
                counts[document["source_id"], line["spec_id"], "INBOUND_SCRAP"] -= max(remainder, 0)
    return counts


class AnchorEntry(BaseModel):
    source_id: int
    spec_id: int
    zone: Literal["PENDING", "GOOD", "BAD", "SCRAP", "TEMPORARY", "INBOUND_SCRAP", "INSPECTION_SCRAP"]
    quantity: int = Field(ge=0, le=100000000, strict=True)
    included_adjustment_ids: list[StrictInt] = Field(default_factory=list, max_length=10000)


class TwinSettings(BaseModel):
    anchor_date: date
    entries: list[AnchorEntry] = Field(max_length=10000)
    mapping: dict[Literal["huize", "tianshun"], int] = Field(default_factory=dict)
    version: int = Field(ge=0)

    @model_validator(mode="after")
    def validate_settings(self):
        keys = [(row.source_id, row.spec_id, row.zone) for row in self.entries]
        scrap_groups = {}
        for row in self.entries:
            if any(key <= 0 for key in row.included_adjustment_ids) or len(set(row.included_adjustment_ids)) != len(row.included_adjustment_ids):
                raise ValueError("已含期初补录编号必须为不重复的正整数")
            if row.zone in ("SCRAP", *SCRAP_ZONES):
                scrap_groups.setdefault((row.source_id, row.spec_id), set()).add(row.zone)
        if any("SCRAP" in zones and len(zones) > 1 for zones in scrap_groups.values()):
            raise ValueError("同一客户和规格不能同时配置旧报废合计与拆分报废区域，请先移除旧合计")
        if len(keys) != len(set(keys)):
            raise ValueError("客户、规格和区域不能重复")
        if len(set(self.mapping.values())) != len(self.mapping):
            raise ValueError("天顺、惠泽区域不能关联同一单位")
        if self.anchor_date > today():
            raise ValueError("锚定日期不能晚于今天")
        return self


def settings_out(config):
    active = bool(config and config.entries and config.anchor_date <= today())
    return {"anchor_date": config.anchor_date.isoformat() if config else None,
            "entries": config.entries if config else [], "mapping": config.mapping if config else {},
            "version": config.version if config else 0, "anchor_active": active,
            "calculation_mode": "SAVED_BALANCE_FLOW" if active else "BUSINESS_FLOW"}


@router.get("/factory-twin/settings")
def get_settings(_: User = Depends(require_any("factory_twin:configure", "dashboard:view")), db: Session = Depends(get_db)):
    return {**settings_out(db.get(FactoryTwinConfiguration, 1)),
            "sources": [{"id": s.id, "name": s.name} for s in db.scalars(select(BottleSource).order_by(BottleSource.id))],
            "specs": [{"id": s.id, "name": s.name} for s in db.scalars(select(BottleSpec).order_by(BottleSpec.sort_order, BottleSpec.id))],
            "adjustments": [{"id": a.id, "source_id": a.source_id, "spec_id": a.spec_id,
                             "zone": "INBOUND_SCRAP" if a.zone == "SCRAP" else a.zone,
                             "business_date": a.business_date, "quantity": a.quantity}
                            for a in db.scalars(select(BottleInventoryAdjustment).where(
                                BottleInventoryAdjustment.source_id.is_not(None),
                                BottleInventoryAdjustment.business_date <= today()).order_by(BottleInventoryAdjustment.id))
                            if a.zone != "SCRAP" or a.scrap_stock_kind == "TEMPORARY"]}


@router.put("/factory-twin/settings")
def save_settings(payload: TwinSettings, user: User = Depends(require("factory_twin:configure")), db: Session = Depends(get_db)):
    sources = set(db.scalars(select(BottleSource.id)))
    specs = set(db.scalars(select(BottleSpec.id)))
    if any(row.source_id not in sources or row.spec_id not in specs for row in payload.entries) or any(value not in sources for value in payload.mapping.values()):
        raise HTTPException(422, "客户或钢瓶规格不存在，请重新加载")
    included_ids = {key for row in payload.entries for key in row.included_adjustment_ids}
    adjustments = {a.id: a for a in db.scalars(select(BottleInventoryAdjustment).where(BottleInventoryAdjustment.id.in_(included_ids)))} if included_ids else {}
    for row in payload.entries:
        for key in row.included_adjustment_ids:
            adjustment = adjustments.get(key)
            zone = "SCRAP" if row.zone in (*SCRAP_ZONES, "SCRAP") else row.zone
            if (not adjustment or adjustment.source_id != row.source_id or adjustment.spec_id != row.spec_id
                    or adjustment.zone != zone or adjustment.business_date > today()
                    or row.zone == "INSPECTION_SCRAP"
                    or (zone == "SCRAP" and adjustment.scrap_stock_kind != "TEMPORARY")):
                raise HTTPException(422, "已含期初补录必须属于本行客户、规格和区域，且不能是检后报废镜像记录")
    # Freeze the ledger at save time. Client-provided snapshot metadata is ignored.
    balance = stock_at(db, today(), included_adjustment_ids=included_ids)
    saved_at = datetime.now(CHINA).isoformat()
    entries = [{**row.model_dump(), "saved_at": saved_at,
                "snapshot_date": today().isoformat(),
                "business_quantity": balance.get((row.source_id, row.spec_id, row.zone), 0)}
               for row in payload.entries]
    values = {"anchor_date": payload.anchor_date, "entries": entries,
              "mapping": payload.mapping, "version": payload.version + 1, "updated_by": user.id}
    if payload.version == 0:
        db.add(FactoryTwinConfiguration(id=1, **values))
    else:
        result = db.execute(update(FactoryTwinConfiguration).where(
            FactoryTwinConfiguration.id == 1, FactoryTwinConfiguration.version == payload.version).values(**values))
        if result.rowcount != 1:
            db.rollback()
            raise HTTPException(409, "配置已被其他人修改，请重新加载后保存")
    db.add(FactoryTwinConfigurationLog(configuration={**payload.model_dump(mode="json"), "entries": entries, "version": payload.version + 1}, created_by=user.id))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "配置已被其他人修改，请重新加载后保存")
    return settings_out(db.get(FactoryTwinConfiguration, 1))


@router.get("/factory-twin")
def factory_twin(business_date: date | None = None, _: User = Depends(require("dashboard:view")), db: Session = Depends(get_db)):
    sources = list(db.scalars(select(BottleSource).order_by(BottleSource.id)))
    specs = list(db.scalars(select(BottleSpec).order_by(BottleSpec.sort_order, BottleSpec.id)))
    config = db.get(FactoryTwinConfiguration, 1)
    day = business_date or today()
    if day < date(2026, 1, 1) or day > today():
        raise HTTPException(400, "查询日期须在 2026-01-01 至今日之间")
    effective_day = max((date.fromisoformat(entry.get("snapshot_date", today().isoformat()))
                         for entry in config.entries), default=today()) if config else today()
    anchor_active = bool(config and config.entries and day >= effective_day)
    included_ids = {key for entry in config.entries for key in entry.get("included_adjustment_ids", [])} if anchor_active else set()
    counts = stock_at(db, day, included_adjustment_ids=included_ids)
    if anchor_active:
        for entry in config.entries:
            source, spec, zone = entry["source_id"], entry["spec_id"], entry["zone"]
            key = (source, spec, zone)
            # Legacy entries without a saved snapshot display configured values.
            delta = entry["quantity"] - entry.get("business_quantity", counts.get(key, 0))
            counts[key] += delta
            if zone in SCRAP_ZONES:
                counts[source, spec, "SCRAP"] += delta
            elif zone == "SCRAP":
                counts[source, spec, "INBOUND_SCRAP"] += delta
    # Normalize missing/blank masters into one explicit bucket without dropping stock.
    valid_specs = {spec.id for spec in specs if spec.name and spec.name.strip()}
    normalized = defaultdict(int)
    for (source, spec, zone), quantity in counts.items():
        normalized[source, spec if spec in valid_specs else None, zone] += quantity
    spec_names = {spec.id: spec.name for spec in specs}
    spec_names[None] = "未填写规格"
    order = [spec.id for spec in specs if spec.id in valid_specs] + [None]

    def rows(source_id=None):
        result = []
        for spec in order:
            values = {zone: sum(q for (owner, key, state), q in normalized.items()
                if key == spec and state == zone and (source_id is None or owner == source_id)) for zone in (*ZONES, *SCRAP_ZONES)}
            quantities = {zone: values[zone] for zone in ZONES}
            scrap_quantities = {zone: values[zone] for zone in SCRAP_ZONES}
            if any(values.values()):
                result.append({"spec_id": spec, "spec_name": spec_names[spec], "quantities": quantities, "scrap_quantities": scrap_quantities, "total": sum(quantities.values())})
        return result

    def totals(items):
        return {zone: sum(row["quantities"][zone] for row in items) for zone in ZONES}

    def scrap_totals(items):
        return {zone: sum(row["scrap_quantities"][zone] for row in items) for zone in SCRAP_ZONES}

    all_rows = rows()
    source_rows = [{"id": source.id, "name": source.name, "specs": rows(source.id)} for source in sources]
    for source in source_rows:
        source["quantities"] = totals(source["specs"])
        source["scrap_quantities"] = scrap_totals(source["specs"])
    warnings = [f"{source['name']} · {row['spec_name']} · {zone} 数量为负，请核对业务记录与补录归属"
                for source in source_rows for row in source["specs"] for zone, quantity in row["quantities"].items() if quantity < 0]
    for source in source_rows:
        for row in source["specs"]:
            for zone, quantity in row["scrap_quantities"].items():
                if quantity < 0:
                    label = "入库报废" if zone == "INBOUND_SCRAP" else "检测后报废"
                    warnings.append(f"{source['name']} · {row['spec_name']} · {label}数量为负，请核对业务记录或出库来源")
    unassigned = list(db.scalars(select(BottleInventoryAdjustment).where(
        BottleInventoryAdjustment.source_id.is_(None), BottleInventoryAdjustment.business_date <= day)))
    if unassigned:
        warnings.append(f"有 {len(unassigned)} 条历史补录待确认归属，未计入任何客户库存。")
    if day < today():
        warnings.append("历史日期按已有业务记录和变更日志还原；日志启用前的多次质量变更、删除和撤销可能无法完整追溯。")
    if config and config.entries and day < effective_day:
        warnings.append("查询日期早于配置生效日，按历史业务记录展示，不使用之后的配置数量。")
    if anchor_active and any(entry["zone"] == "SCRAP" for entry in config.entries):
        warnings.append("存在旧报废合计基准：已登记的检测后报废保留，其余基准差额计入入库报废，请在配置页核对并拆分。")
    return {"generated_at": datetime.now(CHINA).isoformat(), "business_date": day,
            "anchor_date": config.anchor_date if config else None, "anchor_active": anchor_active,
            "calculation_mode": "SAVED_BALANCE_FLOW" if anchor_active else "BUSINESS_FLOW", "unassigned_adjustment_count": len(unassigned),
            "mapping": config.mapping if config else {}, "warnings": warnings,
            "basis": ("已配置区域＝保存时确认的当前数量＋保存后的业务余额净变化；保存前的入库、出库、抄码及补录已包含，不再重复累计。未配置区域按业务记录累计。"
                      if anchor_active else "按原供瓶单位、规格累计有效业务记录与有归属补录；待检＝待检入库－已抄码。")
                     + "展示页始终显示当前实时库存。",
            "sources": source_rows, "totals": totals(all_rows), "scrap_quantities": scrap_totals(all_rows), "specs": all_rows}
