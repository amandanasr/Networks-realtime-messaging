import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server import db
from server.routes import auth


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DATABASE_FILE", tmp_path / "t.db")
    db.init_db()
    app = FastAPI()
    app.include_router(auth.router)
    return TestClient(app)


def creds(u="nour", p="hello123"):
    return {"username": u, "password": p}


def token_for(client, u="nour"):
    client.post("/api/register", json=creds(u))
    return client.post("/api/login", json=creds(u)).json()["token"]


def test_register_then_login(client):
    assert client.post("/api/register", json=creds()).status_code == 201
    assert client.post("/api/login", json=creds()).status_code == 200


def test_wrong_password_rejected(client):
    client.post("/api/register", json=creds())
    assert client.post("/api/login", json=creds(p="nope")).status_code == 401


def test_duplicate_username_conflict(client):
    client.post("/api/register", json=creds())
    assert client.post("/api/register", json=creds()).status_code == 409


def test_invalid_username_rejected(client):
    assert client.post("/api/register", json=creds(u="")).status_code == 400


def test_history_needs_token(client):
    assert client.get("/api/history?with=ali").status_code == 401


def test_history_returns_conversation(client):
    token = token_for(client)
    db.save_message("1", "nour", "ali", "hello", 1000)
    db.save_message("2", "ali", "nour", "hi", 2000)
    r = client.get("/api/history?with=ali", headers={"Authorization": f"Bearer {token}"})
    assert [m["body"] for m in r.json()] == ["hello", "hi"]