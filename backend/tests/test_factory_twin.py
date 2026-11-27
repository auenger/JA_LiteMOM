from datetime import date, datetime

import pytest
from sqlalchemy import select, func
from sqlalchemy.orm import Session
from test_material_daily import setup


@pytest.fixture(autouse=True)
def fixed_day(monkeypatch):
    # Import application modules after collection, so workflow tests can establish
    # their isolated DATABASE_URL before the shared database engine is created.
    monkeypatch.setenv("DATABASE_URL", "sqlite://")
    global twin, Bottle, BottleSource, BottleSpec, BottleInbound, BottleInboundLine
    global BottleOutbound, BottleOutboundLine, FactoryTwinConfigurationLog
    from backend.app import factory_twin as twin
    from backend.app.models import (Bottle, BottleSource, BottleSpec, BottleInbound, BottleInboundLine,
        BottleOutbound, BottleOutboundLine, FactoryTwinConfigurationLog)
    monkeypatch.setattr(twin, 'today', lambda: date(2026, 10, 15))


def masters(engine):
    with Session(engine) as db:
        a, b = BottleSource(name='天顺测试'), BottleSource(name='惠泽测试')
        first, second, blank = BottleSpec(name='15kg'), BottleSpec(name='5kg', is_active=False), BottleSpec(name=' ')
        db.add_all([a, b, first, second, blank]); db.commit()
        return a.id, b.id, first.id, second.id, blank.id


def inbound(db, actor, source, spec, pending, temporary=0, scrap=0, day=date(2026, 10, 9), status='POSTED', code='IN'):
    obj = BottleInbound(document_no=code, business_date=day, source_id=source, handler='测试',
        status=status, created_by=actor.id, pending_quantity=pending, temporary_quantity=temporary, scrap_quantity=scrap)
    obj.lines = [BottleInboundLine(spec_id=spec, pending_quantity=pending, temporary_quantity=temporary, scrap_quantity=scrap)]
    db.add(obj); db.flush()
    return obj


def bottle(db, actor, source, spec, code, zone='GOOD', day=date(2026, 10, 9), **kwargs):
    obj = Bottle(body_code=code, source_id=source, spec_id=spec, coded_by=actor.id,
        coding_date=day, coded_at=datetime(2026, 10, 9), zone=zone, **kwargs)
    db.add(obj); db.flush()
    return obj


def snapshot(client, source):
    response = client.get('/api/factory-twin')
    assert response.status_code == 200, response.text
    return next(row for row in response.json()['sources'] if row['id'] == source)


def configure(client, source, spec, quantities, version=0, day='2026-10-10', mapping=None):
    return client.put('/api/factory-twin/settings', json={'anchor_date':day, 'version':version,
        'mapping':mapping or {}, 'entries':[{'source_id':source, 'spec_id':spec, 'zone':zone, 'quantity':qty} for zone, qty in quantities.items()]})


def test_pending_is_only_pending_inbound_minus_all_coding(setup):
    client, engine, _, actor = setup
    a,b,spec,_,_ = masters(engine)
    with Session(engine) as db:
        incoming = inbound(db, actor, a, spec, 10, 4, 2)
        for index, zone in enumerate(['GOOD','BAD','SCRAP','PENDING']):
            bottle(db, actor, a, spec, str(index), zone, inbound_id=incoming.id, coding_customer_id=b)
        inbound(db, actor, a, spec, 99, day=date(2026,10,16), code='FUTURE')
        inbound(db, actor, a, spec, 88, status='DRAFT', code='DRAFT')
        inbound(db, actor, a, spec, 77, status='VOID', code='VOID')
        db.commit()
    assert snapshot(client,a)['quantities'] == {'PENDING':6,'GOOD':1,'BAD':1,'SCRAP':3,'TEMPORARY':4}
    assert sum(snapshot(client,b)['quantities'].values()) == 0
    assert client.get('/api/factory-twin').json()['generated_at'].endswith('+08:00')


def test_anchored_quality_outbound_and_void(setup):
    client,engine,_,actor = setup
    a,b,spec,_,_=masters(engine)
    with Session(engine) as db:
        inbound(db,actor,a,spec,20)
        old=bottle(db,actor,a,spec,'OLD');old_id=old.id
        db.commit()
    response=configure(client,a,spec,dict(PENDING=10,GOOD=5,BAD=2,TEMPORARY=4,SCRAP=1),mapping={'tianshun':a,'huize':b})
    assert response.status_code==200,response.text
    with Session(engine) as db:
        inbound(db,actor,a,spec,8,3,2,day=date(2026,10,11),code='NEW-IN')
        new=bottle(db,actor,a,spec,'NEW',day=date(2026,10,11));new_id=new.id
        old=db.get(Bottle,old_id);old.zone='BAD';old.inspected_at=datetime(2026,10,15)
        outgoing=BottleOutbound(document_no='OUT',business_date=date(2026,10,12),source_id=a,
            customer='测试',handler='测试',status='POSTED',created_by=actor.id)
        outgoing.lines=[BottleOutboundLine(spec_id=spec,quantity=2,good_quantity=2)]
        db.add(outgoing);db.flush();out_id=outgoing.id
        new.outbound_id=out_id;new.outbound_origin_zone='GOOD';new.zone='OUTBOUND'
        db.commit()
    expected=dict(PENDING=17,GOOD=3,BAD=3,TEMPORARY=7,SCRAP=3)
    assert snapshot(client,a)['quantities']==expected
    assert snapshot(client,a)['quantities']==expected  # no duplicate movement on refresh
    with Session(engine) as db:
        db.get(BottleOutbound,out_id).status='VOID'
        obj=db.get(Bottle,new_id);obj.outbound_id=None;obj.outbound_origin_zone=None;obj.zone='GOOD'
        db.commit()
    assert snapshot(client,a)['quantities']==dict(expected,GOOD=5)
    with Session(engine) as db:
        db.get(Bottle,old_id).zone='GOOD';db.commit()
    assert snapshot(client,a)['quantities']==dict(expected,GOOD=6,BAD=2)


