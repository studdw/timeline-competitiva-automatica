import os
os.environ["DATABASE_URL"] = "sqlite:///./test_timeline.db"
os.environ["SEED_DEMO"] = "true"
if os.path.exists("test_timeline.db"):
    os.remove("test_timeline.db")
import io, jwt, pytest
from fastapi.testclient import TestClient
from app.main import app
from app import config

@pytest.fixture(scope="module")
def c():
    with TestClient(app) as client:
        yield client

def tok(c, email="admin@libbs.com.br", pw="Admin12345Dev", remember=False):
    r = c.post("/api/auth/login", json={"email": email, "password": pw, "remember": remember})
    assert r.status_code == 200, r.text
    return r.json()["token"]
H = lambda t: {"Authorization": f"Bearer {t}"}
def login(c, *a, **k):
    return H(tok(c, *a, **k))

def test_health_e_bloqueio(c):
    assert c.head("/api/health").status_code == 200
    assert c.get("/api/base").status_code == 401

def test_usuarios(c):
    h = login(c)
    for e, n, p, r in [("leitor", "Leitor Teste", "Leitor12345", "leitor"), ("editor", "Editor Teste", "Editor12345", "editor")]:
        assert c.post("/api/users", headers=h, json={"email": f"{e}@libbs.com.br", "name": n, "password": p, "role": r}).status_code == 200

def test_meta_tem_ginecologia_e_formas(c):
    m = c.get("/api/meta", headers=login(c)).json()
    assert "Ginecologia" in m["areas"] and "Comprimido revestido" in m["formas"]

def test_mantenha_conectado(c):
    longo = jwt.decode(tok(c, remember=True), config.SECRET_KEY, algorithms=["HS256"])
    assert (longo["exp"] - longo["iat"]) == 30 * 86400

def test_migracao_base(c):
    rows = c.get("/api/base", headers=login(c)).json()
    hist = [r for r in rows if r["source"] == "planilha"]
    assert len(hist) == 6 and hist[0]["form"] == "Não informada"
    assert hist[0]["dates"]["deferimento"]["estimated"] is False
    tor = next(r for r in rows if r["company"] == "Torrent")          # veio da timeline migrada
    assert tor["molecule"] == "Brexpiprazol" and tor["dates"]["importacao"]["date"] == "2025-07-01"
    lib = next(r for r in rows if r["company"] == "Libbs")
    assert lib["dates"]["deferimento"]["estimated"] is True           # mantém "estimado"
    tl = c.get("/api/timelines", headers=login(c)).json()
    assert tl[0]["molecule"] == "Brexpiprazol"

def test_base_crud_e_validacao(c):
    h = login(c, "editor@libbs.com.br", "Editor12345")
    body = {"area": "Ginecologia", "company": "EMS", "product_name": "Produto G", "molecule": "Dienogeste",
            "form": "Comprimido", "dates": {"importacao": {"date": "2022-01-10"}, "bqv": {"date": "2022-06"},
            "deferimento": {"date": "2023-01-02"}, "lancamento": {"date": "2023-05-01", "estimated": True}}}
    r = c.post("/api/base", headers=h, json=body); assert r.status_code == 200, r.text
    bid = r.json()["id"]
    row = next(x for x in c.get("/api/base?area=Ginecologia", headers=h).json() if x["id"] == bid)
    assert row["dates"]["bqv"]["date"] == "2022-06-01" and row["created_by"] == "Editor Teste"
    bad = {**body, "dates": {"submissao": {"date": "2024-01-01"}, "importacao": {"date": "2025-01-01"}}}
    assert c.post("/api/base", headers=h, json=bad).status_code == 400
    assert c.post("/api/base", headers=h, json={**body, "company": "Fantasma"}).status_code == 400
    assert c.post("/api/base", headers=h, json={**body, "form": "Inventada"}).status_code == 422
    assert c.put(f"/api/base/{bid}", headers=h, json={**body, "form": "Cápsula"}).status_code == 200
    assert c.put(f"/api/base/{bid}/flags?confirmed=true&include=false", headers=h).status_code == 200
    assert c.post("/api/base", headers=login(c, "leitor@libbs.com.br", "Leitor12345"), json=body).status_code == 403
    assert c.delete(f"/api/base/{bid}", headers=h).status_code == 200

