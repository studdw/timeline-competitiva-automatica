"""Configuração central. Tudo que muda o cálculo fica aqui (uma única fonte de verdade)."""
import os

ENV = os.getenv("ENV", "development")
DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./timeline.db")
SECRET_KEY = os.getenv("SECRET_KEY", "")
if not SECRET_KEY:
    if ENV == "production":
        raise RuntimeError("SECRET_KEY obrigatória em produção")
    SECRET_KEY = "dev-only-secret-troque-em-producao-0123456789"
FRONTEND_ORIGINS = [o.strip() for o in os.getenv("FRONTEND_ORIGINS", "http://localhost:5173").split(",") if o.strip()]
ALLOWED_EMAIL_DOMAIN = os.getenv("ALLOWED_EMAIL_DOMAIN", "libbs.com.br").lower()
TOKEN_HOURS = int(os.getenv("TOKEN_HOURS", "8"))
ADMIN_EMAIL = os.getenv("ADMIN_EMAIL", "")
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "")
SEED_DEMO = os.getenv("SEED_DEMO", "true").lower() == "true"

# ---- Regras de negócio (mesmas da planilha Análise Competitiva) ----
DIAS_POR_MES = 30  # planilha usa dias/30
MESES_ANALISE_ANVISA = {"Ordinária": 24, "Prioritária": 18}  # submissão -> deferimento estimado
MESES_FILA_CMED = 4.3  # bench de fila CMED (média de 4 casos)
MIN_AMOSTRA_EMPRESA = 2
MIN_AMOSTRA_AREA = 3
JANELA_HIST_MAX_MESES = 60  # ignora outliers acima disso no cálculo

AREAS = ["Cardiometabólica", "SNC", "Dermatologia"]
TIPOS_PRODUTO = ["Genérico", "Similar", "Clone", "Novo", "Inovador", "Biológico"]
PRIORIDADES = ["Ordinária", "Prioritária"]
GRUPOS = ["Atual", "Próximos"]
EVENTOS = ["importacao", "bqv", "submissao", "deferimento", "lancamento", "indeferimento"]
ORDEM_EVENTOS = ["importacao", "bqv", "submissao", "deferimento", "lancamento"]
STATUS_EVENTO = ["Real", "Estimado"]
FONTES = ["LogComex", "Plataforma Brasil", "Fila Anvisa", "Consulta Anvisa", "DOU", "CMED",
          "Cortellis", "PMB/IQVIA", "Interno Libbs", "Outro"]
ROLES = ["admin", "editor", "leitor"]
