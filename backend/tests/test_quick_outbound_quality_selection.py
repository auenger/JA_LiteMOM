from datetime import date

from sqlalchemy.orm import Session

from test_material_daily import setup


def test_customer_quality_stock_selection_binding_and_void(setup):
    from backend.app.models import Bottle, BottleSource, BottleSpec

    client, engine, _, actor = setup
    with Session(engine, expire_on_commit=False) as db:
        source_a = BottleSource(name="瓶号选择客户A", is_default=True)
        source_b = BottleSource(name="瓶号选择客户B")
        spec = BottleSpec(name="瓶号选择规格")
        db.add_all([source_a, source_b, spec])
        db.flush()
        good_bad = Bottle(
            body_code="SELECT-A-GOOD-BAD", source_id=source_a.id, spec_id=spec.id,
            zone="GOOD", process_status="INSPECTED", coding_date=date(2026, 10, 1), coded_by=actor.id,
        )
        good_scrap = Bottle(
            body_code="SELECT-A-GOOD-SCRAP", source_id=source_a.id, spec_id=spec.id,
            zone="GOOD", process_status="INSPECTED", coding_date=date(2026, 10, 2), coded_by=actor.id,
        )
        other_bad = Bottle(
            body_code="SELECT-B-BAD", source_id=source_b.id, spec_id=spec.id,
            zone="BAD", process_status="INSPECTED", coding_date=date(2026, 10, 1), coded_by=actor.id,
        )
        db.add_all([good_bad, good_scrap, other_bad])
        db.commit()
        source_a_id, source_b_id, spec_id = source_a.id, source_b.id, spec.id
        bad_id, scrap_id = good_bad.id, good_scrap.id

    marked_bad = client.put(f"/api/bottles/{bad_id}/status", json={"zone": "BAD", "note": "阀座损伤"})
    assert marked_bad.status_code == 200, marked_bad.text
    assert marked_bad.json()["returned_to_customer"] is True
    marked_scrap = client.put(f"/api/bottles/{scrap_id}/status", json={"zone": "SCRAP", "note": "瓶体报废"})
    assert marked_scrap.status_code == 200, marked_scrap.text

    stock_a = client.get("/api/quick-outbound/availability", params={"source_id": source_a_id}).json()[str(spec_id)]
    stock_b = client.get("/api/quick-outbound/availability", params={"source_id": source_b_id}).json()[str(spec_id)]
    assert (stock_a["bad"], stock_a["temporary_scrap"], stock_a["inspected_scrap"]) == (1, 0, 1)
    assert (stock_a["selectable_bad"], stock_a["selectable_scrap"]) == (1, 1)
    assert (stock_b["bad"], stock_b["scrap"]) == (1, 0)

    candidates = client.get("/api/quick-outbound/bottle-candidates", params={
        "source_id": source_a_id, "spec_id": spec_id, "zone": "BAD",
        "date_from": "2026-10-01", "date_to": "2026-10-01", "body_code": "GOOD-BAD",
    })
    assert candidates.status_code == 200, candidates.text
    assert [item["id"] for item in candidates.json()["items"]] == [bad_id]

    outbound = client.post("/api/quick-outbound", json={
        "business_date": "2026-10-07", "source_id": source_a_id, "handler": "测试出库",
        "lines": [{
            "spec_id": spec_id, "bad_quantity": 1, "scrap_quantity": 1,
            "bad_bottle_ids": [bad_id], "scrap_bottle_ids": [scrap_id],
        }],
    })
    assert outbound.status_code == 201, outbound.text
    allocations = outbound.json()["lines"][0]["selected_bottles"]
    assert {(item["origin_zone"], item["body_code"]) for item in allocations} == {
        ("BAD", "SELECT-A-GOOD-BAD"), ("SCRAP", "SELECT-A-GOOD-SCRAP"),
    }
    assert {item["inspection_note"] for item in allocations} == {"阀座损伤", "瓶体报废"}
    receipt = client.post("/api/bottle-receipt/preview", json={"outbound_ids": [outbound.json()["id"]]})
    assert receipt.status_code == 200, receipt.text
    quality = receipt.json()["documents"][0]["quality_bottles"]
    assert {(item["zone"], item["body_code"], item["note"]) for item in quality} == {
        ("BAD", "SELECT-A-GOOD-BAD", "阀座损伤"),
        ("SCRAP", "SELECT-A-GOOD-SCRAP", "瓶体报废"),
    }
    assert client.get("/api/bottles", params={"body_code": "SELECT-B-BAD"}).json()["items"][0]["zone"] == "BAD"

    voided = client.post(f"/api/bottle-outbounds/{outbound.json()['id']}/void")
    assert voided.status_code == 200, voided.text
    assert all(not item["is_active"] for item in voided.json()["lines"][0]["selected_bottles"])
    assert client.get("/api/bottles", params={"body_code": "SELECT-A-GOOD-BAD"}).json()["items"][0]["zone"] == "BAD"
    assert client.get("/api/bottles", params={"body_code": "SELECT-A-GOOD-SCRAP"}).json()["items"][0]["zone"] == "SCRAP"

    quantity_only = client.post("/api/quick-outbound", json={
        "business_date": "2026-10-07", "source_id": source_a_id, "handler": "仅扣数量",
        "lines": [{"spec_id": spec_id, "bad_quantity": 1}],
    })
    assert quantity_only.status_code == 201, quantity_only.text
    assert quantity_only.json()["lines"][0]["selected_bottles"][0]["allocation_method"] == "AUTO"
    assert client.get("/api/bottles", params={"body_code": "SELECT-A-GOOD-BAD"}).json()["items"][0]["zone"] == "OUTBOUND"
    remaining = client.get("/api/quick-outbound/availability", params={"source_id": source_a_id}).json()[str(spec_id)]
    assert remaining["bad"] == 0
    assert remaining["selectable_bad"] == 0
    stale_candidate = client.get("/api/quick-outbound/bottle-candidates", params={
        "source_id": source_a_id, "spec_id": spec_id, "zone": "BAD",
    })
    assert stale_candidate.status_code == 200, stale_candidate.text
    assert stale_candidate.json()["total"] == 0
    assert stale_candidate.json()["items"] == []