def test_pre_anchor_void_and_coding_deletion_restore_deltas(setup):
    client,engine,_,actor=setup
    a,_,spec,_,_=masters(engine)
    with Session(engine) as db:
        incoming=inbound(db,actor,a,spec,20);in_id=incoming.id
        obj=bottle(db,actor,a,spec,'DELETE');obj_id=obj.id
        db.commit()
    assert configure(client,a,spec,{'PENDING':10,'GOOD':5}).status_code==200
    with Session(engine) as db:
        db.delete(db.get(Bottle,obj_id));db.commit()
    assert snapshot(client,a)['quantities']['PENDING']==11
    assert snapshot(client,a)['quantities']['GOOD']==4
    with Session(engine) as db:
        db.get(BottleInbound,in_id).status='VOID';db.commit()
    assert snapshot(client,a)['quantities']['PENDING']==-9
    assert client.get('/api/factory-twin').json()['anchor_active'] is True


def test_specs_reconcile_and_unknown_specs_are_not_lost(setup):
    client,engine,_,actor=setup
    a,b,first,second,blank=masters(engine)
    with Session(engine) as db:
        for index,(owner,spec,zone) in enumerate([(a,first,'GOOD'),(a,first,'BAD'),(a,second,'GOOD'),(a,blank,'SCRAP'),(b,first,'GOOD')]):
            inbound(db,actor,owner,spec,1,code=f'IN-{index}')
            bottle(db,actor,owner,spec,f'SPEC-{index}',zone)
        db.commit()
    result=client.get('/api/factory-twin').json()
    assert [row['spec_id'] for row in result['specs']]==[first,second,None]
    assert [row['total'] for row in result['specs']]==[3,1,1]
    assert result['specs'][-1]['spec_name']=='未填写规格'
    for owner in [dict(quantities=result['totals'],specs=result['specs']),*result['sources']]:
        for zone,quantity in owner['quantities'].items():
            assert sum(row['quantities'][zone] for row in owner['specs'])==quantity
        assert sum(row['total'] for row in owner['specs'])==sum(owner['quantities'].values())


def test_config_validation_concurrency_audit_and_permissions(setup):
    client,engine,_,actor=setup
    a,b,spec,_,_=masters(engine)
    assert configure(client,a,spec,{'PENDING':0}).status_code==200
    assert configure(client,a,spec,{'PENDING':9}).status_code==409
    assert configure(client,a,spec,{'PENDING':9},version=1).json()['version']==2
    assert configure(client,a,spec,{'PENDING':-1},version=2).status_code==422
    assert configure(client,a,spec,{'PENDING':1.5},version=2).status_code==422
    assert configure(client,a,spec,{'PENDING':1},version=2,day='2026-10-16').status_code==422
    assert configure(client,a,spec,{'PENDING':1},version=2,mapping={'huize':a,'tianshun':a}).status_code==422
    assert configure(client,999,spec,{'PENDING':1},version=2).status_code==422
    with Session(engine) as db:
        assert db.scalar(select(func.count()).select_from(FactoryTwinConfigurationLog))==2
        assert db.scalar(select(FactoryTwinConfigurationLog).order_by(FactoryTwinConfigurationLog.id.desc())).configuration['version']==2
        assert db.scalar(select(func.count()).select_from(Bottle))==0
        assert db.scalar(select(func.count()).select_from(BottleInbound))==0
    actor.is_superadmin=False;actor.permissions=['dashboard:view']
    assert client.get('/api/factory-twin').status_code==200
    assert configure(client,a,spec,{'PENDING':1},version=2).status_code==403
    actor.permissions=['factory_twin:configure']
    assert client.get('/api/factory-twin/settings').status_code==200
    assert client.get('/api/factory-twin').status_code==403
    actor.permissions=[]
    assert client.get('/api/factory-twin/settings').status_code==403


def test_shanghai_coding_date_and_anchor_boundary(setup):
    client,engine,_,actor=setup
    a,_,spec,_,_=masters(engine)
    with Session(engine) as db:
        inbound(db,actor,a,spec,10)
        bottle(db,actor,a,spec,'BOUNDARY',day=date(2026,10,10))
        db.add(Bottle(body_code='MIDNIGHT',source_id=a,spec_id=spec,coded_by=actor.id,
            zone='GOOD',coded_at=datetime(2026,10,10,16,1)))  # Shanghai 11th
        db.commit()
    assert configure(client,a,spec,{'PENDING':10,'GOOD':5}).status_code==200
    assert snapshot(client,a)['quantities']['PENDING']==10
    assert snapshot(client,a)['quantities']['GOOD']==5


