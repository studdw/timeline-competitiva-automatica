import csv, io, json, re
from contextlib import asynccontextmanager
from datetime import date, datetime, timezone
from typing import Optional, Literal, Dict, List
from fastapi import FastAPI, Depends, HTTPException, Request, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import StreamingResponse, JSONResponse
from pydantic import BaseModel, Field, field_validator
from . import config, db, engine, security
from .security import require, current_user

now = lambda: datetime.now(timezone.utc).isoformat(timespec="seconds")

@asynccontextmanager
async def lifespan(_app):
    db.init()
    from . import seed
    seed.ensure_admin()
    if config.SEED_DEMO:
        seed.seed_if_empty()
    _migrate_molecules()
    _migrate_base()
    engine.invalidate()
    yield
    db.close()

app = FastAPI(lifespan=lifespan, title="Timeline Competitiva Libbs",
              docs_url=None if config.ENV == "production" else "/docs", redoc_url=None,
              openapi_url=None if config.ENV == "production" else "/openapi.json")
app.add_middleware(GZipMiddleware, minimum_size=1000)
app.add_middleware(CORSMiddleware, allow_origins=config.FRONTEND_ORIGINS, allow_credentials=False,
                   allow_methods=["GET", "POST", "PUT", "DELETE"], allow_headers=["Authorization", "Content-Type"],
                   max_age=86400)

@app.middleware("http")
async def security_and_cache(request: Request, call_next):
    if int(request.headers.get("content-length") or 0) > 2_000_000:
        return JSONResponse({"detail": "Payload muito grande"}, status_code=413)
    resp = await call_next(request)
    if request.method in ("POST", "PUT", "DELETE") and resp.status_code < 400 \
            and request.url.path.startswith(("/api/base", "/api/companies")):
        engine.invalidate()  # só a base e as empresas mudam os cálculos
    resp.headers.update({"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
                         "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
                         "Strict-Transport-Security": "max-age=31536000; includeSubDomains"})
    return resp

@app.exception_handler(Exception)
async def unhandled(request, exc):
    return JSONResponse({"detail": "Erro interno"}, status_code=500)

def audit(user, action, entity, eid=None, detail=""):
    db.run("INSERT INTO audit_log(at,user_email,action,entity,entity_id,detail) VALUES(?,?,?,?,?,?)",
           (now(), user["email"], action, entity, eid, detail[:500]))

# ---------------- Schemas ----------------
Txt = lambda n: Field(default="", max_length=n)
AreaT = Literal[tuple(config.AREAS)]
TipoT = Literal[tuple(config.TIPOS_PRODUTO)]
FormaT = Literal[tuple(config.FORMAS)]
PrioT = Literal["Ordinária", "Prioritária"]
EtapaT = Literal["importacao", "bqv", "submissao", "deferimento", "lancamento"]

def check_date(v):
    try:
        dt = date.fromisoformat(v)
    except Exception:
        raise ValueError("Data inválida (use AAAA-MM-DD)")
    if not (2000 <= dt.year <= 2040):
        raise ValueError("Data fora do intervalo 2000–2040")
    return v

class LoginIn(BaseModel):
    email: str = Field(max_length=120); password: str = Field(max_length=200); remember: bool = False

class UserIn(BaseModel):
    email: str = Field(max_length=120); name: str = Field(min_length=2, max_length=120)
    password: str = Field(max_length=200); role: Literal["admin", "editor", "leitor"]
    @field_validator("email")
    @classmethod
    def dom(cls, v):
        v = v.strip().lower()
        if not re.fullmatch(r"[a-z0-9._%+-]+@" + re.escape(config.ALLOWED_EMAIL_DOMAIN), v):
            raise ValueError(f"Use um e-mail @{config.ALLOWED_EMAIL_DOMAIN}")
        return v

class PasswordIn(BaseModel):
    current: str = Field(max_length=200); new: str = Field(max_length=200)

class CompanyIn(BaseModel):
    name: str = Field(min_length=2, max_length=80); aliases: str = Txt(300)

class DateIn(BaseModel):
    """Data de uma etapa. Aceita AAAA-MM-DD ou AAAA-MM (vira dia 01)."""
    date: str; estimated: bool = False
    @field_validator("date")
    @classmethod
    def vdate(cls, v):
        v = v.strip()
        if re.fullmatch(r"\d{4}-\d{2}", v):
            v += "-01"
        return check_date(v)

