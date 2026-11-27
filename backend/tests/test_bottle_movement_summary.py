from datetime import date
from sqlalchemy.orm import Session
from test_material_daily import setup
from backend.app.models import BottleInbound, BottleInboundLine, BottleOutbound, BottleOutboundLine, BottleSource, BottleSpec


def test_summary_filters_totals_and_permissions(setup):
    client, engine, _, actor = setup
    with Session(engine) as db:
        source = BottleSource(name='对账客户'); other = BottleSource(name='其他客户')
        specs = [BottleSpec(name=name) for name in ['15', '10', '50']]
        db.add_all([source, other, *specs]); db.flush()
        sid = source.id
        for i in range(105):
            doc = BottleInbound(document_no=f'SUM-{i}', business_date=date(2050, 1, 1), source_id=sid, handler='测试', status='POSTED', created_by=actor.id)
            doc.lines = [BottleInboundLine(spec_id=specs[0].id, pending_quantity=1, temporary_quantity=2, scrap_quantity=3)]
            db.add(doc)
        for i, (status, day, customer) in enumerate([('POSTED', 31, sid), ('DRAFT', 10, sid), ('VOID', 10, sid), ('POSTED', 10, other.id)]):
            doc = BottleOutbound(document_no=f'OUT-{i}', business_date=date(2050, 1, day), source_id=customer, customer='测试', handler='测试', status=status, created_by=actor.id)
            doc.lines = [BottleOutboundLine(spec_id=specs[0].id, quantity=7)]
            db.add(doc)
        db.commit()
    params = dict(date_from='2050-01-01', date_to='2050-01-31', source_id=sid)
    response = client.get('/api/bottle-movement-summary', params=params)
    assert response.status_code == 200, response.text
    rows = response.json()['items']
    assert [(r['inbound_pending_quantity'], r['inbound_temporary_quantity'], r['inbound_scrap_quantity']) for r in rows] == [(105, 210, 315), (0, 0, 0), (0, 0, 0)]
    assert [(r['inbound_quantity'], r['outbound_quantity']) for r in rows] == [(630, 7), (0, 0), (0, 0)]
    assert client.get('/api/bottle-movement-summary', params={**params, 'source_id': 99999}).json()['items'][0]['inbound_quantity'] == 0
    assert client.get('/api/bottle-movement-summary', params={**params, 'date_from': '2050-01-02', 'date_to': '2050-01-30'}).json()['items'][0]['outbound_quantity'] == 0
    assert client.get('/api/bottle-movement-summary', params={**params, 'date_from': '2050-02-01'}).status_code == 400
    selected_spec = rows[0]['spec_id']
    empty_spec = rows[1]['spec_id']
    assert client.get('/api/bottle-movement-summary', params={**params, 'spec_id': selected_spec}).json()['items'] == [rows[0]]
    assert client.get('/api/bottle-movement-summary', params={**params, 'spec_id': 99999}).json()['items'] == []
    for endpoint, expected in [('bottle-inbounds', 105), ('bottle-outbounds', 3)]:
        filtered = client.get(f'/api/{endpoint}', params={**params, 'spec_id': selected_spec, 'page_size': 1})
        assert filtered.status_code == 200, filtered.text
        assert filtered.json()['total'] == expected
        assert len(filtered.json()['items']) == 1
        assert client.get(f'/api/{endpoint}', params={**params, 'spec_id': empty_spec}).json()['total'] == 0
        assert client.get(f'/api/{endpoint}', params={**params, 'spec_id': 99999}).json()['total'] == 0
        assert client.get(f'/api/{endpoint}', params={**params, 'spec_id': selected_spec, 'source_id': 99999}).json()['total'] == 0
    for permissions in [[], ['bottle_inbound:view'], ['bottle_outbound:view']]:
        actor.is_superadmin = False; actor.permissions = permissions
        assert client.get('/api/bottle-movement-summary', params=params).status_code == 403
    actor.permissions = ['bottle_inbound:view', 'bottle_outbound:view']
    assert client.get('/api/bottle-movement-summary', params=params).status_code == 200