def test_scrap_pools_are_independent_and_inspected_requires_exact_bottles(setup):
    from backend.app.models import Bottle, BottleSource, BottleSpec, BottleInbound, BottleInboundLine, BottleInventoryAdjustment
    client, engine, _, actor = setup
    with Session(engine, expire_on_commit=False) as db:
        owner, customer = BottleSource(name="原供瓶单位"), BottleSource(name="抄码客户")
        spec, other_spec = BottleSpec(name="15kg"), BottleSpec(name="50kg")
        db.add_all([owner, customer, spec, other_spec]); db.flush()
        inbound = BottleInbound(document_no="SPLIT-SCRAP-IN", business_date=date(2026, 10, 16),
            source_id=owner.id, handler="入库", status="POSTED", created_by=actor.id,
            pending_quantity=0, temporary_quantity=0, scrap_quantity=4)
        inbound.lines = [BottleInboundLine(spec_id=spec.id, pending_quantity=0, temporary_quantity=0, scrap_quantity=4)]
        db.add(inbound)
        bottles = [Bottle(body_code=f"SPLIT-{i}", source_id=owner.id, coding_customer_id=customer.id,
            spec_id=spec.id, zone="SCRAP", process_status="INSPECTED", coded_by=actor.id,
            coding_date=date(2026, 10, 16)) for i in range(2)]
        wrong_owner = Bottle(body_code="WRONG-OWNER", source_id=customer.id, spec_id=spec.id,
            zone="SCRAP", coded_by=actor.id)
        wrong_spec = Bottle(body_code="WRONG-SPEC", source_id=owner.id, spec_id=other_spec.id,
            zone="SCRAP", coded_by=actor.id)
        good = Bottle(body_code="GOOD-IS-NOT-SCRAP", source_id=owner.id, spec_id=spec.id,
            zone="GOOD", coded_by=actor.id)
        db.add_all([*bottles, wrong_owner, wrong_spec, good])
        # Quality transfer logs and unclassified legacy adjustments must never
        # become temporary scrap, even if their owner differs from coding customer.
        for kind, quantity in [("INSPECTED", 2), ("LEGACY", 7), ("TEMPORARY", 1)]:
            db.add(BottleInventoryAdjustment(business_date=date(2026,10,16), source_id=owner.id,
                spec_id=spec.id, zone="SCRAP", scrap_stock_kind=kind, quantity=quantity, created_by=actor.id))
        db.commit()
        owner_id, customer_id, sid = owner.id, customer.id, spec.id
        ids = [b.id for b in bottles]
        invalid_ids = [wrong_owner.id, wrong_spec.id, good.id]

    def stock():
        return client.get("/api/quick-outbound/availability", params={"source_id": owner_id}).json()[str(sid)]
    def outbound(line):
        return client.post("/api/quick-outbound", json={"source_id": owner_id,
            "business_date": "2026-10-16", "handler": "出库", "lines": [{"spec_id": sid, **line}]})

    assert (stock()["temporary_scrap"], stock()["inspected_scrap"]) == (5, 2)
    assert stock()["legacy_scrap_adjustment"] == 7
    candidates = client.get("/api/quick-outbound/bottle-candidates", params={"source_id": owner_id, "spec_id": sid, "zone": "SCRAP"}).json()
    assert {b["id"] for b in candidates["items"]} == set(ids)
    # Enforce IDs in the API too; no manual quantity fallback or cross-pool borrowing.
    assert outbound({"temporary_scrap_quantity": 6}).status_code == 400
    assert outbound({"inspected_scrap_quantity": 1, "temporary_scrap_quantity": 0}).status_code == 422
    assert outbound({"inspected_scrap_quantity": 2, "temporary_scrap_quantity": 0, "scrap_bottle_ids": [ids[0]]}).status_code == 422
    assert outbound({"inspected_scrap_quantity": 2, "temporary_scrap_quantity": 0, "scrap_bottle_ids": [ids[0], ids[0]]}).status_code == 422
    for invalid_id in invalid_ids:
        assert outbound({"temporary_scrap_quantity": 0, "inspected_scrap_quantity": 1, "scrap_bottle_ids": [invalid_id]}).status_code == 409
    assert (stock()["temporary_scrap"], stock()["inspected_scrap"]) == (5, 2)
    # Exhausting quantity stock must not hide numbered scrap candidates.
    temporary = outbound({"temporary_scrap_quantity": 5})
    assert temporary.status_code == 201, temporary.text
    assert temporary.json()["lines"][0]["selected_bottles"] == []
    assert (stock()["temporary_scrap"], stock()["inspected_scrap"]) == (0, 2)
    assert client.get("/api/quick-outbound/bottle-candidates", params={"source_id": owner_id, "spec_id": sid, "zone": "SCRAP"}).json()["total"] == 2
    inspected = outbound({"temporary_scrap_quantity": 0, "inspected_scrap_quantity": 1, "scrap_bottle_ids": [ids[0]]})
    assert inspected.status_code == 201, inspected.text
    line = inspected.json()["lines"][0]
    assert (line["quantity"], line["scrap_quantity"], line["temporary_scrap_quantity"], line["inspected_scrap_quantity"]) == (1, 1, 0, 1)
    assert (stock()["temporary_scrap"], stock()["inspected_scrap"]) == (0, 1)
    assert outbound({"temporary_scrap_quantity": 0, "inspected_scrap_quantity": 1, "scrap_bottle_ids": [ids[0]]}).status_code == 409
    with Session(engine) as db:
        bottle = db.get(Bottle, ids[0])
        assert (bottle.zone, bottle.outbound_origin_zone, bottle.source_id, bottle.coding_customer_id) == ("OUTBOUND", "SCRAP", owner_id, customer_id)
        assert db.get(Bottle, ids[1]).zone == "SCRAP"
    assert client.post(f"/api/bottle-outbounds/{inspected.json()['id']}/void").status_code == 200
    assert (stock()["temporary_scrap"], stock()["inspected_scrap"]) == (0, 2)
    assert client.post(f"/api/bottle-outbounds/{temporary.json()['id']}/void").status_code == 200
    assert (stock()["temporary_scrap"], stock()["inspected_scrap"]) == (5, 2)
    mixed = outbound({"temporary_scrap_quantity": 2, "inspected_scrap_quantity": 2, "scrap_bottle_ids": ids})
    assert mixed.status_code == 201, mixed.text
    line = mixed.json()["lines"][0]
    assert (line["quantity"], line["scrap_quantity"], line["temporary_scrap_quantity"], line["inspected_scrap_quantity"]) == (4, 4, 2, 2)
    assert (stock()["temporary_scrap"], stock()["inspected_scrap"]) == (3, 0)
    # Report/list output retains both counts and original bottle snapshots.
    listed = client.get("/api/bottle-outbounds").json()["items"]
    assert next(x for x in listed if x["id"] == mixed.json()["id"])["lines"][0]["inspected_scrap_quantity"] == 2


