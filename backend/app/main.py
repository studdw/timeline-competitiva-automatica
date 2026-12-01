import csv, io, re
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

@asynccontextmanager
async def lifespan(_app):
    db.init()
    from . import seed
    seed.ensure_admin()
    if config.SEED_DEMO:
        seed.seed_if_empty()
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
            and not request.url.path.startswith(("/api/auth", "/api/manual")):
        engine.invalidate()
    resp.headers.update({"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
                         "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
                         "Strict-Transport-Security": "max-age=31536000; includeSubDomains"})
    return resp

@app.exception_handler(Exception)
async def unhandled(request, exc):
    return JSONResponse({"detail": "Erro interno"}, status_code=500)

now = lambda: datetime.now(timezone.utc).isoformat(timespec="seconds")
def audit(user, action, entity, eid=None, detail=""):
    db.run("INSERT INTO audit_log(at,user_email,action,entity,entity_id,detail) VALUES(?,?,?,?,?,?)",
           (now(), user["email"], action, entity, eid, detail[:500]))

# ---------------- Schemas ----------------
Txt = lambda n: Field(default="", max_length=n)
AreaT = Literal["Cardiometabólica", "SNC", "Dermatologia"]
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
    email: str = Field(max_length=120); password: str = Field(max_length=200)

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

class MoleculeIn(BaseModel):
    name: str = Field(min_length=2, max_length=80); area: AreaT; notes: str = Txt(2000)

class ProductIn(BaseModel):
    company: str = Field(min_length=2, max_length=80); brand: str = Txt(80); product_type: TipoT
    priority: Literal["Ordinária", "Prioritária"] = "Ordinária"
    label: str = Txt(40); presentations: str = Txt(160); grp: Literal["Atual", "Próximos"] = "Atual"
    is_libbs: bool = False; active: bool = True; sort_order: int = Field(default=0, ge=0, le=999); notes: str = Txt(2000)

class EventIn(BaseModel):
    event_type: Literal["importacao", "bqv", "submissao", "deferimento", "lancamento", "indeferimento"]
    date: str; status: Literal["Real", "Estimado"]
    source: Literal["LogComex", "Plataforma Brasil", "Fila Anvisa", "Consulta Anvisa", "DOU", "CMED",
                    "Cortellis", "PMB/IQVIA", "Interno Libbs", "Outro"]
    evidence_url: str = Txt(500); notes: str = Txt(1000)
    @field_validator("date")
    @classmethod
    def vdate(cls, v):
        return check_date(v)
    @field_validator("evidence_url")
    @classmethod
    def url(cls, v):
        if v and not v.startswith("https://"):
            raise ValueError("Link de evidência deve começar com https://")
        return v

class HistoryIn(BaseModel):
    area: AreaT; company: str = Field(min_length=2, max_length=80)
    product_name: str = Field(min_length=1, max_length=120); molecule: str = Field(min_length=2, max_length=120)
    product_type: TipoT; registration_date: str; launch_date: str; confirmed: bool = False; include: bool = True
    source: str = Txt(120); notes: str = Txt(500)
    @field_validator("registration_date", "launch_date")
    @classmethod
    def vdates(cls, v):
        return check_date(v)

# ---- Crie Manualmente ----
ManualEv = Literal["importacao", "bqv", "submissao", "deferimento", "lancamento_min", "lancamento"]
MANUAL_LABEL = {"importacao": "1ª importação", "bqv": "BQV", "submissao": "submissão", "deferimento": "deferimento",
                "lancamento_min": "lançamento mínimo", "lancamento": "lançamento"}

class ManualDate(BaseModel):
    date: str; estimated: bool = False
    @field_validator("date")
    @classmethod
    def vdate(cls, v):
        v = v.strip()
        if re.fullmatch(r"\d{4}-\d{2}", v):  # campo "mês/ano" do navegador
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
    rows: List[ManualRow] = Field(min_length=1, max_length=30)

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
    return {"token": security.create_token(u), "user": {"name": u["name"], "email": u["email"], "role": u["role"]}}

@app.get("/api/auth/me")
def me(user=Depends(current_user)):
    return user

@app.post("/api/auth/password")
def change_password(body: PasswordIn, user=Depends(current_user)):
    u = db.one("SELECT * FROM users WHERE id=?", (user["id"],))
    if not security.verify_password(body.current, u["password_hash"]):
        raise HTTPException(400, "Senha atual incorreta")
    security.validate_password_policy(body.new)
    db.run("UPDATE users SET password_hash=? WHERE id=?", (security.hash_password(body.new), user["id"]))
    audit(user, "password", "user", user["id"])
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
    db.run("UPDATE users SET active=? WHERE id=?", (int(active), uid))
    audit(user, "active" if active else "deactivate", "user", uid)
    return {"ok": True}