# ---- Base de dados (produtos pesquisados) ----
class BaseIn(BaseModel):
    area: AreaT; company: str = Field(min_length=2, max_length=80)
    product_name: str = Txt(120); molecule: str = Field(min_length=2, max_length=120)
    product_type: TipoT = "Genérico"; form: FormaT = "Não informada"; priority: PrioT = "Ordinária"
    dates: Dict[EtapaT, DateIn] = Field(default_factory=dict)
    confirmed: bool = False; include: bool = True
    source: str = Txt(200); notes: str = Txt(500)

# ---- Timelines (linhas digitadas) ----
ManualEv = Literal["importacao", "bqv", "submissao", "deferimento", "lancamento_min", "lancamento"]
LABEL = {"importacao": "1ª importação", "bqv": "BQV", "submissao": "submissão", "deferimento": "deferimento",
         "lancamento_min": "lançamento mínimo", "lancamento": "lançamento"}
CHAIN = ["importacao", "submissao", "deferimento", "lancamento_min", "lancamento"]

class ManualRow(BaseModel):
    company: str = Field(min_length=1, max_length=80); brand: str = Txt(80)  # brand = "Produto" na tela
    product_type: TipoT = "Genérico"; form: FormaT = "Não informada"; priority: PrioT = "Ordinária"
    label: str = Txt(40); presentations: str = Txt(160); grp: Literal["Atual", "Próximos"] = "Atual"
    is_libbs: bool = False
    dates: Dict[ManualEv, DateIn] = Field(default_factory=dict)

class ManualIn(BaseModel):
    title: str = Field(min_length=2, max_length=80); area: AreaT = "SNC"; molecule: str = Txt(120)
    auto_estimate: bool = False; include_premissas: bool = True
    rows: List[ManualRow] = Field(min_length=1, max_length=config.MAX_TIMELINE_ROWS)

class TimelineIn(ManualIn):
    version: Optional[int] = None  # controle de edição simultânea

class RowToBaseIn(BaseModel):
    area: AreaT; molecule: str = Field(min_length=2, max_length=120); row: ManualRow

def _ml(iso):
    return f"{iso[5:7]}/{iso[:4]}"

def order_problems(ds, name):
    """Confere a ordem das etapas: importação ≤ submissão ≤ deferimento ≤ lançamento; BQV entre importação e deferimento."""
    out = []
    present = [k for k in CHAIN if k in ds]
    for a, b in zip(present, present[1:]):
        if ds[b].date < ds[a].date:
            out.append(f"{name}: {LABEL[b]} ({_ml(ds[b].date)}) está antes de {LABEL[a]} ({_ml(ds[a].date)}).")
    if "bqv" in ds and "importacao" in ds and ds["bqv"].date < ds["importacao"].date:
        out.append(f"{name}: BQV ({_ml(ds['bqv'].date)}) está antes da 1ª importação ({_ml(ds['importacao'].date)}).")
    if "bqv" in ds and "deferimento" in ds and ds["bqv"].date > ds["deferimento"].date:
        out.append(f"{name}: BQV ({_ml(ds['bqv'].date)}) está depois do deferimento ({_ml(ds['deferimento'].date)}).")
    return out

# ---------------- Auth ----------------
@app.post("/api/auth/login")
def login(body: LoginIn, request: Request):
    key = f"{body.email.lower()}|{security.client_ip(request)}"
    security.check_rate(key)
    u = db.one("SELECT * FROM users WHERE email=?", (body.email.strip().lower(),))
    if not u or not u["active"] or not security.verify_password(body.password, u["password_hash"]):
        security.register_fail(key)
        raise HTTPException(401, "E-mail ou senha inválidos")
    security.clear_fails(key)
    return {"token": security.create_token(u, body.remember),
            "user": {"id": u["id"], "name": u["name"], "email": u["email"], "role": u["role"]}}

@app.get("/api/auth/me")
def me(user=Depends(current_user)):
    return user

