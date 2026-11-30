"""Carga inicial: empresas, histórico de lançamentos (bench) e o caso Brexpiprazol."""
from datetime import datetime, timezone
from . import config, db, security

now = lambda: datetime.now(timezone.utc).isoformat(timespec="seconds")

COMPANIES = [
    ("EMS", ""), ("Hypera", "Brainfarma;Neo Química;Neo Quimica;Hypera/Neo Química;Hypera (Brainfarma / Neo Química)"),
    ("Torrent", ""), ("Apsen", ""), ("Adium", ""), ("Libbs", ""), ("Prati", "Prati-Donaduzzi;Prati Donaduzzi"),
    ("Medquímica", "Medquimica"), ("Zydus", "Zydus Nikkho"), ("Camber", ""), ("Aché", "Ache"), ("Eurofarma", ""),
    ("Germed", ""), ("Sandoz", ""), ("Biolab", "Biolab Sanus"), ("Cipla", ""), ("Dr. Reddy's", "Dr Reddys"),
    ("Geolab", ""), ("Legrand", ""), ("Accord", ""), ("Medley", "Sanofi Medley"), ("Cristália", "Cristalia"),
    ("Glenmark", ""), ("Multilab", ""), ("Teuto", ""), ("Cimed", ""), ("Mantecorp", "Mantecorp Farmasa"),
]