def test_bad_stock_uses_quality_owner_spec_plus_remaining_manual_and_binds_quantity_outbound(setup):
    from backend.app.models import (Bottle, BottleSource, BottleSpec, BottleInventoryAdjustment,
        BottleOutbound, BottleOutboundLine)
    client, engine, _, actor = setup
    with Session(engine) as db:
        a, b = BottleSource(name='不良品原归属'), BottleSource(name='另一客户')
        spec, other = BottleSpec(name='15kg'), BottleSpec(name='50kg')
        db.add_all([a, b, spec, other]); db.flush()
        named = [Bottle(body_code=f'BAD-ORIGINAL-{i}', source_id=a.id, coding_customer_id=b.id,
            spec_id=spec.id, zone='BAD', coded_by=actor.id, coding_date=date(2026,10,i+1)) for i in range(2)]
        foreign = Bottle(body_code='BAD-FOREIGN', source_id=b.id, coding_customer_id=a.id,
            spec_id=spec.id, zone='BAD', coded_by=actor.id)
        wrong_spec = Bottle(body_code='BAD-50KG', source_id=a.id, spec_id=other.id, zone='BAD', coded_by=actor.id)
        db.add_all([*named, foreign, wrong_spec])
        for owner, quantity in [(a, 3), (b, 7)]:
            db.add(BottleInventoryAdjustment(business_date=date(2026,10,1), source_id=owner.id,
                spec_id=spec.id, zone='BAD', quantity=quantity, created_by=actor.id))
        db.commit()
        aid, bid, sid = a.id, b.id, spec.id
        ids, foreign_id = [x.id for x in named], foreign.id

    def stock(owner=aid):
        return client.get('/api/quick-outbound/availability', params={'source_id': owner}).json()[str(sid)]
    def post(quantity, selected=None):
        return client.post('/api/quick-outbound', json=dict(business_date='2026-10-16', source_id=aid,
            handler='测试', lines=[dict(spec_id=sid, bad_quantity=quantity, bad_bottle_ids=selected or [])]))
    assert (stock()['bad'], stock()['verified_bad'], stock()['anonymous_bad']) == (5, 2, 3)
    assert stock(bid)['bad'] == 8
    quality = client.get('/api/bottles', params={'zone':'BAD','source_id':aid,'is_outbound':False}).json()
    assert sum(item['spec_id'] == sid for item in quality['items']) == stock()['verified_bad']
    candidates = client.get('/api/quick-outbound/bottle-candidates', params={'source_id':aid,'spec_id':sid,'zone':'BAD'}).json()
    assert {item['id'] for item in candidates['items']} == set(ids)
    assert post(1, [foreign_id]).status_code == 409
    assert post(6).status_code == 400
    quantity = post(4)
    assert quantity.status_code == 201, quantity.text
    line = quantity.json()['lines'][0]
    assert line['bad_adjustment_quantity'] == 3
    assert line['bad_bottle_ids'] == [ids[0]]
    assert line['selected_bottles'][0]['allocation_method'] == 'AUTO'
    assert (stock()['bad'], stock()['anonymous_bad'], stock()['selectable_bad']) == (1, 0, 1)
    assert stock(bid)['bad'] == 8
    selected = post(1, [ids[1]])
    assert selected.status_code == 201, selected.text
    assert selected.json()['lines'][0]['bad_adjustment_quantity'] == 0
    assert selected.json()['lines'][0]['selected_bottles'][0]['allocation_method'] == 'SELECTED'
    assert stock()['bad'] == 0
    assert client.post(f"/api/bottle-outbounds/{quantity.json()['id']}/void").status_code == 200
    assert (stock()['bad'], stock()['anonymous_bad']) == (4, 3)
    assert client.post(f"/api/bottle-outbounds/{selected.json()['id']}/void").status_code == 200
    assert stock()['bad'] == 5
    # Historical debt remains visible and blocks new dispatch by this owner;
    # it must not offset another owner's available stock.
    with Session(engine) as db:
        old = BottleOutbound(document_no='LEGACY-BAD-DEBT', business_date=date(2026,10,1),
            source_id=aid, customer='历史', handler='历史', status='POSTED', created_by=actor.id)
        old.lines = [BottleOutboundLine(spec_id=sid, quantity=100, bad_quantity=100, bad_adjustment_quantity=100)]
        db.add(old); db.commit()
    assert (stock()['bad'], stock()['anonymous_bad']) == (0, 0)
    assert stock(bid)['bad'] == 8
    total = client.get('/api/quick-outbound/availability').json()[str(sid)]
    assert total['bad'] == stock()['bad'] + stock(bid)['bad'] == 8


