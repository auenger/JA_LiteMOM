"""Fill the private scrap template while preserving its cover and signature layout."""
import io
import re
import zipfile
from datetime import date
from pathlib import Path

from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt
from docx.text.paragraph import Paragraph
from docx.enum.text import WD_ALIGN_PARAGRAPH

TEMPLATE_PATH = Path(__file__).resolve().parent / "templates" / "scrap-report.docx"
TOKENS = ("{{CUSTOMER}}", "{{DATE_ISO}}", "{{DATE_CN}}", "{{QUANTITY}}", "{{REPORT_NO}}")
APPENDIX_HEADERS = ("序号", "瓶身编号", "生产日期", "生产厂家", "规格", "报废备注")


def document_paragraphs(doc):
    roots = [doc.element.body]
    roots.extend(part.element for part in doc.part.related_parts.values()
                 if hasattr(part, "element") and part.element.tag in {qn("w:hdr"), qn("w:ftr")})
    return [p for root in roots for p in root.xpath(".//w:p")]


def replace_paragraph_text(paragraph, old: str, new: str) -> int:
    """Replace across Word runs, retaining the formatting of unaffected text."""
    original = "".join(node.text or "" for node in paragraph.xpath(".//w:t"))
    matches = list(re.finditer(re.escape(old), original))
    for match in reversed(matches):
        nodes = paragraph.xpath(".//w:t")
        start, end = match.span()
        offset = 0
        inserted = False
        for node in nodes:
            value = node.text or ""
            node_end = offset + len(value)
            if offset < end and node_end > start:
                left = max(0, start - offset)
                right = min(len(value), end - offset)
                node.text = value[:left] + (new if not inserted else "") + value[right:]
                node.set(qn("xml:space"), "preserve")
                inserted = True
            offset = node_end
    return len(matches)


def format_report_headers(doc) -> bool:
    changed = False
    for part in doc.part.related_parts.values():
        if not hasattr(part, "element") or part.element.tag != qn("w:hdr"):
            continue
        for element in part.element.xpath(".//w:p"):
            paragraph = Paragraph(element, part)
            if not any(label in paragraph.text for label in ("报告编号", "核准证号")):
                continue
            before = element.xml
            properties = element.get_or_add_pPr()
            indent = properties.get_or_add_ind()
            indent.attrib.clear()
            for name, value in (("left", "0"), ("right", "283"), ("firstLine", "0")):
                indent.set(qn(f"w:{name}"), value)
            for tab in element.xpath(".//w:tab | ./w:pPr/w:tabs"):
                tab.getparent().remove(tab)
            for node in element.xpath(".//w:t"):
                node.text = (node.text or "").rstrip()
            paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            for run in paragraph.runs:
                run.font.size = Pt(9)
            changed |= element.xml != before
    return changed


def set_appendix_widths(doc, table):
    section = doc.sections[-1]
    available = section.page_width - section.left_margin - section.right_margin
    widths = [int(available * ratio) for ratio in (.06, .21, .15, .25, .11, .22)]
    for column, width in zip(table.columns, widths):
        column.width = width
    for row in table.rows:
        for cell, width in zip(row.cells, widths):
            cell.width = width


def repair_scrap_report_word(content: bytes, bottles: list[dict]) -> bytes:
    """Correct old saved exports using their own snapshots, without a new report."""
    doc = Document(io.BytesIO(content))
    changed = format_report_headers(doc)
    if doc.tables:
        table = doc.tables[-1]
        headings = tuple(cell.text for cell in table.rows[0].cells)
        if headings == (*APPENDIX_HEADERS[:-1], "抄码日期"):
            if len(table.rows) != len(bottles) + 1:
                raise ValueError("报废报告附表与保存的瓶子快照数量不一致")
            table.rows[0].cells[-1].text = APPENDIX_HEADERS[-1]
            for row, bottle in zip(table.rows[1:], bottles):
                row.cells[-1].text = bottle.get("inspection_note") or "-"
            set_appendix_widths(doc, table)
            for row in table.rows:
                for paragraph in row.cells[-1].paragraphs:
                    paragraph.paragraph_format.space_after = Pt(3)
                    paragraph.paragraph_format.space_before = Pt(3)
                    for run in paragraph.runs:
                        run.font.size = Pt(9)
                        run._element.get_or_add_rPr().get_or_add_rFonts().set(qn("w:eastAsia"), "宋体")
            changed = True
    if not changed:
        return content
    output = io.BytesIO()
    doc.save(output)
    # Retain archive timestamps so repeated downloads of the same saved report
    # produce identical bytes rather than a newly timestamped Word package.
    stable = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(content)) as original, zipfile.ZipFile(output) as edited, zipfile.ZipFile(stable, "w") as target:
        original_dates = {item.filename: item.date_time for item in original.infolist()}
        for item in edited.infolist():
            item.date_time = original_dates.get(item.filename, (1980, 1, 1, 0, 0, 0))
            target.writestr(item, edited.read(item.filename))
    return stable.getvalue()


