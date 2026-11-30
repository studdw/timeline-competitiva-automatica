import os, importlib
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
    mols = c.get("/api/molecules", headers=h).json()
    brex = next(m for m in mols if m["name"] == "Brexpiprazol")
    t = c.get(f"/api/molecules/{brex['id']}/timeline", headers=h).json()
    ems = next(p for p in t["products"] if p["product"]["company"] == "EMS")
    assert ems["benchmark"]["basis"] == "EMS em SNC"
    assert ems["benchmark"]["mean"] == 10.5          # igual à planilha (10,47)
    assert ems["intervals"]["submissao_deferimento_meses"] == 24.0
    hyp = next(p for p in t["products"] if p["product"]["company"] == "Hypera")
    assert hyp["intervals"]["submissao_deferimento_meses"] == 18.0  # prioritária
    tor = next(p for p in t["products"] if p["product"]["company"] == "Torrent")
    assert tor["benchmark"]["mean"] == 8.3            # igual à planilha (8,32)

def test_fluxo_editor_e_validacoes(c):
    h = login(c, "editor@libbs.com.br", "Editor12345")
    mid = c.post("/api/molecules", headers=h, json={"name": "Moléculateste", "area": "Dermatologia"}).json()["id"]
    assert c.post(f"/api/molecules/{mid}/products", headers=h, json={"company": "Empresa Fantasma", "product_type": "Genérico"}).status_code == 400
    pid = c.post(f"/api/molecules/{mid}/products", headers=h, json={"company": "neo quimica", "product_type": "Genérico"}).json()["id"]
    ev = lambda t, d, st="Real", src="DOU": c.post(f"/api/products/{pid}/events", headers=h,
                                                 json={"event_type": t, "date": d, "status": st, "source": src})
    assert ev("submissao", "2025-01-10").status_code == 200
    assert ev("importacao", "2025-05-01").status_code == 400          # importação depois da submissão
    assert ev("submissao", "2025-02-10").status_code == 400           # duplicada
    assert ev("deferimento", "2030-01-01").status_code == 400         # real no futuro
    assert ev("deferimento", "2027-01-10", "Estimado").status_code == 200
    assert ev("lancamento", "2026-12-01", "Estimado").status_code == 400  # antes do deferimento
    assert ev("bqv", "13/05/2024").status_code == 422                 # formato errado
    r = c.post(f"/api/products/{pid}/events", headers=h, json={"event_type": "bqv", "date": "2024-05-13", "status": "Real",
                                                               "source": "Plataforma Brasil", "evidence_url": "javascript:alert(1)"})
    assert r.status_code == 422                                       # link inseguro
    t = c.get(f"/api/molecules/{mid}/timeline", headers=h).json()
    p = t["products"][0]
    assert p["product"]["company"] == "Hypera"                        # apelido normalizado
    assert p["benchmark"]["basis"].startswith("Hypera")               # sem dados de Derma -> usa histórico da empresa

def test_import_csv_e_bench(c):
    h = login(c)
    csv_txt = ("area;company;product_name;molecule;product_type;registration_date;launch_date;confirmed;source\n"
               "Dermatologia;Germed;Tacrolimo pomada;Tacrolimo;Genérico;2018-01-02;2018-09-01;sim;PMB\n"
               "Dermatologia;EmpresaX;X;X;Genérico;2018-01-02;2018-09-01;sim;PMB\n")
    r = c.post("/api/history/import", headers=h, files={"file": ("h.csv", csv_txt.encode(), "text/csv")}).json()
    assert r["importadas"] == 1 and len(r["erros"]) == 1
    b = c.get("/api/benchmarks", headers=h).json()
    assert "Dermatologia" not in b["areas_sem_dados"]

def test_ppt(c):
    h = login(c)
    r = c.get("/api/molecules/1/ppt", headers=h)
    assert r.status_code == 200 and r.content[:2] == b"PK" and len(r.content) > 20000

def test_auditoria(c):
    h = login(c)
    logs = c.get("/api/audit", headers=h).json()
    assert any(l["action"] == "export_ppt" for l in logs)