@app.post("/api/auth/password")
def change_password(body: PasswordIn, user=Depends(current_user)):
    u = db.one("SELECT * FROM users WHERE id=?", (user["id"],))
    if not security.verify_password(body.current, u["password_hash"]):
        raise HTTPException(400, "Senha atual incorreta")
    if body.current == body.new:
        raise HTTPException(400, "A nova senha precisa ser diferente da atual")
    security.validate_password_policy(body.new)
    db.run("UPDATE users SET password_hash=?, token_version=token_version+1 WHERE id=?",
           (security.hash_password(body.new), user["id"]))
    audit(user, "password", "user", user["id"])
    fresh = db.one("SELECT * FROM users WHERE id=?", (user["id"],))
    return {"ok": True, "token": security.create_token(fresh, user.get("remember", False))}

@app.post("/api/auth/logout-all")
def logout_all(user=Depends(current_user)):
    db.run("UPDATE users SET token_version=token_version+1 WHERE id=?", (user["id"],))
    audit(user, "logout_all", "user", user["id"])
    return {"ok": True}

@app.get("/api/users")
def list_users(user=Depends(require("admin"))):
    return db.all_("SELECT id,email,name,role,active,created_at FROM users ORDER BY name")

@app.post("/api/users")
def create_user(body: UserIn, user=Depends(require("admin"))):
    security.validate_password_policy(body.password)
    if db.one("SELECT id FROM users WHERE email=?", (body.email,)):
        raise HTTPException(409, "E-mail já cadastrado")
    uid = db.run("INSERT INTO users(email,name,password_hash,role,active,created_at) VALUES(?,?,?,?,1,?) RETURNING id",
                 (body.email, body.name, security.hash_password(body.password), body.role, now()))
    audit(user, "create", "user", uid, body.email)
    return {"id": uid}

@app.put("/api/users/{uid}/active")
def toggle_user(uid: int, active: bool, user=Depends(require("admin"))):
    if uid == user["id"]:
        raise HTTPException(400, "Você não pode desativar a si mesmo")
    db.run("UPDATE users SET active=?, token_version=token_version+1 WHERE id=?", (int(active), uid))
    audit(user, "active" if active else "deactivate", "user", uid)
    return {"ok": True}

# ---------------- Metadados e empresas ----------------
@app.get("/api/meta")
def meta(user=Depends(current_user)):
    return {"areas": config.AREAS, "tipos": config.TIPOS_PRODUTO, "formas": config.FORMAS,
            "prioridades": config.PRIORIDADES, "grupos": config.GRUPOS, "max_rows": config.MAX_TIMELINE_ROWS,
            "janela_max": config.JANELA_HIST_MAX_MESES,
            "regras": {"dias_por_mes": config.DIAS_POR_MES, "meses_analise_anvisa": config.MESES_ANALISE_ANVISA}}

@app.get("/api/companies")
def companies(user=Depends(current_user)):
    return db.all_("SELECT * FROM companies ORDER BY name")

@app.post("/api/companies")
def add_company(body: CompanyIn, user=Depends(require("admin", "editor"))):
    if engine.canonical_company(body.name) != body.name.strip() or db.one("SELECT id FROM companies WHERE name=?", (body.name.strip(),)):
        raise HTTPException(409, "Empresa já existe (ou é apelido de outra)")
    cid = db.run("INSERT INTO companies(name,aliases) VALUES(?,?) RETURNING id", (body.name.strip(), body.aliases))
    audit(user, "create", "company", cid, body.name)
    return {"id": cid}

def _company_ok(name):
    c = engine.canonical_company(name)
    if not db.one("SELECT id FROM companies WHERE name=?", (c,)):
        raise HTTPException(400, f"Empresa '{name}' não cadastrada. Cadastre na aba Empresas antes.")
    return c

# ---------------- Base de dados ----------------
def _base_values(body: BaseIn, user):
    problems = order_problems(body.dates, body.product_name or body.molecule)
    if problems:
        raise HTTPException(400, " | ".join(problems))
    comp = _company_ok(body.company)
    dates = {k: v.model_dump() for k, v in body.dates.items()}
    return (body.area, comp, body.product_name.strip(), body.molecule.strip(), body.product_type, body.form,
            body.priority, json.dumps(dates, ensure_ascii=False), int(body.confirmed), int(body.include),
            body.source.strip(), body.notes.strip(), user["name"], now())

@app.get("/api/base")
def list_base(area: Optional[str] = None, user=Depends(current_user)):
    rows = engine.base_rows()
    return [r for r in rows if r["area"] == area] if area else rows

