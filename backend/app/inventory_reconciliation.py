from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import and_, case, func, literal, or_, select
from sqlalchemy.orm import Session

from .models import Bottle, BottleInbound, BottleInboundLine, BottleOutbound, BottleOutboundLine, BottleSpec


STOCK_ZONES = ("PENDING", "GOOD", "BAD", "SCRAP", "TEMPORARY")


def build_current_stock_snapshot(db: Session, source_id: int | None, business_date: date, ledger: dict) -> dict:
    original_source = Bottle.source_id == source_id if source_id is not None else literal(True)
    company_source = BottleOutbound.source_id == source_id if source_id is not None else BottleOutbound.source_id.is_not(None)
    posted_outbound = and_(Bottle.zone == "OUTBOUND", BottleOutbound.status == "POSTED", BottleOutbound.business_date <= business_date)
    named_stmt = select(Bottle.spec_id, func.sum(case((original_source, 1), else_=0)),
        *[func.sum(case((and_(original_source, Bottle.zone == zone, Bottle.outbound_id.is_(None)), 1), else_=0)) for zone in STOCK_ZONES],
        func.sum(case((and_(original_source, posted_outbound), 1), else_=0)),
        func.sum(case((and_(company_source, posted_outbound), 1), else_=0)),
    ).outerjoin(BottleOutbound, BottleOutbound.id == Bottle.outbound_id).group_by(Bottle.spec_id)
    if source_id is not None:
        named_stmt = named_stmt.where(or_(original_source, company_source))
    inbound_stmt = select(BottleInboundLine.spec_id, func.sum(
        BottleInboundLine.pending_quantity + BottleInboundLine.temporary_quantity + BottleInboundLine.scrap_quantity
    )).join(BottleInbound, BottleInbound.id == BottleInboundLine.inbound_id).where(
        BottleInbound.status == "POSTED", BottleInbound.business_date <= business_date
    ).group_by(BottleInboundLine.spec_id)
    outbound_stmt = select(BottleOutboundLine.spec_id, func.sum(
        BottleOutboundLine.good_quantity + BottleOutboundLine.bad_quantity + BottleOutboundLine.scrap_quantity + BottleOutboundLine.temporary_quantity
    )).join(BottleOutbound, BottleOutbound.id == BottleOutboundLine.outbound_id).where(
        BottleOutbound.status == "POSTED", BottleOutbound.source_id.is_not(None), BottleOutbound.business_date <= business_date
    ).group_by(BottleOutboundLine.spec_id)
    if source_id is not None:
        inbound_stmt = inbound_stmt.where(BottleInbound.source_id == source_id)
        outbound_stmt = outbound_stmt.where(BottleOutbound.source_id == source_id)
    registered, current, original, company = {}, {}, {}, {}
    for spec_id, registered_quantity, *quantities in db.execute(named_stmt):
        registered[spec_id] = int(registered_quantity or 0)
        for zone, quantity in zip(STOCK_ZONES, quantities[:len(STOCK_ZONES)]):
            current[(spec_id, zone)] = int(quantity or 0)
        original[spec_id] = int(quantities[-2] or 0)
        company[spec_id] = int(quantities[-1] or 0)
    incoming = dict(db.execute(inbound_stmt).all())
    outgoing = dict(db.execute(outbound_stmt).all())
    ledger_by_spec = {}
    for row in ledger["rows"]:
        ledger_by_spec[row["spec_id"]] = ledger_by_spec.get(row["spec_id"], 0) + row["summary"]
    rows = []
    for spec in db.scalars(select(BottleSpec).order_by(BottleSpec.sort_order, BottleSpec.id)):
        quantities = {zone: current.get((spec.id, zone), 0) for zone in STOCK_ZONES}
        named_total = sum(quantities.values())
        book_total = ledger_by_spec.get(spec.id, 0)
        registered_total = int(registered.get(spec.id, 0))
        inbound_total = int(incoming.get(spec.id, 0) or 0)
        outbound_total = int(outgoing.get(spec.id, 0) or 0)
        original_total = int(original.get(spec.id, 0))
        company_total = int(company.get(spec.id, 0))
        detail = {
            "inbound_registration_difference": inbound_total - registered_total,
            "outbound_unlinked_difference": outbound_total - company_total,
            "ownership_difference": original_total - company_total,
            "unclassified_registered": registered_total - original_total - named_total,
            "ledger_calibration": book_total - inbound_total + outbound_total,
        }
        if any(quantities.values()) or book_total or any(detail.values()):
            rows.append({"spec_id": spec.id, "spec_name": spec.name, "quantities": quantities,
                "named_total": named_total, "ledger_total": book_total, "unreconciled": book_total - named_total,
                "reconciliation": detail})
    return {
        "business_date": business_date.isoformat(),
        "generated_at": datetime.now(ZoneInfo("Asia/Shanghai")).isoformat(),
        "source_id": source_id,
        "quantities": {zone: sum(row["quantities"][zone] for row in rows) for zone in STOCK_ZONES},
        "named_total": sum(row["named_total"] for row in rows),
        "ledger_total": ledger["summary"],
        "unreconciled": ledger["summary"] - sum(row["named_total"] for row in rows),
        "reconciliation": {key: sum(row["reconciliation"][key] for row in rows) for key in (
            "inbound_registration_difference", "outbound_unlinked_difference", "ownership_difference",
            "unclassified_registered", "ledger_calibration")},
        "rows": rows,
    }
