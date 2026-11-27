from datetime import date
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session
from test_material_daily import setup, put, row


def logs(client, **params):
    return client.get('/api/material-daily/logs/list', params=params).json()['items']


def edit(client, log, **changes):
    payload = {key: log[key] for key in ['business_date', 'inbound_change', 'outbound_change', 'note', 'edit_version']}
    return client.put(f"/api/material-daily/logs/{log['id']}", json={**payload, **changes})


def test_move_and_edit_old_log_preserves_later_changes_and_original_audit(setup):
    from backend.app.models import MaterialDailyLog, MaterialDailyEntry
    client, engine, mid, actor = setup
    assert put(client, mid, '2026-09-01', 10, 0).status_code == 200
    assert put(client, mid, '2026-09-01', 15, 0, 1).status_code == 200
    original = logs(client)[-1]
    result = edit(client, original, business_date='2026-09-02', inbound_change=12, note='日期和数量更正')
    assert result.status_code == 200, result.text
    changed = result.json()
    assert changed['operator_name'] == original['operator_name']
    assert changed['created_at'] == original['created_at']
    assert changed['original_business_date'] == '2026-09-01'
    assert float(changed['inbound_change']) == 12
    assert float(row(client, '2026-09-01')['inbound']) == 5  # Later +5 is retained.
    assert float(row(client, '2026-09-01')['closing']) == 5
    assert float(row(client, '2026-09-02')['inbound']) == 12
    assert float(row(client, '2026-09-02')['closing']) == 17
    assert float(row(client, '2026-09-02')['material']['converted_stock']) == 42.5
    assert [item['id'] for item in logs(client, date_from='2026-09-02', date_to='2026-09-02')] == [original['id']]
    assert len(logs(client, business_date='2026-09-01')) == 1
    history = client.get(f"/api/material-daily/logs/{original['id']}/corrections").json()['items']
    assert len(history) == 1
    assert history[0]['old_business_date'] == '2026-09-01'
    assert history[0]['business_date'] == '2026-09-02'
    assert float(history[0]['balance_after']) == 17
    with Session(engine) as db:
        stored = db.get(MaterialDailyLog, original['id'])
        assert stored.business_date == date(2026, 9, 1)
        assert stored.inbound == Decimal(10)
        entries = list(db.scalars(select(MaterialDailyEntry).where(MaterialDailyEntry.material_id == mid).order_by(MaterialDailyEntry.business_date)))
        assert [entry.version for entry in entries] == [3, 1]
    # A previously loaded daily form must not overwrite the corrected totals.
    assert put(client, mid, '2026-09-01', 99, 0, 2).status_code == 409
    # Change back to the original date using the effective, not original, amount.
    result = edit(client, changed, business_date='2026-09-01', inbound_change=11)
    assert result.status_code == 200, result.text
    assert float(row(client, '2026-09-01')['inbound']) == 16
    assert float(row(client, '2026-09-02')['inbound']) == 0
    assert float(row(client, '2026-09-02')['material']['stock']) == 16


def test_date_only_preserves_stock_and_merges_existing_target(setup):
    client, engine, mid, actor = setup
    assert put(client, mid, '2026-09-02', 10, 2).status_code == 200
    assert put(client, mid, '2026-09-01', 3, 0).status_code == 200
    original = logs(client, business_date='2026-09-02')[0]
    result = edit(client, original, business_date='2026-09-01')
    assert result.status_code == 200, result.text
    day = row(client, '2026-09-01')
    assert (float(day['inbound']), float(day['outbound']), float(day['closing'])) == (13, 2, 11)
    assert float(day['material']['stock']) == 11
    assert float(row(client, '2026-09-02')['inbound']) == 0


