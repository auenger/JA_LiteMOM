from datetime import date

import pytest
from sqlalchemy.orm import Session

from test_material_daily import setup


def assert_formula(formula):
    assert formula['opening'] + formula['inbound'] - formula['outbound'] + formula['adjustment'] == formula['closing']


def seed_ledger(engine, user):
    from backend.app.models import Bottle, BottleSource, BottleSpec, BottleInbound, BottleInboundLine, BottleOutbound, BottleOutboundLine
    with Session(engine) as session:
        source = BottleSource(name='单据结余回归公司')
        other = BottleSource(name='历史关联其他公司')
        spec = BottleSpec(name='单据结余回归规格')
        session.add_all([source, other, spec])
        session.flush()
        for index, (day, quantity) in enumerate(((date(2052, 9, 22), 902), (date(2052, 9, 26), 902), (date(2052, 10, 3), 960), (date(2052, 10, 6), 882), (date(2052, 10, 8), 966))):
            inbound = BottleInbound(document_no=f'LEDGER-IN-{index}', business_date=day, source_id=source.id, handler='测试', status='POSTED', created_by=user.id)
            inbound.lines = [BottleInboundLine(spec_id=spec.id, pending_quantity=quantity, temporary_quantity=0, scrap_quantity=0)]
            session.add(inbound)
        for index, (day, good, bad) in enumerate(((date(2052, 9, 26), 873, 4), (date(2052, 10, 3), 881, 0), (date(2052, 10, 6), 941, 0), (date(2052, 10, 8), 865, 0))):
            outbound = BottleOutbound(document_no=f'LEDGER-OUT-{index}', business_date=day, source_id=source.id, customer=source.name, handler='测试', status='POSTED', created_by=user.id)
            outbound.lines = [BottleOutboundLine(spec_id=spec.id, quantity=good+bad, good_quantity=good, bad_quantity=bad)]
            session.add(outbound)
        for index in range(1100):
            session.add(Bottle(body_code=f'LEDGER-CODE-{index}', source_id=source.id, coding_customer_id=other.id, spec_id=spec.id, zone='GOOD', coding_date=date(2052, 9, 28), coded_by=user.id))
        session.commit()
        return source.id, spec.id


def test_ledger_totals_and_formulas_do_not_depend_on_coding_or_cross_customer(setup):
    client, engine, _, user = setup
    source_id, spec_id = seed_ledger(engine, user)
    september = client.get('/api/daily-inventory', params={'date_from':'2052-09-01','date_to':'2052-09-30','source_id':source_id}).json()
    october = client.get('/api/daily-inventory', params={'date_from':'2052-10-01','date_to':'2052-10-09','source_id':source_id}).json()
    assert september['tables']['inbound']['summary'] + october['tables']['inbound']['summary'] == 4612
    assert september['tables']['outbound']['summary'] + october['tables']['outbound']['summary'] == 3564
    assert october['tables']['balance']['summary'] == 1048
    assert october['tables']['balance']['summary_formula'] == {'opening':927,'inbound':2808,'outbound':2687,'adjustment':0,'closing':1048}
    monthly = client.get('/api/monthly-inventory', params={'month_from':'2052-09','month_to':'2052-10','source_id':source_id}).json()
    assert monthly['tables']['balance']['summary_formula'] == {'opening':0,'inbound':4612,'outbound':3564,'adjustment':0,'closing':1048}
    for report in (september, october, monthly):
        balance = report['tables']['balance']
        assert_formula(balance['summary_formula'])
        for formula in balance['formulas'].values():
            assert_formula(formula)
        for row in balance['rows']:
            assert_formula(row['summary_formula'])
            for formula in row['formulas'].values():
                assert_formula(formula)
    from backend.app.models import Bottle
    with Session(engine) as session:
        assert session.query(Bottle).filter_by(source_id=source_id).count() == 1100


