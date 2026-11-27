from datetime import date

from sqlalchemy.orm import Session

from test_material_daily import setup


def seed_stock(engine, actor):
    from backend.app.models import Bottle, BottleSource, BottleSpec, BottleInbound, BottleInboundLine, BottleOutbound, BottleOutboundLine, BottleInventoryAdjustment
    with Session(engine) as session:
        source = BottleSource(name='库存状态甲单位')
        other = BottleSource(name='库存状态乙单位')
        spec = BottleSpec(name='库存状态测试规格')
        session.add_all([source,other,spec])
        session.flush()
        inbound = BottleInbound(document_no='STOCK-IN',business_date=date(2056,10,1),source_id=source.id,handler='测试',status='POSTED',created_by=actor.id)
        inbound.lines = [BottleInboundLine(spec_id=spec.id,pending_quantity=10,temporary_quantity=0,scrap_quantity=0)]
        outbound = BottleOutbound(document_no='STOCK-OUT',business_date=date(2056,10,2),source_id=source.id,customer=source.name,handler='测试',status='POSTED',created_by=actor.id)
        outbound.lines = [BottleOutboundLine(spec_id=spec.id,quantity=3,good_quantity=2,scrap_quantity=1)]
        session.add_all([inbound,outbound])
        session.flush()
        for index,zone in enumerate(['GOOD','GOOD','BAD','SCRAP','SCRAP','PENDING','TEMPORARY']):
            session.add(Bottle(body_code=f'STOCK-{index}',source_id=source.id,coding_customer_id=other.id,spec_id=spec.id,zone=zone,coding_date=date(2056,10,1),coded_by=actor.id))
        for index,original,origin in ((1,source.id,'GOOD'),(2,source.id,'SCRAP'),(3,other.id,'GOOD')):
            session.add(Bottle(body_code=f'STOCK-OUT-{index}',source_id=original,spec_id=spec.id,zone='OUTBOUND',outbound_id=outbound.id,outbound_origin_zone=origin,coding_date=date(2056,10,1),coded_by=actor.id))
        session.add(BottleInventoryAdjustment(business_date=date(2056,10,1),source_id=source.id,spec_id=spec.id,zone='SCRAP',quantity=2,note='已记录逐瓶质量转换',created_by=actor.id))
        session.commit()
        return source.id,other.id,spec.id


def assert_reconciliation(snapshot):
    for item in [snapshot,*snapshot['rows']]:
        detail=item['reconciliation']
        assert item['named_total'] == sum(item['quantities'].values())
        assert item['ledger_total'] - item['named_total'] == item['unreconciled']
        assert (detail['inbound_registration_difference'] - detail['outbound_unlinked_difference']
            + detail['ownership_difference'] + detail['unclassified_registered'] + detail['ledger_calibration']) == item['unreconciled']


def test_current_stock_is_separate_from_history_and_does_not_add_scrap_logs(setup,monkeypatch):
    client,engine,_,actor=setup
    monkeypatch.setattr('backend.app.api.china_today',lambda:date(2056,10,9))
    source_id,_,_=seed_stock(engine,actor)
    for endpoint,params in (('/api/daily-inventory',{'date_from':'2056-10-01','date_to':'2056-10-09'}),('/api/monthly-inventory',{'month_from':'2056-10','month_to':'2056-10'})):
        response=client.get(endpoint,params={**params,'source_id':source_id})
        assert response.status_code==200,response.text
        report=response.json()
        snapshot=report['current_stock']
        assert snapshot['quantities']=={'PENDING':1,'GOOD':2,'BAD':1,'SCRAP':2,'TEMPORARY':1}
        assert snapshot['named_total']==snapshot['ledger_total']==7
        assert snapshot['source_id']==source_id
        assert_reconciliation(snapshot)
        assert snapshot['reconciliation']['ownership_difference']==-1
    historical=client.get('/api/daily-inventory',params={'source_id':source_id,'date_from':'2055-01-01','date_to':'2055-01-02'}).json()
    assert historical['tables']['balance']['summary']==0
    assert historical['current_stock']['business_date']=='2056-10-09'
    assert historical['current_stock']['named_total']==historical['current_stock']['ledger_total']==7
    historical_month=client.get('/api/monthly-inventory',params={'source_id':source_id,'month_from':'2055-01','month_to':'2055-01'}).json()
    assert historical_month['current_stock']['named_total']==7
    from backend.app.models import Bottle,BottleInventoryAdjustment
    with Session(engine) as session:
        assert session.query(Bottle).count()==10
        assert session.query(BottleInventoryAdjustment).one().quantity==2


def test_snapshot_aggregation_unknown_states_and_manual_calibration(setup,monkeypatch):
    client,engine,_,actor=setup
    monkeypatch.setattr('backend.app.api.china_today',lambda:date(2056,10,9))
    source_id,other_id,spec_id=seed_stock(engine,actor)
    from backend.app.models import Bottle
    with Session(engine) as session:
        session.add(Bottle(body_code='STOCK-UNKNOWN',source_id=source_id,spec_id=spec_id,zone='OUTBOUND',coding_date=date(2056,10,1),coded_by=actor.id))
        session.commit()
    params={'date_from':'2056-10-09','date_to':'2056-10-09'}
    first=client.get('/api/daily-inventory',params={**params,'source_id':source_id}).json()['current_stock']
    second=client.get('/api/daily-inventory',params={**params,'source_id':other_id}).json()['current_stock']
    total=client.get('/api/daily-inventory',params=params).json()['current_stock']
    assert first['reconciliation']['unclassified_registered']==1
    assert first['named_total']==7
    assert second['named_total']==0
    for field in ('named_total','ledger_total','unreconciled'):
        assert total[field]==first[field]+second[field]
    for snapshot in (first,second,total):
        assert_reconciliation(snapshot)
    response=client.put('/api/daily-inventory/value',json={'source_id':source_id,'spec_id':spec_id,'business_date':'2056-10-09','metric':'BALANCE_PENDING','value':12})
    assert response.status_code==200,response.text
    calibrated=client.get('/api/daily-inventory',params={**params,'source_id':source_id}).json()['current_stock']
    assert calibrated['named_total']==7
    assert calibrated['ledger_total']==calibrated['named_total']+calibrated['unreconciled']
    assert calibrated['reconciliation']['ledger_calibration']!=0
    assert_reconciliation(calibrated)
    actor.is_superadmin=False
    actor.permissions=['daily_inventory:view']
    assert client.get('/api/daily-inventory',params=params).status_code==200
    assert client.put('/api/daily-inventory/value',json={'source_id':source_id,'spec_id':spec_id,'business_date':'2056-10-09','metric':'BALANCE_PENDING','value':12}).status_code==403
    actor.permissions=[]
    assert client.get('/api/daily-inventory',params=params).status_code==403