def test_original_source_preserved_for_cross_customer_named_outbound(setup):
    client,engine,_,actor=setup
    a,b,spec,_,_=masters(engine)
    with Session(engine) as db:
        inbound(db,actor,a,spec,1)
        obj=bottle(db,actor,a,spec,'CROSS',coding_customer_id=b)
        outgoing=BottleOutbound(document_no='CROSS-OUT',business_date=date(2026,10,12),source_id=b,
            customer='惠泽',handler='测试',status='POSTED',created_by=actor.id)
        outgoing.lines=[BottleOutboundLine(spec_id=spec,quantity=1,good_quantity=1)]
        db.add(outgoing);db.flush()
        obj.outbound_id=outgoing.id;obj.outbound_origin_zone='GOOD';obj.zone='OUTBOUND';db.commit()
    assert snapshot(client,a)['quantities']==dict.fromkeys(twin.ZONES,0)
    assert snapshot(client,b)['quantities']==dict.fromkeys(twin.ZONES,0)


def test_historical_quantity_corrections_do_not_repeat_physical_movements(setup):
    client,engine,_,actor=setup
    a,_,spec,_,_=masters(engine)
    with Session(engine) as db:
        incoming=inbound(db,actor,a,spec,20,4,2);in_id=incoming.id
        db.commit()
    with Session(engine) as db:
        obj=db.get(BottleInbound,in_id)
        obj.lines.clear();db.flush()
        obj.lines.append(BottleInboundLine(spec_id=spec,pending_quantity=25,temporary_quantity=2,scrap_quantity=5))
        db.commit()
    assert configure(client,a,spec,dict(PENDING=10,TEMPORARY=5,SCRAP=3)).status_code==200
    assert snapshot(client,a)['quantities']==dict(PENDING=10,TEMPORARY=5,SCRAP=3,GOOD=0,BAD=0)
    # Replacing the date and baseline takes effect immediately.
    assert configure(client,a,spec,{'PENDING':100},version=1,day='2026-10-15').status_code==200
    assert snapshot(client,a)['quantities']['PENDING']==100


def test_pre_anchor_outbound_void_restores_stock_and_history_is_transactional(setup):
    client,engine,_,actor=setup
    a,_,spec,_,_=masters(engine)
    with Session(engine) as db:
        incoming=inbound(db,actor,a,spec,10)
        obj=bottle(db,actor,a,spec,'OLD-OUT',inbound_id=incoming.id)
        outgoing=BottleOutbound(document_no='OLD-OUT',business_date=date(2026,10,9),source_id=a,
            customer='测试',handler='测试',status='POSTED',created_by=actor.id)
        outgoing.lines=[BottleOutboundLine(spec_id=spec,quantity=2,good_quantity=2)]
        db.add(outgoing);db.flush();out_id=outgoing.id;obj_id=obj.id
        obj.outbound_id=out_id;obj.outbound_origin_zone='GOOD';obj.zone='OUTBOUND';db.commit()
    assert configure(client,a,spec,{'PENDING':20,'GOOD':5}).status_code==200
    with Session(engine) as db:
        db.get(BottleOutbound,out_id).status='VOID'
        obj=db.get(Bottle,obj_id);obj.zone='GOOD';obj.outbound_id=None;obj.outbound_origin_zone=None
        db.commit()
    assert snapshot(client,a)['quantities']['GOOD']==7
    with Session(engine) as db:
        db.get(Bottle,obj_id).zone='BAD';db.flush();db.rollback()
    assert snapshot(client,a)['quantities']['GOOD']==7
    assert snapshot(client,a)['quantities']['BAD']==0


def test_explicit_zero_anchor_omitted_regions_and_duplicate_validation(setup):
    client,engine,_,actor=setup
    a,_,spec,_,_=masters(engine)
    with Session(engine) as db:
        inbound(db,actor,a,spec,20,3,4)
        inbound(db,actor,a,spec,5,2,1,day=date(2026,10,11),code='AFTER')
        db.commit()
    assert configure(client,a,spec,{'PENDING':0}).status_code==200
    assert snapshot(client,a)['quantities']==dict(PENDING=0,TEMPORARY=5,SCRAP=5,GOOD=0,BAD=0)
    entry=dict(source_id=a,spec_id=spec,zone='PENDING',quantity=1)
    response=client.put('/api/factory-twin/settings',json=dict(anchor_date='2026-10-10',version=1,entries=[entry,entry]))
    assert response.status_code==422
    assert client.get('/api/factory-twin/settings').json()['version']==1


def assert_scrap_reconciles(result):
    for owner in [dict(quantities=result['totals'],scrap_quantities=result['scrap_quantities'],specs=result['specs']),*result['sources']]:
        assert sum(owner['scrap_quantities'].values())==owner['quantities']['SCRAP']
        for zone,value in owner['scrap_quantities'].items():
            assert sum(row['scrap_quantities'][zone] for row in owner['specs'])==value
        for row in owner['specs']:
            assert sum(row['scrap_quantities'].values())==row['quantities']['SCRAP']
        assert sum(row['total'] for row in owner['specs'])==sum(owner['quantities'].values())