def test_temporary_scrap_global_balance_does_not_offset_other_owner(setup):
    from backend.app.models import BottleSource, BottleSpec, BottleInbound, BottleInboundLine, BottleOutbound, BottleOutboundLine
    client, engine, _, actor = setup
    with Session(engine) as db:
        a, b, spec = BottleSource(name='历史差额归属'), BottleSource(name='正常库存归属'), BottleSpec(name='隔离规格')
        db.add_all([a, b, spec]); db.flush()
        for source, quantity in ((a, 2), (b, 5)):
            inbound = BottleInbound(document_no=f'OWNER-{source.id}', source_id=source.id,
                business_date=date(2026,10,1), handler='测试', status='POSTED', created_by=actor.id,
                pending_quantity=0, temporary_quantity=0, scrap_quantity=quantity)
            inbound.lines = [BottleInboundLine(spec_id=spec.id, pending_quantity=0, temporary_quantity=0, scrap_quantity=quantity)]
            db.add(inbound)
        old = BottleOutbound(document_no='OLD-OVERDRAWN', source_id=a.id, customer='历史',
            business_date=date(2026,10,1), handler='历史', status='POSTED', created_by=actor.id)
        old.lines = [BottleOutboundLine(spec_id=spec.id, quantity=3, scrap_quantity=3)]
        db.add(old); db.commit()
        aid, bid, sid = a.id, b.id, spec.id
    def available(owner=None):
        return client.get('/api/quick-outbound/availability', params={} if owner is None else {'source_id':owner}).json()[str(sid)]['temporary_scrap']
    assert available(aid) == 0
    assert available(bid) == 5
    assert available() == available(aid) + available(bid) == 5


