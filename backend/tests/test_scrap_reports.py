import base64
import io
from datetime import date

import pytest
from docx import Document
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from test_material_daily import setup


@pytest.fixture
def scrap_setup(setup, monkeypatch, tmp_path):
    from backend.app.models import Bottle, BottleSource, BottleSpec
    client, engine, _, user = setup
    template = tmp_path / "scrap.docx"
    doc = Document()
    for text in ("送检单位：{{CUSTOMER}}", "检验日期：{{DATE_ISO}}", "{{CUSTOMER}}",
                 "送检共{{QUANTITY}}只，{{QUANTITY}}只气瓶已判废", "检验员：{{DATE_CN}}",
                 "批准：{{DATE_CN}}", "{{DATE_CN}}", "报告编号：{{REPORT_NO}}"):
        doc.add_paragraph(text)
    pixel = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=")
    doc.add_picture(io.BytesIO(pixel)); doc.add_picture(io.BytesIO(pixel)); doc.save(template)
    monkeypatch.setattr("backend.app.scrap_report_word.TEMPLATE_PATH", template)
    with Session(engine, expire_on_commit=False) as db:
        source = BottleSource(name="虚构报废供瓶单位")
        other = BottleSource(name="抄码客户不是归属单位")
        spec = BottleSpec(name="YSP35.5")
        db.add_all([source, other, spec]); db.flush()
        bottles = [Bottle(body_code=f"SCRAP-{i:012d}", source_id=source.id, coding_customer_id=other.id,
                          spec_id=spec.id, zone="SCRAP", coding_date=date(2026, 10, 1),
                          manufacturer="虚构厂家", manufacture_date=date(2020, 1, 1), coded_by=user.id)
                   for i in range(105)]
        bottles[0].inspection_note = '瓶体腐蚀，判废'
        excluded = [Bottle(body_code=f"EXCLUDED-{i}", source_id=sid, spec_id=spec.id, zone=zone,
                           coding_date=day, coded_by=user.id)
                    for i, (sid, zone, day) in enumerate([
                        (other.id, "SCRAP", date(2026, 10, 1)), (source.id, "GOOD", date(2026, 10, 1)),
                        (source.id, "SCRAP", date(2026, 9, 30))])]
        db.add_all(bottles + excluded); db.commit()
        payload = {"source_id": source.id, "date_from": "2026-10-01", "date_to": "2026-10-01",
                   "expected_bottle_ids": [b.id for b in bottles]}
    return client, engine, user, payload, template


def test_full_batch_snapshot_download_and_duplicate_protection(scrap_setup):
    from backend.app.models import Bottle, BottleSource
    client, engine, _, payload, _ = scrap_setup
    before = client.get('/api/bottle-zones').json()
    result = client.post('/api/scrap-reports', json=payload)
    assert result.status_code == 201, result.text
    report = result.json()
    assert report['quantity'] == 105
    assert report['source_name'] == '虚构报废供瓶单位'
    assert report['date_from'] == report['date_to'] == '2026-10-01'
    after = client.get('/api/bottle-zones').json()
    assert {k: v for k, v in after.items() if k != 'bottles'} == {k: v for k, v in before.items() if k != 'bottles'}
    assert [(b['id'], b['zone'], b['source_id'], b['outbound_id']) for b in after['bottles']['items']] == [(b['id'], b['zone'], b['source_id'], b['outbound_id']) for b in before['bottles']['items']]
    params = {"zone": "SCRAP", "source_id": payload['source_id'], "date_from": payload['date_from'], "date_to": payload['date_to']}
    assert client.get('/api/bottles', params={**params, "scrap_reported": False}).json()['total'] == 0
    reported = client.get('/api/bottles', params={**params, "scrap_reported": True}).json()
    assert reported['total'] == 105
    assert all(b['scrap_report_id'] == report['id'] for b in reported['items'])
    assert client.post('/api/scrap-reports', json=payload).status_code == 409
    first = client.get(f"/api/scrap-reports/{report['id']}/word")
    assert first.status_code == 200
    doc = Document(io.BytesIO(first.content))
    text = '\n'.join(p.text for p in doc.paragraphs)
    assert '共105只，105只气瓶已判废' in text
    assert '{{' not in text
    assert len(doc.tables[-1].rows) == 106
    assert doc.tables[-1].rows[0].cells[-1].text == '报废备注'
    assert doc.tables[-1].rows[-1].cells[-1].text == '瓶体腐蚀，判废'
    assert len(doc.element.body.xpath('.//a:blip')) == 2
    with Session(engine) as db:
        bottle = db.get(Bottle, payload['expected_bottle_ids'][0])
        bottle.body_code = 'CORRECTED-LATER'
        bottle.manufacturer = '另一个厂家'
        db.get(BottleSource, payload['source_id']).name = '单位后来改名'
        db.commit()
    assert client.get(f"/api/scrap-reports/{report['id']}/word").content == first.content
    detail = client.get(f"/api/scrap-reports/{report['id']}").json()
    assert len(detail['items']) == 105
    assert 'CORRECTED-LATER' not in {b['body_code'] for b in detail['items']}
    assert client.get('/api/scrap-reports', params={'source_id': payload['source_id'], 'date_from': '2026-10-02'}).json()['total'] == 0
    assert client.get('/api/scrap-reports', params={'source_id': payload['source_id'], 'date_to': '2026-10-01'}).json()['total'] == 1


