import hashlib, hmac, os, time, base64
from datetime import datetime, timedelta, timezone
import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from . import config, db

ITER = 600_000
bearer = HTTPBearer(auto_error=False)

def hash_password(pw: str) -> str:
    salt = os.urandom(16)
    h = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, ITER)
    return f"pbkdf2${ITER}${base64.b64encode(salt).decode()}${base64.b64encode(h).decode()}"

def verify_password(pw: str, stored: str) -> bool:
    try:
        _, it, salt, h = stored.split("$")
        calc = hashlib.pbkdf2_hmac("sha256", pw.encode(), base64.b64decode(salt), int(it))
        return hmac.compare_digest(calc, base64.b64decode(h))
    except Exception:
        return False

def validate_password_policy(pw: str):
    if len(pw) < 10 or pw.lower() == pw or not any(c.isdigit() for c in pw):
        raise HTTPException(400, "Senha precisa de 10+ caracteres, 1 maiúscula e 1 número")

def create_token(user) -> str:
    now = datetime.now(timezone.utc)
    payload = {"sub": str(user["id"]), "role": user["role"], "iat": now,
               "exp": now + timedelta(hours=config.TOKEN_HOURS)}
    return jwt.encode(payload, config.SECRET_KEY, algorithm="HS256")

def current_user(cred: HTTPAuthorizationCredentials = Depends(bearer)):
    if not cred:
        raise HTTPException(401, "Não autenticado")
    try:
        data = jwt.decode(cred.credentials, config.SECRET_KEY, algorithms=["HS256"])
    except jwt.PyJWTError:
        raise HTTPException(401, "Sessão inválida ou expirada")
    user = db.one("SELECT id,email,name,role,active FROM users WHERE id=?", (int(data["sub"]),))
    if not user or not user["active"]:
        raise HTTPException(401, "Usuário inativo")
    return user

def require(*roles):
    def dep(user=Depends(current_user)):
        if user["role"] not in roles:
            raise HTTPException(403, "Sem permissão")
        return user
    return dep

# Rate limit simples de login (em memória por instância)
_fails: dict = {}
def check_rate(key: str):
    now = time.time()
    arr = [t for t in _fails.get(key, []) if now - t < 900]
    _fails[key] = arr
    if len(arr) >= 5:
        raise HTTPException(429, "Muitas tentativas. Aguarde 15 minutos.")
def register_fail(key: str):
    _fails.setdefault(key, []).append(time.time())
def clear_fails(key: str):
    _fails.pop(key, None)

def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for", "")
    return fwd.split(",")[0].strip() if fwd else (request.client.host if request.client else "?")