def test_negative_ledger_is_carried_forward_and_manual_counts_are_explicit(setup):
    client, engine, _, user = setup
    from backend.app.models import BottleSource, BottleSpec, BottleInbound, BottleInboundLine, BottleOutbound, BottleOutboundLine
    with Session(engine) as session:
        source = BottleSource(name='负结余回归')
        spec = BottleSpec(name='负结余规格')
        session.add_all([source, spec])
        session.flush()
        outbound = BottleOutbound(document_no='NEGATIVE-OUT',business_date=date(2053,1,2),source_id=source.id,customer=source.name,handler='测试',status='POSTED',created_by=user.id)
        outbound.lines = [BottleOutboundLine(spec_id=spec.id,quantity=5,good_quantity=5)]
        inbound = BottleInbound(document_no='NEGATIVE-IN',business_date=date(2053,2,2),source_id=source.id,handler='测试',status='POSTED',created_by=user.id)
        inbound.lines = [BottleInboundLine(spec_id=spec.id,pending_quantity=3,temporary_quantity=0,scrap_quantity=0)]
        session.add_all([outbound,inbound])
        session.commit()
        source_id, spec_id = source.id, spec.id
    params = {'date_from':'2053-02-01','date_to':'2053-02-03','source_id':source_id}
    response = client.get('/api/daily-inventory',params=params).json()
    assert response['tables']['balance']['totals'] == {'2053-02-01':-5,'2053-02-02':-2,'2053-02-03':-2}
    assert response['tables']['balance']['summary_formula'] == {'opening':-5,'inbound':3,'outbound':0,'adjustment':0,'closing':-2}
    response = client.put('/api/daily-inventory/value',json={'business_date':'2053-02-02','source_id':source_id,'spec_id':spec_id,'metric':'BALANCE_PENDING','value':8})
    assert response.status_code == 200
    assert response.json()['old_value'] == -2
    report = client.get('/api/daily-inventory',params=params).json()
    assert report['tables']['balance']['summary_formula'] == {'opening':-5,'inbound':3,'outbound':0,'adjustment':10,'closing':8}
    monthly = client.get('/api/monthly-inventory',params={'month_from':'2053-01','month_to':'2053-02','source_id':source_id}).json()
    assert monthly['tables']['balance']['totals'] == {'2053-01':-5,'2053-02':-2}


def test_empty_and_all_company_formula_aggregation(setup):
    client, engine, _, user = setup
    empty = client.get('/api/daily-inventory',params={'date_from':'2055-01-01','date_to':'2055-01-02'}).json()
    assert empty['tables']['balance']['summary_formula'] == {'opening':0,'inbound':0,'outbound':0,'adjustment':0,'closing':0}
    empty_monthly = client.get('/api/monthly-inventory',params={'month_from':'2055-01','month_to':'2055-02'}).json()
    assert empty_monthly['tables']['balance']['summary_formula'] == empty['tables']['balance']['summary_formula']
    source_id, spec_id = seed_ledger(engine,user)
    for endpoint, params in (('/api/daily-inventory',{'date_from':'2052-10-01','date_to':'2052-10-09'}),('/api/monthly-inventory',{'month_from':'2052-09','month_to':'2052-10'})):
        total = client.get(endpoint,params=params).json()['tables']['balance']
        selected = client.get(endpoint,params={**params,'source_id':source_id}).json()['tables']['balance']
        assert total['summary_formula'] == selected['summary_formula']
        assert total['summary'] == 1048


def test_month_end_overrides_and_daily_flow_override_are_in_formula(setup):
    client, engine, _, user = setup
    from backend.app.models import BottleSource, BottleSpec, BottleInbound, BottleInboundLine
    with Session(engine) as session:
        source = BottleSource(name='公式盘点覆盖')
        spec = BottleSpec(name='公式盘点覆盖规格')
        session.add_all([source,spec])
        session.flush()
        inbound = BottleInbound(document_no='FORMULA-OVERRIDE-IN',business_date=date(2055,2,2),source_id=source.id,handler='测试',status='POSTED',created_by=user.id)
        inbound.lines = [BottleInboundLine(spec_id=spec.id,pending_quantity=3,temporary_quantity=0,scrap_quantity=0)]
        session.add(inbound)
        session.commit()
        source_id, spec_id = source.id, spec.id
    for endpoint, payload in (
        ('/api/daily-inventory/value',{'business_date':'2055-02-02','metric':'INBOUND_PENDING','value':6}),
        ('/api/monthly-inventory/value',{'month':'2055-02','metric':'INBOUND_PENDING','value':9}),
        ('/api/monthly-inventory/value',{'month':'2055-02','metric':'BALANCE_PENDING','value':12}),
    ):
        response = client.put(endpoint,json={**payload,'source_id':source_id,'spec_id':spec_id})
        assert response.status_code == 200, response.text
    daily = client.get('/api/daily-inventory',params={'date_from':'2055-02-01','date_to':'2055-02-28','source_id':source_id}).json()
    assert daily['tables']['balance']['summary_formula'] == {'opening':0,'inbound':6,'outbound':0,'adjustment':6,'closing':12}
    assert daily['tables']['balance']['formulas']['2055-02-28']['adjustment'] == 6
    monthly = client.get('/api/monthly-inventory',params={'month_from':'2055-02','month_to':'2055-02','source_id':source_id}).json()
    assert monthly['tables']['balance']['summary_formula'] == {'opening':0,'inbound':9,'outbound':0,'adjustment':3,'closing':12}


