import csv, io, json, logging, re
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from typing import Optional, Literal, Dict, List
from fastapi import FastAPI, Depends, HTTPException, Request, UploadFile, File
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import StreamingResponse, JSONResponse
from pydantic import BaseModel, Field, field_validator
from . import config, db, engine, security
from .security import require, current_user

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
log = logging.getLogger("timeline")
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
    _purge_trash()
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
            and request.url.path.startswith(("/api/base", "/api/companies", "/api/trash")):
        engine.invalidate()  # base, empresas e lixeira mudam os cálculos
    resp.headers.update({"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY",
                         "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
                         "Strict-Transport-Security": "max-age=31536000; includeSubDomains"})
    return resp

@app.exception_handler(Exception)
async def unhandled(request: Request, exc: Exception):
    # Detalhe completo vai para os Logs do Render; o usuário vê só uma mensagem genérica
    log.error("Erro interno em %s %s", request.method, request.url.path, exc_info=exc)
    return JSONResponse({"detail": "Erro interno. Se continuar, avise o administrador."}, status_code=500)

def audit(user, action, entity, eid=None, detail=""):
    db.run("INSERT INTO audit_log(at,user_email,action,entity,entity_id,detail) VALUES(?,?,?,?,?,?)",
           (now(), user["email"], action, entity, eid, detail[:500]))

# ---------------- Schemas ----------------
Txt = lambda n: Field(default="", max_length=n)
AreaT = Literal[tuple(config.AREAS)]
TipoT = Literal[tuple(config.TIPOS_PRODUTO)]
FormaT = Literal[tuple(config.FORMAS)]
PrioT = Literal["Ordinária", "Prioritária"]
RoleT = Literal["admin", "editor", "leitor"]
EtapaT = Literal["importacao", "bqv", "submissao", "deferimento", "lancamento"]

def check_date(v):
    try:
        dt = date.fromisoformat(v)
    except Exception:
        raise ValueError("Data inválida (use AAAA-MM-DD, AAAA-MM ou MM/AAAA)")
    if not (2000 <= dt.year <= 2040):
        raise ValueError("Data fora do intervalo 2000–2040")
    return v

def parse_date_text(v):
    """Aceita AAAA-MM-DD, AAAA-MM, MM/AAAA e DD/MM/AAAA."""
    v = (v or "").strip()
    m = re.fullmatch(r"(\d{1,2})/(\d{4})", v)
    if m:
        v = f"{m.group(2)}-{int(m.group(1)):02d}-01"
    m = re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{4})", v)
    if m:
        v = f"{m.group(3)}-{int(m.group(2)):02d}-{int(m.group(1)):02d}"
    if re.fullmatch(r"\d{4}-\d{2}", v):
        v += "-01"
    return check_date(v)

class LoginIn(BaseModel):
    email: str = Field(max_length=120); password: str = Field(max_length=200); remember: bool = False

class UserIn(BaseModel):
    email: str = Field(max_length=120); name: str = Field(min_length=2, max_length=120)
    password: str = Field(max_length=200); role: RoleT
    @field_validator("email")
    @classmethod
    def dom(cls, v):
        v = v.strip().lower()
        if not re.fullmatch(r"[a-z0-9._%+-]+@" + re.escape(config.ALLOWED_EMAIL_DOMAIN), v):
            raise ValueError(f"Use um e-mail @{config.ALLOWED_EMAIL_DOMAIN}")
        return v

class UserUpdateIn(BaseModel):
    name: str = Field(min_length=2, max_length=120); role: RoleT

class PasswordIn(BaseModel):
    current: str = Field(max_length=200); new: str = Field(max_length=200)

class ResetPasswordIn(BaseModel):
    new: str = Field(max_length=200)

class CompanyIn(BaseModel):
    name: str = Field(min_length=2, max_length=80); aliases: str = Txt(300)

class DateIn(BaseModel):
    date: str; estimated: bool = False
    @field_validator("date")
    @classmethod
    def vdate(cls, v):
        return parse_date_text(v)