def test_scrap_provenance_and_separate_anchor_outbounds_void_and_quality(setup):
    client,engine,_,actor=setup
    a,b,spec,_,_=masters(engine)
    with Session(engine) as db:
        inbound(db,actor,a,spec,10,scrap=5)
        obj=bottle(db,actor,a,spec,'TO-SCRAP',coding_customer_id=b);bid=obj.id
        db.commit()
    assert configure(client,a,spec,{'INBOUND_SCRAP':10,'INSPECTION_SCRAP':4}).status_code==200
    with Session(engine) as db:
        inbound(db,actor,a,spec,0,scrap=3,day=date(2026,10,11),code='DIRECT-SCRAP')
        obj=db.get(Bottle,bid);obj.zone='SCRAP';obj.inspected_at=datetime(2026,10,15)
        # Quality adjustments are a ledger mirror, not another physical bottle.
        from backend.app.models import BottleInventoryAdjustment
        db.add(BottleInventoryAdjustment(business_date=date(2026,10,15),source_id=b,spec_id=spec,
            zone='SCRAP',scrap_stock_kind='INSPECTED',quantity=1,note='质量转换日志',created_by=actor.id))
        outgoing=BottleOutbound(document_no='SCRAP-OUT',business_date=date(2026,10,15),source_id=a,
            customer='测试',handler='测试',status='POSTED',created_by=actor.id)
        outgoing.lines=[BottleOutboundLine(spec_id=spec,quantity=3,scrap_quantity=3)]
        db.add(outgoing);db.flush();oid=outgoing.id
        obj.zone='OUTBOUND';obj.outbound_id=oid;obj.outbound_origin_zone='SCRAP'
        db.commit()
    owner=snapshot(client,a)
    assert owner['scrap_quantities']==dict(INBOUND_SCRAP=11,INSPECTION_SCRAP=4)
    assert owner['quantities']['SCRAP']==15
    assert snapshot(client,b)['quantities']['SCRAP']==0
    assert_scrap_reconciles(client.get('/api/factory-twin').json())
    with Session(engine) as db:
        db.get(BottleOutbound,oid).status='VOID'
        obj=db.get(Bottle,bid);obj.zone='SCRAP';obj.outbound_id=None;obj.outbound_origin_zone=None
        db.commit()
    assert snapshot(client,a)['scrap_quantities']==dict(INBOUND_SCRAP=13,INSPECTION_SCRAP=5)
    with Session(engine) as db:
        db.get(Bottle,bid).zone='GOOD';db.commit()
    assert snapshot(client,a)['scrap_quantities']==dict(INBOUND_SCRAP=13,INSPECTION_SCRAP=4)
    assert_scrap_reconciles(client.get('/api/factory-twin').json())


def test_legacy_scrap_anchor_is_applied_without_double_counting(setup):
    client,engine,_,actor=setup
    a,_,spec,_,_=masters(engine)
    with Session(engine) as db:
        inbound(db,actor,a,spec,10,scrap=5)
        bottle(db,actor,a,spec,'SCRAP-1','SCRAP');bottle(db,actor,a,spec,'SCRAP-2','SCRAP')
        inbound(db,actor,a,spec,0,scrap=3,day=date(2026,10,11),code='AFTER-SCRAP')
        bottle(db,actor,a,spec,'SCRAP-3','SCRAP',day=date(2026,10,11))
        db.commit()
    assert configure(client,a,spec,{'SCRAP':20}).status_code==200
    owner=snapshot(client,a)
    assert owner['quantities']['SCRAP']==20
    assert owner['scrap_quantities']==dict(INBOUND_SCRAP=17,INSPECTION_SCRAP=3)
    assert client.get('/api/factory-twin').json()['anchor_active'] is True
    assert configure(client,a,spec,{'SCRAP':20,'INBOUND_SCRAP':7},version=1).status_code==422
    assert configure(client,a,spec,{'INBOUND_SCRAP':7,'INSPECTION_SCRAP':8},version=1).status_code==200
    assert snapshot(client,a)['scrap_quantities']==dict(INBOUND_SCRAP=7,INSPECTION_SCRAP=8)
    assert not any('旧报废合计基准' in item for item in client.get('/api/factory-twin').json()['warnings'])
    assert_scrap_reconciles(client.get('/api/factory-twin').json())


def test_scrap_negative_subzone_and_unknown_spec_do_not_disappear(setup):
    client,engine,_,actor=setup
    a,_,_,_,blank=masters(engine)
    with Session(engine) as db:
        inbound(db,actor,a,blank,10)
        for index in range(3):bottle(db,actor,a,blank,f'NO-SPEC-{index}','SCRAP')
        outgoing=BottleOutbound(document_no='UNNUMBERED-SCRAP-OUT',business_date=date(2026,10,12),source_id=a,
            customer='测试',handler='测试',status='POSTED',created_by=actor.id)
        outgoing.lines=[BottleOutboundLine(spec_id=blank,quantity=1,scrap_quantity=1)]
        db.add(outgoing);db.commit()
    owner=snapshot(client,a)
    assert owner['scrap_quantities']==dict(INBOUND_SCRAP=-1,INSPECTION_SCRAP=3)
    assert owner['quantities']['SCRAP']==2
    assert owner['specs'][0]['spec_name']=='未填写规格'
    assert any('入库报废数量为负' in item for item in client.get('/api/factory-twin').json()['warnings'])
    assert_scrap_reconciles(client.get('/api/factory-twin').json())


def test_report_line_scrap_is_inspection_scrap_without_counting_ledger_twice(setup,monkeypatch):
    from test_inspection_spec_quality import seed, generate, DAY
    client,engine,_,actor=setup
    monkeypatch.setattr(twin,'today',lambda:DAY)
    original,customer,spec,_,_=seed(engine,actor)
    with Session(engine) as db:
        inbound(db,actor,original,spec,3,scrap=7,day=DAY);db.commit()
    document=generate(client,customer,[spec]).json()[0]
    line=document['lines'][0]
    path=f"/api/inspection-documents/{document['id']}/lines/{line['id']}/quality"
    assert snapshot(client,original)['scrap_quantities']==dict(INBOUND_SCRAP=7,INSPECTION_SCRAP=0)
    for _ in range(2):
        changed=client.put(path,json={'zone':'SCRAP','expected_zone':'GOOD'})
        assert changed.status_code==200,changed.text
    assert snapshot(client,original)['scrap_quantities']==dict(INBOUND_SCRAP=7,INSPECTION_SCRAP=1)
    assert snapshot(client,customer)['quantities']['SCRAP']==0
    assert_scrap_reconciles(client.get('/api/factory-twin').json())


