"""Real stock_at evidence uses only the in-memory SQLite fixture, never the app startup DB."""
from datetime import date, datetime, timedelta

import pytest
from sqlalchemy import event, select
from sqlalchemy.orm import Session
from test_material_daily import setup

DAY = date(2056, 10, 23)


def snapshot_db(engine):
    from backend.app.database import Base
    with engine.connect() as connection:
        return {table.name: sorted([repr(tuple(row)) for row in connection.execute(select(table))])
                for table in Base.metadata.sorted_tables}


def test_real_inventory_and_read_only(setup, monkeypatch):
    from backend.app import api, factory_twin
    from backend.app.models import (Bottle, BottleSource, BottleSpec, BottleInventoryAdjustment,
                                    BottleOutbound, BottleOutboundLine, BottleInbound, BottleInboundLine,
                                    InspectionDocument, InspectionDocumentLine)
    monkeypatch.setattr(api, 'china_today', lambda: DAY)
    monkeypatch.setattr(factory_twin, 'today', lambda: DAY)
    client, engine, _, user = setup
    with Session(engine) as db:
        a, b, c = [BottleSource(name=name, is_active=name != '虚构甲') for name in ['虚构甲', '虚构乙', '虚构负库存']]
        spec = BottleSpec(name='虚构规格', is_active=False)
        db.add_all([a, b, c, spec]); db.flush()
        def bottle(code, owner=a, zone='GOOD', **kw):
            obj = Bottle(body_code=code, source_id=owner.id, coding_customer_id=b.id, spec_id=spec.id,
                         zone=zone, coded_by=user.id, **kw)
            db.add(obj)
            return obj
        bottles = [bottle(f'A-{i}', coding_date=DAY) for i in range(8)]
        for i in range(4): bottle(f'B-{i}', owner=b, coding_date=DAY)
        for zone in ['PENDING', 'BAD', 'TEMPORARY', 'SCRAP']: bottle(zone, zone=zone, coding_date=DAY)
        bottle('future', coding_date=DAY + timedelta(days=1))
        # UTC 16:00 starts the next Shanghai business day.
        bottle('before-midnight', coded_at=datetime(2056, 10, 23, 15, 59, 59))
        bottle('after-midnight', coded_at=datetime(2056, 10, 23, 16))
        for status in ['DRAFT', 'VOID']:
            inbound = BottleInbound(document_no='IN-'+status, business_date=DAY, source_id=a.id, handler='虚构', status=status, created_by=user.id)
            inbound.lines = [BottleInboundLine(spec_id=spec.id, pending_quantity=1)]
            db.add(inbound); db.flush()
            bottle('IN-BOTTLE-'+status, inbound_id=inbound.id, coding_date=DAY)
        def outbound(no, owner, quantity, status='POSTED', day=DAY):
            obj = BottleOutbound(document_no=no, source_id=owner.id, customer='虚构', handler='虚构', status=status, business_date=day, created_by=user.id)
            obj.lines = [BottleOutboundLine(spec_id=spec.id, quantity=quantity, good_quantity=quantity)]
            db.add(obj); db.flush()
            return obj
        out = outbound('OUT-NAMED', b, 1)
        bottle('already-out', zone='OUTBOUND', outbound_id=out.id, outbound_origin_zone='GOOD', coding_date=DAY)
        outbound('OUT-ANON', a, 4)  # 5 supplement - 4 anonymous = 1; 8 numbered + midnight bottle + 1 = 10
        outbound('OUT-NEGATIVE', c, 2)
        outbound('OUT-DRAFT', a, 20, status='DRAFT')
        outbound('OUT-VOID', a, 20, status='VOID')
        outbound('OUT-FUTURE', a, 20, day=DAY + timedelta(days=1))
        for zone, quantity, day in [('GOOD', 5, DAY), ('GOOD', 99, DAY + timedelta(days=1)), ('BAD', 2, DAY), ('SCRAP', 2, DAY)]:
            db.add(BottleInventoryAdjustment(source_id=a.id, spec_id=spec.id, zone=zone, quantity=quantity, business_date=day, created_by=user.id))
        db.flush()
        document = InspectionDocument(document_no='INSPECT', source_id=b.id, customer_name=b.name, inspection_date=DAY, created_by=user.id)
        document.lines = [InspectionDocumentLine(bottle_id=bottles[0].id, spec_id=spec.id, sequence=1, body_code=bottles[0].body_code)]
        db.add(document); db.commit()
        aid, bid, sid = a.id, b.id, spec.id
    before = snapshot_db(engine)
    def reject_write(conn, cursor, statement, parameters, context, executemany):
        assert statement.lstrip().split()[0].upper() in {'SELECT', 'PRAGMA'}, statement
    event.listen(engine, 'before_cursor_execute', reject_write)
    try:
        response = client.get('/api/good-stocktaking')
        assert response.status_code == 200, response.text
        data = response.json()
        assert data['business_date'] == DAY.isoformat()
        assert data['generated_at'].endswith('+08:00')
        assert response.headers['cache-control'] == 'no-store'
        assert [(r['source_id'], r['spec_id'], r['book_quantity']) for r in data['rows']] == [(aid, sid, 10), (bid, sid, 4)]
        assert data['rows'][0]['source_active'] is False
        assert data['rows'][0]['spec_active'] is False
        with Session(engine) as db:
            assert api.bottle_outbound_availability(db, aid)[str(sid)]['good'] == 10
            assert api.bottle_outbound_availability(db, bid)[str(sid)]['good'] == 4
        zones = client.get('/api/bottle-zones').json()
        assert zones['zones']['good'] == 14
        assert next(r for r in zones['stock_by_spec'] if r['spec_id'] == sid)['good'] == 14
        assert snapshot_db(engine) == before
    finally:
        event.remove(engine, 'before_cursor_execute', reject_write)


