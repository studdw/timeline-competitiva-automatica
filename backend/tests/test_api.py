import os
os.environ["DATABASE_URL"] = "sqlite:///./test_timeline.db"
os.environ["SEED_DEMO"] = "true"
if os.path.exists("test_timeline.db"):
    os.remove("test_timeline.db")
import jwt, pytest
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
    assert c.get("/api/timelines").status_code == 401

def test_usuarios(c):
    h = login(c)
    for e, n, p, r in [("leitor", "Leitor Teste", "Leitor12345", "leitor"), ("editor", "Editor Teste", "Editor12345", "editor")]:
        assert c.post("/api/users", headers=h, json={"email": f"{e}@libbs.com.br", "name": n, "password": p, "role": r}).status_code == 200

def test_mantenha_conectado(c):
    curto = jwt.decode(tok(c), config.SECRET_KEY, algorithms=["HS256"])
    longo = jwt.decode(tok(c, remember=True), config.SECRET_KEY, algorithms=["HS256"])
    assert (curto["exp"] - curto["iat"]) == 8 * 3600
    assert (longo["exp"] - longo["iat"]) == 30 * 86400
    assert c.get("/api/auth/me", headers=H(tok(c, remember=True))).json()["remember"] is True

def test_migracao_brexpiprazol(c):
    lst = c.get("/api/timelines", headers=login(c)).json()
    brex = next(t for t in lst if t["title"] == "Brexpiprazol")
    t = c.get(f"/api/timelines/{brex['id']}", headers=login(c)).json()
    comps = [r["company"] for r in t["rows"]]
    assert comps == ["EMS", "Hypera", "Libbs", "Prati"]          # Atual -> Libbs -> Próximos, sem indeferidos
    assert t["rows"][0]["dates"]["bqv"]["date"] == "2025-06"      # 1ª BQV, em mês/ano
    assert t["rows"][2]["dates"]["lancamento"]["estimated"] is True
    assert t["auto_estimate"] is True
    # migração roda uma vez só: excluir e reiniciar não recria
    from app.main import _migrate_molecules
    c.delete(f"/api/timelines/{brex['id']}", headers=login(c)); _migrate_molecules()
    assert not any(x["title"] == "Brexpiprazol" for x in c.get("/api/timelines", headers=login(c)).json())

BODY = {"title": "Teste", "area": "SNC", "auto_estimate": False, "include_premissas": True, "rows": [
    {"company": "EMS", "label": "1º Genérico", "dates": {"importacao": {"date": "2023-05"}, "submissao": {"date": "2025-09"}}},
    {"company": "Libbs", "is_libbs": True, "dates": {"deferimento": {"date": "2028-05", "estimated": True}}},
    {"company": "Sem datas ainda", "dates": {}}]}

def test_crud_e_versao(c):
    h = login(c, "editor@libbs.com.br", "Editor12345")
    r = c.post("/api/timelines", headers=h, json=BODY); assert r.status_code == 200, r.text
    tid, v = r.json()["id"], r.json()["version"]
    assert r.json()["created_by"] == "Editor Teste" and v == 1
    t = c.get(f"/api/timelines/{tid}", headers=h).json()
    assert len(t["rows"]) == 3 and t["rows"][0]["dates"]["importacao"]["date"] == "2023-05-01"
    up = c.put(f"/api/timelines/{tid}", headers=h, json={**BODY, "title": "Teste 2", "version": v})
    assert up.status_code == 200 and up.json()["version"] == 2
    old = c.put(f"/api/timelines/{tid}", headers=h, json={**BODY, "version": 1})   # versão velha
    assert old.status_code == 409 and "Editor Teste" in old.json()["detail"]
    d = c.post(f"/api/timelines/{tid}/duplicate", headers=h).json()
    assert d["title"] == "Teste 2 (cópia)"
    lst = c.get("/api/timelines", headers=login(c)).json()            # outro usuário vê tudo
    assert {tid, d["id"]} <= {x["id"] for x in lst}
    assert next(x for x in lst if x["id"] == tid)["row_count"] == 3
    p = c.get(f"/api/timelines/{tid}/ppt", headers=login(c, "leitor@libbs.com.br", "Leitor12345"))
    assert p.status_code == 200 and p.content[:2] == b"PK"
    assert c.delete(f"/api/timelines/{d['id']}", headers=h).status_code == 200
    assert c.get(f"/api/timelines/{d['id']}", headers=h).status_code == 404

