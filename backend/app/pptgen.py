"""Gera a Timeline Competitiva em PPTX no layout padrão do time (editável no PowerPoint)."""
import io
from datetime import date
from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE, MSO_CONNECTOR
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from . import config, engine

C = {
    "header": RGBColor(0x0B, 0x5D, 0x3B), "accent": RGBColor(0x00, 0xA6, 0x51), "white": RGBColor(255, 255, 255),
    "grid": RGBColor(0xD9, 0xD9, 0xD9), "yearbg": RGBColor(0xE7, 0xE6, 0xE6), "text": RGBColor(0x1E, 0x2B, 0x24),
    "muted": RGBColor(0x59, 0x59, 0x59), "tag": RGBColor(0x7F, 0x7F, 0x7F),
    "line": RGBColor(0xC8, 0xC8, 0xC8),  # linha entre acontecimentos: cinza claro
    "libbsbg": RGBColor(0xE8, 0xF5, 0xEC), "libbstag": RGBColor(0x2E, 0xB8, 0x4B), "nextbg": RGBColor(0xF4, 0xF4, 0xF4),
    "importacao": RGBColor(0x8E, 0x6B, 0xB5), "bqv": RGBColor(0xF7, 0x96, 0x46), "submissao": RGBColor(0x00, 0x70, 0xC0),
    "deferimento": RGBColor(0x0B, 0x1F, 0x4B), "lancamento": RGBColor(0x00, 0xA6, 0x51),
    "lancamento_min": RGBColor(0x7F, 0xD3, 0xA1),  # verde claro: diferente do lançamento médio
    "min": RGBColor(0x00, 0xB0, 0xF0), "mean": RGBColor(0x70, 0x30, 0xA0), "span": RGBColor(0x7F, 0x7F, 0x7F),
}
LINE_WIDTH_PT = 0.75
MESES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"]
LEG = [("importacao", "1ª Importação"), ("bqv", "BQV"), ("submissao", "Submissão"), ("deferimento", "Deferimento"),
       ("lancamento_min", "Lanç. mínimo"), ("lancamento", "Lançamento")]
SW, SH = Inches(13.333), Inches(7.5)
X0, X1 = Inches(2.75), Inches(13.05)
ROWS_PER_SLIDE = 7
DOT = Inches(0.16)

def mlabel(iso):
    d = date.fromisoformat(iso)
    return f"{MESES[d.month-1]}/{str(d.year)[2:]}"

def _text(slide, x, y, w, h, txt, size=9, bold=False, color=None, align=PP_ALIGN.LEFT, italic=False, anchor=MSO_ANCHOR.TOP):
    tb = slide.shapes.add_textbox(int(x), int(y), int(w), int(h))
    tf = tb.text_frame; tf.word_wrap = True; tf.vertical_anchor = anchor
    for m in ("margin_left", "margin_right", "margin_top", "margin_bottom"):
        setattr(tf, m, 0)
    for i, line in enumerate(txt.split("\n")):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = align
        r = p.add_run(); r.text = line
        r.font.size = Pt(size); r.font.bold = bold; r.font.italic = italic; r.font.name = "Calibri"
        r.font.color.rgb = color or C["text"]
    return tb

def _rect(slide, x, y, w, h, fill, line=None, shape=MSO_SHAPE.RECTANGLE):
    s = slide.shapes.add_shape(shape, int(x), int(y), int(w), int(h))
    s.fill.solid(); s.fill.fore_color.rgb = fill
    if line is None:
        s.line.fill.background()
    else:
        s.line.color.rgb = line
    s.shadow.inherit = False
    return s

def _line(slide, x1, y1, x2, y2, color, width=1.5):
    l = slide.shapes.add_connector(MSO_CONNECTOR.STRAIGHT, int(x1), int(y1), int(x2), int(y2))
    l.line.color.rgb = color; l.line.width = Pt(width)
    return l

def _dot(slide, cx, cy, color, estimated):
    s = slide.shapes.add_shape(MSO_SHAPE.OVAL, int(cx - DOT / 2), int(cy - DOT / 2), DOT, DOT)
    s.shadow.inherit = False
    if estimated:
        s.fill.solid(); s.fill.fore_color.rgb = C["white"]; s.line.color.rgb = color; s.line.width = Pt(2.25)
    else:
        s.fill.solid(); s.fill.fore_color.rgb = color; s.line.fill.background()
    return s

def _bracket(slide, xa, xb, y_base, h, color, label):
    top = y_base - h
    if xb - xa < Inches(0.05):
        xb = xa + Inches(0.05)
    _line(slide, xa, y_base, xa, top, color, 1.25)
    _line(slide, xa, top, xb, top, color, 1.25)
    _line(slide, xb, top, xb, y_base, color, 1.25)
    _text(slide, (xa + xb) / 2 - Inches(0.6), top - Inches(0.14), Inches(1.2), Inches(0.13), label,
          size=7, bold=True, color=color, align=PP_ALIGN.CENTER)

