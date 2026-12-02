import hashlib, hmac, os, time, base64
from datetime import datetime, timedelta, timezone
import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from . import config, db

ITER = 600_000
bearer = HTTPBearer(auto_error=False)

def hash_password(pw):
    salt = os.urandom(16)
    h = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, ITER)
    return f"pbkdf2${ITER}${base64.b64encode(salt).decode()}${base64.b64encode(h).decode()}"

def verify_password(pw, stored):
    try:
        _, it, salt, h = stored.split("$")
        return hmac.compare_digest(hashlib.pbkdf2_hmac("sha256", pw.encode(), base64.b64decode(salt), int(it)), base64.b64decode(h))
    except Exception:
        return False

def validate_password_policy(pw):
    if len(pw) < 10 or pw.lower() == pw or not any(c.isdigit() for c in pw):
        raise HTTPException(400, "Senha precisa de 10+ caracteres, 1 maiúscula e 1 número")

def create_token(user, remember=False):
    """remember=True -> 30 dias ("Mantenha conectado"); False -> 8 horas.
    'tv' (token_version) permite derrubar todas as sessões do usuário de uma vez."""
    now = datetime.now(timezone.utc)
    exp = now + (timedelta(days=config.REMEMBER_DAYS) if remember else timedelta(hours=config.TOKEN_HOURS))
    return jwt.encode({"sub": str(user["id"]), "role": user["role"], "tv": int(user.get("token_version") or 0),
                       "rm": int(bool(remember)), "iat": now, "exp": exp}, config.SECRET_KEY, algorithm="HS256")

def current_user(cred: HTTPAuthorizationCredentials = Depends(bearer)):
    if not cred:
        raise HTTPException(401, "Não autenticado")
    try:
        data = jwt.decode(cred.credentials, config.SECRET_KEY, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Sessão inválida ou expirada")
    user = db.one("SELECT id,email,name,role,active,token_version FROM users WHERE id=?", (int(data["sub"]),))
    if not user or not user["active"]:
        raise HTTPException(401, "Usuário inativo")
    if int(data.get("tv", 0)) != int(user["token_version"] or 0):
        raise HTTPException(401, "Sessão encerrada. Entre novamente.")
    user = {k: v for k, v in user.items() if k != "token_version"}
    user["remember"] = bool(data.get("rm"))
    return user

def require(*roles):
    def dep(user=Depends(current_user)):
        if user["role"] not in roles:
            raise HTTPException(403, "Sem permissão")
        return user
    return dep

_fails: dict = {}
def check_rate(key):
    now = time.time()
    arr = [t for t in _fails.get(key, []) if now - t < 900]
    _fails[key] = arr
    if len(arr) >= 5:
        raise HTTPException(429, "Muitas tentativas. Aguarde 15 minutos.")
def register_fail(key): _fails.setdefault(key, []).append(time.time())
def clear_fails(key): _fails.pop(key, None)
def client_ip(request: Request):
    fwd = request.headers.get("x-forwarded-for", "")
    return fwd.split(",")[0].strip() if fwd else (request.client.host if request.client else "?")