def test_confirmed_owner_of_legacy_bad_supplements_restores_available_balance(setup):
    from datetime import datetime
    from backend.app.models import BottleSource, BottleSpec, BottleInventoryAdjustment, BottleOutbound, BottleOutboundLine
    client, engine, _, actor = setup
    with Session(engine) as db:
        owner = BottleSource(name='旧补录确认归属',is_default=True)
        small, large = BottleSpec(name='10kg'), BottleSpec(name='15kg')
        db.add_all([owner,small,large]);db.flush()
        old = [BottleInventoryAdjustment(source_id=None,spec_id=spec.id,zone='BAD',quantity=quantity,
            business_date=date(2026,9,13),created_at=datetime(2026,9,13),created_by=actor.id)
            for spec,quantity in [(small,1),(large,30)]]
        db.add_all(old)
        db.add(BottleInventoryAdjustment(source_id=owner.id,spec_id=large.id,zone='BAD',quantity=6,
            business_date=date(2026,10,16),created_by=actor.id))
        outbound=BottleOutbound(document_no='LEGACY-USED-SUPPLEMENT',source_id=owner.id,customer=owner.name,
            business_date=date(2026,9,23),status='POSTED',handler='历史',created_by=actor.id)
        outbound.lines=[BottleOutboundLine(spec_id=spec.id,quantity=quantity,bad_quantity=quantity,bad_adjustment_quantity=quantity)
            for spec,quantity in [(small,1),(large,14)]]
        db.add(outbound);db.commit()
        oid,sid,lid,outid=owner.id,small.id,large.id,outbound.id
        ids=[row.id for row in old]
        original=[(row.quantity,row.business_date,row.created_at,row.created_by) for row in old]
    def available():
        return client.get('/api/quick-outbound/availability',params={'source_id':oid}).json()
    assert available()[str(lid)]['anonymous_bad']==0
    # This is a data repair after explicit ownership confirmation, not an automatic
    # rule assigning every future unknown customer to the default source.
    with Session(engine) as db:
        rows=[db.get(BottleInventoryAdjustment,i) for i in ids]
        for row in rows:row.source_id=oid
        db.commit()
        assert [(row.quantity,row.business_date,row.created_at,row.created_by) for row in rows]==original
        assert [line.bad_adjustment_quantity for line in db.get(BottleOutbound,outid).lines]==[1,14]
    assert available()[str(lid)]['anonymous_bad']==30+6-14==22
    assert available()[str(sid)]['anonymous_bad']==1-1==0
    stock=client.get('/api/bottle-zones').json()
    assert stock['manual_bad']==22
    assert next(row for row in stock['stock_by_spec'] if row['spec_id']==lid)['bad']==22