def test_split_quick_outbound_matches_factory_and_dashboard_scrap(setup):
    from backend.app.models import BottleInventoryAdjustment
    client, engine, _, actor = setup
    a, b, spec, _, _ = masters(engine)
    with Session(engine) as db:
        inbound(db, actor, a, spec, 1, scrap=5)
        obj = bottle(db, actor, a, spec, 'SCRAP-SELECTED', 'SCRAP', coding_customer_id=b)
        bid = obj.id
        for kind in ('INSPECTED', 'LEGACY'):
            db.add(BottleInventoryAdjustment(business_date=date(2026,10,11), source_id=a,
                spec_id=spec, zone='SCRAP', scrap_stock_kind=kind, quantity=99, created_by=actor.id))
        db.commit()
    # A calibrated anchor equal to the actual opening stock adds no artificial stock.
    assert configure(client, a, spec, dict(INBOUND_SCRAP=5, INSPECTION_SCRAP=1)).status_code == 200
    adjustment = client.post('/api/bottle-inventory-adjustments', json=dict(
        business_date='2026-10-11', source_id=a, spec_id=spec, zone='SCRAP', quantity=2))
    assert adjustment.status_code == 201, adjustment.text
    def verify(temporary, inspected):
        available = client.get('/api/quick-outbound/availability', params={'source_id': a}).json()[str(spec)]
        assert (available['temporary_scrap'], available['inspected_scrap']) == (temporary, inspected)
        assert snapshot(client, a)['scrap_quantities'] == dict(INBOUND_SCRAP=temporary, INSPECTION_SCRAP=inspected)
        zones = client.get('/api/dashboard').json()['zones']
        assert (zones['temporary_scrap'], zones['inspected_scrap']) == (temporary, inspected)
        assert zones['scrap'] == temporary + inspected
        per_spec = next(row for row in client.get('/api/bottle-zones').json()['stock_by_spec'] if row['spec_id'] == spec)
        assert (per_spec['temporary_scrap'], per_spec['inspected_scrap'], per_spec['scrap']) == (temporary, inspected, temporary + inspected)
        assert_scrap_reconciles(client.get('/api/factory-twin').json())
    verify(7, 1)
    outbound = client.post('/api/quick-outbound', json=dict(business_date='2026-10-15', source_id=a,
        handler='测试', lines=[dict(spec_id=spec, temporary_scrap_quantity=2,
            inspected_scrap_quantity=1, scrap_bottle_ids=[bid])]))
    assert outbound.status_code == 201, outbound.text
    verify(5, 0)
    assert client.post(f"/api/bottle-outbounds/{outbound.json()['id']}/void").status_code == 200
    verify(7, 1)
    assert client.delete(f"/api/bottle-inventory-adjustments/{adjustment.json()['id']}").status_code == 204
    verify(5, 1)


def test_date_boundaries_and_history_reconstruction(setup):
    client, engine, _, actor = setup
    a, _, spec, _, _ = masters(engine)
    with Session(engine) as db:
        inbound(db, actor, a, spec, 10)
        obj = bottle(db, actor, a, spec, 'HISTORY')
        db.commit()
        obj.zone = 'BAD'
        db.commit()
    for day in ('2025-12-31', '2026-10-16'):
        assert client.get('/api/factory-twin', params={'business_date': day}).status_code == 400
    assert client.get('/api/factory-twin', params={'business_date': '2026-01-01'}).json()['totals']['GOOD'] == 0
    past = client.get('/api/factory-twin', params={'business_date': '2026-10-14'}).json()
    assert past['business_date'] == '2026-10-14'
    assert past['totals']['GOOD'] == 1 and past['totals']['BAD'] == 0
    assert snapshot(client, a)['quantities']['BAD'] == 1


def test_save_time_baseline_does_not_backdate_current_counts(setup):
    client, engine, _, actor = setup
    a, _, spec, _, _ = masters(engine)
    with Session(engine) as db:
        inbound(db, actor, a, spec, 20)
        bottle(db, actor, a, spec, 'BASE-DAY', day=date(2026,10,10))
        bottle(db, actor, a, spec, 'NEXT-DAY', day=date(2026,10,11))
        db.commit()
    assert configure(client, a, spec, {'PENDING': 10, 'GOOD': 5}).status_code == 200
    for day, pending, good in [('2026-10-09',20,0), ('2026-10-10',19,1), ('2026-10-11',18,2)]:
        data = client.get('/api/factory-twin', params={'business_date':day}).json()
        quantities = next(row for row in data['sources'] if row['id']==a)['quantities']
        assert data['anchor_active'] is False
        assert quantities['PENDING']==pending and quantities['GOOD']==good
        assert any('早于配置生效日' in warning for warning in data['warnings'])
    data=client.get('/api/factory-twin').json()
    assert data['calculation_mode']=='SAVED_BALANCE_FLOW'
    assert snapshot(client,a)['quantities']['PENDING']==10
    assert snapshot(client,a)['quantities']['GOOD']==5