# ---------------- Metadados e listas ----------------
@app.get("/api/meta")
def meta(user=Depends(current_user)):
    return {"areas": config.AREAS, "tipos": config.TIPOS_PRODUTO, "prioridades": config.PRIORIDADES,
            "grupos": config.GRUPOS, "eventos": config.EVENTOS, "status": config.STATUS_EVENTO,
            "fontes": config.FONTES, "regras": {"dias_por_mes": config.DIAS_POR_MES,
            "meses_analise_anvisa": config.MESES_ANALISE_ANVISA, "meses_fila_cmed": config.MESES_FILA_CMED}}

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

# ---------------- Moléculas / produtos / eventos ----------------
@app.get("/api/molecules")
def molecules(area: Optional[str] = None, user=Depends(current_user)):
    if area:
        return db.all_("SELECT * FROM molecules WHERE area=? ORDER BY name", (area,))
    return db.all_("SELECT * FROM molecules ORDER BY area, name")

@app.post("/api/molecules")
def add_molecule(body: MoleculeIn, user=Depends(require("admin", "editor"))):
    if db.one("SELECT id FROM molecules WHERE lower(name)=lower(?)", (body.name.strip(),)):
        raise HTTPException(409, "Molécula já cadastrada")
    mid = db.run("INSERT INTO molecules(name,area,notes,created_at) VALUES(?,?,?,?) RETURNING id",
                 (body.name.strip(), body.area, body.notes, now()))
    audit(user, "create", "molecule", mid, body.name)
    return {"id": mid}

@app.delete("/api/molecules/{mid}")
def del_molecule(mid: int, user=Depends(require("admin"))):
    db.run("DELETE FROM events WHERE product_id IN (SELECT id FROM products WHERE molecule_id=?)", (mid,))
    db.run("DELETE FROM products WHERE molecule_id=?", (mid,))
    db.run("DELETE FROM molecules WHERE id=?", (mid,))
    audit(user, "delete", "molecule", mid)
    return {"ok": True}

@app.get("/api/molecules/{mid}/timeline")
def timeline(mid: int, user=Depends(current_user)):
    t = engine.molecule_timeline(mid)
    if not t:
        raise HTTPException(404, "Molécula não encontrada")
    return t

@app.post("/api/molecules/{mid}/products")
def add_product(mid: int, body: ProductIn, user=Depends(require("admin", "editor"))):
    if not db.one("SELECT id FROM molecules WHERE id=?", (mid,)):
        raise HTTPException(404, "Molécula não encontrada")
    comp = _company_ok(body.company)
    pid = db.run("""INSERT INTO products(molecule_id,company,brand,product_type,priority,label,presentations,grp,is_libbs,
                    active,sort_order,notes,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id""",
                 (mid, comp, body.brand, body.product_type, body.priority, body.label, body.presentations, body.grp,
                  int(body.is_libbs), int(body.active), body.sort_order, body.notes, now()))
    audit(user, "create", "product", pid, f"{comp} {body.product_type}")
    return {"id": pid}

@app.put("/api/products/{pid}")
def upd_product(pid: int, body: ProductIn, user=Depends(require("admin", "editor"))):
    comp = _company_ok(body.company)
    n = db.run("""UPDATE products SET company=?,brand=?,product_type=?,priority=?,label=?,presentations=?,grp=?,is_libbs=?,
               active=?,sort_order=?,notes=?,updated_at=? WHERE id=?""",
               (comp, body.brand, body.product_type, body.priority, body.label, body.presentations, body.grp,
                int(body.is_libbs), int(body.active), body.sort_order, body.notes, now(), pid))
    if not n:
        raise HTTPException(404, "Produto não encontrado")
    audit(user, "update", "product", pid)
    return {"ok": True}

@app.delete("/api/products/{pid}")
def del_product(pid: int, user=Depends(require("admin", "editor"))):
    db.run("DELETE FROM events WHERE product_id=?", (pid,))
    db.run("DELETE FROM products WHERE id=?", (pid,))
    audit(user, "delete", "product", pid)
    return {"ok": True}

