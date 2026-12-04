import hmac
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from app.auth import TOKEN_TTL_SECONDS, create_admin_token, require_admin
from app.config import settings

router = APIRouter(prefix="/auth", tags=["Admin Auth"])


class AdminLoginRequest(BaseModel):
    username: str
    password: str


@router.post("/login")
def admin_login(req: AdminLoginRequest):
    user_ok = hmac.compare_digest(req.username.strip(), settings.ADMIN_USERNAME)
    pass_ok = hmac.compare_digest(req.password, settings.ADMIN_PASSWORD)
    if not (user_ok and pass_ok):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid username or password",
        )
    token = create_admin_token(settings.ADMIN_USERNAME)
    return {
        "access_token": token,
        "token_type": "bearer",
        "username": settings.ADMIN_USERNAME,
        "role": "admin",
        "expires_in": TOKEN_TTL_SECONDS,
    }


@router.get("/me")
def admin_me(admin=Depends(require_admin)):
    return {
        "username": admin.get("sub"),
        "role": admin.get("role", "admin"),
    }