class BaseIn(BaseModel):
    area: AreaT; company: str = Field(min_length=2, max_length=80)
    product_name: str = Txt(120); molecule: str = Field(min_length=2, max_length=120)
    product_type: TipoT = "Genérico"; form: FormaT = "Não informada"; priority: PrioT = "Ordinária"
    dates: Dict[EtapaT, DateIn] = Field(default_factory=dict)
    confirmed: bool = False; include: bool = True
    source: str = Txt(200); notes: str = Txt(500)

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
    version: Optional[int] = None

class RowToBaseIn(BaseModel):
    area: AreaT; molecule: str = Field(min_length=2, max_length=120); row: ManualRow

def _ml(iso):
    return f"{iso[5:7]}/{iso[:4]}"

def order_problems(ds, name):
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

def future_warnings(rows):
    """Datas marcadas como reais, mas no futuro: só avisa, não bloqueia."""
    today = date.today().isoformat(); out = []
    for i, r in enumerate(rows):
        for k, v in r.dates.items():
            if not v.estimated and v.date > today:
                out.append(f"Linha {i + 1} ({r.company.strip()}): {LABEL[k]} em {_ml(v.date)} está marcada como real, "
                           "mas é uma data futura. Marque \"Estimado\" se for previsão.")
    return out

# ---------------- Auth ----------------
@app.post("/api/auth/login")
def login(body: LoginIn, request: Request):
    key = f"{body.email.strip().lower()}|{security.client_ip(request)}"
    security.check_rate(key)
    u = db.one("SELECT * FROM users WHERE email=?", (body.email.strip().lower(),))
    if not u or not u["active"] or not security.verify_password(body.password, u["password_hash"]):
        security.register_fail(key)
        raise HTTPException(401, "E-mail ou senha inválidos")
    security.clear_fails(key)
    return {"token": security.create_token(u, body.remember),
            "user": {"id": u["id"], "name": u["name"], "email": u["email"], "role": u["role"],
                     "must_change_password": bool(u["must_change_password"])}}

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
    db.run("UPDATE users SET password_hash=?, token_version=token_version+1, must_change_password=0 WHERE id=?",
           (security.hash_password(body.new), user["id"]))
    audit(user, "password", "user", user["id"])
    fresh = db.one("SELECT * FROM users WHERE id=?", (user["id"],))
    return {"ok": True, "token": security.create_token(fresh, user.get("remember", False))}

@app.post("/api/auth/logout-all")
def logout_all(user=Depends(current_user)):
    db.run("UPDATE users SET token_version=token_version+1 WHERE id=?", (user["id"],))
    audit(user, "logout_all", "user", user["id"])
    return {"ok": True}

# ---------------- Usuários (admin) ----------------
@app.get("/api/users")
def list_users(user=Depends(require("admin"))):
    return db.all_("SELECT id,email,name,role,active,created_at,must_change_password FROM users ORDER BY name")

@app.post("/api/users")
def create_user(body: UserIn, user=Depends(require("admin"))):
    security.validate_password_policy(body.password)
    if db.one("SELECT id FROM users WHERE email=?", (body.email,)):
        raise HTTPException(409, "E-mail já cadastrado")
    uid = db.run("""INSERT INTO users(email,name,password_hash,role,active,created_at,must_change_password)
                    VALUES(?,?,?,?,1,?,1) RETURNING id""",
                 (body.email, body.name.strip(), security.hash_password(body.password), body.role, now()))
    audit(user, "create", "user", uid, body.email)
    return {"id": uid}

@app.put("/api/users/{uid}")
def update_user(uid: int, body: UserUpdateIn, user=Depends(require("admin"))):
    if uid == user["id"] and body.role != "admin":
        raise HTTPException(400, "Você não pode tirar o seu próprio perfil de administrador")
    n = db.run("UPDATE users SET name=?, role=? WHERE id=?", (body.name.strip(), body.role, uid))
    if not n:
        raise HTTPException(404, "Usuário não encontrado")
    audit(user, "role", "user", uid, f"{body.name} / {body.role}")
    return {"ok": True}