@app.post("/api/base")
def add_base(body: BaseIn, user=Depends(require("admin", "editor"))):
    v = _base_values(body, user)
    bid = db.run("""INSERT INTO market_products(area,company,product_name,molecule,product_type,form,priority,dates_json,
                    confirmed,include,source,notes,updated_by,updated_at,created_by)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id""", v + (user["name"],))
    audit(user, "create", "base", bid, f"{v[1]} {v[3]}")
    return {"id": bid}

@app.put("/api/base/{bid}")
def upd_base(bid: int, body: BaseIn, user=Depends(require("admin", "editor"))):
    v = _base_values(body, user)
    n = db.run("""UPDATE market_products SET area=?,company=?,product_name=?,molecule=?,product_type=?,form=?,priority=?,
                  dates_json=?,confirmed=?,include=?,source=?,notes=?,updated_by=?,updated_at=? WHERE id=?""", v + (bid,))
    if not n:
        raise HTTPException(404, "Produto não encontrado na base")
    audit(user, "update", "base", bid, f"{v[1]} {v[3]}")
    return {"ok": True}

@app.put("/api/base/{bid}/flags")
def base_flags(bid: int, confirmed: bool, include: bool, user=Depends(require("admin", "editor"))):
    db.run("UPDATE market_products SET confirmed=?, include=?, updated_by=?, updated_at=? WHERE id=?",
           (int(confirmed), int(include), user["name"], now(), bid))
    audit(user, "flags", "base", bid, f"confirmed={confirmed} include={include}")
    return {"ok": True}

@app.delete("/api/base/{bid}")
def del_base(bid: int, user=Depends(require("admin", "editor"))):
    db.run("DELETE FROM market_products WHERE id=?", (bid,))
    audit(user, "delete", "base", bid)
    return {"ok": True}

@app.post("/api/base/from-timeline")
def base_from_timeline(body: RowToBaseIn, user=Depends(require("admin", "editor"))):
    """Salva uma linha da timeline na base. Se o produto já existe (área + empresa + molécula + produto), atualiza as datas."""
    r = body.row
    comp = _company_ok(r.company)
    dates = {k: v for k, v in r.dates.items() if k != "lancamento_min"}
    found = None
    for x in engine.base_rows():
        if x["area"] == body.area and engine.norm(x["company"]) == engine.norm(comp) \
                and engine.norm(x["molecule"]) == engine.norm(body.molecule) \
                and engine.norm(x["product_name"]) == engine.norm(r.brand):
            found = x
            break
    merged = {**(found["dates"] if found else {}), **{k: v.model_dump() for k, v in dates.items()}}
    base = BaseIn(area=body.area, company=comp, product_name=r.brand, molecule=body.molecule, product_type=r.product_type,
                  form=r.form, priority=r.priority, dates=merged,
                  confirmed=bool(found and found["confirmed"]), include=True if not found else bool(found["include"]),
                  source=(found or {}).get("source", "") or "Timeline", notes=(found or {}).get("notes", ""))
    if found:
        upd_base(found["id"], base, user)
        engine.invalidate()
        return {"id": found["id"], "updated": True}
    res = add_base(base, user)
    engine.invalidate()
    return {**res, "updated": False}

CSV_DATES = {"import_date": "importacao", "bqv_date": "bqv", "submission_date": "submissao",
             "registration_date": "deferimento", "launch_date": "lancamento"}

@app.post("/api/base/import")
async def import_base(file: UploadFile = File(...), user=Depends(require("admin", "editor"))):
    """CSV (; ou ,). Colunas: area;company;product_name;molecule;product_type;form;import_date;bqv_date;
    submission_date;registration_date;launch_date;confirmed;source. Datas AAAA-MM-DD; '~' na frente = estimada."""
    raw = (await file.read())[:2_000_000]
    text = raw.decode("utf-8-sig", errors="replace")
    sep = ";" if text.count(";") > text.count(",") else ","
    ok, errors = 0, []
    for i, row in enumerate(csv.DictReader(io.StringIO(text), delimiter=sep), start=2):
        try:
            data = {k.strip(): (v or "").strip() for k, v in row.items() if k}
            dates = {}
            for col, ev in CSV_DATES.items():
                val = data.pop(col, "")
                if val:
                    dates[ev] = {"date": val.lstrip("~").strip(), "estimated": val.startswith("~")}
            payload = {k: v for k, v in data.items() if k in BaseIn.model_fields and v != ""}
            payload["confirmed"] = data.get("confirmed", "").lower() in ("1", "sim", "true", "s")
            payload["include"] = data.get("include", "1").lower() not in ("0", "nao", "não", "false", "n")
            payload["dates"] = dates
            add_base(BaseIn(**payload), user); ok += 1
        except Exception as e:
            errors.append(f"linha {i}: {getattr(e, 'detail', None) or str(e)[:200]}")
    engine.invalidate()
    audit(user, "import", "base", None, f"{ok} linhas")
    return {"importadas": ok, "erros": errors[:50]}

