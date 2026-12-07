from typing import Optional
from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy.orm import Session

from app.auth import (
    TOKEN_TTL_SECONDS,
    create_admin_token,
    ensure_initial_admin,
    require_admin,
    revoke_token,
    verify_password,
)
from app.database import get_db
from app.models import AdminUser

router = APIRouter(prefix="/auth", tags=["Admin Auth"])


class AdminLoginRequest(BaseModel):
    email: Optional[str] = None
    username: Optional[str] = None
    password: str


@router.post("/login")
def admin_login(req: AdminLoginRequest, db: Session = Depends(get_db)):
    ensure_initial_admin(db)
    identifier = (req.email or req.username or "").strip().lower()
    if not identifier or not req.password:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Email and password are required",
        )
    admin = db.query(AdminUser).filter(AdminUser.email == identifier, AdminUser.is_active == 1).first()
    if not admin or not verify_password(req.password, admin.password_hash):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email or password",
        )
    token = create_admin_token(admin.email)
    return {
        "access_token": token,
        "token_type": "bearer",
        "email": admin.email,
        "role": admin.role,
        "expires_in": TOKEN_TTL_SECONDS,
    }


@router.get("/me")
def admin_me(admin=Depends(require_admin)):
    return {
        "email": admin.get("sub"),
        "role": admin.get("role", "admin"),
    }


@router.post("/logout")
def admin_logout(admin=Depends(require_admin), db: Session = Depends(get_db)):
    revoke_token(admin.get("jti", ""), db)
    return {"status": "logged_out"}
