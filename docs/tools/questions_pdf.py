"""Render docs/QUESTIONS.md as a printable PDF (answered vs open, space to write answers)."""
import re
import sys
from datetime import date

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle,
)

SRC, OUT = sys.argv[1], sys.argv[2]

HN = "/System/Library/Fonts/HelveticaNeue.ttc"
pdfmetrics.registerFont(TTFont("HN", HN, subfontIndex=0))
pdfmetrics.registerFont(TTFont("HN-Bold", HN, subfontIndex=1))
pdfmetrics.registerFont(TTFont("HN-Italic", HN, subfontIndex=2))
pdfmetrics.registerFont(TTFont("HN-BoldItalic", HN, subfontIndex=3))
pdfmetrics.registerFontFamily("HN", normal="HN", bold="HN-Bold", italic="HN-Italic", boldItalic="HN-BoldItalic")
pdfmetrics.registerFont(TTFont("Sym", "/System/Library/Fonts/Supplemental/Arial Unicode.ttf"))

INK = colors.HexColor("#14213D")
MUTED = colors.HexColor("#5B6475")
GREEN = colors.HexColor("#1F7A4D")
GREEN_BG = colors.HexColor("#E8F5EE")
AMBER = colors.HexColor("#B86E00")
AMBER_BG = colors.HexColor("#FFF6E5")
GREY = colors.HexColor("#9AA3B2")
BLUE = colors.HexColor("#2457A6")
BLUE_BG = colors.HexColor("#EAF1FB")
GREY_BG = colors.HexColor("#F4F6F9")
RULE = colors.HexColor("#C9CFD9")

base = dict(fontName="HN", textColor=INK, alignment=TA_LEFT)
S = {
    "title": ParagraphStyle("title", **{**base, "fontName": "HN-Bold"}, fontSize=22, leading=27),
    "sub": ParagraphStyle("sub", **{**base, "textColor": MUTED}, fontSize=10, leading=14),
    "h2": ParagraphStyle("h2", **{**base, "fontName": "HN-Bold"}, fontSize=13.5, leading=17, spaceBefore=10, spaceAfter=6),
    "body": ParagraphStyle("body", **base, fontSize=9.6, leading=13.2),
    "q": ParagraphStyle("q", **{**base, "fontName": "HN-Bold"}, fontSize=10.4, leading=14),
    "label": ParagraphStyle("label", **{**base, "textColor": MUTED}, fontSize=9.2, leading=12.6),
    "ans": ParagraphStyle("ans", **{**base, "textColor": GREEN}, fontSize=9.6, leading=13.2),
    "use": ParagraphStyle("use", **{**base, "textColor": BLUE}, fontSize=9.6, leading=13.2),
    "small": ParagraphStyle("small", **{**base, "textColor": MUTED}, fontSize=8.6, leading=11.5),
}


def inline(text: str) -> str:
    text = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    text = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"`([^`]+)`", r'<font name="Courier" size="9">\1</font>', text)
    return text.replace("★", '<font name="Sym" color="#B86E00">★</font>')


lines = open(SRC, encoding="utf-8").read().splitlines()

intro, sections, current, block = [], [], None, None
for raw in lines:
    line = raw.rstrip()
    if line.startswith("# "):
        continue
    if line.startswith("## "):
        current = {"title": line[3:], "items": []}
        sections.append(current)
        block = None
        continue
    if line == "---":
        block = None
        continue
    m = re.match(r"^\*\*Q(\d+)\s*(★)?\s*(.+?)\*\*\s*(.*)$", line)
    if m:
        block = {"num": int(m.group(1)), "key": bool(m.group(2)), "title": m.group(3).rstrip("."),
                 "body": [], "default": [], "answer": None, "inuse": None}
        current["items"].append(block)
        rest = m.group(4)
        if rest.startswith("Default"):
            block["default"].append(rest)
        elif rest:
            block["body"].append(rest)
        continue
    if not line.strip():
        block = None if block else None
        continue
    if block is None:
        if current is None:
            intro.append(line)
        else:
            current.setdefault("notes", []).append(line)
        continue
    line = line.strip()
    if line.startswith("- "):
        line = "• " + line[2:]
    a = re.match(r"^\*\*Answer \(([^)]+)\):\*\*\s*(.*)$", line)
    u = re.match(r"^\*\*Using the default since\*\*\s*(.*)$", line)
    if u:
        block["inuse"] = u.group(1)
    elif a:
        block["answer"] = (a.group(1), a.group(2))
    elif line.strip() == "Answer:":
        pass
    elif line.startswith("Default"):
        block["default"].append(line)
    else:
        block["body"].append(line)

questions = [q for s in sections for q in s["items"]]
answered = [q for q in questions if q["answer"]]
open_q = [q for q in questions if not q["answer"]]
open_key = [q for q in open_q if q["key"]]
in_use = [q for q in open_q if q["inuse"]]

story = [
    Paragraph("Taskerrr — Open Questions", S["title"]),
    Spacer(1, 3),
    Paragraph(f"Exported {date.today().strftime('%d %b %Y')} from docs/QUESTIONS.md", S["sub"]),
    Spacer(1, 10),
]