def test_import_csv(c):
    h = login(c)
    csv_txt = ("area;company;product_name;molecule;product_type;form;import_date;bqv_date;submission_date;registration_date;launch_date;confirmed;source\n"
               "Dermatologia;EMS;Creme X;Tacrolimo;Genérico;Pomada;2019-01-01;;;2020-01-01;2020-06-01;sim;PMB\n"
               "Dermatologia;EMS;Creme Y;Tacrolimo;Genérico;Pomada;;;;2020-03-01;~2021-01-01;nao;\n"
               "Dermatologia;Ninguém;Z;Tacrolimo;Genérico;Pomada;;;;2020-03-01;2020-04-01;nao;\n")
    r = c.post("/api/base/import", headers=h, files={"file": ("b.csv", csv_txt.encode(), "text/csv")}).json()
    assert r["importadas"] == 2 and len(r["erros"]) == 1
    y = next(x for x in c.get("/api/base?area=Dermatologia", headers=h).json() if x["product_name"] == "Creme Y")
    assert y["dates"]["lancamento"]["estimated"] is True and "importacao" not in y["dates"]

def test_estimativa_por_forma(c):
    h = login(c)
    for i, (d1, d2) in enumerate([("2020-01-01", "2020-04-01"), ("2021-01-01", "2021-04-01"), ("2022-01-01", "2022-04-01")]):
        c.post("/api/base", headers=h, json={"area": "Cardiometabólica", "company": "Prati", "product_name": f"P{i}",
               "molecule": f"M{i}", "form": "Comprimido revestido",
               "dates": {"deferimento": {"date": d1}, "lancamento": {"date": d2}}})
    body = {"title": "Semaglutida", "area": "Cardiometabólica", "molecule": "Semaglutida", "auto_estimate": True,
            "rows": [{"company": "Zydus", "brand": "Sema Z", "form": "Comprimido revestido", "dates": {"deferimento": {"date": "2027-01"}}}]}
    p = c.post("/api/manual/preview", headers=h, json=body).json()["products"][0]
    assert p["benchmark"]["basis"] == "Cardiometabólica · Comprimido revestido" and p["benchmark"]["mean"] == 3.0
    body["rows"][0]["form"] = "Não informada"
    p = c.post("/api/manual/preview", headers=h, json=body).json()["products"][0]
    assert p["benchmark"]["basis"] == "Cardiometabólica (todas as formas)"

def test_linha_para_base(c):
    h = login(c, "editor@libbs.com.br", "Editor12345")
    row = {"company": "Medquímica", "brand": "Sema MQ", "form": "Injetável",
           "dates": {"importacao": {"date": "2025-03"}, "lancamento_min": {"date": "2027-01"}}}
    r = c.post("/api/base/from-timeline", headers=h, json={"area": "Cardiometabólica", "molecule": "Semaglutida", "row": row}).json()
    assert r["updated"] is False
    row["dates"] = {"bqv": {"date": "2025-09", "estimated": True}}
    r2 = c.post("/api/base/from-timeline", headers=h, json={"area": "Cardiometabólica", "molecule": "Semaglutida", "row": row}).json()
    assert r2["updated"] is True and r2["id"] == r["id"]
    x = next(b for b in c.get("/api/base", headers=h).json() if b["id"] == r["id"])
    assert set(x["dates"]) == {"importacao", "bqv"}                 # mesclou, sem lançamento mínimo

BODY = {"title": "Teste", "area": "SNC", "molecule": "Teste", "auto_estimate": False, "rows": [
    {"company": "EMS", "brand": "Prod", "form": "Cápsula", "dates": {"importacao": {"date": "2023-05"}, "submissao": {"date": "2025-09"}}},
    {"company": "Sem datas", "dates": {}}]}

def test_timelines_crud(c):
    h = login(c, "editor@libbs.com.br", "Editor12345")
    r = c.post("/api/timelines", headers=h, json=BODY); assert r.status_code == 200, r.text
    tid = r.json()["id"]
    t = c.get(f"/api/timelines/{tid}", headers=h).json()
    assert t["molecule"] == "Teste" and t["rows"][0]["form"] == "Cápsula"
    assert c.put(f"/api/timelines/{tid}", headers=h, json={**BODY, "version": 1}).status_code == 200
    assert c.put(f"/api/timelines/{tid}", headers=h, json={**BODY, "version": 1}).status_code == 409
    assert c.get(f"/api/timelines/{tid}/ppt", headers=login(c, "leitor@libbs.com.br", "Leitor12345")).status_code == 200

def test_sessoes(c):
    t1 = tok(c, remember=True)
    assert c.post("/api/auth/logout-all", headers=H(t1)).status_code == 200
    assert c.get("/api/auth/me", headers=H(t1)).status_code == 401