UNIQUE_EVENTS = {"submissao", "deferimento", "lancamento", "indeferimento"}
def validate_event(pid, body: EventIn, ignore_id=None):
    evs = [e for e in db.all_("SELECT * FROM events WHERE product_id=?", (pid,)) if e["id"] != ignore_id]
    if body.event_type in UNIQUE_EVENTS and any(e["event_type"] == body.event_type for e in evs):
        raise HTTPException(400, f"Já existe '{body.event_type}' neste produto. Edite o existente.")
    if body.status == "Real" and date.fromisoformat(body.date) > date.today():
        raise HTTPException(400, "Data 'Real' não pode estar no futuro. Marque como Estimado.")
    if body.event_type == "indeferimento" and any(e["event_type"] in ("deferimento", "lancamento") for e in evs):
        raise HTTPException(400, "Produto com deferimento/lançamento não pode ter indeferimento")
    order = config.ORDEM_EVENTOS
    if body.event_type in order:
        i = order.index(body.event_type)
        for e in evs:
            if e["event_type"] not in order:
                continue
            j = order.index(e["event_type"])
            if body.event_type == "bqv" and e["event_type"] == "submissao":
                if body.date > e["date"] and not any(x["event_type"] == "bqv" and x["date"] <= e["date"] for x in evs):
                    raise HTTPException(400, f"Primeira BQV ({body.date}) não pode ser depois da submissão ({e['date']})")
                continue
            if body.event_type == "submissao" and e["event_type"] == "bqv":
                continue
            if j < i and body.date < e["date"]:
                raise HTTPException(400, f"Ordem inválida: {body.event_type} ({body.date}) antes de {e['event_type']} ({e['date']})")
            if j > i and body.date > e["date"]:
                raise HTTPException(400, f"Ordem inválida: {body.event_type} ({body.date}) depois de {e['event_type']} ({e['date']})")
        if body.event_type == "submissao":
            bqvs = sorted(e["date"] for e in evs if e["event_type"] == "bqv")
            if bqvs and bqvs[0] > body.date:
                raise HTTPException(400, f"Submissão ({body.date}) antes da primeira BQV ({bqvs[0]})")

@app.post("/api/products/{pid}/events")
def add_event(pid: int, body: EventIn, user=Depends(require("admin", "editor"))):
    if not db.one("SELECT id FROM products WHERE id=?", (pid,)):
        raise HTTPException(404, "Produto não encontrado")
    validate_event(pid, body)
    eid = db.run("""INSERT INTO events(product_id,event_type,date,status,source,evidence_url,notes,created_by,updated_at)
                    VALUES(?,?,?,?,?,?,?,?,?) RETURNING id""",
                 (pid, body.event_type, body.date, body.status, body.source, body.evidence_url, body.notes, user["email"], now()))
    audit(user, "create", "event", eid, f"{body.event_type} {body.date} {body.status}")
    return {"id": eid}

@app.put("/api/events/{eid}")
def upd_event(eid: int, body: EventIn, user=Depends(require("admin", "editor"))):
    e = db.one("SELECT * FROM events WHERE id=?", (eid,))
    if not e:
        raise HTTPException(404, "Evento não encontrado")
    validate_event(e["product_id"], body, ignore_id=eid)
    db.run("""UPDATE events SET event_type=?,date=?,status=?,source=?,evidence_url=?,notes=?,created_by=?,updated_at=?
              WHERE id=?""", (body.event_type, body.date, body.status, body.source, body.evidence_url, body.notes,
                               user["email"], now(), eid))
    audit(user, "update", "event", eid, f"{e['date']}->{body.date} {body.status}")
    return {"ok": True}

@app.delete("/api/events/{eid}")
def del_event(eid: int, user=Depends(require("admin", "editor"))):
    db.run("DELETE FROM events WHERE id=?", (eid,))
    audit(user, "delete", "event", eid)
    return {"ok": True}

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
    """CSV (; ou ,): area;company;product_name;molecule;product_type;registration_date;launch_date;confirmed;source"""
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

# ---------------- PPT de molécula cadastrada ----------------
@app.get("/api/molecules/{mid}/ppt")
def ppt(mid: int, include_inactive: bool = False, user=Depends(current_user)):
    from .pptgen import build_ppt
    t = engine.molecule_timeline(mid)
    if not t:
        raise HTTPException(404, "Molécula não encontrada")
    buf = build_ppt(t, include_inactive=include_inactive)
    safe = re.sub(r"[^A-Za-z0-9_-]", "_", engine.norm(t["molecule"]["name"]))
    audit(user, "export_ppt", "molecule", mid)
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
                             headers={"Content-Disposition": f'attachment; filename="Timeline_{safe}.pptx"'})

