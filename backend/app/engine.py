"""Motor de cálculo: intervalos e estimativas. Nenhum tempo é digitado à mão.

Base: tabela market_products (aba "Base de dados"). O tempo entre deferimento e lançamento
é estimado por ÁREA + FORMA FARMACÊUTICA, usando só produtos com as duas datas REAIS.
"""
import json, statistics, threading, unicodedata
from datetime import date, timedelta
from . import config, db

def d(s):
    return date.fromisoformat(s) if s else None

def months_between(a, b):
    return (b - a).days / config.DIAS_POR_MES

def add_months(a, m):
    return a + timedelta(days=round(m * config.DIAS_POR_MES))

def norm(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode()
    return " ".join(s.upper().split())

def fmt_interval(months):
    if months is None:
        return ""
    if months >= 12:
        return f"{months/12:.1f} anos".replace(".", ",")
    return f"{round(months)} meses" if round(months) != 1 else "1 mês"

def fmt_months(months):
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

def canonical_company(name):
    return _company_map().get(norm(name), name.strip())

# ---------------- Base de dados ----------------
def base_rows():
    """Todos os produtos da base, com as datas já decodificadas."""
    def load():
        out = []
        for r in db.all_("SELECT * FROM market_products ORDER BY area, molecule, company, id"):
            r = dict(r)
            r["dates"] = json.loads(r.pop("dates_json") or "{}")
            out.append(r)
        return out
    return _cached("base", load)

def _launch_rows():
    """Produtos com deferimento e lançamento REAIS, usados para estimar o tempo entre os dois."""
    def load():
        cmap = _company_map()
        rows = []
        for r in base_rows():
            if not r["include"]:
                continue
            df, la = r["dates"].get("deferimento"), r["dates"].get("lancamento")
            if not df or not la or df.get("estimated") or la.get("estimated"):
                continue
            m = months_between(d(df["date"]), d(la["date"]))
            if 0 <= m <= config.JANELA_HIST_MAX_MESES:
                rows.append({**r, "months": m, "company_c": cmap.get(norm(r["company"]), r["company"].strip())})
        return rows
    return _cached("launch", load)

def _stats(rows, basis):
    vals = [r["months"] for r in rows]
    best = min(rows, key=lambda r: r["months"])
    name = best["product_name"] or best["molecule"]
    return {"basis": basis, "n": len(vals), "min": round(min(vals), 1), "mean": round(statistics.mean(vals), 1),
            "median": round(statistics.median(vals), 1), "max": round(max(vals), 1),
            "best": f'{name} ({best["company"]})',
            "confirmed_share": round(sum(1 for r in rows if r["confirmed"]) / len(rows), 2)}

def benchmark_for(area, company, form, rows=None):
    """Hierarquia: empresa na área -> área+forma -> área -> forma (todas as áreas) -> empresa -> geral."""
    rows = rows if rows is not None else _launch_rows()
    comp = canonical_company(company)
    has_form = bool(form) and form != "Não informada"
    tiers = [
        (lambda r: r["company_c"] == comp and r["area"] == area, config.MIN_AMOSTRA_EMPRESA, f"{comp} em {area}"),
        (lambda r: has_form and r["area"] == area and r["form"] == form, config.MIN_AMOSTRA_AREA, f"{area} · {form}"),
        (lambda r: r["area"] == area, config.MIN_AMOSTRA_AREA, f"{area} (todas as formas)"),
        (lambda r: has_form and r["form"] == form, config.MIN_AMOSTRA_AREA, f"{form} (todas as áreas)"),
        (lambda r: r["company_c"] == comp, config.MIN_AMOSTRA_EMPRESA, f"{comp} (todas as áreas)"),
        (lambda r: True, 1, "Base geral"),
    ]
    for f, nmin, basis in tiers:
        sel = [r for r in rows if f(r)]
        if len(sel) >= nmin:
            return _stats(sel, basis)
    return None

# ---------------- Timeline por linha (só para frente) ----------------
def compute_product(p, events, area, rows=None):
    by = {}
    for e in sorted(events, key=lambda e: e["date"]):
        by.setdefault(e["event_type"], []).append(e)
    first = lambda t: by.get(t, [None])[0]
    imp, bqv, sub, dfr, lan = (first(t) for t in ["importacao", "bqv", "submissao", "deferimento", "lancamento"])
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
    elif sub:
        months = config.MESES_ANALISE_ANVISA.get(p["priority"], 24)
        defer_date = add_months(d(sub["date"]), months)
        add("deferimento", dt=defer_date, status="Estimado", origin=f"submissão + {months} meses ({p['priority']})")

    bench = benchmark_for(area, p["company"], p.get("form"), rows)
    launch_min = None
    if lan:
        add("lancamento", lan)
    elif defer_date and bench:
        launch_min = add_months(defer_date, bench["min"])
        add("lancamento_min", dt=launch_min, status="Estimado", origin=f"deferimento + mínimo ({bench['basis']})")
        add("lancamento", dt=add_months(defer_date, bench["mean"]), status="Estimado", origin=f"deferimento + média ({bench['basis']})")

    intervals = {}
    if imp and sub:
        intervals["importacao_submissao_meses"] = round(months_between(d(imp["date"]), d(sub["date"])), 1)
    if sub and defer_date:
        intervals["submissao_deferimento_meses"] = round(months_between(d(sub["date"]), defer_date), 1)
    if defer_date and lan:
        intervals["deferimento_lancamento_real_meses"] = round(months_between(defer_date, d(lan["date"])), 1)
    elif launch_min:
        intervals["tempo_minimo_meses"] = bench["min"]
        intervals["tempo_medio_meses"] = bench["mean"]
    return {"product": p, "points": sorted(pts, key=lambda x: x["date"]), "benchmark": bench,
            "intervals": intervals, "indeferido": False}