def test_stale_or_partial_batch_rejected(scrap_setup):
    from backend.app.models import Bottle
    client, engine, _, payload, _ = scrap_setup
    partial = {**payload, 'expected_bottle_ids': payload['expected_bottle_ids'][:20]}
    assert client.post('/api/scrap-reports', json=partial).status_code == 409
    with Session(engine) as db:
        db.get(Bottle, payload['expected_bottle_ids'][0]).zone = 'GOOD'; db.commit()
    assert client.post('/api/scrap-reports', json=payload).status_code == 409
    assert client.get('/api/scrap-reports').json()['total'] == 0


def test_render_failure_does_not_claim_bottles(scrap_setup):
    from backend.app.models import ScrapReport, ScrapReportLine
    client, engine, _, payload, template = scrap_setup
    template.unlink()
    assert client.post('/api/scrap-reports', json=payload).status_code == 400
    with Session(engine) as db:
        assert db.scalar(select(func.count()).select_from(ScrapReportLine)) == 0
        assert db.scalar(select(func.count()).select_from(ScrapReport)) == 0


def test_backend_permissions(scrap_setup):
    client, _, user, payload, _ = scrap_setup
    user.is_superadmin = False; user.permissions = ['inspection:view']
    assert client.post('/api/scrap-reports', json=payload).status_code == 403
    assert client.get('/api/scrap-reports').status_code == 200
    user.permissions = []
    assert client.get('/api/scrap-reports').status_code == 403
    assert client.get('/api/scrap-reports/1').status_code == 403
    assert client.get('/api/scrap-reports/1/word').status_code == 403


def test_range_validation_and_extra_filters(scrap_setup):
    client, _, _, payload, _ = scrap_setup
    assert client.post('/api/scrap-reports', json={**payload, 'date_to': '2026-09-30'}).status_code == 422
    assert client.post('/api/scrap-reports', json={**payload, 'expected_bottle_ids': []}).status_code == 422
    bottles = client.get('/api/bottles', params={'zone': 'SCRAP', 'source_id': payload['source_id'], 'body_code': 'SCRAP-000000000000'}).json()['items']
    filtered = {**payload, 'body_code': 'SCRAP-000000000000', 'is_outbound': False, 'expected_bottle_ids': [b['id'] for b in bottles]}
    result = client.post('/api/scrap-reports', json=filtered)
    assert result.status_code == 201, result.text
    assert result.json()['quantity'] == 1
    assert result.json()['filters'] == {'body_code': filtered['body_code'], 'is_outbound': False}


def test_daily_numbering_and_failed_render_does_not_consume_number(scrap_setup, monkeypatch):
    from backend.app.scrap_reports import next_report_number
    client, engine, _, payload, _ = scrap_setup
    with Session(engine) as db:
        assert next_report_number(db, date(2026, 8, 11)) == 'JA-26-008110001'
        assert next_report_number(db, date(2026, 8, 11)) == 'JA-26-008110002'
        assert next_report_number(db, date(2026, 10, 10)) == 'JA-26-010100001'
        db.rollback()
    import backend.app.scrap_reports as module
    renderer = module.render_scrap_report_word
    def fail(*args):
        raise ValueError('模拟模板错误')
    monkeypatch.setattr(module, 'render_scrap_report_word', fail)
    assert client.post('/api/scrap-reports', json=payload).status_code == 400
    monkeypatch.setattr(module, 'render_scrap_report_word', renderer)
    result = client.post('/api/scrap-reports', json=payload)
    assert result.status_code == 201, result.text
    assert result.json()['report_no'].endswith('0001')