SRC_SNC = "Análise Competitiva - Brexpiprazol.xlsx (abas Lanç SNC, 02/10/2026)"
G, S, N = "Genérico", "Similar", "Novo"
# (empresa, produto, molécula, tipo, registro, início comercialização, incluir_no_cálculo)
HIST_SNC = [
    ("Zydus", "BENZ RIZATRIPTA MG", "Rizatriptana", G, "2023-03-20", "2024-05-01", 1),
    ("Zydus", "ZYPTAN", "Rizatriptana", S, "2023-04-17", "2024-01-01", 1),
    ("Zydus", "LACOSAMIDA MG", "Lacosamida", G, "2023-09-18", "2025-02-01", 1),
    ("Zydus", "LEVETIRACETAM MG", "Levetiracetam", G, "2023-12-25", "2025-05-01", 1),
    ("Zydus", "ARIPIPRAZOL MG", "Aripiprazol", G, "2016-04-18", "2024-08-01", 0),
    ("Hypera", "CLO VENLAFAXINA MG", "Venlafaxina", G, "2021-05-03", "2022-12-01", 1),
    ("Hypera", "BROM VORTIOXETI MG", "Vortioxetina", G, "2024-05-20", "2025-07-01", 1),
    ("Hypera", "LEVETIRACETAM MG", "Levetiracetam", G, "2022-05-01", "2023-06-01", 1),
    ("Hypera", "PREGABALINA MG", "Pregabalina", G, "2020-12-28", "2021-07-01", 1),
    ("Hypera", "CLO DONEP+MEMAN MG", "Donepezila+Memantina", G, "2022-06-20", "2023-07-01", 1),
    ("Hypera", "ARIPIPRAZOL MG", "Aripiprazol", G, "2018-01-15", "2019-04-01", 1),
    ("Hypera", "HEM.QUETIAPINA MG", "Quetiapina", G, "2021-01-25", "2022-12-01", 1),
    ("EMS", "LYBERDIA GOTAS", "Lisdexanfetamina", S, "2023-12-03", "2024-07-01", 1),
    ("EMS", "LYBERDIA", "Lisdexanfetamina", S, "2023-03-06", "2024-07-01", 1),
    ("EMS", "VOGNUS", "Vortioxetina", S, "2023-07-25", "2024-04-01", 1),
    ("EMS", "BROM VORTIOXETI MG", "Vortioxetina", G, "2025-02-17", "2025-11-01", 1),
    ("EMS", "LEVETIRACETAM MG", "Levetiracetam", G, "2023-09-18", "2024-08-01", 1),
    ("EMS", "LEVETIRACETAM MG LÍQUIDO", "Levetiracetam", G, "2023-09-04", "2024-12-01", 1),
    ("EMS", "ARPEJO", "Aripiprazol", S, "2023-02-12", "2024-04-01", 1),
    ("EMS", "FOLAVIVE", "Levomefolato de cálcio", N, "2025-09-29", "2026-02-01", 1),
    ("Adium", "Consiv", "Metilfenidato XR", S, "2023-05-29", "2023-10-01", 1),
    ("Adium", "Vegapali", "Paliperidona injetável", S, "2024-12-02", "2025-07-01", 1),
    ("Adium", "Lusanda", "Buprenorfina patch", S, "2025-01-20", "2025-10-01", 1),
    ("Adium", "Vimade", "Lisdexanfetamina", S, "2025-05-19", "2026-02-01", 1),
    ("Adium", "Iludral", "Levetiracetam", S, "2019-12-23", "2020-08-01", 1),
    ("Adium", "Lacotem", "Lacosamida", S, "2018-10-08", "2019-03-01", 1),
    ("Apsen", "Atentah", "Atomoxetina", N, "2023-07-03", "2024-01-01", 1),
    ("Apsen", "Insit", "Pregabalina", S, "2026-02-08", "2026-04-01", 1),
    ("Apsen", "Alois", "Memantina", S, "2020-06-22", "2020-10-01", 1),
    ("Apsen", "Inseris XR", "Trazodona", S, "2021-04-26", "2021-12-01", 1),
    ("Apsen", "Alois Duo", "Donepezila+Memantina", S, "2020-02-10", "2020-08-01", 1),
    ("Apsen", "Lecza XR", "Levetiracetam", S, "2024-10-07", "2025-04-01", 1),
    ("Medquímica", "LAMOTRIGINA MG", "Lamotrigina", G, "2025-04-28", "2026-01-01", 1),
    ("Medquímica", "CLOR.DONEPEZILA MG", "Donepezila", G, "2024-07-08", "2025-01-01", 1),
    ("Medquímica", "CLO TRAZODONA MG", "Trazodona", G, "2024-05-27", "2025-01-01", 1),
    ("Medquímica", "HEM ZOLPIDEM MG", "Zolpidem", G, "2019-05-27", "2021-02-01", 0),
    ("Prati", "GAPEM", "Gabapentina", S, "2019-10-14", "2021-02-01", 1),
    ("Prati", "CLOR TRAMADOL MG", "Tramadol", G, "2020-03-23", "2021-05-01", 1),
    ("Prati", "ZAPSY", "Mirtazapina", S, "2020-07-06", "2021-11-01", 1),
    ("Prati", "OX ESCITALOPRAM MG", "Escitalopram", G, "2023-10-02", "2024-04-01", 1),
    ("Prati", "CLOR.PAROXETINA MG", "Paroxetina", G, "2018-06-25", "2024-07-01", 0),
    ("Prati", "RALZIN", "Sertralina", S, "2022-07-11", "2024-09-01", 1),
    ("Prati", "AUROM", "Rizatriptana", S, "2024-04-16", "2024-12-01", 1),
    ("Prati", "ZEUGMA XR", "Valproato semissódico", S, "2024-05-20", "2025-05-01", 1),
    ("Prati", "AFAX", "Desvenlafaxina", S, "2024-08-12", "2025-07-01", 1),
    ("Prati", "HEM ZOLPIDEM MG", "Zolpidem", G, "2024-10-07", "2025-07-01", 1),
    ("Prati", "SUCC.DESVENLAFA MG", "Desvenlafaxina", G, "2024-05-20", "2025-07-01", 1),
    ("Torrent", "DESDUO", "Desvenlafaxina", S, "2021-05-03", "2021-10-01", 1),
    ("Torrent", "MEALZ", "Memantina", S, "2021-04-07", "2021-11-01", 1),
    ("Torrent", "SEIZLA", "Lacosamida", S, "2021-10-25", "2022-06-01", 1),
    ("Torrent", "PREGALPHA", "Pregabalina", S, "2020-05-04", "2023-02-01", 0),
    ("Torrent", "VEEPI", "Levetiracetam", S, "2022-10-24", "2023-08-01", 1),
    ("Torrent", "LEPS ER", "Valproato semissódico", S, "2023-05-22", "2024-04-01", 1),
    ("Torrent", "LISVENX", "Lisdexanfetamina", S, "2024-05-20", "2024-08-20", 1),
    ("Torrent", "LUBIP", "Lurasidona", S, "2024-07-08", "2025-11-01", 1),
]
SRC_CARDIO = "Timeline_Competitiva_Libbs.pptx (empagliflozina, planejado ago/26) - CONFIRMAR"
HIST_CARDIO = [
    ("Eurofarma", "Emp", "Empagliflozina", G, "2026-06-29", "2026-09-27", 1),
    ("Aché", "Emprelia", "Empagliflozina", S, "2026-06-29", "2026-11-17", 1),
    ("Libbs", "Empatiq", "Empagliflozina", S, "2026-07-20", "2026-11-09", 1),
]