def test_source_correction_does_not_repeat_pre_baseline_coding(setup):
    client, engine, _, actor = setup
    a, b, spec, _, _ = masters(engine)
    with Session(engine) as db:
        inbound(db, actor, b, spec, 20)
        obj = bottle(db, actor, a, spec, 'CORRECTED-OWNER', coding_customer_id=b)
        outgoing = BottleOutbound(document_no='BEFORE-BASELINE', business_date=date(2026,10,9),
            source_id=b, customer='惠泽', handler='测试', status='POSTED', created_by=actor.id)
        outgoing.lines = [BottleOutboundLine(spec_id=spec, quantity=1, good_quantity=1)]
        db.add(outgoing); db.flush()
        obj.zone = 'OUTBOUND'; obj.outbound_id = outgoing.id; obj.outbound_origin_zone = 'GOOD'
        bid = obj.id
        db.commit()
    with Session(engine) as db:
        db.get(Bottle, bid).source_id = b
        db.commit()
    assert configure(client, b, spec, {'PENDING': 10, 'GOOD': 5}).status_code == 200
    assert snapshot(client, b)['quantities']['PENDING'] == 10
    assert snapshot(client, b)['quantities']['GOOD'] == 5
    with Session(engine) as db:
        bottle(db, actor, b, spec, 'REAL-NEXT-CODING', day=date(2026,10,11))
        db.commit()
    assert snapshot(client, b)['quantities']['PENDING'] == 9
    assert snapshot(client, b)['quantities']['GOOD'] == 6
    # A historical query must not see source corrections made in a later day.
    past = client.get('/api/factory-twin', params={'business_date': '2026-10-10'}).json()
    assert next(s for s in past['sources'] if s['id'] == b)['quantities']['PENDING'] == 20


def test_save_replaces_current_counts_then_tracks_reinbound_edit_and_void(setup):
    client, engine, _, actor = setup
    a, _, spec, _, _ = masters(engine)
    with Session(engine) as db:
        inbound(db, actor, a, spec, 600, temporary=180)
        db.commit()
    assert configure(client, a, spec, {'PENDING': 601, 'TEMPORARY': 180}, day='2026-10-15').status_code == 200
    with Session(engine) as db:
        incoming = inbound(db, actor, a, spec, 180, day=date(2026,10,15), code='TODAY-REINBOUND')
        incoming_id = incoming.id
        outgoing = BottleOutbound(document_no='TODAY-TEMP-OUT', business_date=date(2026,10,15),
            source_id=a, customer='天顺', handler='测试', status='POSTED', created_by=actor.id)
        outgoing.lines = [BottleOutboundLine(spec_id=spec, quantity=180, temporary_quantity=180)]
        db.add(outgoing); db.flush(); outgoing_id = outgoing.id
        db.commit()
    assert snapshot(client, a)['quantities']['PENDING'] == 781
    assert snapshot(client, a)['quantities']['TEMPORARY'] == 0
    # Saving explicitly confirms the newly entered counts, even within the same day.
    assert configure(client, a, spec, {'PENDING': 601, 'TEMPORARY': 180}, day='2026-10-15', version=1).status_code == 200
    assert snapshot(client, a)['quantities']['PENDING'] == 601
    assert snapshot(client, a)['quantities']['TEMPORARY'] == 180
    with Session(engine) as db:
        obj = db.get(BottleInbound, incoming_id)
        obj.lines[0].pending_quantity = 176
        obj.pending_quantity = 176
        db.commit()
    assert snapshot(client, a)['quantities']['PENDING'] == 597
    assert snapshot(client, a)['quantities']['PENDING'] == 597
    with Session(engine) as db:
        db.get(BottleInbound, incoming_id).status = 'VOID'
        db.get(BottleOutbound, outgoing_id).status = 'VOID'
        db.commit()
    assert snapshot(client, a)['quantities']['PENDING'] == 421
    assert snapshot(client, a)['quantities']['TEMPORARY'] == 360


