"""Stage 4 evidence: disposable SQLite, actual HTTP/browser/CSV, no main startup."""
from datetime import date, timedelta
from pathlib import Path
import json
import os
import subprocess
import threading
import time

import pytest
from sqlalchemy import event
from sqlalchemy.orm import Session

from test_material_daily import setup
from test_good_stocktaking import snapshot_db, DAY


def seed(db, user):
    from backend.app.models import (Bottle, BottleSource, BottleSpec, BottleInventoryAdjustment,
        BottleOutbound, BottleOutboundLine, BottleInbound, BottleInboundLine,
        BottleDailyInventoryOverride, BottleMonthlyInventoryOverride, InspectionDocument,
        InspectionDocumentLine, User)
    from backend.app.security import hash_password
    a = BottleSource(name='虚构隔离甲（非生产）', is_active=False)
    b = BottleSource(name='虚构隔离乙（非生产）')
    s = BottleSpec(name='虚构隔离规格', is_active=False)
    viewer = User(username='stage4_viewer', name='虚构隔离验收员', password_hash=hash_password('stage4-fictional'),
                  permissions=['bottle_zones:view'], is_superadmin=False)
    legacy = User(username='stage4_legacy', name='虚构原入口验收员', password_hash=hash_password('stage4-fictional'),
                  permissions=['bottle_zones:view', 'inspection:view', 'daily_inventory:view', 'monthly_inventory:view'], is_superadmin=False)
    db.add_all([a, b, s, viewer, legacy]); db.flush()
    bottles = []
    for owner, count in [(a, 8), (b, 4)]:
        for i in range(count):
            bottle = Bottle(body_code=f'FICTION-{owner.id}-{i}', source_id=owner.id, coding_customer_id=b.id,
                spec_id=s.id, zone='GOOD', coding_date=DAY, coded_by=user.id, inspection_price='13.25')
            db.add(bottle); bottles.append(bottle)
    db.add(BottleInventoryAdjustment(source_id=a.id, spec_id=s.id, zone='GOOD', quantity=5, business_date=DAY, created_by=user.id))
    out = BottleOutbound(document_no='FICTION-OUT', source_id=a.id, customer='虚构乙', handler='测试',
                         status='POSTED', business_date=DAY, created_by=user.id)
    out.lines = [BottleOutboundLine(spec_id=s.id, quantity=3, good_quantity=3)]
    db.add(out)
    # Nonempty sentinels: these values must survive the complete browser workflow.
    db.add(BottleDailyInventoryOverride(business_date=DAY, source_id=a.id, spec_id=s.id,
                                      metric='GOOD_CLOSING', value=731, updated_by=user.id))
    db.add(BottleMonthlyInventoryOverride(month=DAY.replace(day=1), source_id=a.id, spec_id=s.id,
                                        metric='GOOD_CLOSING', value=947, updated_by=user.id))
    db.flush()
    doc = InspectionDocument(document_no='FICTION-INSPECT', source_id=b.id, customer_name=b.name,
                             inspection_date=DAY, status='ACTIVE', created_by=user.id)
    doc.lines = [InspectionDocumentLine(bottle_id=bottles[0].id, spec_id=s.id, sequence=1, body_code=bottles[0].body_code)]
    db.add(doc); db.commit()
    return a.id, b.id, s.id