# ---------------- Montagem da timeline a partir das linhas ----------------
def _row_problems(rows):
    out = []
    for i, r in enumerate(rows):
        if r.dates:
            out += order_problems(r.dates, f"Linha {i + 1} ({r.company.strip()})")
    return out

def _build_timeline(body: ManualIn):
    problems = _row_problems(body.rows)
    filled = [(i, r) for i, r in enumerate(body.rows) if r.dates]
    if not filled:
        problems.append("Informe pelo menos uma data em alguma linha.")
    if problems:
        raise HTTPException(400, " | ".join(problems[:15]))
    rows = engine._launch_rows() if body.auto_estimate else None
    products = []
    for i, r in filled:
        ds = r.dates
        p = {"id": i + 1, "company": r.company.strip(), "brand": r.brand.strip(), "product_type": r.product_type,
             "form": r.form, "priority": r.priority, "label": r.label.strip(), "presentations": r.presentations.strip(),
             "grp": r.grp, "is_libbs": int(r.is_libbs), "active": 1, "sort_order": i}
        status = lambda k: "Estimado" if ds[k].estimated else "Real"
        if body.auto_estimate:
            evs = [{"event_type": k, "date": v.date, "status": status(k), "source": "Manual"}
                   for k, v in ds.items() if k != "lancamento_min"]
            item = engine.compute_product(p, evs, body.area, rows)
            if "lancamento_min" in ds:  # o que foi digitado vale mais que o calculado
                item["points"] = [pt for pt in item["points"] if pt["type"] != "lancamento_min"]
                item["points"].append({"type": "lancamento_min", "date": ds["lancamento_min"].date,
                                       "status": status("lancamento_min"), "origin": "cadastro", "source": "Manual"})
                item["points"].sort(key=lambda x: x["date"])
        else:
            pts = sorted(({"type": k, "date": v.date, "status": status(k), "origin": "cadastro", "source": "Manual"}
                          for k, v in ds.items()), key=lambda x: x["date"])
            item = {"product": p, "points": pts, "benchmark": None, "intervals": {}, "indeferido": False}
        products.append(item)
    return {"molecule": {"name": body.title.strip(), "area": body.area}, "products": products}

def _ppt_response(body: ManualIn, user, detail):
    from .pptgen import build_ppt
    t = _build_timeline(body)
    buf = build_ppt(t, include_inactive=True, premissas=body.include_premissas)
    safe = re.sub(r"[^A-Za-z0-9_-]", "_", engine.norm(body.title)) or "Timeline"
    audit(user, "export_ppt", "timeline", None, detail)
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
                             headers={"Content-Disposition": f'attachment; filename="Timeline_{safe}.pptx"'})

@app.post("/api/manual/preview")
def manual_preview(body: ManualIn, user=Depends(current_user)):
    from .pptgen import ordered
    t = _build_timeline(body)
    t["products"] = ordered(t["products"], True)
    return t

@app.post("/api/manual/ppt")
def manual_ppt(body: ManualIn, user=Depends(current_user)):
    return _ppt_response(body, user, f"{body.title} (não salva)")

# ---------------- Timelines salvas (visíveis para toda a equipe) ----------------
SUMMARY_COLS = "id,title,area,molecule,version,created_by,created_at,updated_by,updated_at"

def _get_tl(tid):
    t = db.one("SELECT * FROM saved_timelines WHERE id=?", (tid,))
    if not t:
        raise HTTPException(404, "Timeline não encontrada (pode ter sido excluída)")
    return t

def _tl_out(t):
    out = {k: t[k] for k in SUMMARY_COLS.split(",")}
    out.update(auto_estimate=bool(t["auto_estimate"]), include_premissas=bool(t["include_premissas"]),
               rows=json.loads(t["rows_json"]))
    return out