def test_old_ledger_repairs_and_covered_supplements_do_not_duplicate_real_transfer(setup):
    from backend.app.models import BottleInventoryAdjustment
    client, engine, _, actor = setup
    a, b, spec, _, _ = masters(engine)
    with Session(engine) as db:
        old = inbound(db, actor, a, spec, 600, temporary=449)
        old_id = old.id
        supplement = BottleInventoryAdjustment(source_id=a, spec_id=spec, zone='GOOD',
            quantity=22068, business_date=date(2026,10,15), created_by=actor.id)
        db.add(supplement); db.commit(); aid = supplement.id
    assert configure(client, a, spec, {'PENDING':601,'TEMPORARY':180,'GOOD':778}, day='2026-10-15').status_code == 200
    with Session(engine) as db:
        old = db.get(BottleInbound, old_id)
        old.lines.clear(); db.flush()
        old.lines.append(BottleInboundLine(spec_id=spec, pending_quantity=869, temporary_quantity=180, scrap_quantity=0))
        old.pending_quantity = 869; old.temporary_quantity = 180
        inbound(db, actor, a, spec, 180, day=date(2026,10,15), code='REAL-TRANSFER-IN')
        outgoing = BottleOutbound(document_no='REAL-TRANSFER-OUT', business_date=date(2026,10,15),
            source_id=a, customer='天顺', handler='测试', status='POSTED', created_by=actor.id)
        outgoing.lines = [BottleOutboundLine(spec_id=spec, quantity=180, temporary_quantity=180)]
        db.add(outgoing); db.commit()
    payload = client.get('/api/factory-twin/settings').json()
    assert any(row['id'] == aid for row in payload['adjustments'])
    payload = {key:payload[key] for key in ['anchor_date','version','entries','mapping']}
    good = next(row for row in payload['entries'] if row['zone']=='GOOD')
    good['included_adjustment_ids'] = [aid]
    response = client.put('/api/factory-twin/settings',json=payload)
    assert response.status_code == 200, response.text
    assert next(row for row in response.json()['entries'] if row['zone']=='GOOD')['included_adjustment_ids']==[aid]
    assert snapshot(client,a)['quantities']==dict(PENDING=601,GOOD=778,BAD=0,SCRAP=0,TEMPORARY=180)
    with Session(engine) as db:
        # Accounting corrections and dispatchable stock still retain the supplement.
        assert twin.stock_at(db,date(2026,10,15))[a,spec,'GOOD']==22068
        assert db.get(BottleInventoryAdjustment,aid).quantity==22068
        assert db.get(BottleInbound,old_id).lines[0].temporary_quantity==180
    added = client.post('/api/bottle-inventory-adjustments',json=dict(source_id=a,spec_id=spec,
        zone='GOOD',quantity=2,business_date='2026-10-15'))
    assert added.status_code == 201, added.text
    assert snapshot(client,a)['quantities']['GOOD']==780
    payload['version'] = response.json()['version']
    assert client.put('/api/factory-twin/settings',json=payload).status_code==200
    assert snapshot(client,a)['quantities']['GOOD']==778
    # Deleting a covered bookkeeping-only entry must not subtract physical stock.
    assert client.delete(f'/api/bottle-inventory-adjustments/{aid}').status_code==204
    assert snapshot(client,a)['quantities']['GOOD']==778


def test_baseline_supplement_classification_cannot_cross_owner_spec_or_zone(setup):
    from backend.app.models import BottleInventoryAdjustment
    client, engine, _, actor = setup
    a, b, spec, other_spec, _ = masters(engine)
    with Session(engine) as db:
        adjustment = BottleInventoryAdjustment(source_id=b,spec_id=spec,zone='GOOD',quantity=5,
            business_date=date(2026,10,15),created_by=actor.id)
        db.add(adjustment);db.commit();aid=adjustment.id
    def save(owner, key_spec, zone, ids):
        return client.put('/api/factory-twin/settings',json=dict(anchor_date='2026-10-15',version=0,
            mapping={},entries=[dict(source_id=owner,spec_id=key_spec,zone=zone,quantity=5,included_adjustment_ids=ids)]))
    for owner,key_spec,zone,ids in [(a,spec,'GOOD',[aid]),(b,other_spec,'GOOD',[aid]),
                                   (b,spec,'BAD',[aid]),(b,spec,'GOOD',[99999]),
                                   (b,spec,'GOOD',[aid,aid]),(b,spec,'GOOD',[-1])]:
        assert save(owner,key_spec,zone,ids).status_code==422
    assert client.get('/api/factory-twin/settings').json()['version']==0
    assert save(b,spec,'GOOD',[aid]).status_code==200
    assert snapshot(client,b)['quantities']['GOOD']==5


def test_supplements_owner_date_and_no_quality_mirror_double_count(setup):
    from backend.app.models import BottleInventoryAdjustment
    client, engine, _, actor = setup
    a, b, spec, _, _ = masters(engine)
    with Session(engine) as db:
        for owner, zone, qty, kind, day in [
            (a, 'GOOD', 7, None, date(2026,10,9)),
            (b, 'GOOD', 3, None, date(2026,10,9)),
            (None, 'GOOD', 999, None, date(2026,10,9)),
            (a, 'BAD', 2, None, date(2026,10,9)),
            (a, 'TEMPORARY', 4, None, date(2026,10,9)),
            (a, 'SCRAP', 5, 'TEMPORARY', date(2026,10,9)),
            (a, 'SCRAP', 10, 'INSPECTED', date(2026,10,9)),
            (a, 'GOOD', 100, None, date(2026,10,16)),
        ]:
            db.add(BottleInventoryAdjustment(source_id=owner, spec_id=spec, zone=zone,
                quantity=qty, scrap_stock_kind=kind, business_date=day, created_by=actor.id))
        db.commit()
    assert snapshot(client,a)['quantities'] == dict(PENDING=0, GOOD=7, BAD=2, TEMPORARY=4, SCRAP=5)
    assert snapshot(client,b)['quantities']['GOOD'] == 3
    assert client.get('/api/factory-twin').json()['unassigned_adjustment_count'] == 1
    payload = dict(business_date='2026-10-15', spec_id=spec, zone='GOOD', quantity=2)
    assert client.post('/api/bottle-inventory-adjustments', json=payload).status_code == 400
    assert client.post('/api/bottle-inventory-adjustments', json=dict(payload,source_id=a)).status_code == 201
    assert snapshot(client,a)['quantities']['GOOD'] == 9