def render_scrap_report_word(customer: str, report_date: date, report_no: str, bottles: list[dict]) -> bytes:
    doc = Document(TEMPLATE_PATH)
    values = {
        "{{CUSTOMER}}": customer, "{{DATE_ISO}}": report_date.isoformat(),
        "{{DATE_CN}}": f"{report_date.year}年{report_date.month:02d}月{report_date.day:02d}日",
        "{{QUANTITY}}": str(len(bottles)), "{{REPORT_NO}}": report_no,
    }
    counts = dict.fromkeys(TOKENS, 0)
    for paragraph in document_paragraphs(doc):
        # Work on the original tokens once so a customer containing token-like text
        # cannot trigger another substitution or an endless replacement.
        for token in reversed(TOKENS):
            nodes = paragraph.xpath(".//w:t")
            if token in "".join(n.text or "" for n in nodes):
                counts[token] += replace_paragraph_text(paragraph, token, values[token])
    expected = {"{{CUSTOMER}}": 2, "{{DATE_ISO}}": 1, "{{DATE_CN}}": 3, "{{QUANTITY}}": 2}
    if any(counts[token] != number for token, number in expected.items()) or counts["{{REPORT_NO}}"] not in {1, 2}:
        raise ValueError(f"模板占位符与预期不符：{counts}")
    if len(doc.element.body.xpath(".//a:blip")) < 2:
        raise ValueError("模板缺少检验员或批准人签名")
    format_report_headers(doc)
    doc.add_page_break()
    title = doc.add_paragraph("附表：报废气瓶一览表")
    title.alignment = 1
    title.runs[0].bold = True
    title.runs[0].font.size = Pt(14)
    doc.add_paragraph(f"供瓶单位：{customer}    数量：{len(bottles)} 只")
    table = doc.add_table(rows=1, cols=6)
    table.autofit = False
    # Explicit borders avoid depending on styles present in a converted DOC file.
    borders = OxmlElement("w:tblBorders")
    for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
        node = OxmlElement(f"w:{side}")
        node.set(qn("w:val"), "single")
        node.set(qn("w:sz"), "6")
        borders.append(node)
    table._tbl.tblPr.append(borders)
    header = OxmlElement("w:tblHeader")
    table.rows[0]._tr.get_or_add_trPr().append(header)
    for cell, label in zip(table.rows[0].cells, APPENDIX_HEADERS):
        cell.text = label
    for i, bottle in enumerate(bottles, 1):
        values_row = (str(i), bottle["body_code"], bottle["manufacture_date"] or "-",
                      bottle["manufacturer"] or "-", bottle["spec_name"], bottle.get("inspection_note") or "-")
        row = table.add_row()
        row._tr.get_or_add_trPr().append(OxmlElement("w:cantSplit"))
        for cell, value in zip(row.cells, values_row):
            cell.text = value
    set_appendix_widths(doc, table)
    for row in table.rows:
        for cell in row.cells:
            for paragraph in cell.paragraphs:
                paragraph.paragraph_format.space_after = Pt(3)
                paragraph.paragraph_format.space_before = Pt(3)
                for run in paragraph.runs:
                    run.font.size = Pt(9)
                    run._element.get_or_add_rPr().append(OxmlElement("w:rFonts"))
                    run._element.rPr.rFonts.set(qn("w:eastAsia"), "宋体")
    output = io.BytesIO()
    doc.save(output)
    return output.getvalue()
