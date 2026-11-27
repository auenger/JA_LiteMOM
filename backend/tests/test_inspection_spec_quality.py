from datetime import date, datetime
from decimal import Decimal
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from test_material_daily import setup

DAY = date(2058, 1, 2)


def seed(engine, actor):
    from backend.app.models import Bottle, BottleSource, BottleSpec
    with Session(engine) as db:
        original = BottleSource(name='原供瓶单位'); customer = BottleSource(name='抄码客户')
        first = BottleSpec(name='15kg', volume=35); second = BottleSpec(name='5kg', volume=12)
        db.add_all([original, customer, first, second]); db.flush()
        bottles = []
        for i, spec in enumerate([first, first, second]):
            bottle = Bottle(body_code=f'ABC25{i:07d}', source_id=original.id, coding_customer_id=customer.id,
                spec_id=spec.id, zone='GOOD', process_status='INSPECTED', inspection_result='GOOD',
                manufacture_date=date(2025,1,1), manufacturer=None if i == 1 else '测试厂家',
                coding_date=DAY, good_entry_date=DAY, coding_sequence=i+1, inspection_price=Decimal('9.50'),
                coded_by=actor.id, inspected_by=actor.id, inspected_at=datetime(2058,1,2))
            db.add(bottle); db.flush(); bottles.append(bottle.id)
        db.commit()
        return original.id, customer.id, first.id, second.id, bottles


def generate(client, customer, specs=None):
    return client.post('/api/inspection-documents/generate', json={
        'inspection_dates':[str(DAY)],'document_date':str(DAY),'customer_id':customer,'spec_ids':specs})


def test_coding_spec_filter_applies_to_full_counts_and_summary(setup):
    client, engine, _, actor = setup
    _, customer, first, second, _ = seed(engine, actor)
    params = {'date_from':str(DAY),'date_to':str(DAY),'coding_customer_id':customer,'spec_ids':[first]}
    review = client.get('/api/coding/review-bottles',params={**params,'page_size':1}).json()
    summary = client.get('/api/coding/summary',params=params).json()
    assert review['total'] == summary['total'] == 2
    assert len(review['items']) == 1 and review['suspect_count'] == 1
    assert all(row['spec_id'] == first for row in summary['items'])
    assert client.get('/api/coding/summary',params={**params,'spec_ids':[first,second]}).json()['total'] == 3
    assert client.get('/api/coding/review-bottles',params={**params,'spec_ids':[second]}).json()['suspect_count'] == 0


def test_generation_spec_selection_calendar_sync_and_unselected_stock(setup):
    from backend.app.models import Bottle, InspectionDocument
    client, engine, _, actor = setup
    original, customer, first, second, ids = seed(engine, actor)
    def day(spec):
        result=client.get('/api/inspection-documents/generation-dates',params={'month':'2058-01','customer_id':customer,'spec_ids':spec})
        assert result.status_code == 200, result.text
        return next(row for row in result.json() if row['date'] == str(DAY))
    assert day([first])['quantity'] == 2
    response=generate(client,customer,[first]);assert response.status_code == 201,response.text
    doc=response.json()[0]
    assert doc['generation_spec_ids'] == [first] and doc['total_quantity'] == 2
    assert {line['bottle_id'] for line in doc['lines']} == set(ids[:2])
    assert not day([first])['selectable'] and day([second])['quantity'] == 1
    assert generate(client,customer,[first]).status_code == 400
    assert generate(client,customer,[]).status_code == 422
    assert generate(client,customer,[999999]).status_code == 400
    with Session(engine) as db:
        db.add(Bottle(body_code='NEW-SPEC-2',source_id=original,coding_customer_id=customer,spec_id=second,
            zone='GOOD',good_entry_date=DAY,coding_date=DAY,coded_by=actor.id))
        db.commit()
    assert client.post(f"/api/inspection-documents/{doc['id']}/sync").json()['total_quantity'] == 2
    remaining=generate(client,customer).json()[0]
    assert remaining['total_quantity'] == 2 and remaining['generation_spec_ids'] is None
    with Session(engine) as db:
        assert db.scalar(select(func.count()).select_from(InspectionDocument)) == 2
        assert db.get(Bottle,ids[0]).source_id == original
        assert db.get(Bottle,ids[2]).zone == 'GOOD'


