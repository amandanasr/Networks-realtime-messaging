"""HTTP endpoints for registration, login, user list and message history."""
import secrets

from fastapi import APIRouter, Depends, Header, HTTPException, Query
from pydantic import BaseModel

from server import db

router = APIRouter(prefix="/api")
_tokens: dict = {}   # token -> username (in memory: a server restart means log in again)


class Credentials(BaseModel):
    username: str
    password: str


def user_for_token(token: str):
    """Return the username for a token, or None. The WebSocket can use this too."""
    return _tokens.get(token)


def current_user(authorization: str = Header(default="")) -> str:
    user = user_for_token(authorization.removeprefix("Bearer ").strip())
    if user is None:
        raise HTTPException(status_code=401, detail="invalid or missing token")
    return user


@router.post("/register", status_code=201)
def register(c: Credentials):
    error = db.validate_credentials(c.username, c.password)
    if error:
        raise HTTPException(status_code=400, detail=error)
    if not db.register_user(c.username, c.password):
        raise HTTPException(status_code=409, detail="username already exists")
    return {"ok": True}


@router.post("/login")
def login(c: Credentials):
    if not db.authenticate_user(c.username, c.password):
        raise HTTPException(status_code=401, detail="wrong username or password")
    token = secrets.token_urlsafe(24)
    _tokens[token] = c.username
    return {"token": token, "username": c.username}


@router.get("/users")
def users(user: str = Depends(current_user)):
    return db.list_users()


@router.get("/history")
def history(other: str = Query(alias="with"), user: str = Depends(current_user)):
    """Full conversation between the logged-in user and `other`, from any device."""
    return db.get_message_history(user, other)