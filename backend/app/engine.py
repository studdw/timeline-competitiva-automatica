"""Motor de cálculo: intervalos, benchmarks e estimativas. Nenhum tempo é digitado à mão.

Desempenho:
- Empresas/apelidos carregados 1x por cálculo (antes: 1 consulta por linha do histórico).
- Eventos de uma molécula buscados em 1 consulta (antes: 1 por produto).
- Cache em memória de histórico, benchmarks e timelines; limpo automaticamente a cada alteração.
"""
import statistics, threading, unicodedata
from datetime import date, timedelta
from . import config, db

def d(s):
    return date.fromisoformat(s) if s else None

def months_between(a: date, b: date) -> float:
    return (b - a).days / config.DIAS_POR_MES

def add_months(a: date, m: float) -> date:
    return a + timedelta(days=round(m * config.DIAS_POR_MES))

def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode()
    return " ".join(s.upper().split())

def fmt_interval(months: float) -> str:
    if months is None:
        return ""
    if months >= 12:
        return f"{months/12:.1f} anos".replace(".", ",")
    return f"{round(months)} meses" if round(months) != 1 else "1 mês"

def fmt_months(months: float) -> str:
    r = round(months)
    return "1 mês" if r == 1 else f"{r} meses"

# ---------------- Cache ----------------
_cache: dict = {}
_lock = threading.Lock()

def invalidate():
    with _lock:
        _cache.clear()

def _cached(key, fn):
    with _lock:
        if key in _cache:
            return _cache[key]
    val = fn()
    with _lock:
        _cache[key] = val
    return val

# ---------------- Empresas ----------------
def _company_map():
    def load():
        m = {}
        for c in db.all_("SELECT name, aliases FROM companies"):
            m[norm(c["name"])] = c["name"]
            for a in (c["aliases"] or "").split(";"):
                if a.strip():
                    m[norm(a)] = c["name"]
        return m
    return _cached("companies", load)

def canonical_company(name: str) -> str:
    return _company_map().get(norm(name), name.strip())

# ---------------- Benchmarks ----------------
def _history_rows():
    def load():
        cmap = _company_map()
        rows = []
        for r in db.all_("SELECT * FROM launch_history WHERE include=1"):
            m = months_between(d(r["registration_date"]), d(r["launch_date"]))
            if 0 <= m <= config.JANELA_HIST_MAX_MESES:
                rows.append({**r, "months": m, "company_c": cmap.get(norm(r["company"]), r["company"].strip())})
        return rows
    return _cached("history", load)

def _stats(rows, basis):
    vals = [r["months"] for r in rows]
    best = min(rows, key=lambda r: r["months"])
    return {"basis": basis, "n": len(vals), "min": round(min(vals), 1), "mean": round(statistics.mean(vals), 1),
            "median": round(statistics.median(vals), 1), "max": round(max(vals), 1),
            "best": f'{best["product_name"]} ({best["company"]})',
            "confirmed_share": round(sum(1 for r in rows if r["confirmed"]) / len(rows), 2)}

def benchmark_for(area: str, company: str, product_type: str, rows=None):
    """Hierarquia: empresa+área -> empresa -> área+tipo -> área -> geral."""
    rows = rows if rows is not None else _history_rows()
    comp = canonical_company(company)
    tiers = [
        (lambda r: r["company_c"] == comp and r["area"] == area, config.MIN_AMOSTRA_EMPRESA, f"{comp} em {area}"),
        (lambda r: r["company_c"] == comp, config.MIN_AMOSTRA_EMPRESA, f"{comp} (todas as áreas)"),
        (lambda r: r["area"] == area and r["product_type"] == product_type, config.MIN_AMOSTRA_AREA, f"{area} · {product_type}"),
        (lambda r: r["area"] == area, config.MIN_AMOSTRA_AREA, f"{area} (todos os tipos)"),
        (lambda r: True, 1, "Base geral"),
    ]
    for f, nmin, basis in tiers:
        sel = [r for r in rows if f(r)]
        if len(sel) >= nmin:
            return _stats(sel, basis)
    return None