def _spread(xs, gap):
    """Afasta rótulos de datas próximas para não sobrepor."""
    if not xs:
        return []
    clusters = [[0]]
    for i in range(1, len(xs)):
        if xs[i] - xs[clusters[-1][-1]] < gap:
            clusters[-1].append(i)
        else:
            clusters.append([i])
    out = list(xs)
    for c in clusters:
        if len(c) > 1:
            center = sum(xs[i] for i in c) / len(c)
            start = center - gap * (len(c) - 1) / 2
            for k, i in enumerate(c):
                out[i] = start + gap * k
    return out

def _header(slide, molecule, page, pages, clip_year=None):
    _rect(slide, 0, 0, SW, Inches(0.95), C["header"])
    _rect(slide, 0, Inches(0.95), SW, Inches(0.05), C["accent"])
    title = f"Timeline Competitiva — {molecule}" + (f"  ({page}/{pages})" if pages > 1 else "")
    _text(slide, Inches(0.35), Inches(0.1), Inches(12.5), Inches(0.4), title, size=22, bold=True, color=C["white"])
    _text(slide, Inches(0.35), Inches(0.5), Inches(12.6), Inches(0.22),
          "OBS.: As empresas e as datas apresentadas consideram premissas e estimativas, podendo sofrer alterações. "
          "O cenário será mais concreto após o deferimento dos registros dos produtos.", size=10, italic=True, color=C["white"])
    extra = f" · ‹ = data anterior a {clip_year}" if clip_year else ""
    _text(slide, Inches(0.35), Inches(0.72), Inches(12.6), Inches(0.18),
          f"(Fontes: LogComex, Plataforma Brasil, fila Anvisa, DOU, Cortellis Generics · Gerado automaticamente em "
          f"{date.today().strftime('%d/%m/%Y')} · Círculo vazado = estimado{extra})", size=8, italic=True, color=C["white"])

def _legend(slide):
    y = SH - Inches(0.38); x = Inches(0.45)
    for key, lab in LEG:
        _dot(slide, x, y + Inches(0.08), C[key], False)
        _text(slide, x + Inches(0.14), y, Inches(1.2), Inches(0.18), lab, size=8.5, bold=True, color=C["muted"])
        x += Inches(1.38)
    _dot(slide, x, y + Inches(0.08), C["lancamento"], True)
    _text(slide, x + Inches(0.14), y, Inches(0.9), Inches(0.18), "Estimado", size=8.5, bold=True, color=C["muted"])
    x += Inches(1.05)
    for key, lab in [("min", "Tempo mínimo"), ("mean", "Tempo médio")]:
        _line(slide, x, y + Inches(0.08), x + Inches(0.3), y + Inches(0.08), C[key], 2)
        _text(slide, x + Inches(0.36), y, Inches(1.1), Inches(0.18), lab, size=8.5, bold=True, color=C["muted"])
        x += Inches(1.45)

def ordered(products, include_inactive):
    """Ordem das linhas no slide: Atual -> Libbs -> Próximos (cada grupo pela 'ordem no slide')."""
    ps = [p for p in products if include_inactive or (p["product"]["active"] and not p["indeferido"])]
    atual = [p for p in ps if p["product"]["grp"] == "Atual" and not p["product"]["is_libbs"]]
    libbs = [p for p in ps if p["product"]["is_libbs"]]
    prox = [p for p in ps if p["product"]["grp"] == "Próximos" and not p["product"]["is_libbs"]]
    key = lambda p: (p["product"]["sort_order"], p["product"]["id"])
    return sorted(atual, key=key) + sorted(libbs, key=key) + sorted(prox, key=key)