def test_historical_shortage_is_atomic_with_documents_and_future_stock(setup):
    from backend.app.models import Material, MaterialDocument, MaterialDocumentLine
    client, engine, mid, actor = setup
    assert put(client, mid, '2026-09-01', 10, 0).status_code == 200
    original = logs(client)[0]
    with Session(engine) as db:
        document = MaterialDocument(document_no='LOG-EDIT-OUT', document_type='OUTBOUND', business_date=date(2026, 9, 2),
                                    handler='测试', status='POSTED', created_by=actor.id)
        document.lines = [MaterialDocumentLine(material_id=mid, material_name='测试粉末', unit='袋', quantity=8, unit_price=0, amount=0)]
        db.add(document); db.get(Material, mid).stock -= 8; db.commit()
    assert put(client, mid, '2026-09-04', 100, 0).status_code == 200
    result = edit(client, original, business_date='2026-09-03')
    assert result.status_code == 400
    assert '2026-09-02' in result.json()['detail']
    assert float(row(client, '2026-09-04')['material']['stock']) == 102
    assert float(row(client, '2026-09-01')['inbound']) == 10
    assert row(client, '2026-09-03')['version'] == 0
    assert client.get(f"/api/material-daily/logs/{original['id']}/corrections").json()['items'] == []


def test_negative_correction_and_negative_daily_total_rejection(setup):
    client, engine, mid, actor = setup
    assert put(client, mid, '2026-09-01', 10, 0).status_code == 200
    assert put(client, mid, '2026-09-01', 5, 0, 1).status_code == 200
    decrease, original = logs(client)
    assert float(decrease['inbound_change']) == -5
    result = edit(client, decrease, inbound_change=-3)
    assert result.status_code == 200, result.text
    assert float(row(client, '2026-09-01')['inbound']) == 7
    result = edit(client, original, business_date='2026-09-02')
    assert result.status_code == 400
    assert '负数' in result.json()['detail']
    assert float(row(client, '2026-09-01')['inbound']) == 7


def test_noop_stale_retry_notes_and_permissions(setup):
    client, engine, mid, actor = setup
    assert put(client, mid, '2026-09-01', 10, 2).status_code == 200
    original = logs(client)[0]
    assert edit(client, original).status_code == 200
    assert client.get(f"/api/material-daily/logs/{original['id']}/corrections").json()['items'] == []
    revised = edit(client, original, inbound_change=12).json()
    assert revised['edit_version'] > 0
    assert edit(client, original, inbound_change=12).status_code == 409
    assert float(row(client, '2026-09-01')['material']['stock']) == 10
    version = row(client, '2026-09-01')['version']
    assert edit(client, revised, note='  日期已核对  ').status_code == 200
    assert row(client, '2026-09-01')['version'] == version
    actor.is_superadmin = False; actor.permissions = ['material_daily_logs:view']
    assert edit(client, revised, outbound_change=3).status_code == 403
    assert client.get(f"/api/material-daily/logs/{original['id']}/corrections").status_code == 200
    actor.permissions = ['material_daily:update']
    assert edit(client, revised, outbound_change=3).status_code == 403
    actor.permissions = ['material_daily_logs:view', 'material_daily:update']
    current = logs(client)[0]
    assert edit(client, current, outbound_change=3).status_code == 200


def test_invalid_values_and_disabled_material(setup):
    from backend.app.models import Material
    client, engine, mid, actor = setup
    assert put(client, mid, '2026-09-01', 10, 0).status_code == 200
    original = logs(client)[0]
    for value in ['NaN', 'Infinity', 1.001, '10000000000000000']:
        assert edit(client, original, inbound_change=value).status_code == 422
    assert edit(client, original, business_date='bad-date').status_code == 422
    assert edit(client, original, note='x' * 501).status_code == 422
    assert edit(client, original, outbound_change=11).status_code == 400
    with Session(engine) as db:
        db.get(Material, mid).is_active = False; db.commit()
    assert edit(client, original, business_date='2026-09-02').status_code == 400
    assert client.get('/api/material-daily/logs/99999/corrections').status_code == 404
