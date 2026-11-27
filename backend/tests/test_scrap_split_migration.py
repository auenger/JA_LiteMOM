from datetime import date

from sqlalchemy import inspect, text
from sqlalchemy.orm import Session, sessionmaker

from test_material_daily import setup


def test_scrap_split_upgrades_old_columns_without_rewriting_history(setup, monkeypatch):
    from backend.app import main
    from backend.app.models import (Bottle, BottleSource, BottleSpec, BottleOutbound,
        BottleOutboundLine, BottleOutboundAllocation, BottleInventoryAdjustment)
    _, engine, _, actor = setup
    with Session(engine) as db:
        source, spec = BottleSource(name="历史归属"), BottleSpec(name="历史规格")
        db.add_all([source, spec]); db.flush()
        bottle = Bottle(body_code="HIST-SCRAP", zone="OUTBOUND", outbound_origin_zone="SCRAP",
            source_id=source.id, spec_id=spec.id, coded_by=actor.id, coding_date=date(2026, 10, 1))
        db.add(bottle); db.flush()
        for status in ("POSTED", "VOID"):
            outbound = BottleOutbound(document_no=f"OLD-{status}", status=status,
                business_date=date(2026, 10, 1), source_id=source.id, customer=source.name,
                handler="历史经办人", created_by=actor.id)
            line = BottleOutboundLine(spec_id=spec.id, quantity=3, scrap_quantity=3)
            outbound.lines = [line]; db.add(outbound); db.flush()
            line.allocations.append(BottleOutboundAllocation(outbound_id=outbound.id,
                bottle_id=bottle.id, body_code=bottle.body_code, origin_zone="SCRAP",
                source_id=source.id, spec_id=spec.id, is_active=status == "POSTED"))
            if status == "POSTED":
                bottle.outbound_id = outbound.id
        db.add(BottleInventoryAdjustment(business_date=date(2026,10,1), source_id=source.id,
            spec_id=spec.id, zone="SCRAP", quantity=9, note="历史来源不明，不按备注猜测", created_by=actor.id))
        db.commit()
    tables = ("bottle_outbound_lines", "bottle_outbounds", "bottle_inventory_adjustments", "bottle_outbound_allocations")
    with engine.begin() as con:
        con.execute(text("ALTER TABLE bottle_outbound_lines DROP COLUMN inspected_scrap_quantity"))
        con.execute(text("ALTER TABLE bottle_inventory_adjustments DROP COLUMN scrap_stock_kind"))
        old_columns = {t: [c["name"] for c in inspect(con).get_columns(t)] for t in tables}
        def snapshot(connection):
            return {t: connection.execute(text(f"SELECT {', '.join(columns)} FROM {t} ORDER BY id")).all()
                for t, columns in old_columns.items()}
        before = snapshot(con)
    monkeypatch.setattr(main, "engine", engine)
    monkeypatch.setattr(main, "SessionLocal", sessionmaker(bind=engine, expire_on_commit=False))
    main.initialize_database()
    main.initialize_database()
    with engine.connect() as con:
        assert snapshot(con) == before
        assert con.execute(text("SELECT inspected_scrap_quantity FROM bottle_outbound_lines ORDER BY id")).scalars().all() == [1, 1]
        assert con.execute(text("SELECT scrap_stock_kind FROM bottle_inventory_adjustments")).scalar_one() == "LEGACY"