def test_outbound_scrap_uses_posted_origin_and_preserves_outbound(scrap_setup):
    from backend.app.models import Bottle, BottleOutbound
    client, engine, user, payload, _ = scrap_setup
    with Session(engine) as db:
        posted = BottleOutbound(document_no='SCRAP-OUT', business_date=date(2026, 10, 9),
                                source_id=payload['source_id'], customer='虚构供瓶单位', handler='测试',
                                status='POSTED', created_by=user.id)
        voided = BottleOutbound(document_no='SCRAP-VOID', business_date=date(2026, 10, 9),
                                source_id=payload['source_id'], customer='虚构供瓶单位', handler='测试',
                                status='VOID', created_by=user.id)
        db.add_all([posted, voided]); db.flush()
        for bottle_id, outbound in zip(payload['expected_bottle_ids'][:2], [posted, voided]):
            bottle = db.get(Bottle, bottle_id)
            bottle.zone = 'OUTBOUND'; bottle.outbound_id = outbound.id; bottle.outbound_origin_zone = 'SCRAP'
        db.commit()
    params = {'zone': 'SCRAP', 'include_outbound': True, 'is_outbound': True, 'source_id': payload['source_id'],
              'date_from': payload['date_from'], 'date_to': payload['date_to'], 'scrap_reported': False}
    candidates = client.get('/api/bottles', params=params).json()
    assert candidates['total'] == 1
    bottle_id = payload['expected_bottle_ids'][0]
    result = client.post('/api/scrap-reports', json={**payload, 'is_outbound': True, 'expected_bottle_ids': [bottle_id]})
    assert result.status_code == 201, result.text
    detail = client.get(f"/api/scrap-reports/{result.json()['id']}").json()
    assert detail['items'][0]['is_outbound'] is True
    with Session(engine) as db:
        bottle = db.get(Bottle, bottle_id)
        assert (bottle.zone, bottle.outbound_origin_zone) == ('OUTBOUND', 'SCRAP')
        assert db.get(BottleOutbound, bottle.outbound_id).status == 'POSTED'


def test_existing_saved_word_repairs_notes_and_headers_without_new_report(scrap_setup):
    from docx.shared import Pt
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml.ns import qn
    from backend.app.models import Bottle, ScrapReport, ScrapReportDailyCounter
    client, engine, _, payload, _ = scrap_setup
    result = client.post('/api/scrap-reports', json=payload)
    assert result.status_code == 201, result.text
    report_id = result.json()['id']
    with Session(engine) as db:
        report = db.get(ScrapReport, report_id)
        doc = Document(io.BytesIO(report.word_content))
        table = doc.tables[-1]
        table.rows[0].cells[-1].text = '抄码日期'
        for r in table.rows[1:]:
            r.cells[-1].text = '2026-10-01'
        for value in (f'报告编号：{report.report_no}', '核准证号: TS7Ⅳ37109-2030'):
            p = doc.sections[0].header.add_paragraph(value)
            p.paragraph_format.first_line_indent = Pt(315)
            p.add_run().add_tab()
        output = io.BytesIO(); doc.save(output)
        saved = output.getvalue()
        report.word_content = saved
        # Download must use the report's saved note, not today's modified bottle.
        db.get(Bottle, payload['expected_bottle_ids'][0]).inspection_note = '后来改动的备注'
        db.commit()
    response = client.get(f'/api/scrap-reports/{report_id}/word')
    assert response.status_code == 200
    assert client.get(f'/api/scrap-reports/{report_id}/word').content == response.content
    repaired = Document(io.BytesIO(response.content))
    assert repaired.tables[-1].rows[0].cells[-1].text == '报废备注'
    assert repaired.tables[-1].rows[-1].cells[-1].text == '瓶体腐蚀，判废'
    assert repaired.tables[-1].rows[1].cells[-1].text == '-'
    for p in repaired.sections[0].header.paragraphs:
        if '编号' in p.text or '证号' in p.text:
            assert p.alignment == WD_ALIGN_PARAGRAPH.RIGHT
            assert p.paragraph_format.first_line_indent == 0
            assert p.paragraph_format.right_indent > 0
            assert not p._p.xpath('.//w:tab')
            assert all(r.font.size == Pt(9) for r in p.runs)
    assert result.json()['report_no'] in '\n'.join(p.text for p in repaired.paragraphs)
    assert len(repaired.element.body.xpath('.//a:blip')) == 2
    assert client.get('/api/scrap-reports').json()['total'] == 1
    assert client.post('/api/scrap-reports', json=payload).status_code == 409
    with Session(engine) as db:
        assert db.get(ScrapReport, report_id).word_content == saved
        assert list(db.scalars(select(ScrapReportDailyCounter)))[0].last_number == 1
    from backend.app.scrap_report_word import repair_scrap_report_word
    assert repair_scrap_report_word(response.content, []) == response.content