def test_document_matrix_and_monthly_denial(setup, monkeypatch):
    from backend.app import api, factory_twin
    from backend.app.models import Bottle, BottleInbound, BottleInboundLine, BottleOutbound, BottleOutboundLine
    from backend.app.security import current_user, create_token
    monkeypatch.setattr(api, 'china_today', lambda: DAY)
    monkeypatch.setattr(factory_twin, 'today', lambda: DAY)
    client, engine, _, user = setup
    with Session(engine) as db:
        aid, bid, sid = seed(db, user)
        # Each source/spec is independent so an incorrect inclusion cannot cancel another error.
        from backend.app.models import BottleSpec, BottleInventoryAdjustment
        expected_rows = {(aid, sid): 10, (bid, sid): 4}
        for index, (status, day, expected) in enumerate([
            ('POSTED', DAY, 1), ('DRAFT', DAY, 0), ('VOID', DAY, 0), ('POSTED', DAY+timedelta(days=1), 0)]):
            spec = BottleSpec(name=f'虚构入库矩阵{index}'); db.add(spec); db.flush()
            if expected:
                expected_rows[(aid, spec.id)] = expected
            inbound = BottleInbound(document_no=f'MATRIX-IN-{index}', source_id=aid, handler='测试',
                status=status, business_date=day, created_by=user.id)
            inbound.lines = [BottleInboundLine(spec_id=spec.id, pending_quantity=1, scrap_quantity=2)]
            db.add(inbound); db.flush()
            db.add(Bottle(body_code=f'MATRIX-{index}', source_id=aid, spec_id=spec.id, zone='GOOD',
                inbound_id=inbound.id, coding_date=DAY, coded_by=user.id))
        for kind in ['TEMPORARY', 'INSPECTION']:
            db.add(BottleInventoryAdjustment(source_id=aid, spec_id=sid, zone='SCRAP',
                scrap_stock_kind=kind, quantity=7, business_date=DAY, created_by=user.id))
        db.commit()
    data = client.get('/api/good-stocktaking').json()
    assert {(r['source_id'], r['spec_id']): r['book_quantity'] for r in data['rows']} == expected_rows
    client.app.dependency_overrides.pop(current_user)
    from backend.app.models import User
    from sqlalchemy import select
    with Session(engine) as db:
        viewer = db.scalar(select(User).where(User.username == 'stage4_viewer'))
        headers = {'Authorization': 'Bearer '+create_token(viewer.id)}
    for path in ['/api/daily-inventory/value', '/api/monthly-inventory/value']:
        assert client.put(path, headers=headers, json={}).status_code == 403


@pytest.mark.skipif(os.environ.get('STAGE4_BROWSER') != '1', reason='opt-in local Vite/Chrome integration')
def test_real_http_browser_csv(setup, monkeypatch):
    import uvicorn
    from backend.app import api, factory_twin
    from backend.app.security import current_user
    monkeypatch.setattr(api, 'china_today', lambda: DAY)
    monkeypatch.setattr(factory_twin, 'today', lambda: DAY)
    client, engine, _, user = setup
    with Session(engine) as db:
        seed(db, user)
    client.app.dependency_overrides.pop(current_user)
    before = snapshot_db(engine)
    reads, writes = [], []
    def sentinel(conn, cursor, statement, parameters, context, executemany):
        verb = statement.lstrip().split()[0].upper()
        if verb not in {'SELECT', 'PRAGMA'}:
            writes.append(verb)
            raise AssertionError('Business write during read-only browser acceptance')
        reads.append(verb)
    event.listen(engine, 'before_cursor_execute', sentinel)
    server = uvicorn.Server(uvicorn.Config(client.app, host='127.0.0.1', port=18765, log_level='warning'))
    thread = threading.Thread(target=server.run)
    thread.start()
    try:
        for _ in range(200):
            if server.started: break
            if not thread.is_alive(): pytest.fail('Isolated server stopped before ready')
            time.sleep(.05)
        assert server.started
        result = subprocess.run(['node', 'tests/good-stocktaking-real.mjs'], cwd='frontend',
                                capture_output=True, text=True, timeout=120)
        evidence = Path('docs/features/good-stocktaking/evidence')
        evidence.mkdir(exist_ok=True)
        (evidence/'stage4-real-browser.log').write_text(result.stdout+result.stderr)
        assert result.returncode == 0, result.stdout+result.stderr
        after = snapshot_db(engine)
        assert before == after
        assert writes == []
        (evidence/'stage4-db-readonly.json').write_text(json.dumps({
            'database': 'disposable in-memory SQLite / StaticPool; no main startup',
            'tables_checked': len(before), 'row_counts_before': {k:len(v) for k,v in before.items()},
            'all_column_values_equal': before == after, 'sql_reads': len(reads), 'sql_writes': writes,
            'expected_book': [10,4], 'fixture_business_date': str(DAY),
        }, ensure_ascii=False, indent=2))
    finally:
        server.should_exit = True
        thread.join(timeout=10)
        event.remove(engine, 'before_cursor_execute', sentinel)
        assert not thread.is_alive(), 'Isolated server failed to stop'