# Brexpiprazol: (empresa, marca, tipo, prioridade, rótulo, apresentações, grupo, libbs, ordem, ativo, eventos)
# evento = (tipo, data, status, fonte, nota)
BREX = [
    ("EMS", "", G, "Ordinária", "1º Genérico", "0,5mg, 1mg, 2mg e 3mg", "Atual", 0, 1, 1, [
        ("importacao", "2023-05-01", "Real", "LogComex", "Importação de IFA a partir de mai/23"),
        ("bqv", "2025-06-06", "Real", "Plataforma Brasil", "2 estudos BQV (06 e 26/06/2025)"),
        ("bqv", "2025-06-26", "Real", "Plataforma Brasil", ""),
        ("submissao", "2025-09-26", "Real", "Fila Anvisa", "Protocolo de registro de genérico")]),
    ("Hypera", "", G, "Prioritária", "2º Genérico (Priorizado)", "0,5mg, 1mg, 2mg e 3mg", "Atual", 0, 2, 1, [
        ("importacao", "2023-07-01", "Real", "LogComex", "Importação de IFA pela Brainfarma"),
        ("bqv", "2025-03-18", "Real", "Plataforma Brasil", ""),
        ("bqv", "2026-11-10", "Real", "Plataforma Brasil", "2º estudo BQV"),
        ("submissao", "2025-12-16", "Real", "Fila Anvisa", "Genérico priorizado")]),
    ("Torrent", "", S, "Ordinária", "1º Similar", "0,5mg, 1mg, 2mg e 3mg + 0,25mg e 4mg (Novo)", "Atual", 0, 3, 1, [
        ("importacao", "2025-07-01", "Real", "LogComex", "Produto acabado (provável licenciamento)"),
        ("submissao", "2026-04-16", "Real", "Fila Anvisa", "Inovador (nova concentração) + similar")]),
    ("Apsen", "", G, "Prioritária", "3º Gx + Sim (Priorizado)", "0,5mg, 1mg, 2mg e 3mg", "Atual", 0, 4, 1, [
        ("importacao", "2024-08-01", "Real", "LogComex", ""),
        ("bqv", "2025-06-24", "Real", "Plataforma Brasil", ""),
        ("bqv", "2026-06-30", "Real", "Plataforma Brasil", ""),
        ("submissao", "2026-11-11", "Real", "Fila Anvisa", "Genérico priorizado")]),
    ("Adium", "", S, "Ordinária", "Similar", "0,5mg, 1mg, 2mg e 3mg", "Atual", 0, 5, 1, [
        ("importacao", "2024-11-01", "Real", "LogComex", "IFA nov/24; acabado fev/25"),
        ("bqv", "2025-12-19", "Real", "Plataforma Brasil", ""),
        ("submissao", "2026-05-06", "Estimado", "Fila Anvisa", "Entrada na fila atribuída por inferência")]),
    ("Libbs", "ALIAK", S, "Ordinária", "Cronograma atual (BQV negativa)", "0,5mg, 1mg, 2mg e 3mg", "Atual", 1, 9, 1, [
        ("importacao", "2022-02-01", "Real", "Interno Libbs", ""),
        ("bqv", "2024-01-29", "Real", "Plataforma Brasil", "3 estudos (29/01/24, 06/11/25, 04/09/26)"),
        ("bqv", "2025-11-06", "Real", "Plataforma Brasil", ""),
        ("submissao", "2026-05-19", "Real", "Interno Libbs", ""),
        ("deferimento", "2028-05-18", "Estimado", "Interno Libbs", "Cronograma"),
        ("lancamento", "2028-11-01", "Estimado", "Interno Libbs", "Cronograma (6 meses)")]),
    ("Medquímica", "", G, "Ordinária", "Possível genérico", "0,5mg, 1mg, 2mg e 3mg", "Próximos", 0, 1, 1, [
        ("importacao", "2025-09-01", "Real", "LogComex", "Maior importadora de IFA"),
        ("submissao", "2026-11-16", "Estimado", "Fila Anvisa", "+1 Genérico na fila em 16/11/26 (atribuição inferida)")]),
    ("Prati", "", S, "Ordinária", "Similar", "0,5mg, 1mg, 2mg e 3mg", "Próximos", 0, 2, 1, [
        ("importacao", "2024-01-01", "Real", "LogComex", ""),
        ("bqv", "2026-10-15", "Real", "Plataforma Brasil", ""),
        ("submissao", "2027-02-28", "Estimado", "Interno Libbs", "Premissa da planilha")]),
    ("Zydus", "", G, "Prioritária", "Genérico (indeferido)", "0,5mg, 1mg, 2mg e 3mg", "Atual", 0, 20, 0, [
        ("importacao", "2024-07-01", "Real", "LogComex", ""),
        ("submissao", "2025-06-16", "Real", "Fila Anvisa", ""),
        ("indeferimento", "2026-10-29", "Real", "DOU", "")]),
    ("Camber", "", G, "Ordinária", "Genérico (indeferido)", "0,5mg, 1mg, 2mg e 3mg", "Atual", 0, 21, 0, [
        ("importacao", "2024-04-01", "Real", "LogComex", ""),
        ("submissao", "2025-06-30", "Real", "Fila Anvisa", ""),
        ("indeferimento", "2025-08-11", "Real", "DOU", "Não atendeu critérios de priorização (patente)")]),
]