def build_ppt(timeline, include_inactive=False, premissas=True):
    prs = Presentation(); prs.slide_width, prs.slide_height = SW, SH
    blank = prs.slide_layouts[6]
    mol = timeline["molecule"]["name"]
    rows = ordered(timeline["products"], include_inactive)
    all_dates = [date.fromisoformat(pt["date"]) for p in rows for pt in p["points"]] or [date.today()]
    y_start, y_end = min(all_dates).year, max(all_dates).year
    clip_year = None
    if y_end - y_start + 1 > config.PPT_MAX_YEARS:  # muitos anos: mostra só os mais recentes
        y_start = y_end - config.PPT_MAX_YEARS + 1
        clip_year = y_start
    start = date(y_start, 1, 1)
    span_days = (date(y_end + 1, 1, 1) - start).days

    def X(iso):
        frac = max(0.0, (date.fromisoformat(iso) - start).days / span_days)
        return X0 + (X1 - X0) * frac

    def label(iso):
        return ("‹" if date.fromisoformat(iso) < start else "") + mlabel(iso)

    chunks = [rows[i:i + ROWS_PER_SLIDE] for i in range(0, len(rows), ROWS_PER_SLIDE)] or [[]]
    for pi, chunk in enumerate(chunks, start=1):
        s = prs.slides.add_slide(blank)
        _header(s, mol, pi, len(chunks), clip_year)
        top = Inches(1.15); bottom = SH - Inches(0.55)
        for yy in range(y_start, y_end + 1):  # faixas de anos (sem linhas verticais)
            xa, xb = X(f"{yy}-01-01"), X(f"{yy+1}-01-01") if yy < y_end else X1
            _rect(s, xa + Inches(0.03), top, xb - xa - Inches(0.06), Inches(0.22), C["yearbg"])
            _text(s, xa, top + Inches(0.03), xb - xa, Inches(0.18), str(yy), size=9, bold=True,
                  color=C["muted"], align=PP_ALIGN.CENTER)
        grid_top = top + Inches(0.3)
        has_next = any(p["product"]["grp"] == "Próximos" and not p["product"]["is_libbs"] for p in chunk)
        avail = bottom - grid_top - (Inches(0.25) if has_next else 0)
        rh = int(min(Inches(0.78), avail / max(len(chunk), 1)))
        y = grid_top; next_label_done = False
        for p in chunk:
            pr = p["product"]
            is_next = pr["grp"] == "Próximos" and not pr["is_libbs"]
            if is_next and not next_label_done:
                _rect(s, Inches(0.1), y, SW - Inches(0.2), bottom - y, C["nextbg"])
                _text(s, Inches(0.2), y + Inches(0.03), Inches(4), Inches(0.18), "Próximos possíveis concorrentes:",
                      size=9, bold=True, color=C["muted"])
                y += Inches(0.25); next_label_done = True
            if pr["is_libbs"]:
                _rect(s, Inches(0.1), y + Inches(0.03), SW - Inches(0.2), rh - Inches(0.06), C["libbsbg"])
            tag = _rect(s, Inches(0.18), y + Inches(0.06), Inches(0.28), rh - Inches(0.12),
                        C["libbstag"] if pr["is_libbs"] else C["tag"])
            tf = tag.text_frame; tf.margin_left = tf.margin_right = 0
            tf.text = pr["label"] or pr["product_type"]
            bp = tf.paragraphs[0]; bp.alignment = PP_ALIGN.CENTER
            for r in bp.runs:
                r.font.size = Pt(6); r.font.bold = True; r.font.color.rgb = C["white"]
            tf._txBody.bodyPr.set("vert", "vert270")
            name = (pr["brand"] + f" ({pr['company']})") if pr["brand"] else pr["company"]
            _text(s, Inches(0.55), y + Inches(0.12), Inches(2.1), Inches(0.22), name.upper(), size=11, bold=True,
                  color=C["accent"] if pr["is_libbs"] else C["text"])
            _text(s, Inches(0.55), y + Inches(0.34), Inches(2.1), Inches(0.35), pr["presentations"], size=8,
                  color=C["accent"] if pr["is_libbs"] else C["muted"])
            _line(s, Inches(0.1), y + rh, SW - Inches(0.1), y + rh, C["grid"], 0.5)
            cy = y + int(rh * 0.72)
            pts = p["points"]
            pre = [pt for pt in pts if pt["type"] in ("importacao", "bqv", "submissao")]
            post = [pt for pt in pts if pt["type"] in ("deferimento", "lancamento_min", "lancamento")]
            for seg in (pre, post):
                if len(seg) >= 2:
                    _line(s, X(seg[0]["date"]), cy, X(seg[-1]["date"]), cy, C["line"], LINE_WIDTH_PT)
            imp = next((pt for pt in pts if pt["type"] == "importacao"), None)
            sub = next((pt for pt in pts if pt["type"] == "submissao"), None)
            dfr = next((pt for pt in pts if pt["type"] == "deferimento"), None)
            lmin = next((pt for pt in pts if pt["type"] == "lancamento_min"), None)
            lan = next((pt for pt in pts if pt["type"] == "lancamento"), None)
            first = imp or next(iter(pre), None)
            if first and sub and first is not sub:
                m = engine.months_between(date.fromisoformat(first["date"]), date.fromisoformat(sub["date"]))
                _bracket(s, X(first["date"]), X(sub["date"]), cy - Inches(0.1), Inches(0.14), C["span"], engine.fmt_interval(m))
            if dfr and lan:
                m_mean = engine.months_between(date.fromisoformat(dfr["date"]), date.fromisoformat(lan["date"]))
                if lmin:
                    m_min = engine.months_between(date.fromisoformat(dfr["date"]), date.fromisoformat(lmin["date"]))
                    _bracket(s, X(dfr["date"]), X(lmin["date"]), cy - Inches(0.1), Inches(0.1), C["min"], engine.fmt_months(m_min))
                    _bracket(s, X(dfr["date"]), X(lan["date"]), cy - Inches(0.1), Inches(0.28), C["mean"], engine.fmt_months(m_mean))
                else:
                    lab = engine.fmt_months(m_mean) + (" (cronograma)" if pr["is_libbs"] else "")
                    _bracket(s, X(dfr["date"]), X(lan["date"]), cy - Inches(0.1), Inches(0.14), C["mean"], lab)
            xs = [X(pt["date"]) for pt in pts]
            for pt, x in zip(pts, xs):
                _dot(s, x, cy, C[pt["type"]], pt["status"] == "Estimado")
            for pt, lx in zip(pts, _spread(xs, Inches(0.5))):
                _text(s, lx - Inches(0.3), cy + Inches(0.1), Inches(0.6), Inches(0.14),
                      label(pt["date"]), size=7.5, bold=True, color=C["text"], align=PP_ALIGN.CENTER)
            y += rh
        _legend(s)
        s.notes_slide.notes_text_frame.text = _notes(chunk)
    if premissas:
        _premissas(prs, mol, rows)
    buf = io.BytesIO(); prs.save(buf); buf.seek(0)
    return buf

