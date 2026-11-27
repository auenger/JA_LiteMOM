import io
from datetime import date
from types import SimpleNamespace

import pytest
from docx import Document

from backend.app.inspection_receipt_word import render_inspection_receipt_word


@pytest.mark.parametrize("customer_name", ["测试送检单位甲", "测试送检单位乙"])
def test_receipt_uses_jinan_as_inspection_unit_and_customer_as_sending_unit(customer_name):
    document = SimpleNamespace(id=1, inspection_date=date(2026, 10, 9), customer_name=customer_name, lines=[])
    content = render_inspection_receipt_word(document, contact="测试联系人", phone="000-00000000")
    receipt = Document(io.BytesIO(content))

    assert receipt.tables[0].cell(0, 0).text == "检验单位名称：锦安特种设备检测有限公司"
    assert receipt.tables[1].cell(1, 0).text == "送检单位名称"
    assert receipt.tables[1].cell(1, 1).text == customer_name
    assert receipt.tables[1].cell(1, 3).text == "测试联系人"
    assert receipt.tables[1].cell(2, 1).text == "000-00000000"
