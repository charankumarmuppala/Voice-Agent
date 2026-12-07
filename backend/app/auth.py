import base64
import hashlib
import hmac
import json
import logging
import secrets
import time
from typing import Dict, Any
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.config import settings
from app.database import get_db
from app.models import AdminUser, RevokedToken

logger = logging.getLogger(__name__)
_PROCESS_FALLBACK_SECRET = secrets.token_hex(32)
_bearer_scheme = HTTPBearer(auto_error=False)
TOKEN_TTL_SECONDS = 12 * 3600  # 12 hours
PBKDF2_ITERATIONS = 200_000


def _get_signing_secret() -> bytes:
    raw = (settings.ADMIN_SECRET_KEY or settings.GEMINI_API_KEY or _PROCESS_FALLBACK_SECRET).strip()
    return hashlib.sha256(raw.encode("utf-8")).digest()


def hash_password(password: str) -> str:
    """Hash a password with PBKDF2-HMAC-SHA256 and a random 16-byte salt."""
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("ascii"), PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${dk.hex()}"


def verify_password(plain_password: str, stored_hash: str) -> bool:
    """Verify a plaintext password against a PBKDF2-HMAC-SHA256 hash."""
    try:
        scheme, iter_str, salt, expected_hex = stored_hash.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        iters = int(iter_str)
        dk = hashlib.pbkdf2_hmac("sha256", plain_password.encode("utf-8"), salt.encode("ascii"), iters)
        return hmac.compare_digest(dk.hex(), expected_hex)
    except Exception:
        return False


def ensure_initial_admin(db: Session) -> None:
    """Initialize the first admin account from environment variables if none exists."""
    existing = db.query(AdminUser).first()
    if existing is not None:
        return
    email = (settings.ADMIN_EMAIL or "").strip().lower()
    raw_pw = settings.ADMIN_PASSWORD or ""
    pre_hash = settings.ADMIN_PASSWORD_HASH or ""
    if not email or (not raw_pw and not pre_hash):
        logger.warning("No AdminUser in DB and ADMIN_EMAIL/ADMIN_PASSWORD not set in environment.")
        return
    pw_hash = pre_hash if pre_hash.startswith("pbkdf2_sha256$") else hash_password(raw_pw)
    db.add(AdminUser(email=email, password_hash=pw_hash, role="admin", is_active=1))
    db.commit()


def create_admin_token(email: str) -> str:
    payload = {
        "sub": email,
        "role": "admin",
        "jti": secrets.token_hex(12),
        "exp": int(time.time()) + TOKEN_TTL_SECONDS,
    }
    payload_b64 = base64.urlsafe_b64encode(json.dumps(payload, separators=(",", ":")).encode("utf-8")).decode("ascii").rstrip("=")
    sig = hmac.new(_get_signing_secret(), payload_b64.encode("ascii"), hashlib.sha256).digest()
    sig_b64 = base64.urlsafe_b64encode(sig).decode("ascii").rstrip("=")
    return f"{payload_b64}.{sig_b64}"


def verify_admin_token(token: str) -> Dict[str, Any]:
    try:
        parts = token.split(".")
        if len(parts) != 2:
            raise ValueError("Invalid token format")
        payload_b64, sig_b64 = parts
        expected_sig = hmac.new(_get_signing_secret(), payload_b64.encode("ascii"), hashlib.sha256).digest()
        expected_b64 = base64.urlsafe_b64encode(expected_sig).decode("ascii").rstrip("=")
        if not hmac.compare_digest(sig_b64, expected_b64):
            raise ValueError("Invalid token signature")
        padded = payload_b64 + "=" * (-len(payload_b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        if int(payload.get("exp", 0)) < int(time.time()):
            raise ValueError("Token expired")
        if payload.get("role") != "admin":
            raise ValueError("Insufficient role")
        return payload
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired admin credentials",
            headers={"WWW-Authenticate": "Bearer"},
        ) from exc


def revoke_token(jti: str, db: Session) -> None:
    if not jti:
        return
    if not db.query(RevokedToken).filter(RevokedToken.jti == jti).first():
        db.add(RevokedToken(jti=jti))
        db.commit()


def require_admin(
    creds: HTTPAuthorizationCredentials = Depends(_bearer_scheme),
    db: Session = Depends(get_db),
) -> Dict[str, Any]:
    if not creds or not creds.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Admin authentication required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    payload = verify_admin_token(creds.credentials)
    jti = payload.get("jti")
    if jti and db.query(RevokedToken).filter(RevokedToken.jti == jti).first():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Session has been logged out",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return payload