# ---------------- Crie Manualmente (nada é salvo no banco) ----------------
MANUAL_CHAIN = ["importacao", "submissao", "deferimento", "lancamento_min", "lancamento"]

def _ml(iso):
    return f"{iso[5:7]}/{iso[:4]}"

def _manual_timeline(body: ManualIn):
    problems, products = [], []
    hist = engine._history_rows() if body.auto_estimate else None
    for i, r in enumerate(body.rows):
        name = f"Linha {i + 1} ({r.company.strip()})"
        ds = {k: v for k, v in r.dates.items()}
        if not ds:
            problems.append(f"{name}: informe pelo menos uma data.")
            continue
        present = [k for k in MANUAL_CHAIN if k in ds]
        for a, b in zip(present, present[1:]):
            if ds[b].date < ds[a].date:
                problems.append(f"{name}: {MANUAL_LABEL[b]} ({_ml(ds[b].date)}) está antes de {MANUAL_LABEL[a]} ({_ml(ds[a].date)}).")
        if "bqv" in ds and "importacao" in ds and ds["bqv"].date < ds["importacao"].date:
            problems.append(f"{name}: BQV ({_ml(ds['bqv'].date)}) está antes da 1ª importação ({_ml(ds['importacao'].date)}).")
        if "bqv" in ds and "deferimento" in ds and ds["bqv"].date > ds["deferimento"].date:
            problems.append(f"{name}: BQV ({_ml(ds['bqv'].date)}) está depois do deferimento ({_ml(ds['deferimento'].date)}).")
        p = {"id": i + 1, "company": r.company.strip(), "brand": r.brand.strip(), "product_type": r.product_type,
             "priority": r.priority, "label": r.label.strip(), "presentations": r.presentations.strip(), "grp": r.grp,
             "is_libbs": int(r.is_libbs), "active": 1, "sort_order": i}
        status = lambda k: "Estimado" if ds[k].estimated else "Real"
        if body.auto_estimate:
            evs = [{"event_type": k, "date": v.date, "status": status(k), "source": "Manual"}
                   for k, v in ds.items() if k != "lancamento_min"]
            item = engine.compute_product(p, evs, body.area, hist)
            if "lancamento_min" in ds:  # o que foi digitado sempre vale mais que o calculado
                item["points"] = [pt for pt in item["points"] if pt["type"] != "lancamento_min"]
                item["points"].append({"type": "lancamento_min", "date": ds["lancamento_min"].date,
                                       "status": status("lancamento_min"), "origin": "cadastro", "source": "Manual"})
                item["points"].sort(key=lambda x: x["date"])
        else:
            pts = sorted(({"type": k, "date": v.date, "status": status(k), "origin": "cadastro", "source": "Manual"}
                          for k, v in ds.items()), key=lambda x: x["date"])
            item = {"product": p, "points": pts, "benchmark": None, "intervals": {}, "indeferido": False}
        products.append(item)
    if problems:
        raise HTTPException(400, " | ".join(problems[:15]))
    return {"molecule": {"name": body.title.strip(), "area": body.area}, "products": products}

@app.post("/api/manual/preview")
def manual_preview(body: ManualIn, user=Depends(current_user)):
    from .pptgen import ordered
    t = _manual_timeline(body)
    t["products"] = ordered(t["products"], True)
    return t

@app.post("/api/manual/ppt")
def manual_ppt(body: ManualIn, user=Depends(current_user)):
    from .pptgen import build_ppt
    t = _manual_timeline(body)
    buf = build_ppt(t, include_inactive=True, premissas=body.include_premissas)
    safe = re.sub(r"[^A-Za-z0-9_-]", "_", engine.norm(body.title)) or "Manual"
    audit(user, "export_ppt_manual", "manual", None, f"{body.title} ({len(body.rows)} linhas)")
    return StreamingResponse(buf, media_type="application/vnd.openxmlformats-officedocument.presentationml.presentation",
                             headers={"Content-Disposition": f'attachment; filename="Timeline_{safe}_manual.pptx"'})

@app.get("/api/audit")
def audit_list(user=Depends(require("admin"))):
    return db.all_("SELECT * FROM audit_log ORDER BY id DESC LIMIT 300")

@app.api_route("/api/health", methods=["GET", "HEAD"])
def health():
    return {"ok": True}