def _tl_values(body: ManualIn):
    problems = _row_problems(body.rows)
    if problems:
        raise HTTPException(400, " | ".join(problems[:15]))
    return (body.title.strip(), body.area, body.molecule.strip(), int(body.auto_estimate), int(body.include_premissas),
            json.dumps([r.model_dump() for r in body.rows], ensure_ascii=False))

@app.get("/api/timelines")
def list_timelines(user=Depends(current_user)):
    out = []
    for t in db.all_(f"SELECT {SUMMARY_COLS}, rows_json FROM saved_timelines ORDER BY updated_at DESC"):
        rows = json.loads(t.pop("rows_json"))
        t["row_count"] = len(rows)
        t["companies"] = [r["company"] for r in rows][:6]
        out.append(t)
    return out

@app.get("/api/timelines/{tid}")
def get_timeline(tid: int, user=Depends(current_user)):
    return _tl_out(_get_tl(tid))

@app.post("/api/timelines")
def create_timeline(body: TimelineIn, user=Depends(require("admin", "editor"))):
    vals = _tl_values(body)
    ts = now()
    tid = db.run("""INSERT INTO saved_timelines(title,area,molecule,auto_estimate,include_premissas,rows_json,version,
                    created_by,created_at,updated_by,updated_at) VALUES(?,?,?,?,?,?,1,?,?,?,?) RETURNING id""",
                 vals + (user["name"], ts, user["name"], ts))
    audit(user, "create", "timeline", tid, vals[0])
    return {k: v for k, v in _tl_out(_get_tl(tid)).items() if k != "rows"}

@app.put("/api/timelines/{tid}")
def update_timeline(tid: int, body: TimelineIn, user=Depends(require("admin", "editor"))):
    cur = _get_tl(tid)
    if body.version is not None and body.version != cur["version"]:
        raise HTTPException(409, f"Esta timeline foi alterada por {cur['updated_by']} depois que você abriu. "
                                 "Copie o que precisar, volte para a lista e abra de novo antes de salvar.")
    vals = _tl_values(body)
    n = db.run("""UPDATE saved_timelines SET title=?,area=?,molecule=?,auto_estimate=?,include_premissas=?,rows_json=?,
                  version=version+1,updated_by=?,updated_at=? WHERE id=? AND version=?""",
               vals + (user["name"], now(), tid, cur["version"]))
    if not n:
        raise HTTPException(409, "Outra pessoa salvou esta timeline ao mesmo tempo. Abra de novo antes de salvar.")
    audit(user, "update", "timeline", tid, vals[0])
    return {k: v for k, v in _tl_out(_get_tl(tid)).items() if k != "rows"}

@app.post("/api/timelines/{tid}/duplicate")
def duplicate_timeline(tid: int, user=Depends(require("admin", "editor"))):
    t = _get_tl(tid)
    title = t["title"][:70] + " (cópia)"
    ts = now()
    nid = db.run("""INSERT INTO saved_timelines(title,area,molecule,auto_estimate,include_premissas,rows_json,version,
                    created_by,created_at,updated_by,updated_at) VALUES(?,?,?,?,?,?,1,?,?,?,?) RETURNING id""",
                 (title, t["area"], t["molecule"], t["auto_estimate"], t["include_premissas"], t["rows_json"],
                  user["name"], ts, user["name"], ts))
    audit(user, "duplicate", "timeline", nid, f"de {tid}")
    return {"id": nid, "title": title}

@app.delete("/api/timelines/{tid}")
def delete_timeline(tid: int, user=Depends(require("admin", "editor"))):
    t = _get_tl(tid)
    db.run("DELETE FROM saved_timelines WHERE id=?", (tid,))
    audit(user, "delete", "timeline", tid, t["title"])
    return {"ok": True}

@app.get("/api/timelines/{tid}/ppt")
def timeline_ppt(tid: int, user=Depends(current_user)):
    t = _tl_out(_get_tl(tid))
    body = ManualIn(title=t["title"], area=t["area"], molecule=t["molecule"], auto_estimate=t["auto_estimate"],
                    include_premissas=t["include_premissas"], rows=t["rows"])
    return _ppt_response(body, user, f"{t['title']} (id {tid})")

# ---------------- Migrações únicas ----------------
def _flag(key):
    return bool(db.one("SELECT key FROM app_settings WHERE key=?", (key,)))

