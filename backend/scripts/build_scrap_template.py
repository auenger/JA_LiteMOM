"""Prepare a private DOCX converted from 天顺报废.doc with LibreOffice/Word.

Usage: .venv/bin/python backend/scripts/build_scrap_template.py converted.docx
The resulting template is ignored by Git and must accompany backend images.
"""
import argparse
import io
import re
import sys
from pathlib import Path

from docx import Document
from docx.oxml.ns import qn
from docx.shared import Inches
from docx.text.paragraph import Paragraph

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from backend.app.scrap_report_word import TEMPLATE_PATH, document_paragraphs, replace_paragraph_text, format_report_headers
from backend.app.inspection_word import TEMPLATE_DIR


def prepare_template(converted: Path, signatures: Path, output: Path):
    doc = Document(converted)
    signature_doc = Document(signatures)
    # Existing reports position each signature immediately before its labelled row.
    signature_images = []
    for label in ("检验员", "批"):
        index = next(i for i, p in enumerate(signature_doc.paragraphs) if label in p.text)
        candidates = signature_doc.paragraphs[max(0, index - 1):index + 1]
        images = [blip for p in candidates for blip in p._p.xpath(".//a:blip")]
        if len(images) != 1:
            raise ValueError(f"现有检验报告的{label}签名结构与预期不符")
        part = signature_doc.part.related_parts[images[0].get(qn("r:embed"))]
        signature_images.append(part.blob)

    customer = "安丘市天顺燃气有限责任公司"
    for paragraph in document_paragraphs(doc):
        text = "".join(t.text or "" for t in paragraph.xpath(".//w:t"))
        replace_paragraph_text(paragraph, customer, "{{CUSTOMER}}")
        for value in set(re.findall(r"\d{4}-\d{2}-\d{2}", text)):
            replace_paragraph_text(paragraph, value, "{{DATE_ISO}}")
        for value in set(re.findall(r"\d{4}年\s*\d{1,2}\s*月\s*\d{1,2}日", text)):
            replace_paragraph_text(paragraph, value, "{{DATE_CN}}")
        for value in set(re.findall(r"JA-\d{2}-\d+", text)):
            replace_paragraph_text(paragraph, value, "{{REPORT_NO}}")
        if "根据" in text and "已判废" in text:
            total = re.search(r"共\s*\d+\s*只", text)
            scrap = re.search(r"\d+\s*只气瓶已判废", text)
            if not total or not scrap:
                raise ValueError("模板的总数量或报废数量格式不符")
            replace_paragraph_text(paragraph, total.group(), "共{{QUANTITY}}只")
            replace_paragraph_text(paragraph, scrap.group(), "{{QUANTITY}}只气瓶已判废")

    # Drop both old signature drawings, retaining any other template artwork.
    label_paragraphs = []
    paragraphs = [Paragraph(p, doc) for p in doc.element.body.xpath(".//w:p")]
    for label in ("检验员", "批"):
        index = next(i for i, p in enumerate(paragraphs) if p.text.strip().startswith(label))
        paragraph = paragraphs[index]
        for p in paragraphs[max(0, index - 1):index + 1]:
            for drawing in p._p.xpath(".//w:drawing | .//w:pict"):
                drawing.getparent().remove(drawing)
        label_paragraphs.append(paragraph)
    for paragraph, blob in zip(label_paragraphs, signature_images):
        # Inline signatures stay attached to their labelled row in Word and WPS.
        run = paragraph.add_run()
        run.add_picture(io.BytesIO(blob), width=Inches(1.0))
        colon = paragraph.text.find("：")
        if colon < 0:
            raise ValueError("签名标签缺少冒号")
        # Move picture just after the first label run, before its date row.
        text_nodes = paragraph._p.xpath(".//w:t")
        label_node = next(n for n in text_nodes if "：" in (n.text or ""))
        label_run = label_node.getparent()
        label_run.addnext(run._r)
    output.parent.mkdir(parents=True, exist_ok=True)
    format_report_headers(doc)
    doc.save(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("converted", type=Path)
    parser.add_argument("--signatures", type=Path, default=TEMPLATE_DIR / "inspection-regular.docx")
    parser.add_argument("--output", type=Path, default=TEMPLATE_PATH)
    args = parser.parse_args()
    prepare_template(args.converted, args.signatures, args.output)