def test_outbound_uses_original_owner_and_rejects_shared_supplements(setup):
    from backend.app.models import BottleInventoryAdjustment
    client, engine, _, actor = setup
    a, b, spec, _, _ = masters(engine)
    with Session(engine) as db:
        bottle(db, actor, a, spec, 'OWNER-A', coding_customer_id=b)
        db.add(BottleInventoryAdjustment(source_id=None, spec_id=spec, zone='GOOD', quantity=100,
            business_date=date(2026,10,9), created_by=actor.id))
        db.commit()
    def draft(owner):
        return client.post('/api/bottle-outbounds', json=dict(business_date='2026-10-15', source_id=owner,
            handler='测试', lines=[dict(spec_id=spec, good_quantity=1)])).json()
    rejected = draft(b)
    assert client.post(f"/api/bottle-outbounds/{rejected['id']}/post").status_code == 400
    accepted = draft(a)
    assert client.post(f"/api/bottle-outbounds/{accepted['id']}/post").status_code == 200
    assert snapshot(client,a)['quantities']['GOOD'] == 0
    assert client.put(f"/api/bottle-outbounds/{accepted['id']}", json=dict(business_date='2026-10-15',
        source_id=b, handler='测试', lines=[dict(spec_id=spec, good_quantity=1)])).status_code == 400
    assert client.post(f"/api/bottle-outbounds/{accepted['id']}/void").status_code == 200
    assert snapshot(client,a)['quantities']['GOOD'] == 1


def test_owned_manual_good_is_consumed_only_by_owner_and_void_restores(setup):
    client, engine, _, actor = setup
    a, b, spec, _, _ = masters(engine)
    assert client.post('/api/bottle-inventory-adjustments', json=dict(business_date='2026-10-15',
        source_id=a, spec_id=spec, zone='GOOD', quantity=3)).status_code == 201
    def post(owner):
        return client.post('/api/quick-outbound', json=dict(business_date='2026-10-15', source_id=owner,
            handler='测试', lines=[dict(spec_id=spec,good_quantity=2)]))
    assert post(b).status_code == 400
    outgoing = post(a)
    assert outgoing.status_code == 201, outgoing.text
    assert outgoing.json()['lines'][0]['good_adjustment_quantity'] == 2
    assert snapshot(client,a)['quantities']['GOOD'] == 1
    assert post(a).status_code == 400
    assert client.post(f"/api/bottle-outbounds/{outgoing.json()['id']}/void").status_code == 200
    assert snapshot(client,a)['quantities']['GOOD'] == 3


def test_negative_good_adjustment_cannot_consume_numbered_or_other_owner_stock(setup):
    client, engine, _, actor = setup
    a, b, spec, _, _ = masters(engine)
    with Session(engine) as db:
        bottle(db, actor, a, spec, 'NUMBERED-GOOD')
        db.commit()
    payload = dict(business_date='2026-10-15', source_id=b, spec_id=spec, zone='GOOD', quantity=5)
    assert client.post('/api/bottle-inventory-adjustments', json=payload).status_code == 201
    assert client.post('/api/bottle-inventory-adjustments', json=dict(payload, source_id=a, quantity=-1)).status_code == 400
    assert snapshot(client,a)['quantities']['GOOD'] == 1
    assert snapshot(client,b)['quantities']['GOOD'] == 5


def test_bound_coding_checks_inbound_owner(setup):
    client, engine, _, actor = setup
    a, b, spec, _, _ = masters(engine)
    with Session(engine) as db:
        obj=inbound(db,actor,a,spec,2); identity=obj.id
        db.commit()
    payload=dict(inbound_id=identity, source_id=b, spec_id=spec, body_code='OWNER-CHECK', manufacture_date='2020-01-01')
    assert client.post('/api/bottles/coding',json=payload).status_code == 400
    response=client.post('/api/bottles/coding',json=dict(payload,source_id=a))
    assert response.status_code == 201, response.text


def test_same_day_existing_flows_save_snapshot_and_next_day_delta(setup, monkeypatch):
    from backend.app.models import BottleInventoryAdjustment, FactoryTwinConfiguration
    client, engine, _, actor = setup
    a, _, spec, _, _ = masters(engine)
    with Session(engine) as db:
        inbound(db,actor,a,spec,800,temporary=3,day=date(2026,10,15))
        db.add(BottleInventoryAdjustment(source_id=a,spec_id=spec,zone='GOOD',quantity=23700,
            business_date=date(2026,10,15),created_by=actor.id))
        db.commit()
    payload=dict(anchor_date='2026-10-10',version=0,mapping={'tianshun':a},entries=[
        dict(source_id=a,spec_id=spec,zone=z,quantity=q,business_quantity=-999999,
             saved_at='2000-01-01',snapshot_date='2000-01-01')
        for z,q in [('PENDING',601),('GOOD',845),('TEMPORARY',3)]])
    saved=client.put('/api/factory-twin/settings',json=payload)
    assert saved.status_code==200,saved.text
    assert snapshot(client,a)['quantities']==dict(PENDING=601,GOOD=845,TEMPORARY=3,BAD=0,SCRAP=0)
    assert snapshot(client,a)['quantities']==snapshot(client,a)['quantities']
    good=next(e for e in saved.json()['entries'] if e['zone']=='GOOD')
    assert good['business_quantity']==23700 and good['snapshot_date']=='2026-10-15'
    monkeypatch.setattr(twin,'today',lambda:date(2026,10,16))
    assert snapshot(client,a)['quantities']['GOOD']==845
    with Session(engine) as db:
        inbound(db,actor,a,spec,7,day=date(2026,10,16),code='NEXT-DAY')
        db.commit()
        assert db.scalar(select(func.count()).select_from(BottleInventoryAdjustment))==1
        assert db.get(FactoryTwinConfiguration,1).entries==saved.json()['entries']
    assert snapshot(client,a)['quantities']['PENDING']==608
    assert snapshot(client,a)['quantities']['GOOD']==845
