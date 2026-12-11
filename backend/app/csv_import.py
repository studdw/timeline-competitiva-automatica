"""Leitura flexível de CSV para a Base de dados.

Aceita o modelo do sistema (area;company;...) E planilhas da equipe em português
(Laboratório;Produto;Molécula;Registro na Anvisa;Início da comercialização;...).
- Separador ; , ou TAB; arquivo UTF-8 ou Windows (Excel).
- Datas: 11/08/2025, 08/2025, ago/26, ago/2026, 2025-08-11, 2025-08. "~" na frente = estimada.
- Colunas que o sistema não usa (ex.: "Tempo de lançamento") são ignoradas.
- Linhas sem empresa e sem molécula (totais, médias, linhas em branco) são puladas.
- Área/tipo/forma que não vierem no arquivo usam os padrões escolhidos na tela.
"""
import csv, io, re, unicodedata

def _n(s):
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode().lower()
    s = re.sub(r"\(.*?\)", " ", s)
    return " ".join(re.sub(r"[^a-z0-9 ]+", " ", s).split())

ALIASES = {
    "area": ["area", "especialidade", "franquia", "unidade de negocio"],
    "company": ["company", "laboratorio", "empresa", "fabricante", "detentor", "detentor do registro", "concorrente"],
    "product_name": ["product name", "produto", "marca", "nome comercial", "nome do produto"],
    "molecule": ["molecule", "molecula", "principio ativo", "substancia", "ativo", "ifa"],
    "product_type": ["product type", "tipo", "categoria", "categoria regulatoria"],
    "form": ["form", "forma", "forma farmaceutica", "apresentacao farmaceutica"],
    "priority": ["priority", "prioridade", "priorizacao", "tipo de priorizacao"],
    "import_date": ["import date", "importacao", "1a importacao", "1 importacao", "primeira importacao", "data de importacao", "data da 1a importacao"],
    "bqv_date": ["bqv date", "bqv", "data bqv", "data da bqv", "aprovacao bqv"],
    "submission_date": ["submission date", "submissao", "protocolo", "data de submissao", "data do protocolo", "entrada na fila"],
    "registration_date": ["registration date", "registro", "registro na anvisa", "deferimento", "data de registro", "data do registro", "data de deferimento"],
    "launch_date": ["launch date", "lancamento", "inicio da comercializacao", "inicio comercializacao", "data de lancamento", "comercializacao"],
    "confirmed": ["confirmed", "confirmado", "confirmada", "datas confirmadas"],
    "include": ["include", "incluir", "incluir no calculo"],
    "source": ["source", "fonte"],
    "notes": ["notes", "observacao", "observacoes", "obs", "nota", "notas"],
}
_LOOKUP = {a: k for k, al in ALIASES.items() for a in al}
DATE_COLS = {"import_date": "importacao", "bqv_date": "bqv", "submission_date": "submissao",
             "registration_date": "deferimento", "launch_date": "lancamento"}

MONTHS = {"jan": 1, "fev": 2, "feb": 2, "mar": 3, "abr": 4, "apr": 4, "mai": 5, "may": 5, "jun": 6, "jul": 7,
          "ago": 8, "aug": 8, "set": 9, "sep": 9, "out": 10, "oct": 10, "nov": 11, "dez": 12, "dec": 12}

AREA_ALIASES = {"cardio": "Cardiometabólica", "cardiometabolica": "Cardiometabólica", "cardiometabolico": "Cardiometabólica",
                "snc": "SNC", "sistema nervoso central": "SNC", "neuro": "SNC",
                "derma": "Dermatologia", "dermato": "Dermatologia", "dermatologia": "Dermatologia",
                "gineco": "Ginecologia", "ginecologia": "Ginecologia", "gob": "Ginecologia", "saude da mulher": "Ginecologia"}

def _year(y):
    y = int(y)
    return 2000 + y if y < 100 else y

def parse_date(raw):
    """Devolve (AAAA-MM-DD, estimada) ou lança ValueError com mensagem clara."""
    s = str(raw or "").strip()
    est = s.startswith("~")
    s = s.lstrip("~").strip().lower().replace(".", "")
    if not s:
        return None, False
    m = re.fullmatch(r"(\d{4})-(\d{1,2})(?:-(\d{1,2}))?", s)
    if m:
        y, mo, d = int(m[1]), int(m[2]), int(m[3] or 1)
    elif (m := re.fullmatch(r"(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})", s)):
        d, mo, y = int(m[1]), int(m[2]), _year(m[3])
    elif (m := re.fullmatch(r"(\d{1,2})[/\-](\d{4})", s)):
        d, mo, y = 1, int(m[1]), int(m[2])
    elif (m := re.fullmatch(r"([a-zç]{3})[a-zç]*[/\- ]+(?:de )?(\d{2,4})", s)) and _n(m[1])[:3] in MONTHS:
        d, mo, y = 1, MONTHS[_n(m[1])[:3]], _year(m[2])
    else:
        raise ValueError(f"data '{raw}' não reconhecida (use 11/08/2025, 08/2025 ou ago/25)")
    if not (1 <= mo <= 12 and 1 <= d <= 31):
        raise ValueError(f"data '{raw}' inválida")
    return f"{y:04d}-{mo:02d}-{d:02d}", est

