import os
os.environ["DATABASE_URL"] = "sqlite:///./test_timeline.db"
os.environ["SEED_DEMO"] = "true"
if os.path.exists("test_timeline.db"):
    os.remove("test_timeline.db")
import pytest
from fastapi.testclient import TestClient
from app.main import app

@pytest.fixture(scope="module")
def c():
    with TestClient(app) as client:
        yield client

def login(c, email="admin@libbs.com.br", pw="Admin12345Dev"):
    r = c.post("/api/auth/login", json={"email": email, "password": pw})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}

def test_sem_token_bloqueia(c):
    assert c.get("/api/molecules").status_code == 401
    assert c.post("/api/manual/preview", json={}).status_code == 401

def test_health_get_e_head(c):
    assert c.get("/api/health").status_code == 200
    assert c.head("/api/health").status_code == 200

def test_login_errado_e_rate_limit(c):
    for _ in range(5):
        assert c.post("/api/auth/login", json={"email": "x@libbs.com.br", "password": "errada"}).status_code == 401
    assert c.post("/api/auth/login", json={"email": "x@libbs.com.br", "password": "errada"}).status_code == 429

def test_usuarios(c):
    h = login(c)
    assert c.post("/api/users", headers=h, json={"email": "a@gmail.com", "name": "A", "password": "Senha12345X", "role": "leitor"}).status_code == 422
    assert c.post("/api/users", headers=h, json={"email": "leitor@libbs.com.br", "name": "Leitor", "password": "Leitor12345", "role": "leitor"}).status_code == 200
    assert c.post("/api/users", headers=h, json={"email": "editor@libbs.com.br", "name": "Editor", "password": "Editor12345", "role": "editor"}).status_code == 200

def test_leitor_nao_edita(c):
    h = login(c, "leitor@libbs.com.br", "Leitor12345")
    assert c.post("/api/molecules", headers=h, json={"name": "Teste", "area": "SNC"}).status_code == 403

def test_calculo_brexpiprazol(c):
    t = c.get("/api/molecules/1/timeline", headers=login(c)).json()
    ems = next(p for p in t["products"] if p["product"]["company"] == "EMS")
    assert ems["benchmark"]["basis"] == "EMS em SNC" and ems["benchmark"]["mean"] == 10.5
    assert ems["intervals"]["submissao_deferimento_meses"] == 24.0
    tor = next(p for p in t["products"] if p["product"]["company"] == "Torrent")
    assert tor["benchmark"]["mean"] == 8.3

def test_validacoes_evento(c):
    h = login(c, "editor@libbs.com.br", "Editor12345")
    mid = c.post("/api/molecules", headers=h, json={"name": "Moléculateste", "area": "Dermatologia"}).json()["id"]
    pid = c.post(f"/api/molecules/{mid}/products", headers=h, json={"company": "neo quimica", "product_type": "Genérico"}).json()["id"]
    ev = lambda t, d, st="Real": c.post(f"/api/products/{pid}/events", headers=h, json={"event_type": t, "date": d, "status": st, "source": "DOU"})
    assert ev("submissao", "2025-01-10").status_code == 200
    assert ev("importacao", "2025-05-01").status_code == 400
    assert ev("deferimento", "2030-01-01").status_code == 400

# ---------- Crie Manualmente ----------
MANUAL = {"title": "Teste Manual", "area": "SNC", "auto_estimate": False, "include_premissas": True, "rows": [
    {"company": "Próxima SA", "grp": "Próximos", "dates": {"importacao": {"date": "2026-01"}}},
    {"company": "Libbs", "brand": "XPTO", "is_libbs": True, "label": "Libbs",
     "dates": {"submissao": {"date": "2026-05"}, "deferimento": {"date": "2028-05", "estimated": True},
               "lancamento": {"date": "2028-11", "estimated": True}}},
    {"company": "EMS", "label": "1º Genérico", "presentations": "1mg",
     "dates": {"importacao": {"date": "2023-05"}, "bqv": {"date": "2025-06-06"}, "submissao": {"date": "2025-09"}}},
]}

def test_manual_preview_ordem_e_datas(c):
    r = c.post("/api/manual/preview", headers=login(c, "leitor@libbs.com.br", "Leitor12345"), json=MANUAL)
    assert r.status_code == 200, r.text
    comps = [p["product"]["company"] for p in r.json()["products"]]
    assert comps == ["EMS", "Libbs", "Próxima SA"]  # Atual -> Libbs -> Próximos
    ems = r.json()["products"][0]
    assert [pt["date"] for pt in ems["points"]] == ["2023-05-01", "2025-06-06", "2025-09-01"]
    assert not any(pt["type"] == "deferimento" for pt in ems["points"])  # sem cálculo automático

def test_manual_auto_estimativa(c):
    body = {**MANUAL, "auto_estimate": True}
    r = c.post("/api/manual/preview", headers=login(c), json=body).json()
    ems = next(p for p in r["products"] if p["product"]["company"] == "EMS")
    d = next(pt for pt in ems["points"] if pt["type"] == "deferimento")
    assert d["status"] == "Estimado" and d["date"].startswith("2027-08")  # submissão + 24 meses
    assert any(pt["type"] == "lancamento" for pt in ems["points"])
    assert ems["benchmark"]["basis"] == "EMS em SNC"

def test_manual_validacao_ordem(c):
    bad = {**MANUAL, "rows": [{"company": "X", "dates": {"submissao": {"date": "2026-05"}, "importacao": {"date": "2027-01"}}}]}
    r = c.post("/api/manual/preview", headers=login(c), json=bad)
    assert r.status_code == 400 and "Linha 1" in r.json()["detail"]
    empty = {**MANUAL, "rows": [{"company": "X", "dates": {}}]}
    assert c.post("/api/manual/preview", headers=login(c), json=empty).status_code == 400
    wrong = {**MANUAL, "rows": [{"company": "X", "dates": {"bqv": {"date": "13/05/2024"}}}]}
    assert c.post("/api/manual/preview", headers=login(c), json=wrong).status_code == 422

def test_manual_ppt_nao_salva(c):
    h = login(c)
    antes = len(c.get("/api/molecules", headers=h).json())
    r = c.post("/api/manual/ppt", headers=h, json=MANUAL)
    assert r.status_code == 200 and r.content[:2] == b"PK" and "manual" in r.headers["content-disposition"]
    assert len(c.get("/api/molecules", headers=h).json()) == antes

def test_ppt_molecula(c):
    r = c.get("/api/molecules/1/ppt", headers=login(c))
    assert r.status_code == 200 and r.content[:2] == b"PK"