def test_document_quality_updates_stock_and_active_snapshots_once(setup):
    from backend.app.models import Bottle, BottleInventoryAdjustment, InspectionDocument, InspectionDocumentLine
    from backend.app.inspection_xls import split_inspection_lines_by_age
    client, engine, _, actor = setup
    original, customer, first, _, ids = seed(engine, actor)
    doc=generate(client,customer,[first]).json()[0]; line=doc['lines'][0]
    with Session(engine) as db:
        retry=InspectionDocument(document_no='RETRY',inspection_date=DAY,customer_name='抄码客户',
            is_archived=True,is_retry=True,status='ACTIVE',created_by=actor.id)
        retry.lines=[InspectionDocumentLine(source_line_id=line['id'],spec_id=first,sequence=1,body_code=line['body_code'],inspection_result='GOOD')]
        void=InspectionDocument(document_no='OLD-VOID',inspection_date=DAY,status='VOID',created_by=actor.id)
        void.lines=[InspectionDocumentLine(bottle_id=line['bottle_id'],spec_id=first,sequence=1,body_code=line['body_code'],inspection_result='GOOD')]
        db.add_all([retry,void]);db.commit();retry_id,void_id=retry.id,void.id
    path=f"/api/inspection-documents/{doc['id']}/lines/{line['id']}/quality"
    assert client.put(path,json={'zone':'BAD','expected_zone':'BAD'}).status_code == 409
    changed=client.put(path,json={'zone':'BAD','expected_zone':'GOOD'})
    assert changed.status_code == 200,changed.text
    assert changed.json()['total_quantity'] == doc['total_quantity']
    current=next(row for row in changed.json()['lines'] if row['id']==line['id'])
    assert current['stock_zone']=='BAD' and current['sequence']==line['sequence']
    assert current['inspection_result']=='BAD'
    assert client.post(f"/api/inspection-documents/{doc['id']}/lines/{line['id']}/export-bottle-report").status_code == 400
    retry_doc=client.get(f'/api/inspection-documents/{retry_id}').json()
    assert retry_doc['lines'][0]['stock_zone']=='BAD' and retry_doc['lines'][0]['inspection_result']=='BAD'
    assert client.put(path,json={'zone':'SCRAP','expected_zone':'BAD'}).status_code == 200
    assert client.put(path,json={'zone':'SCRAP','expected_zone':'BAD'}).status_code == 200
    assert client.put(path,json={'zone':'BAD','expected_zone':'SCRAP'}).status_code == 400
    with Session(engine) as db:
        bottle=db.get(Bottle,line['bottle_id'])
        assert bottle.source_id==original and bottle.coding_customer_id==customer
        assert bottle.zone=='SCRAP' and bottle.inspection_price==Decimal('9.50')
        assert bottle.returned_to_customer is False
        logs=db.scalars(select(BottleInventoryAdjustment)).all()
        assert len(logs)==1 and logs[0].quantity==1 and logs[0].source_id==original
        assert db.get(InspectionDocument,void_id).lines[0].inspection_result=='GOOD'
        assert len(db.scalars(select(Bottle)).all())==3
        older,within=split_inspection_lines_by_age(db.get(InspectionDocument,doc['id']),DAY)
        assert line['id'] not in {item.id for item in older+within}


def test_quality_permissions_outbound_archived_and_cross_document_guards(setup):
    from backend.app.models import Bottle, BottleOutbound, InspectionDocument, InspectionDocumentLine
    client,engine,_,actor=setup
    _,customer,first,_,_=seed(engine,actor)
    doc=generate(client,customer,[first]).json()[0];line=doc['lines'][0]
    path=f"/api/inspection-documents/{doc['id']}/lines/{line['id']}/quality"
    actor.is_superadmin=False;actor.permissions=['inspection_documents:view','inspection_documents:update']
    assert client.put(path,json={'zone':'BAD','expected_zone':'GOOD'}).status_code==403
    actor.is_superadmin=True
    with Session(engine) as db:
        outbound=BottleOutbound(document_no='OUT',business_date=DAY,customer='测试',handler='测试',status='POSTED',created_by=actor.id)
        db.add(outbound);db.flush();bottle=db.get(Bottle,line['bottle_id']);bottle.outbound_id=outbound.id;bottle.zone='OUTBOUND'
        archive=InspectionDocument(document_no='ARCHIVE',inspection_date=DAY,is_archived=True,status='ACTIVE',created_by=actor.id)
        archive.lines=[InspectionDocumentLine(sequence=1,body_code='HISTORY')]
        db.add(archive);db.commit();archive_id,archive_line=archive.id,archive.lines[0].id
    assert client.put(path,json={'zone':'BAD','expected_zone':'GOOD'}).status_code==400
    assert client.put(f'/api/inspection-documents/{archive_id}/lines/{archive_line}/quality',json={'zone':'BAD','expected_zone':'GOOD'}).status_code==400
    assert client.put(f'/api/inspection-documents/{archive_id}/lines/{line["id"]}/quality',json={'zone':'BAD','expected_zone':'GOOD'}).status_code==404


def test_existing_database_upgrade_adds_nullable_spec_filter_without_changing_documents(setup, monkeypatch):
    from backend.app import main
    from backend.app.database import Base
    from sqlalchemy import create_engine, inspect, text
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool
    engine=create_engine('sqlite://',connect_args={'check_same_thread':False},poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with engine.begin() as connection:
        connection.execute(text("INSERT INTO inspection_documents (document_no,inspection_date,generation_dates,customer_name,inspector_name,is_archived,is_retry,status,created_by,created_at,updated_at) VALUES ('LEGACY','2058-01-02','[]','原客户','原人员',0,0,'ACTIVE',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"))
        connection.execute(text('ALTER TABLE inspection_documents DROP COLUMN generation_spec_ids'))
        before=connection.execute(text('SELECT document_no,inspection_date,generation_dates,customer_name,inspector_name,status FROM inspection_documents')).all()
    monkeypatch.setattr(main,'engine',engine)
    monkeypatch.setattr(main,'SessionLocal',sessionmaker(bind=engine))
    main.initialize_database();main.initialize_database()
    assert any(column['name']=='generation_spec_ids' and column['nullable'] for column in inspect(engine).get_columns('inspection_documents'))
    with engine.connect() as connection:
        assert connection.execute(text('SELECT document_no,inspection_date,generation_dates,customer_name,inspector_name,status FROM inspection_documents')).all()==before
        assert connection.scalar(text('SELECT generation_spec_ids FROM inspection_documents')) is None
    engine.dispose()
