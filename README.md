# Timeline Competitiva · Libbs (Novos Produtos Varejo)

Sistema para cadastrar datas de concorrentes (1ª importação, BQV, submissão, deferimento, lançamento), calcular automaticamente
tempos mínimo/médio a partir do histórico e **gerar o PowerPoint da timeline** no layout do time.

| Camada | Tecnologia | Deploy |
|---|---|---|
| Front-end | React 18 + Vite (sem libs extras) | Vercel |
| Back-end | Python 3.12 + FastAPI + python-pptx | Render |
| Banco | PostgreSQL (produção) / SQLite (local e testes) | Neon, Supabase ou Render Postgres |

## 1. Rodar local (10 min)
```bash
# Back-end
cd backend
python -m venv .venv && source .venv/bin/activate   # Windows: .venv\Scripts\activate
pip install -r requirements.txt
uvicorn app.main:app --reload            # http://localhost:8000  (docs em /docs)
python -m pytest -q tests                # 10 testes: login, permissões, validações, cálculo, PPT

# Front-end (outro terminal)
cd frontend
npm install
npm run dev                              # http://localhost:5173
```
Login local (só em desenvolvimento): `admin@libbs.com.br` / `Admin12345Dev`. A base já vem com Brexpiprazol e o histórico SNC.

## 2. Deploy
1. **Banco:** crie um Postgres gratuito no **Neon** (neon.tech) e copie a *connection string* (`postgresql://...?sslmode=require`).
   > Evite o Postgres free do Render para produção: ele expira. O Render free também "dorme" após 15 min sem uso (1º acesso demora ~50 s).
2. **Back-end (Render):** New → Blueprint → aponte para o repositório (usa `render.yaml`). Preencha:
   `DATABASE_URL`, `FRONTEND_ORIGINS` (URL da Vercel), `ADMIN_EMAIL` e `ADMIN_PASSWORD` (senha forte). `SECRET_KEY` é gerada sozinha.
3. **Front-end (Vercel):** New Project → Root Directory `frontend` → Framework Vite → variável `VITE_API_URL` = URL do Render.
4. Volte ao Render e confira se `FRONTEND_ORIGINS` tem exatamente a URL final da Vercel (sem barra no fim).
5. Entre como admin → **Usuários** → crie os editores (time) e leitores (gestores). Depois de criar, troque `SEED_DEMO` para `false` se não quiser a carga de exemplo.

## 3. Uso no dia a dia
1. **Empresas**: lista única (apelidos como "Brainfarma; Neo Química" viram "Hypera" automaticamente).
2. **Timelines → Molécula → Produto**: cadastre só **datas**, com status (Real/Estimado), fonte e link de evidência.
3. O sistema calcula: deferimento estimado, lançamento mínimo/médio, intervalos e alertas de datas estimadas vencidas.
4. **⬇ Gerar PowerPoint**: slide(s) da timeline + slide de premissas (com a base usada em cada concorrente) + notas do apresentador.
5. **Histórico**: base do benchmark. Marque "Confirmado" quando a data de lançamento for validada no PMB. Desmarque "Incluir" para outliers.
6. **Fontes**: links diretos para cada consulta manual (editáveis em `frontend/src/sources.js`).

## 4. Regras de cálculo (editáveis em `backend/app/config.py`)
- Deferimento estimado = submissão + **24 meses** (ordinária) ou **18 meses** (prioritária), igual à planilha.
- Lançamento = deferimento + **mínimo** e **média** do histórico, nesta ordem de prioridade:
  empresa na área (n≥2) → empresa em qualquer área (n≥2) → área + tipo (n≥3) → área (n≥3) → base geral.
- Meses = dias / 30 (igual à planilha). Intervalos acima de 60 meses ficam fora do cálculo.
- Datas "Real" não podem estar no futuro; ordem obrigatória importação ≤ BQV ≤ submissão ≤ deferimento ≤ lançamento.

## 5. Segurança implementada
- Login próprio com senha PBKDF2-SHA256 (600 mil iterações), política de senha, JWT de 8 h, bloqueio após 5 erros (15 min).
- Só e-mails `@libbs.com.br`; perfis **admin / editor / leitor**; leitor não altera nada.
- CORS restrito à URL da Vercel; headers de segurança (CSP, HSTS, X-Frame-Options, nosniff, no-store); `noindex`.
- Validação de todos os campos no servidor (listas fechadas, datas, links só `https://`), limite de payload, SQL parametrizado.
- Erros internos não expõem detalhes; `/docs` desligado em produção; **log de auditoria** de toda alteração e exportação.
- Token fica só na sessão do navegador (some ao fechar a aba).

**Antes de colocar dados reais:** os dados são confidenciais e ficarão em nuvem fora do tenant Libbs (Render/Vercel/Neon).
Valide com TI/Segurança da Informação. Se exigirem SSO, dá para trocar o login por Microsoft Entra ID mantendo o resto.

## 6. Limitações conhecidas
- Rate limit de login é em memória (ok para 1 instância do Render).
- Cardiometabólica tem só 3 casos (empagliflozina, datas planejadas, **a confirmar**); Dermatologia está sem histórico.
  Use `modelos/historico_lancamentos_modelo.csv` para importar as bases de Inteligência Competitiva de Cardio e Dermato.