@app.put("/api/users/{uid}/active")
def toggle_user(uid: int, active: bool, user=Depends(require("admin"))):
    if uid == user["id"]:
        raise HTTPException(400, "Você não pode desativar a si mesmo")
    db.run("UPDATE users SET active=?, token_version=token_version+1 WHERE id=?", (int(active), uid))
    audit(user, "active" if active else "deactivate", "user", uid)
    return {"ok": True}

@app.put("/api/users/{uid}/password")
def reset_user_password(uid: int, body: ResetPasswordIn, user=Depends(require("admin"))):
    """Senha temporária para quem esqueceu: desconecta a pessoa e exige troca no próximo acesso."""
    if uid == user["id"]:
        raise HTTPException(400, "Para trocar a sua própria senha use Conta → Alterar senha")
    target = db.one("SELECT id, email FROM users WHERE id=?", (uid,))
    if not target:
        raise HTTPException(404, "Usuário não encontrado")
    security.validate_password_policy(body.new)
    db.run("UPDATE users SET password_hash=?, token_version=token_version+1, must_change_password=1 WHERE id=?",
           (security.hash_password(body.new), uid))
    audit(user, "reset_password", "user", uid, target["email"])
    return {"ok": True}

# ---------------- Metadados e empresas ----------------
@app.get("/api/meta")
def meta(user=Depends(current_user)):
    return {"areas": config.AREAS, "tipos": config.TIPOS_PRODUTO, "formas": config.FORMAS,
            "prioridades": config.PRIORIDADES, "grupos": config.GRUPOS, "max_rows": config.MAX_TIMELINE_ROWS,
            "janela_max": config.JANELA_HIST_MAX_MESES, "trash_days": config.TRASH_DAYS,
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
def base_key(area, company, molecule, product_name):
    """Um produto é único por área + empresa + molécula + produto."""
    return (area, engine.norm(engine.canonical_company(company)), engine.norm(molecule), engine.norm(product_name))

def find_base(key, ignore_id=None):
    for x in engine.base_rows():
        if x["id"] != ignore_id and base_key(x["area"], x["company"], x["molecule"], x["product_name"]) == key:
            return x
    return None

def _write_base(body: BaseIn, user, bid=None):
    problems = order_problems(body.dates, body.product_name or body.molecule)
    if problems:
        raise HTTPException(400, " | ".join(problems))
    comp = _company_ok(body.company)
    dates = json.dumps({k: v.model_dump() for k, v in body.dates.items()}, ensure_ascii=False)
    v = (body.area, comp, body.product_name.strip(), body.molecule.strip(), body.product_type, body.form, body.priority,
         dates, int(body.confirmed), int(body.include), body.source.strip(), body.notes.strip(), user["name"], now())
    if bid:
        n = db.run("""UPDATE market_products SET area=?,company=?,product_name=?,molecule=?,product_type=?,form=?,priority=?,
                      dates_json=?,confirmed=?,include=?,source=?,notes=?,updated_by=?,updated_at=?
                      WHERE id=? AND deleted_at IS NULL""", v + (bid,))
        if not n:
            raise HTTPException(404, "Produto não encontrado na base")
        return bid
    return db.run("""INSERT INTO market_products(area,company,product_name,molecule,product_type,form,priority,dates_json,
                     confirmed,include,source,notes,updated_by,updated_at,created_by)
                     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id""", v + (user["name"],))

DUP_MSG = "Este produto já está na base (mesma área, empresa, molécula e produto). Use \"editar\" na linha existente."

@app.get("/api/base")
def list_base(area: Optional[str] = None, user=Depends(current_user)):
    rows = engine.base_rows()
    return [r for r in rows if r["area"] == area] if area else rows

@app.post("/api/base")
def add_base(body: BaseIn, user=Depends(require("admin", "editor"))):
    if find_base(base_key(body.area, body.company, body.molecule, body.product_name)):
        raise HTTPException(409, DUP_MSG)
    bid = _write_base(body, user)
    audit(user, "create", "base", bid, f"{body.company} {body.molecule}")
    return {"id": bid}

@app.put("/api/base/{bid}")
def upd_base(bid: int, body: BaseIn, user=Depends(require("admin", "editor"))):
    if find_base(base_key(body.area, body.company, body.molecule, body.product_name), ignore_id=bid):
        raise HTTPException(409, DUP_MSG)
    _write_base(body, user, bid)
    audit(user, "update", "base", bid, f"{body.company} {body.molecule}")
    return {"ok": True}

@app.put("/api/base/{bid}/flags")
def base_flags(bid: int, confirmed: bool, include: bool, user=Depends(require("admin", "editor"))):
    db.run("UPDATE market_products SET confirmed=?, include=?, updated_by=?, updated_at=? WHERE id=? AND deleted_at IS NULL",
           (int(confirmed), int(include), user["name"], now(), bid))
    audit(user, "flags", "base", bid, f"confirmed={confirmed} include={include}")
    return {"ok": True}

@app.delete("/api/base/{bid}")
def del_base(bid: int, user=Depends(require("admin", "editor"))):
    n = db.run("UPDATE market_products SET deleted_at=?, deleted_by=? WHERE id=? AND deleted_at IS NULL", (now(), user["name"], bid))
    if not n:
        raise HTTPException(404, "Produto não encontrado na base")
    audit(user, "delete", "base", bid)
    return {"ok": True}

@app.post("/api/base/from-timeline")
def base_from_timeline(body: RowToBaseIn, user=Depends(require("admin", "editor"))):
    """Salva uma linha da timeline na base. Se o produto já existe, só atualiza as datas."""
    r = body.row
    comp = _company_ok(r.company)
    found = find_base(base_key(body.area, comp, body.molecule, r.brand))
    dates = {k: v.model_dump() for k, v in r.dates.items() if k != "lancamento_min"}
    merged = {**(found["dates"] if found else {}), **dates}
    base = BaseIn(area=body.area, company=comp, product_name=r.brand, molecule=body.molecule, product_type=r.product_type,
                  form=r.form if (r.form != "Não informada" or not found) else found["form"], priority=r.priority,
                  dates=merged, confirmed=bool(found and found["confirmed"]), include=bool(found["include"]) if found else True,
                  source=(found or {}).get("source") or "Timeline", notes=(found or {}).get("notes") or "")
    bid = _write_base(base, user, found["id"] if found else None)
    engine.invalidate()
    audit(user, "update" if found else "create", "base", bid, f"{comp} {body.molecule} (da timeline)")
    return {"id": bid, "updated": bool(found)}

CSV_DATES = {"import_date": "importacao", "bqv_date": "bqv", "submission_date": "submissao",
             "registration_date": "deferimento", "launch_date": "lancamento"}

from fastapi import Form
from fastapi.responses import Response
from .csv_import import read_rows, TEMPLATE_HEADER

@app.get("/api/base/import/template")
def import_template(user=Depends(current_user)):
    """Modelo de CSV para baixar na tela de importação (abre direto no Excel)."""
    ex = ["SNC", "Aché", "OSAMY", "Lacosamida", "Similar", "Comprimido revestido", "03/2024", "~10/2024", "",
          "11/08/2025", "ago/26", "sim", "PMB"]
    body = "\ufeff" + ";".join(TEMPLATE_HEADER) + "\r\n" + ";".join(ex) + "\r\n"
    return Response(body.encode("utf-8"), media_type="text/csv; charset=utf-8",
                    headers={"Content-Disposition": 'attachment; filename="modelo_base_de_dados.csv"'})

@app.post("/api/base/import")
async def import_base(file: UploadFile = File(...), area: str = Form(""), product_type: str = Form(""),
                      form: str = Form(""), confirmed: bool = Form(False), source: str = Form(""),
                      dry_run: bool = Form(False), user=Depends(require("admin", "editor"))):
    """CSV flexível (modelo do sistema ou planilha da equipe em português).
    Produto que já existe (área + empresa + molécula + produto) é ATUALIZADO, não duplicado.
    dry_run=true só confere o arquivo, sem gravar nada."""
    raw = (await file.read())[:2_000_000]
    defaults = {"area": area if area in config.AREAS else "", "product_type": product_type if product_type in config.TIPOS_PRODUTO else "",
                "form": form if form in config.FORMAS else "", "confirmed": confirmed, "source": source[:200]}
    try:
        rows, errors, skipped, known, ignored = read_rows(raw, defaults, config.AREAS, config.TIPOS_PRODUTO, config.FORMAS)
    except ValueError as e:
        raise HTTPException(400, str(e))
    idx = {base_key(x["area"], x["company"], x["molecule"], x["product_name"]): x for x in engine.base_rows()}
    new, upd, preview = 0, 0, []
    for line, p in rows:
        try:
            key = base_key(p["area"], p["company"], p["molecule"], p["product_name"])
            ex = idx.get(key)
            if ex:  # mescla: datas novas por cima das antigas; mantém o que o arquivo não trouxe
                merged = {**p, "dates": {**ex["dates"], **p["dates"]}, "confirmed": bool(ex["confirmed"]) or p["confirmed"],
                          "include": bool(ex["include"]), "source": p["source"] or ex.get("source") or "",
                          "notes": p["notes"] or ex.get("notes") or ""}
                for k in ("form", "product_type"):
                    if not defaults.get(k) and p[k] in ("Não informada", "Genérico") and ex.get(k):
                        merged[k] = ex[k]  # não sobrescreve com valor padrão
                body = BaseIn(**merged)
                if not dry_run:
                    _write_base(body, user, ex["id"])
                upd += 1
            else:
                body = BaseIn(**p)
                if not dry_run:
                    _write_base(body, user)
                new += 1
            idx[key] = {"id": ex["id"] if ex else -line, **body.model_dump(exclude={"dates"}),
                        "dates": {k: v.model_dump() for k, v in body.dates.items()}}
            if len(preview) < 8:
                preview.append({"linha": line, "acao": "atualizar" if ex else "novo", "empresa": body.company,
                                "produto": body.product_name, "molecula": body.molecule, "area": body.area,
                                "datas": {k: v.date for k, v in body.dates.items()}})
        except HTTPException as e:
            errors.append(f"linha {line}: {e.detail}")
        except Exception as e:  # validação do pydantic: mensagem curta e em português
            msg = str(e).split("\n")
            errors.append(f"linha {line}: {msg[1].strip() if len(msg) > 1 else msg[0]} → {msg[2].strip()[:120] if len(msg) > 2 else ''}")
    errors.sort(key=lambda e: int(re.search(r"\d+", e).group()))
    if not dry_run:
        engine.invalidate()
        audit(user, "import", "base", None, f"{new} novos, {upd} atualizados, {len(errors)} erros")
    return {"importadas": new, "atualizadas": upd, "ignoradas": skipped, "erros": errors[:50],
            "colunas_reconhecidas": known, "colunas_ignoradas": ignored, "previa": preview, "simulacao": dry_run}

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
                mn = ds["lancamento_min"].date
                item["points"] = [pt for pt in item["points"] if pt["type"] != "lancamento_min"]
                item["points"].append({"type": "lancamento_min", "date": mn, "status": status("lancamento_min"),
                                       "origin": "cadastro", "source": "Manual"})
                for pt in item["points"]:  # lançamento calculado nunca antes do mínimo digitado
                    if pt["type"] == "lancamento" and pt["origin"] != "cadastro" and pt["date"] < mn:
                        pt["date"] = mn
                        pt["origin"] += " · ajustado para não ficar antes do lançamento mínimo"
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
    t["warnings"] = future_warnings(body.rows)
    return t

@app.post("/api/manual/ppt")
def manual_ppt(body: ManualIn, user=Depends(current_user)):
    return _ppt_response(body, user, f"{body.title} (não salva)")

# ---------------- Timelines salvas (visíveis para toda a equipe) ----------------
SUMMARY_COLS = "id,title,area,molecule,version,created_by,created_at,updated_by,updated_at"

def _get_tl(tid):
    t = db.one("SELECT * FROM saved_timelines WHERE id=? AND deleted_at IS NULL", (tid,))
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
    for t in db.all_(f"SELECT {SUMMARY_COLS}, rows_json FROM saved_timelines WHERE deleted_at IS NULL ORDER BY updated_at DESC"):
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
                  version=version+1,updated_by=?,updated_at=? WHERE id=? AND version=? AND deleted_at IS NULL""",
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
    db.run("UPDATE saved_timelines SET deleted_at=?, deleted_by=? WHERE id=?", (now(), user["name"], tid))
    audit(user, "delete", "timeline", tid, t["title"])
    return {"ok": True}

@app.get("/api/timelines/{tid}/ppt")
def timeline_ppt(tid: int, user=Depends(current_user)):
    t = _tl_out(_get_tl(tid))
    body = ManualIn(title=t["title"], area=t["area"], molecule=t["molecule"], auto_estimate=t["auto_estimate"],
                    include_premissas=t["include_premissas"], rows=t["rows"])
    return _ppt_response(body, user, f"{t['title']} (id {tid})")

# ---------------- Lixeira (30 dias) ----------------
TRASH = {"timelines": "saved_timelines", "base": "market_products"}

@app.get("/api/trash")
def list_trash(user=Depends(require("admin", "editor"))):
    tl = db.all_("SELECT id,title,area,molecule,deleted_at,deleted_by FROM saved_timelines WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC")
    bs = db.all_("""SELECT id,area,company,product_name,molecule,deleted_at,deleted_by FROM market_products
                    WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC""")
    return {"days": config.TRASH_DAYS, "timelines": tl, "base": bs}

@app.post("/api/trash/{kind}/{iid}/restore")
def restore_trash(kind: Literal["timelines", "base"], iid: int, user=Depends(require("admin", "editor"))):
    row = db.one(f"SELECT * FROM {TRASH[kind]} WHERE id=? AND deleted_at IS NOT NULL", (iid,))
    if not row:
        raise HTTPException(404, "Item não está na lixeira")
    if kind == "base" and find_base(base_key(row["area"], row["company"], row["molecule"], row["product_name"])):
        raise HTTPException(409, "Já existe um produto igual ativo na base. Edite o existente ou exclua-o antes de restaurar.")
    db.run(f"UPDATE {TRASH[kind]} SET deleted_at=NULL, deleted_by=NULL WHERE id=?", (iid,))
    audit(user, "restore", "timeline" if kind == "timelines" else "base", iid)
    return {"ok": True}

@app.delete("/api/trash/{kind}/{iid}")
def purge_item(kind: Literal["timelines", "base"], iid: int, user=Depends(require("admin"))):
    n = db.run(f"DELETE FROM {TRASH[kind]} WHERE id=? AND deleted_at IS NOT NULL", (iid,))
    if not n:
        raise HTTPException(404, "Item não está na lixeira")
    audit(user, "purge", "timeline" if kind == "timelines" else "base", iid)
    return {"ok": True}

def _purge_trash():
    cutoff = (datetime.now(timezone.utc) - timedelta(days=config.TRASH_DAYS)).isoformat(timespec="seconds")
    for table in TRASH.values():
        db.run(f"DELETE FROM {table} WHERE deleted_at IS NOT NULL AND deleted_at < ?", (cutoff,))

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
    """Preenche a Base de dados uma única vez: lançamentos do antigo Histórico + datas das timelines salvas."""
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

# ---------------- Atividade (log de auditoria) ----------------
@app.get("/api/audit")
def audit_list(limit: int = 500, user=Depends(require("admin"))):
    return db.all_("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", (max(1, min(limit, 2000)),))

@app.api_route("/api/health", methods=["GET", "HEAD"])
def health():
    return {"ok": True}