def _notes(chunk):
    out = ["Premissas geradas pelo sistema:"]
    for p in chunk:
        b = p["benchmark"]; pr = p["product"]
        base = f"{b['basis']} (n={b['n']}, mín {b['min']}m, média {b['mean']}m)" if b else "sem cálculo (datas digitadas)"
        out.append(f"- {pr['company']} · {pr.get('form') or 'Não informada'}: {base}")
        for pt in p["points"]:
            if pt["origin"] != "cadastro":
                out.append(f"    {pt['type']} {pt['date']}: {pt['origin']}")
    return "\n".join(out)

def _premissas(prs, mol, rows):
    s = prs.slides.add_slide(prs.slide_layouts[6])
    _rect(s, 0, 0, SW, Inches(0.8), C["header"])
    _text(s, Inches(0.35), Inches(0.2), Inches(12), Inches(0.4), f"Premissas e bases de cálculo — {mol}", size=20,
          bold=True, color=C["white"])
    headers = ["Empresa", "Forma farmacêutica", "Prioridade", "Base do lançamento", "n", "Mín (m)", "Média (m)", "Deferimento", "Lançamento"]
    tbl = s.shapes.add_table(len(rows) + 1, len(headers), Inches(0.35), Inches(1.0), Inches(12.6),
                             Inches(0.3) * (len(rows) + 1)).table
    for i, w in enumerate([1.5, 1.6, 0.9, 3.0, 0.5, 0.8, 0.9, 1.7, 1.7]):
        tbl.columns[i].width = Inches(w)
    for j, h in enumerate(headers):
        tbl.cell(0, j).text = h
    for i, p in enumerate(rows, start=1):
        b = p["benchmark"] or {}
        if any(e for e in p["points"] if e["type"] == "lancamento" and e["origin"] == "cadastro"):
            b = {"basis": "Data de lançamento digitada (real ou cronograma)"}
        elif not p["benchmark"]:
            b = {"basis": "Sem cálculo automático"}
        dfr = next((pt for pt in p["points"] if pt["type"] == "deferimento"), None)
        lan = next((pt for pt in p["points"] if pt["type"] == "lancamento"), None)
        vals = [p["product"]["company"], p["product"].get("form") or "Não informada", p["product"]["priority"],
                b.get("basis", "-"), str(b.get("n", "-")), str(b.get("min", "-")), str(b.get("mean", "-")),
                f"{mlabel(dfr['date'])} ({dfr['status']})" if dfr else "-", f"{mlabel(lan['date'])} ({lan['status']})" if lan else "-"]
        for j, v in enumerate(vals):
            tbl.cell(i, j).text = v
    for r in tbl.rows:
        for c in r.cells:
            for para in c.text_frame.paragraphs:
                for run in para.runs:
                    run.font.size = Pt(9)
    _text(s, Inches(0.35), SH - Inches(0.75), Inches(12.6), Inches(0.55),
          "Regras: deferimento estimado = submissão + mediana real da Base de dados (área + forma + prioridade); sem casos "
          "suficientes, 24 meses (ordinária) ou 18 meses (prioritária). Lançamento mínimo/médio = deferimento + mínimo/média "
          "real da Base de dados, comparando pela forma farmacêutica (empresa + área + forma → área + forma → área → forma → geral). "
          "Só entram datas reais. Meses = dias/30.", size=8, italic=True, color=C["muted"])