def test_spec_filter_preserves_full_documents_without_duplicate_pagination(setup):
    client, engine, _, actor = setup
    with Session(engine) as db:
        source = BottleSource(name='多规格客户')
        specs = [BottleSpec(name='规格甲'), BottleSpec(name='规格乙')]
        db.add_all([source, *specs]); db.flush()
        sid, first, second = source.id, specs[0].id, specs[1].id
        for cls, line_cls, prefix in [(BottleInbound, BottleInboundLine, 'IN'), (BottleOutbound, BottleOutboundLine, 'OUT')]:
            doc = cls(document_no=f'MULTI-{prefix}', business_date=date(2051, 1, 1), source_id=sid, handler='测试', status='POSTED', created_by=actor.id)
            if cls is BottleOutbound:
                doc.customer = '多规格客户'
                doc.lines = [line_cls(spec_id=first, quantity=2), line_cls(spec_id=second, quantity=3)]
            else:
                doc.lines = [line_cls(spec_id=first, pending_quantity=2), line_cls(spec_id=second, pending_quantity=3)]
            db.add(doc)
        db.commit()
    params = dict(date_from='2051-01-01', date_to='2051-01-01', source_id=sid, spec_id=first)
    for endpoint in ['bottle-inbounds', 'bottle-outbounds']:
        result = client.get(f'/api/{endpoint}', params={**params, 'page_size': 1})
        assert result.status_code == 200, result.text
        assert result.json()['total'] == 1
        assert {line['spec_id'] for line in result.json()['items'][0]['lines']} == {first, second}
        assert client.get(f'/api/{endpoint}', params={**params, 'page_size': 1, 'page': 2}).json()['items'] == []
    summary = client.get('/api/bottle-movement-summary', params=params).json()['items']
    assert len(summary) == 1
    assert summary[0]['inbound_quantity'] == summary[0]['outbound_quantity'] == 2


def test_inbound_categories_respect_date_source_spec_and_status(setup):
    client, engine, _, actor = setup
    with Session(engine) as db:
        sources = [BottleSource(name=name) for name in ['分类客户', '其他分类客户']]
        specs = [BottleSpec(name=name) for name in ['分类规格', '其他分类规格']]
        db.add_all([*sources, *specs]); db.flush()
        sid, spec_id = sources[0].id, specs[0].id
        cases = [('POSTED', 1, sid, spec_id), ('POSTED', 31, sid, spec_id),
                 ('DRAFT', 2, sid, spec_id), ('VOID', 2, sid, spec_id),
                 ('POSTED', 2, sources[1].id, spec_id), ('POSTED', 2, sid, specs[1].id)]
        for i, (status, day, customer, spec) in enumerate(cases):
            doc = BottleInbound(document_no=f'CATEGORIES-{i}', business_date=date(2052, 1, day),
                                source_id=customer, handler='测试', status=status, created_by=actor.id)
            doc.lines = [BottleInboundLine(spec_id=spec, pending_quantity=2, temporary_quantity=3, scrap_quantity=5)]
            db.add(doc)
        db.commit()
    params = dict(date_from='2052-01-01', date_to='2052-01-31', source_id=sid, spec_id=spec_id)
    def counts(params):
        response = client.get('/api/bottle-movement-summary', params=params)
        assert response.status_code == 200, response.text
        row = response.json()['items'][0]
        return tuple(row[f'inbound_{kind}_quantity'] for kind in ['pending', 'temporary', 'scrap'])
    assert counts(params) == (4, 6, 10)
    assert counts({**params, 'date_to': '2052-01-30'}) == (2, 3, 5)
    assert counts({**params, 'date_from': '2052-01-02', 'date_to': '2052-01-30'}) == (0, 0, 0)