def ensure_admin():
    if db.one("SELECT id FROM users WHERE role='admin'"):
        return
    email, pw = config.ADMIN_EMAIL.strip().lower(), config.ADMIN_PASSWORD
    if not email or not pw:
        if config.ENV == "production":
            raise RuntimeError("Defina ADMIN_EMAIL e ADMIN_PASSWORD no primeiro deploy")
        email, pw = f"admin@{config.ALLOWED_EMAIL_DOMAIN}", "Admin12345Dev"
    db.run("INSERT INTO users(email,name,password_hash,role,active,created_at) VALUES(?,?,?,?,1,?)",
           (email, "Administrador", security.hash_password(pw), "admin", now()))

def seed_if_empty():
    if not db.one("SELECT id FROM companies"):
        for n, a in COMPANIES:
            db.run("INSERT INTO companies(name,aliases) VALUES(?,?)", (n, a))
    if not db.one("SELECT id FROM launch_history"):
        for area, rows, src in [("SNC", HIST_SNC, SRC_SNC), ("Cardiometabólica", HIST_CARDIO, SRC_CARDIO)]:
            for c, prod, mol, t, reg, lau, inc in rows:
                db.run("""INSERT INTO launch_history(area,company,product_name,molecule,product_type,registration_date,
                          launch_date,confirmed,include,source,notes,updated_at) VALUES(?,?,?,?,?,?,?,0,?,?,?,?)""",
                       (area, c, prod, mol, t, reg, lau, inc, src,
                        "" if inc else "Fora da premissa (registro antigo/outlier)", now()))
    if not db.one("SELECT id FROM molecules"):
        mid = db.run("INSERT INTO molecules(name,area,notes,created_at) VALUES(?,?,?,?) RETURNING id",
                     ("Brexpiprazol", "SNC", "Carga inicial a partir da Análise Competitiva - Brexpiprazol.xlsx", now()))
        for comp, brand, t, pri, lab, pres, grp, lib, order, active, evs in BREX:
            pid = db.run("""INSERT INTO products(molecule_id,company,brand,product_type,priority,label,presentations,grp,
                            is_libbs,active,sort_order,notes,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id""",
                         (mid, comp, brand, t, pri, lab, pres, grp, lib, active, order, "", now()))
            for et, dt, st, src, note in evs:
                db.run("""INSERT INTO events(product_id,event_type,date,status,source,evidence_url,notes,created_by,updated_at)
                          VALUES(?,?,?,?,?,'',?,?,?)""", (pid, et, dt, st, src, note, "carga-inicial", now()))