def test_authentication_permissions_empty_and_write_denial(setup):
    from backend.app.security import current_user, create_token
    from backend.app.models import User
    client, engine, _, _ = setup
    client.app.dependency_overrides.pop(current_user)
    assert client.get('/api/good-stocktaking').status_code == 401
    assert client.get('/api/good-stocktaking', headers={'Authorization': 'Bearer invalid'}).status_code == 401
    with Session(engine) as db:
        viewer = User(username='viewer', name='只读', password_hash='unused', is_superadmin=False, permissions=['bottle_zones:view'])
        denied = User(username='denied', name='无权', password_hash='unused', is_superadmin=False, permissions=[])
        db.add_all([viewer, denied]); db.commit()
        viewer_token, denied_token = create_token(viewer.id), create_token(denied.id)
    headers = {'Authorization': 'Bearer ' + viewer_token}
    response = client.get('/api/good-stocktaking', headers=headers)
    assert response.status_code == 200 and response.json()['rows'] == []
    assert client.get('/api/good-stocktaking', headers={'Authorization': 'Bearer ' + denied_token}).status_code == 403
    assert client.post('/api/bottle-inventory-adjustments', headers=headers, json={'business_date': '2056-10-23', 'spec_id': 1, 'zone': 'GOOD', 'quantity': 1}).status_code == 403
    assert client.put('/api/daily-inventory/value', headers=headers, json={}).status_code == 403


def test_adapter_missing_names_and_unsafe_quantity(setup, monkeypatch):
    from backend.app import api
    client, _, _, _ = setup
    # Adapter-only fake balances: real stock algorithm is tested above.
    monkeypatch.setattr(api, 'stock_at', lambda db, day: {(91, 92, 'GOOD'): 3, (93, 92, 'GOOD'): -2, (91, 94, 'GOOD'): 0})
    row = client.get('/api/good-stocktaking').json()['rows'][0]
    assert row['source_name'] == '单位 #91' and row['spec_name'] == '规格 #92'
    assert row['source_active'] is None and row['spec_active'] is None
    monkeypatch.setattr(api, 'stock_at', lambda db, day: {(91, 92, 'GOOD'): 9007199254740992})
    response = client.get('/api/good-stocktaking')
    assert response.status_code == 500 and '安全计算范围' in response.json()['detail']
