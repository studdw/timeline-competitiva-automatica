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
TOKEN_HOURS = int(os.getenv("TOKEN_HOURS", "8"))          # sessão normal
REMEMBER_DAYS = int(os.getenv("REMEMBER_DAYS", "30"))     # "Mantenha conectado"
ADMIN_EMAIL = os.getenv("ADMIN_EMAIL", "")
ADMIN_PASSWORD = os.getenv("ADMIN_PASSWORD", "")
# Dados de exemplo: DESLIGADO por padrão. Para testar localmente, use SEED_DEMO=true.
SEED_DEMO = os.getenv("SEED_DEMO", "false").lower() == "true"

LOGIN_MAX_FAILS = 5          # tentativas erradas antes do bloqueio
LOGIN_WINDOW_SECONDS = 900   # bloqueio de 15 minutos
TRASH_DAYS = 30              # itens excluídos ficam na lixeira por 30 dias
PPT_MAX_YEARS = 8            # o PPT mostra no máximo 8 anos (os mais recentes)

DIAS_POR_MES = 30
MESES_ANALISE_ANVISA = {"Ordinária": 24, "Prioritária": 18}   # usado só quando a base não tem casos suficientes
MIN_AMOSTRA_EMPRESA = 2
MIN_AMOSTRA_AREA = 3
JANELA_HIST_MAX_MESES = 60
MAX_TIMELINE_ROWS = 30

AREAS = ["Cardiometabólica", "SNC", "Dermatologia", "Ginecologia"]
TIPOS_PRODUTO = ["Genérico", "Similar", "Clone", "Novo", "Inovador", "Biológico"]
# Base de comparação das estimativas. Pode acrescentar itens no fim da lista.
FORMAS = ["Não informada", "Comprimido", "Comprimido revestido", "Comprimido de liberação prolongada", "Cápsula",
          "Solução oral / gotas", "Creme", "Pomada", "Gel", "Loção / espuma", "Injetável", "Adesivo",
          "Óvulo / creme vaginal", "Anel vaginal", "Outra"]
PRIORIDADES = ["Ordinária", "Prioritária"]
GRUPOS = ["Atual", "Próximos"]
ETAPAS = ["importacao", "bqv", "submissao", "deferimento", "lancamento"]
ROLES = ["admin", "editor", "leitor"]
