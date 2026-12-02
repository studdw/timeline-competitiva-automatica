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
            and request.url.path.startswith(("/api/history", "/api/companies")):
        engine.invalidate()  # só histórico/empresas mudam os benchmarks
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
AreaT = Literal["Cardiometabólica", "SNC", "Dermatologia", "Ginecologia"]
TipoT = Literal["Genérico", "Similar", "Clone", "Novo", "Inovador", "Biológico"]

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

class HistoryIn(BaseModel):
    area: AreaT; company: str = Field(min_length=2, max_length=80)
    product_name: str = Field(min_length=1, max_length=120); molecule: str = Field(min_length=2, max_length=120)
    product_type: TipoT; registration_date: str; launch_date: str; confirmed: bool = False; include: bool = True
    source: str = Txt(120); notes: str = Txt(500)
    @field_validator("registration_date", "launch_date")
    @classmethod
    def vdates(cls, v):
        return check_date(v)

# ---- Timelines (linhas digitadas) ----
ManualEv = Literal["importacao", "bqv", "submissao", "deferimento", "lancamento_min", "lancamento"]
MANUAL_LABEL = {"importacao": "1ª importação", "bqv": "BQV", "submissao": "submissão", "deferimento": "deferimento",
                "lancamento_min": "lançamento mínimo", "lancamento": "lançamento"}
MANUAL_CHAIN = ["importacao", "submissao", "deferimento", "lancamento_min", "lancamento"]

class ManualDate(BaseModel):
    date: str; estimated: bool = False
    @field_validator("date")
    @classmethod
    def vdate(cls, v):
        v = v.strip()
        if re.fullmatch(r"\d{4}-\d{2}", v):  # campo mês/ano do navegador
            v += "-01"
        return check_date(v)

class ManualRow(BaseModel):
    company: str = Field(min_length=1, max_length=80); brand: str = Txt(80)
    product_type: TipoT = "Genérico"; priority: Literal["Ordinária", "Prioritária"] = "Ordinária"
    label: str = Txt(40); presentations: str = Txt(160); grp: Literal["Atual", "Próximos"] = "Atual"
    is_libbs: bool = False
    dates: Dict[ManualEv, ManualDate] = Field(default_factory=dict)

class ManualIn(BaseModel):
    title: str = Field(min_length=2, max_length=80); area: AreaT = "SNC"
    auto_estimate: bool = False; include_premissas: bool = True
    rows: List[ManualRow] = Field(min_length=1, max_length=config.MAX_TIMELINE_ROWS)

class TimelineIn(ManualIn):
    version: Optional[int] = None  # controle de edição simultânea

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
    # troca a senha e encerra as outras sessões; devolve um token novo para este navegador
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

