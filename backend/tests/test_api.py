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
    assert c.get("/api/molecules", headers={"Authorization": "Bearer xxx"}).status_code == 401

def test_login_errado_e_rate_limit(c):
    for _ in range(5):
        assert c.post("/api/auth/login", json={"email": "x@libbs.com.br", "password": "errada"}).status_code == 401
    assert c.post("/api/auth/login", json={"email": "x@libbs.com.br", "password": "errada"}).status_code == 429

def test_headers_seguranca(c):
    r = c.get("/api/health")
    assert r.headers["X-Frame-Options"] == "DENY" and r.headers["X-Content-Type-Options"] == "nosniff"

def test_usuario_dominio_e_senha(c):
    h = login(c)
    assert c.post("/api/users", headers=h, json={"email": "a@gmail.com", "name": "A", "password": "Senha12345X", "role": "leitor"}).status_code == 422
    assert c.post("/api/users", headers=h, json={"email": "fraca@libbs.com.br", "name": "Fraca", "password": "123", "role": "leitor"}).status_code == 400
    assert c.post("/api/users", headers=h, json={"email": "leitor@libbs.com.br", "name": "Leitor", "password": "Leitor12345", "role": "leitor"}).status_code == 200
    assert c.post("/api/users", headers=h, json={"email": "editor@libbs.com.br", "name": "Editor", "password": "Editor12345", "role": "editor"}).status_code == 200

def test_leitor_nao_edita(c):
    h = login(c, "leitor@libbs.com.br", "Leitor12345")
    assert c.get("/api/molecules", headers=h).status_code == 200
    assert c.post("/api/molecules", headers=h, json={"name": "Teste", "area": "SNC"}).status_code == 403
    assert c.get("/api/users", headers=h).status_code == 403

def test_seed_e_calculo_brexpiprazol(c):
    h = login(c)
    brex = next(m for m in c.get("/api/molecules", headers=h).json() if m["name"] == "Brexpiprazol")
    t = c.get(f"/api/molecules/{brex['id']}/timeline", headers=h).json()
    ems = next(p for p in t["products"] if p["product"]["company"] == "EMS")
    assert ems["benchmark"]["basis"] == "EMS em SNC" and ems["benchmark"]["mean"] == 10.5
    assert ems["intervals"]["submissao_deferimento_meses"] == 24.0
    assert len(ems["events"]) == 4 and "alerts" not in ems
    hyp = next(p for p in t["products"] if p["product"]["company"] == "Hypera")
    assert hyp["intervals"]["submissao_deferimento_meses"] == 18.0
    tor = next(p for p in t["products"] if p["product"]["company"] == "Torrent")
    assert tor["benchmark"]["mean"] == 8.3

def test_cache_atualiza_apos_alteracao(c):
    h = login(c)
    t1 = c.get("/api/molecules/1/timeline", headers=h).json()
    tor = next(p for p in t1["products"] if p["product"]["company"] == "Torrent")
    r = c.post(f"/api/products/{tor['product']['id']}/events", headers=h,
               json={"event_type": "deferimento", "date": "2027-10-01", "status": "Estimado", "source": "Interno Libbs"})
    assert r.status_code == 200
    t2 = c.get("/api/molecules/1/timeline", headers=h).json()
    tor2 = next(p for p in t2["products"] if p["product"]["company"] == "Torrent")
    assert any(pt["type"] == "deferimento" and pt["date"] == "2027-10-01" for pt in tor2["points"])
    c.delete(f"/api/events/{r.json()['id']}", headers=h)

def test_fluxo_editor_e_validacoes(c):
    h = login(c, "editor@libbs.com.br", "Editor12345")
    mid = c.post("/api/molecules", headers=h, json={"name": "Moléculateste", "area": "Dermatologia"}).json()["id"]
    assert c.post(f"/api/molecules/{mid}/products", headers=h, json={"company": "Empresa Fantasma", "product_type": "Genérico"}).status_code == 400
    pid = c.post(f"/api/molecules/{mid}/products", headers=h, json={"company": "neo quimica", "product_type": "Genérico"}).json()["id"]
    ev = lambda t, d, st="Real", src="DOU": c.post(f"/api/products/{pid}/events", headers=h,
                                                 json={"event_type": t, "date": d, "status": st, "source": src})
    assert ev("submissao", "2025-01-10").status_code == 200
    assert ev("importacao", "2025-05-01").status_code == 400
    assert ev("submissao", "2025-02-10").status_code == 400
    assert ev("deferimento", "2030-01-01").status_code == 400
    assert ev("deferimento", "2027-01-10", "Estimado").status_code == 200
    assert ev("lancamento", "2026-12-01", "Estimado").status_code == 400
    assert ev("bqv", "13/05/2024").status_code == 422
    r = c.post(f"/api/products/{pid}/events", headers=h, json={"event_type": "bqv", "date": "2024-05-13", "status": "Real",
                                                               "source": "Plataforma Brasil", "evidence_url": "javascript:alert(1)"})
    assert r.status_code == 422
    p = c.get(f"/api/molecules/{mid}/timeline", headers=h).json()["products"][0]
    assert p["product"]["company"] == "Hypera" and p["benchmark"]["basis"].startswith("Hypera")

def test_import_csv_e_bench(c):
    h = login(c)
    assert "Dermatologia" in c.get("/api/benchmarks", headers=h).json()["areas_sem_dados"]
    csv_txt = ("area;company;product_name;molecule;product_type;registration_date;launch_date;confirmed;source\n"
               "Dermatologia;Germed;Tacrolimo pomada;Tacrolimo;Genérico;2018-01-02;2018-09-01;sim;PMB\n"
               "Dermatologia;EmpresaX;X;X;Genérico;2018-01-02;2018-09-01;sim;PMB\n")
    r = c.post("/api/history/import", headers=h, files={"file": ("h.csv", csv_txt.encode(), "text/csv")}).json()
    assert r["importadas"] == 1 and len(r["erros"]) == 1
    assert "Dermatologia" not in c.get("/api/benchmarks", headers=h).json()["areas_sem_dados"]  # cache invalidado

def test_alertas_removido(c):
    assert c.get("/api/alerts", headers=login(c)).status_code == 404

def test_gzip(c):
    r = c.get("/api/benchmarks", headers={**login(c), "Accept-Encoding": "gzip"})
    assert r.headers.get("content-encoding") == "gzip"

def test_ppt(c):
    r = c.get("/api/molecules/1/ppt", headers=login(c))
    assert r.status_code == 200 and r.content[:2] == b"PK" and len(r.content) > 20000

def test_auditoria(c):
    assert any(l["action"] == "export_ppt" for l in c.get("/api/audit", headers=login(c)).json())