@pytest.mark.parametrize('zone', ['BAD','SCRAP'])
def test_quality_history_includes_posted_outbound_only_and_is_read_only(setup, zone):
    client, engine, _, user = setup
    from backend.app.models import Bottle, BottleSource, BottleSpec, BottleOutbound, BottleOutboundLine
    with Session(engine) as session:
        source = BottleSource(name='质量历史单位')
        other = BottleSource(name='其他质量单位')
        spec = BottleSpec(name='质量历史规格')
        session.add_all([source,other,spec])
        session.flush()
        outbound = BottleOutbound(document_no='QUALITY-HISTORY-OUT',business_date=date(2054,1,3),source_id=other.id,customer=other.name,handler='测试',status='POSTED',created_by=user.id)
        outbound.lines = [BottleOutboundLine(spec_id=spec.id,quantity=1,**({'bad_quantity':1} if zone=='BAD' else {'scrap_quantity':1}))]
        invalid = BottleOutbound(document_no='QUALITY-HISTORY-VOID',business_date=date(2054,1,3),source_id=source.id,customer=source.name,handler='测试',status='VOID',created_by=user.id)
        session.add_all([outbound,invalid])
        session.flush()
        records = [Bottle(body_code=f'HISTORY-{index}',source_id=source.id,coding_customer_id=other.id,spec_id=spec.id,zone=current,coding_date=date(2054,1,2),coded_by=user.id,returned_to_customer=True,outbound_origin_zone=origin,outbound_id=outbound_id)
            for index,current,origin,outbound_id in ((1,zone,None,None),(2,'OUTBOUND',zone,outbound.id),(3,'OUTBOUND','GOOD',outbound.id),(4,'OUTBOUND',zone,invalid.id))]
        session.add_all(records)
        session.commit()
        source_id, history_id = source.id, records[1].id
    params = {'zone':zone,'source_id':source_id,'date_from':'2054-01-02','date_to':'2054-01-02','body_code':'HISTORY','returned_to_customer':True,'page_size':1}
    assert client.get('/api/bottles',params=params).json()['total'] == 1
    history_params = {**params,'include_outbound':True}
    result = client.get('/api/bottles',params=history_params).json()
    assert result['total'] == 2
    assert result['items'][0]['id'] == history_id
    assert result['items'][0]['zone'] == 'OUTBOUND'
    assert result['items'][0]['outbound_origin_zone'] == zone
    assert client.get('/api/bottles',params={**history_params,'page':2}).json()['items'][0]['zone'] == zone
    assert client.get('/api/bottles',params={**history_params,'is_outbound':True}).json()['total'] == 1
    assert client.get('/api/bottles',params={**history_params,'is_outbound':False}).json()['total'] == 1
    assert client.put(f'/api/bottles/{history_id}/status',json={'zone':'GOOD'}).status_code == 400
    user.is_superadmin = False
    user.permissions = ['inspection:view']
    assert client.get('/api/bottles',params=history_params).status_code == 200
    assert client.put(f'/api/bottles/{history_id}/status',json={'zone':'GOOD'}).status_code == 403
    user.permissions = []
    assert client.get('/api/bottles',params=history_params).status_code == 403