def benchmark_table():
    def build():
        rows = _history_rows()
        out = {"by_area_type": [], "by_company": [], "by_area": []}
        for area in config.AREAS:
            sel = [r for r in rows if r["area"] == area]
            if sel:
                out["by_area"].append({"area": area, **_stats(sel, area)})
            for t in sorted({r["product_type"] for r in sel}):
                s2 = [r for r in sel if r["product_type"] == t]
                out["by_area_type"].append({"area": area, "product_type": t, **_stats(s2, f"{area} · {t}")})
            for c in sorted({r["company_c"] for r in sel}):
                s3 = [r for r in sel if r["company_c"] == c]
                out["by_company"].append({"area": area, "company": c, **_stats(s3, c)})
        out["areas_sem_dados"] = [a for a in config.AREAS if not any(r["area"] == a for r in rows)]
        return out
    return _cached("benchmarks", build)

# ---------------- Timeline por produto ----------------
def compute_product(p, events, area, rows=None):
    by = {}
    for e in sorted(events, key=lambda e: e["date"]):
        by.setdefault(e["event_type"], []).append(e)
    first = lambda t: by.get(t, [None])[0]
    imp, bqv, sub, dfr, lan, ind = (first(t) for t in ["importacao", "bqv", "submissao", "deferimento", "lancamento", "indeferimento"])
    pts = []
    def add(t, ev=None, dt=None, status=None, origin="cadastro"):
        if ev:
            pts.append({"type": t, "date": ev["date"], "status": ev["status"], "origin": origin, "source": ev["source"]})
        elif dt:
            pts.append({"type": t, "date": dt.isoformat(), "status": status, "origin": origin, "source": "Cálculo do sistema"})
    add("importacao", imp); add("bqv", bqv); add("submissao", sub)

    defer_date = None
    if dfr:
        add("deferimento", dfr); defer_date = d(dfr["date"])
    elif sub and not ind:
        months = config.MESES_ANALISE_ANVISA.get(p["priority"], 24)
        defer_date = add_months(d(sub["date"]), months)
        add("deferimento", dt=defer_date, status="Estimado", origin=f"submissão + {months} meses ({p['priority']})")

    bench = benchmark_for(area, p["company"], p["product_type"], rows)
    launch_min = None
    if lan:
        add("lancamento", lan)
    elif defer_date and bench:
        launch_min = add_months(defer_date, bench["min"])
        launch_mean = add_months(defer_date, bench["mean"])
        add("lancamento_min", dt=launch_min, status="Estimado", origin=f"deferimento + mínimo ({bench['basis']})")
        add("lancamento", dt=launch_mean, status="Estimado", origin=f"deferimento + média ({bench['basis']})")

    intervals = {}
    if imp and sub:
        intervals["importacao_submissao_meses"] = round(months_between(d(imp["date"]), d(sub["date"])), 1)
    if bqv and sub:
        intervals["bqv_submissao_meses"] = round(months_between(d(bqv["date"]), d(sub["date"])), 1)
    if sub and defer_date:
        intervals["submissao_deferimento_meses"] = round(months_between(d(sub["date"]), defer_date), 1)
    if defer_date and lan:
        intervals["deferimento_lancamento_real_meses"] = round(months_between(defer_date, d(lan["date"])), 1)
    elif launch_min:
        intervals["tempo_minimo_meses"] = bench["min"]
        intervals["tempo_medio_meses"] = bench["mean"]
    return {"product": p, "points": sorted(pts, key=lambda x: x["date"]), "benchmark": bench,
            "intervals": intervals, "indeferido": bool(ind)}

def molecule_timeline(molecule_id: int):
    def build():
        m = db.one("SELECT * FROM molecules WHERE id=?", (molecule_id,))
        if not m:
            return None
        prods = db.all_("SELECT * FROM products WHERE molecule_id=? ORDER BY grp, is_libbs, sort_order, id", (molecule_id,))
        evs = db.all_("""SELECT e.* FROM events e JOIN products p ON p.id = e.product_id
                         WHERE p.molecule_id=? ORDER BY e.date, e.id""", (molecule_id,))
        by_prod = {}
        for e in evs:
            by_prod.setdefault(e["product_id"], []).append(e)
        rows = _history_rows()
        out = []
        for p in prods:
            pe = by_prod.get(p["id"], [])
            item = compute_product(p, pe, m["area"], rows)
            item["events"] = pe
            out.append(item)
        return {"molecule": m, "products": out}
    return _cached(("timeline", molecule_id), build)