def _set_flag(key):
    db.run("INSERT INTO app_settings(key,value) VALUES(?,?)", (key, now()))

def _migrate_molecules():
    """Converte as moléculas da antiga aba Timelines em timelines salvas. Roda uma única vez."""
    if _flag("migrated_molecules"):
        return
    for m in db.all_("SELECT * FROM molecules ORDER BY id"):
        prods = db.all_("SELECT * FROM products WHERE molecule_id=? AND active=1", (m["id"],))
        evs = db.all_("""SELECT e.* FROM events e JOIN products p ON p.id=e.product_id
                         WHERE p.molecule_id=? ORDER BY e.date, e.id""", (m["id"],))
        by = {}
        for e in evs:
            by.setdefault(e["product_id"], []).append(e)
        key = lambda p: (1 if p["is_libbs"] else (0 if p["grp"] == "Atual" else 2), p["sort_order"], p["id"])
        rows = []
        for p in sorted(prods, key=key):
            pe = by.get(p["id"], [])
            if any(e["event_type"] == "indeferimento" for e in pe):
                continue
            dates = {}
            for e in pe:
                if e["event_type"] in LABEL and e["event_type"] not in dates:
                    dates[e["event_type"]] = {"date": e["date"][:7] + "-01", "estimated": e["status"] == "Estimado"}
            rows.append({"company": p["company"], "brand": p["brand"] or "", "product_type": p["product_type"],
                         "form": "Não informada", "priority": p["priority"], "label": p["label"] or "",
                         "presentations": p["presentations"] or "", "grp": p["grp"], "is_libbs": bool(p["is_libbs"]),
                         "dates": dates})
        if rows:
            ts = now()
            db.run("""INSERT INTO saved_timelines(title,area,molecule,auto_estimate,include_premissas,rows_json,version,
                      created_by,created_at,updated_by,updated_at) VALUES(?,?,?,1,1,?,1,?,?,?,?)""",
                   (m["name"][:80], m["area"], m["name"], json.dumps(rows[:config.MAX_TIMELINE_ROWS], ensure_ascii=False),
                    "Migração automática", ts, "Migração automática", ts))
    _set_flag("migrated_molecules")

def _migrate_base():
    """Preenche a Base de dados uma única vez: (1) lançamentos do antigo Histórico; (2) datas das timelines salvas."""
    if _flag("migrated_base_v1"):
        return
    ts, who = now(), "Migração automática"
    seen = set()
    ins = """INSERT INTO market_products(area,company,product_name,molecule,product_type,form,priority,dates_json,
             confirmed,include,source,notes,created_by,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"""
    for h in db.all_("SELECT * FROM launch_history ORDER BY id"):
        dates = {"deferimento": {"date": h["registration_date"], "estimated": False},
                 "lancamento": {"date": h["launch_date"], "estimated": False}}
        db.run(ins, (h["area"], h["company"], h["product_name"] or "", h["molecule"], h["product_type"], "Não informada",
                     "Ordinária", json.dumps(dates), h["confirmed"], h["include"], h["source"] or "",
                     h["notes"] or "", who, who, ts))
        seen.add((h["area"], engine.norm(h["company"]), engine.norm(h["molecule"]), engine.norm(h["product_name"])))
    for t in db.all_("SELECT * FROM saved_timelines ORDER BY id"):
        mol = (t["molecule"] or t["title"]).strip()
        for r in json.loads(t["rows_json"]):
            dates = {k: v for k, v in (r.get("dates") or {}).items() if k in config.ETAPAS and v.get("date")}
            if not r.get("company") or not dates:
                continue
            key = (t["area"], engine.norm(r["company"]), engine.norm(mol), engine.norm(r.get("brand", "")))
            if key in seen:
                continue
            seen.add(key)
            db.run(ins, (t["area"], r["company"], r.get("brand", ""), mol, r.get("product_type", "Genérico"),
                         r.get("form", "Não informada"), r.get("priority", "Ordinária"), json.dumps(dates), 0, 1,
                         "", f"Importado da timeline '{t['title']}'", who, who, ts))
    _set_flag("migrated_base_v1")

@app.get("/api/audit")
def audit_list(user=Depends(require("admin"))):
    return db.all_("SELECT * FROM audit_log ORDER BY id DESC LIMIT 300")

@app.api_route("/api/health", methods=["GET", "HEAD"])
def health():
    return {"ok": True}