def _bool(v):
    return _n(v) in ("1", "sim", "s", "true", "x", "yes", "verdadeiro")

def read_rows(raw: bytes, defaults: dict, areas, tipos, formas):
    """Lê o CSV. Devolve (linhas_validas, erros, ignoradas, colunas_reconhecidas, colunas_ignoradas).
    linhas_validas = [(numero_da_linha, payload_para_BaseIn)]."""
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252", errors="replace")  # CSV salvo pelo Excel no Windows
    first = text.split("\n", 1)[0]
    sep = max([";", ",", "\t"], key=first.count)
    reader = csv.reader(io.StringIO(text), delimiter=sep)
    header = next(reader, None)
    if not header:
        raise ValueError("Arquivo vazio.")
    cols = [_LOOKUP.get(_n(h)) for h in header]
    known = sorted({c for c in cols if c})
    ignored = [h.strip().replace("\n", " ") for h, c in zip(header, cols) if not c and h.strip()]
    if "company" not in known or "molecule" not in known:
        raise ValueError("Não encontrei as colunas de empresa e molécula. Use o modelo da tela "
                         "ou cabeçalhos como 'Laboratório' e 'Molécula'.")
    area_map = {_n(a): a for a in areas} | {_n(k): v for k, v in AREA_ALIASES.items()}
    tipo_map = {_n(t): t for t in tipos} | {"gx": "Genérico", "generico": "Genérico", "sim": "Similar", "similar": "Similar"}
    forma_map = {_n(f): f for f in formas}
    ok, errors, skipped = [], [], 0
    for i, values in enumerate(reader, start=2):
        data = {}
        for c, v in zip(cols, values):
            if c and str(v).strip():
                data[c] = str(v).strip().replace("\n", " ")
        if not data.get("company") and not data.get("molecule"):
            skipped += 1  # linha em branco, total ou média
            continue
        try:
            p = {"company": data.get("company", ""), "molecule": data.get("molecule", ""),
                 "product_name": data.get("product_name", "")}
            a = data.get("area") or defaults.get("area")
            if not a:
                raise ValueError("sem área (escolha uma área padrão na tela ou inclua a coluna 'Área')")
            p["area"] = area_map.get(_n(a))
            if not p["area"]:
                raise ValueError(f"área '{a}' não existe (use: {', '.join(areas)})")
            t = data.get("product_type") or defaults.get("product_type") or "Genérico"
            p["product_type"] = tipo_map.get(_n(t))
            if not p["product_type"]:
                raise ValueError(f"tipo '{t}' não existe (use: {', '.join(tipos)})")
            f = data.get("form") or defaults.get("form") or "Não informada"
            p["form"] = forma_map.get(_n(f))
            if not p["form"]:
                raise ValueError(f"forma farmacêutica '{f}' não está na lista do sistema (deixe em branco ou use um nome da lista)")
            if data.get("priority"):
                p["priority"] = "Prioritária" if _n(data["priority"]).startswith("priori") else "Ordinária"
            p["confirmed"] = _bool(data["confirmed"]) if "confirmed" in data else bool(defaults.get("confirmed"))
            p["include"] = _bool(data["include"]) if "include" in data else True
            p["source"] = data.get("source") or defaults.get("source") or ""
            p["notes"] = data.get("notes", "")
            dates = {}
            for col, ev in DATE_COLS.items():
                if data.get(col):
                    d, est = parse_date(data[col])
                    if d:
                        dates[ev] = {"date": d, "estimated": est}
            p["dates"] = dates
            ok.append((i, p))
        except ValueError as e:
            errors.append(f"linha {i}: {e}")
    return ok, errors, skipped, known, ignored

TEMPLATE_HEADER = ["Área", "Laboratório", "Produto", "Molécula", "Tipo", "Forma farmacêutica", "1ª importação", "BQV",
                   "Submissão", "Registro na Anvisa", "Início da comercialização", "Confirmado", "Fonte"]