def test_leitor_so_ve(c):
    h = login(c, "leitor@libbs.com.br", "Leitor12345")
    assert c.post("/api/timelines", headers=h, json=BODY).status_code == 403
    assert c.post("/api/manual/preview", headers=h, json=BODY).status_code == 200
    tid = c.get("/api/timelines", headers=h).json()[0]["id"]
    assert c.put(f"/api/timelines/{tid}", headers=h, json=BODY).status_code == 403
    assert c.delete(f"/api/timelines/{tid}", headers=h).status_code == 403
    assert c.post(f"/api/timelines/{tid}/duplicate", headers=h).status_code == 403

def test_validacao_ao_salvar(c):
    h = login(c, "editor@libbs.com.br", "Editor12345")
    bad = {**BODY, "rows": [{"company": "X", "dates": {"submissao": {"date": "2026-05"}, "importacao": {"date": "2027-01"}}}]}
    r = c.post("/api/timelines", headers=h, json=bad)
    assert r.status_code == 400 and "Linha 1" in r.json()["detail"]
    assert c.post("/api/manual/preview", headers=h, json={**BODY, "rows": [{"company": "X", "dates": {}}]}).status_code == 400

def test_preview_auto(c):
    r = c.post("/api/manual/preview", headers=login(c), json={**BODY, "auto_estimate": True}).json()
    ems = next(p for p in r["products"] if p["product"]["company"] == "EMS")
    assert any(pt["type"] == "deferimento" and pt["status"] == "Estimado" for pt in ems["points"])
    assert [p["product"]["company"] for p in r["products"]] == ["EMS", "Libbs"]  # linha sem datas é ignorada

def test_trocar_senha_derruba_outras_sessoes(c):
    t_antigo = tok(c, "editor@libbs.com.br", "Editor12345")
    r = c.post("/api/auth/password", headers=H(t_antigo), json={"current": "Editor12345", "new": "Editor12345"})
    assert r.status_code == 400
    r = c.post("/api/auth/password", headers=H(t_antigo), json={"current": "Editor12345", "new": "NovaSenha123"})
    assert r.status_code == 200
    assert c.get("/api/auth/me", headers=H(t_antigo)).status_code == 401
    assert c.get("/api/auth/me", headers=H(r.json()["token"])).status_code == 200

def test_sair_de_todos(c):
    t1, t2 = tok(c, remember=True), tok(c)
    assert c.post("/api/auth/logout-all", headers=H(t1)).status_code == 200
    assert c.get("/api/auth/me", headers=H(t1)).status_code == 401
    assert c.get("/api/auth/me", headers=H(t2)).status_code == 401
    assert c.get("/api/auth/me", headers=login(c)).status_code == 200

def test_desativar_usuario_derruba(c):
    h = login(c)
    t = tok(c, "leitor@libbs.com.br", "Leitor12345", remember=True)
    uid = next(u["id"] for u in c.get("/api/users", headers=h).json() if u["email"] == "leitor@libbs.com.br")
    c.put(f"/api/users/{uid}/active?active=false", headers=h)
    assert c.get("/api/auth/me", headers=H(t)).status_code == 401

def test_benchmarks_e_historico(c):
    b = c.get("/api/benchmarks", headers=login(c)).json()
    assert any(r["company"] == "EMS" for r in b["by_company"])