# ---------------- Metadados e listas ----------------
@app.get("/api/meta")
def meta(user=Depends(current_user)):
    return {"areas": config.AREAS, "tipos": config.TIPOS_PRODUTO, "prioridades": config.PRIORIDADES,
            "grupos": config.GRUPOS, "max_rows": config.MAX_TIMELINE_ROWS,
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
        raise HTTPException(400, f"Empresa '{name}' não cadastrada. Cadastre em Empresas antes.")
    return c

# ---------------- Histórico / benchmarks ----------------
@app.get("/api/history")
def history(area: Optional[str] = None, user=Depends(current_user)):
    rows = db.all_("SELECT * FROM launch_history " + ("WHERE area=? " if area else "") + "ORDER BY area, company, launch_date",
                   (area,) if area else ())
    for r in rows:
        r["months"] = round(engine.months_between(engine.d(r["registration_date"]), engine.d(r["launch_date"])), 1)
    return rows

def _ins_hist(body: HistoryIn, user):
    if body.launch_date < body.registration_date:
        raise HTTPException(400, "Lançamento antes do registro")
    comp = _company_ok(body.company)
    return db.run("""INSERT INTO launch_history(area,company,product_name,molecule,product_type,registration_date,launch_date,
                     confirmed,include,source,notes,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id""",
                  (body.area, comp, body.product_name, body.molecule, body.product_type, body.registration_date,
                   body.launch_date, int(body.confirmed), int(body.include), body.source, body.notes, now()))

@app.post("/api/history")
def add_history(body: HistoryIn, user=Depends(require("admin", "editor"))):
    hid = _ins_hist(body, user)
    audit(user, "create", "history", hid, body.product_name)
    return {"id": hid}

@app.put("/api/history/{hid}/flags")
def hist_flags(hid: int, confirmed: bool, include: bool, user=Depends(require("admin", "editor"))):
    db.run("UPDATE launch_history SET confirmed=?, include=?, updated_at=? WHERE id=?", (int(confirmed), int(include), now(), hid))
    audit(user, "flags", "history", hid, f"confirmed={confirmed} include={include}")
    return {"ok": True}

@app.delete("/api/history/{hid}")
def del_history(hid: int, user=Depends(require("admin"))):
    db.run("DELETE FROM launch_history WHERE id=?", (hid,))
    audit(user, "delete", "history", hid)
    return {"ok": True}

@app.post("/api/history/import")
async def import_history(file: UploadFile = File(...), user=Depends(require("admin", "editor"))):
    raw = (await file.read())[:1_000_000]
    text = raw.decode("utf-8-sig", errors="replace")
    sep = ";" if text.count(";") > text.count(",") else ","
    ok, errors = 0, []
    for i, row in enumerate(csv.DictReader(io.StringIO(text), delimiter=sep), start=2):
        try:
            data = {k.strip(): (v or "").strip() for k, v in row.items() if k}
            data["confirmed"] = data.get("confirmed", "").lower() in ("1", "sim", "true", "s")
            data["include"] = data.get("include", "1").lower() not in ("0", "nao", "não", "false", "n")
            _ins_hist(HistoryIn(**data), user); ok += 1
        except Exception as e:
            errors.append(f"linha {i}: {getattr(e, 'detail', None) or str(e)[:200]}")
    audit(user, "import", "history", None, f"{ok} linhas")
    return {"importadas": ok, "erros": errors[:50]}

@app.get("/api/benchmarks")
def benchmarks(user=Depends(current_user)):
    return engine.benchmark_table()

# ---------------- Montagem da timeline a partir das linhas ----------------
def _ml(iso):
    return f"{iso[5:7]}/{iso[:4]}"

def _row_problems(rows):
    problems = []
    for i, r in enumerate(rows):
        ds = r.dates
        if not ds:
            continue
        name = f"Linha {i + 1} ({r.company.strip()})"
        present = [k for k in MANUAL_CHAIN if k in ds]
        for a, b in zip(present, present[1:]):
            if ds[b].date < ds[a].date:
                problems.append(f"{name}: {MANUAL_LABEL[b]} ({_ml(ds[b].date)}) está antes de {MANUAL_LABEL[a]} ({_ml(ds[a].date)}).")
        if "bqv" in ds and "importacao" in ds and ds["bqv"].date < ds["importacao"].date:
            problems.append(f"{name}: BQV ({_ml(ds['bqv'].date)}) está antes da 1ª importação ({_ml(ds['importacao'].date)}).")
        if "bqv" in ds and "deferimento" in ds and ds["bqv"].date > ds["deferimento"].date:
            problems.append(f"{name}: BQV ({_ml(ds['bqv'].date)}) está depois do deferimento ({_ml(ds['deferimento'].date)}).")
    return problems

def _build_timeline(body: ManualIn):
    problems = _row_problems(body.rows)
    filled = [(i, r) for i, r in enumerate(body.rows) if r.dates]
    if not filled:
        problems.append("Informe pelo menos uma data em alguma linha.")
    if problems:
        raise HTTPException(400, " | ".join(problems[:15]))
    hist = engine._history_rows() if body.auto_estimate else None
    products = []
    for i, r in filled:
        ds = r.dates
        p = {"id": i + 1, "company": r.company.strip(), "brand": r.brand.strip(), "product_type": r.product_type,
             "priority": r.priority, "label": r.label.strip(), "presentations": r.presentations.strip(), "grp": r.grp,
             "is_libbs": int(r.is_libbs), "active": 1, "sort_order": i}
        status = lambda k: "Estimado" if ds[k].estimated else "Real"
        if body.auto_estimate:
            evs = [{"event_type": k, "date": v.date, "status": status(k), "source": "Manual"}
                   for k, v in ds.items() if k != "lancamento_min"]
            item = engine.compute_product(p, evs, body.area, hist)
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
SUMMARY_COLS = "id,title,area,version,created_by,created_at,updated_by,updated_at"

def _get_tl(tid):
    t = db.one("SELECT * FROM saved_timelines WHERE id=?", (tid,))
    if not t:
        raise HTTPException(404, "Timeline não encontrada (pode ter sido excluída)")
    return t

def _tl_out(t):
    rows = json.loads(t["rows_json"])
    out = {k: t[k] for k in SUMMARY_COLS.split(",")}
    out.update(auto_estimate=bool(t["auto_estimate"]), include_premissas=bool(t["include_premissas"]), rows=rows)
    return out

def _tl_values(body: ManualIn):
    problems = _row_problems(body.rows)
    if problems:
        raise HTTPException(400, " | ".join(problems[:15]))
    return (body.title.strip(), body.area, int(body.auto_estimate), int(body.include_premissas),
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
    tid = db.run("""INSERT INTO saved_timelines(title,area,auto_estimate,include_premissas,rows_json,version,
                    created_by,created_at,updated_by,updated_at) VALUES(?,?,?,?,?,1,?,?,?,?) RETURNING id""",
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
    n = db.run("""UPDATE saved_timelines SET title=?,area=?,auto_estimate=?,include_premissas=?,rows_json=?,
                  version=version+1,updated_by=?,updated_at=? WHERE id=? AND version=?""",
               vals + (user["name"], now(), tid, cur["version"]))
    if not n:
        raise HTTPException(409, "Outra pessoa salvou esta timeline ao mesmo tempo. Abra de novo antes de salvar.")
    audit(user, "update", "timeline", tid, vals[0])
    return {k: v for k, v in _tl_out(_get_tl(tid)).items() if k != "rows"}

@app.post("/api/timelines/{tid}/duplicate")
def duplicate_timeline(tid: int, user=Depends(require("admin", "editor"))):
    t = _get_tl(tid)
    title = (t["title"][:70] + " (cópia)")
    ts = now()
    nid = db.run("""INSERT INTO saved_timelines(title,area,auto_estimate,include_premissas,rows_json,version,
                    created_by,created_at,updated_by,updated_at) VALUES(?,?,?,?,?,1,?,?,?,?) RETURNING id""",
                 (title, t["area"], t["auto_estimate"], t["include_premissas"], t["rows_json"], user["name"], ts, user["name"], ts))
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
    body = ManualIn(title=t["title"], area=t["area"], auto_estimate=t["auto_estimate"],
                    include_premissas=t["include_premissas"], rows=t["rows"])
    return _ppt_response(body, user, f"{t['title']} (id {tid})")

# ---------------- Migração única: moléculas antigas -> timelines salvas ----------------
def _migrate_molecules():
    """Converte as moléculas da antiga aba Timelines em timelines salvas. Roda uma única vez."""
    if db.one("SELECT key FROM app_settings WHERE key='migrated_molecules'"):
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
                if e["event_type"] in MANUAL_LABEL and e["event_type"] not in dates:
                    dates[e["event_type"]] = {"date": e["date"][:7], "estimated": e["status"] == "Estimado"}
            rows.append({"company": p["company"], "brand": p["brand"] or "", "product_type": p["product_type"],
                         "priority": p["priority"], "label": p["label"] or "", "presentations": p["presentations"] or "",
                         "grp": p["grp"], "is_libbs": bool(p["is_libbs"]), "dates": dates})
        if rows:
            ts = now()
            db.run("""INSERT INTO saved_timelines(title,area,auto_estimate,include_premissas,rows_json,version,
                      created_by,created_at,updated_by,updated_at) VALUES(?,?,1,1,?,1,?,?,?,?)""",
                   (m["name"][:80], m["area"], json.dumps(rows[:config.MAX_TIMELINE_ROWS], ensure_ascii=False),
                    "Migração automática", ts, "Migração automática", ts))
    db.run("INSERT INTO app_settings(key,value) VALUES('migrated_molecules',?)", (now(),))

@app.get("/api/audit")
def audit_list(user=Depends(require("admin"))):
    return db.all_("SELECT * FROM audit_log ORDER BY id DESC LIMIT 300")

@app.api_route("/api/health", methods=["GET", "HEAD"])
def health():
    return {"ok": True}