summary = Table(
    [[Paragraph(f"<b>{len(questions)}</b> questions", S["body"]),
      Paragraph(f'<font color="#1F7A4D"><b>{len(answered)}</b> answered</font>', S["body"]),
      Paragraph(f'<font color="#2457A6"><b>{len(in_use)}</b> open, default in use</font>', S["body"]),
      Paragraph(f'<font color="#B86E00"><b>{len(open_q) - len(in_use)}</b> open, not needed yet</font>', S["body"]),
      Paragraph(f'<b>{len(open_key)}</b> open {inline("★")} (answer first)', S["body"])]],
    colWidths=[30 * mm, 30 * mm, 38 * mm, 38 * mm, 34 * mm],
)
summary.setStyle(TableStyle([
    ("BACKGROUND", (0, 0), (-1, -1), GREY_BG), ("BOX", (0, 0), (-1, -1), 0.5, RULE),
    ("TOPPADDING", (0, 0), (-1, -1), 7), ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ("LEFTPADDING", (0, 0), (-1, -1), 8),
]))
story += [summary, Spacer(1, 10)]

for l in intro:
    story.append(Paragraph(inline(l), S["small"]))
story.append(Spacer(1, 8))

if open_key:
    story.append(Paragraph(f'{inline("★")} Open questions to answer first', S["h2"]))
    rows = [[Paragraph(f"<b>Q{q['num']}</b>", S["body"]), Paragraph(inline(q["title"]), S["body"])] for q in open_key]
    t = Table(rows, colWidths=[16 * mm, 152 * mm])
    t.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, -1), 0.4, RULE), ("TOPPADDING", (0, 0), (-1, -1), 3),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 3), ("LEFTPADDING", (0, 0), (-1, -1), 2)]))
    story += [t, Spacer(1, 6)]


if in_use:
    story.append(Paragraph("Defaults already built into the app (check these)", S["h2"]))
    rows = [[Paragraph(f"<b>Q{q['num']}</b>", S["body"]), Paragraph(inline(q["title"]), S["body"]),
             Paragraph(inline(q["inuse"]), S["small"])] for q in in_use]
    t = Table(rows, colWidths=[12 * mm, 52 * mm, 106 * mm])
    t.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, -1), 0.4, RULE), ("TOPPADDING", (0, 0), (-1, -1), 3),
                           ("BOTTOMPADDING", (0, 0), (-1, -1), 3), ("LEFTPADDING", (0, 0), (-1, -1), 2),
                           ("VALIGN", (0, 0), (-1, -1), "TOP")]))
    story += [t, Spacer(1, 6)]


def card(q):
    parts = [Paragraph(f"Q{q['num']}{' ' + inline('★') if q['key'] else ''}  {inline(q['title'])}", S["q"])]
    for b in q["body"]:
        parts.append(Paragraph(inline(b), S["body"]))
    for d in q["default"]:
        d = re.sub(r"^Default:?\s*", "", d) if d.startswith("Default:") else d
        parts.append(Paragraph(f"<b>Default:</b> {inline(d)}", S["label"]))
    if q["answer"]:
        when, text = q["answer"]
        parts.append(Paragraph(f"<b>Answered {when}:</b> {inline(text)}", S["ans"]))
        accent, bg = GREEN, GREEN_BG
    else:
        if q["inuse"]:
            parts.append(Paragraph(f"<b>Default in use since</b> {inline(q['inuse'])}", S["use"]))
        parts.append(Spacer(1, 4))
        writing = Table([[""], [""]], colWidths=[160 * mm], rowHeights=[7 * mm, 7 * mm])
        writing.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, -1), 0.5, RULE)]))
        parts.append(Paragraph("<b>Your answer:</b>", S["label"]))
        parts.append(writing)
        if q["inuse"]:
            accent, bg = BLUE, BLUE_BG
        else:
            accent, bg = (AMBER, AMBER_BG) if q["key"] else (GREY, GREY_BG)
    inner = Table([[p] for p in parts], colWidths=[164 * mm])
    inner.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                               ("TOPPADDING", (0, 0), (-1, -1), 1.2), ("BOTTOMPADDING", (0, 0), (-1, -1), 1.2)]))
    outer = Table([["", inner]], colWidths=[2.2 * mm, 168 * mm])
    outer.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (0, 0), accent), ("BACKGROUND", (1, 0), (1, 0), bg),
        ("LEFTPADDING", (1, 0), (1, 0), 8), ("RIGHTPADDING", (1, 0), (1, 0), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
        ("LEFTPADDING", (0, 0), (0, 0), 0), ("RIGHTPADDING", (0, 0), (0, 0), 0),
    ]))
    return KeepTogether([outer, Spacer(1, 5)])


for s in sections:
    story.append(Paragraph(inline(s["title"]), S["h2"]))
    for n in s.get("notes", []):
        story.append(Paragraph(inline(n), S["small"]))
    for q in s["items"]:
        story.append(card(q))


def footer(canvas, doc):
    canvas.saveState()
    canvas.setFont("HN", 8)
    canvas.setFillColor(MUTED)
    canvas.drawString(20 * mm, 10 * mm, "Taskerrr · Open questions")
    canvas.drawRightString(190 * mm, 10 * mm, f"Page {doc.page}")
    canvas.restoreState()


doc = SimpleDocTemplate(OUT, pagesize=A4, leftMargin=20 * mm, rightMargin=20 * mm, topMargin=18 * mm,
                        bottomMargin=18 * mm, title="Taskerrr — Open Questions", author="Taskerrr")
doc.build(story, onFirstPage=footer, onLaterPages=footer)
print(f"{len(questions)} questions, {len(answered)} answered, {len(in_use)} default in use, {len(open_q) - len(in_use)} open, {len(open_key)} open key")