def test_void_releases_all_bottles_preserves_history_and_allows_regeneration(scrap_setup):
    from backend.app.models import Bottle, ScrapReportCancellation, ScrapReportDailyCounter, ScrapReportLine
    client, engine, _, payload, _ = scrap_setup
    first = client.post('/api/scrap-reports', json=payload).json()
    assert first['status'] == 'ACTIVE'
    original = client.get(f"/api/scrap-reports/{first['id']}").json()['items']
    before = client.get('/api/bottle-zones').json()
    endpoint = f"/api/scrap-reports/{first['id']}/void"
    result = client.post(endpoint)
    assert result.status_code == 200, result.text
    assert result.json()['status'] == 'VOID'
    assert result.json()['voided_by_name'] == '测试员'
    assert result.json()['voided_at']
    after = client.get('/api/bottle-zones').json()
    assert {k: v for k, v in before.items() if k != 'bottles'} == {k: v for k, v in after.items() if k != 'bottles'}
    strip_claim = lambda data: [{k: v for k, v in b.items() if k != 'scrap_report_id'} for b in data['bottles']['items']]
    assert strip_claim(before) == strip_claim(after)
    params = {'zone': 'SCRAP', 'source_id': payload['source_id'], 'date_from': payload['date_from'], 'date_to': payload['date_to']}
    assert client.get('/api/bottles', params={**params, 'scrap_reported': False}).json()['total'] == 105
    assert client.get('/api/bottles', params={**params, 'scrap_reported': True}).json()['total'] == 0
    assert client.get(f"/api/scrap-reports/{first['id']}").json()['items'] == original
    assert client.get(f"/api/scrap-reports/{first['id']}/word").status_code == 400
    assert client.get('/api/scrap-reports', params={'status': 'ACTIVE'}).json()['total'] == 0
    assert client.get('/api/scrap-reports', params={'status': 'VOID'}).json()['total'] == 1
    assert client.get('/api/scrap-reports', params={'status': 'bad'}).status_code == 422
    assert client.post(endpoint).json()['voided_at'] == result.json()['voided_at']
    with Session(engine) as db:
        assert db.scalar(select(func.count()).select_from(ScrapReportLine)) == 0
        assert db.scalar(select(func.count()).select_from(ScrapReportCancellation)) == 1
    second = client.post('/api/scrap-reports', json=payload)
    assert second.status_code == 201, second.text
    second = second.json()
    assert second['report_no'] != first['report_no']
    assert second['report_no'].endswith('0002')
    assert client.post(endpoint).status_code == 200
    with Session(engine) as db:
        assert db.scalar(select(func.count()).select_from(ScrapReportLine)) == 105
        assert db.get(Bottle, payload['expected_bottle_ids'][0]).scrap_report_id == second['id']
        assert list(db.scalars(select(ScrapReportDailyCounter)))[0].last_number == 2
    # Deleting the old voided report must not touch the new report's claims.
    assert client.delete(f"/api/scrap-reports/{first['id']}").status_code == 204
    assert client.get(f"/api/scrap-reports/{first['id']}").status_code == 404
    assert client.get(f"/api/scrap-reports/{second['id']}/word").status_code == 200
    assert client.post('/api/scrap-reports', json=payload).status_code == 409


def test_delete_only_voided_and_permission_guards(scrap_setup):
    from backend.app.models import ScrapReportCancellation, ScrapReportLine, ScrapReportDailyCounter
    client, engine, user, payload, _ = scrap_setup
    report = client.post('/api/scrap-reports', json=payload).json()
    endpoint = f"/api/scrap-reports/{report['id']}"
    assert client.delete(endpoint).status_code == 400
    assert client.get(endpoint).json()['status'] == 'ACTIVE'
    user.is_superadmin = False; user.permissions = ['inspection:view', 'inspection:create']
    assert client.post(endpoint + '/void').status_code == 403
    assert client.delete(endpoint).status_code == 403
    user.permissions = ['inspection:view', 'inspection:delete']
    assert client.post(endpoint + '/void').status_code == 200
    assert client.delete(endpoint).status_code == 403
    user.is_superadmin = True
    assert client.delete(endpoint).status_code == 204
    assert client.delete(endpoint).status_code == 404
    assert client.post(endpoint + '/void').status_code == 404
    with Session(engine) as db:
        assert db.scalar(select(func.count()).select_from(ScrapReportCancellation)) == 0
        assert db.scalar(select(func.count()).select_from(ScrapReportLine)) == 0
        assert list(db.scalars(select(ScrapReportDailyCounter)))[0].last_number == 1
    result = client.post('/api/scrap-reports', json=payload)
    assert result.status_code == 201, result.text
    assert result.json()['report_no'].endswith('0002')
