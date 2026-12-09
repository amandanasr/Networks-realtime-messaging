"""Tests for Protocol B POST /api/send (run: py -m pytest tests/test_sse.py)."""
from fastapi.testclient import TestClient
from server.main import create_app


def make_client(tmp_path):
    return TestClient(create_app(str(tmp_path / "test.db")))


MSG = {"type": "msg", "id": "t1", "from": "alice", "to": "bob", "body": "hi"}


def test_send_returns_ack(tmp_path):
    r = make_client(tmp_path).post("/api/send", json=MSG)
    assert r.status_code == 200
    assert r.json()["type"] == "ack"
    assert r.json()["id"] == "t1"


def test_duplicate_gets_same_seq(tmp_path):
    c = make_client(tmp_path)
    first = c.post("/api/send", json=MSG).json()
    second = c.post("/api/send", json=MSG).json()
    assert first["seq"] == second["seq"]


def test_missing_field_returns_error(tmp_path):
    bad = {"type": "msg", "id": "t2", "from": "alice", "body": "hi"}
    r = make_client(tmp_path).post("/api/send", json=bad)
    assert r.status_code == 400
    assert "MISSING_FIELD" in r.json()["body"]


def test_malformed_json(tmp_path):
    r = make_client(tmp_path).post("/api/send", content="{oops")
    assert r.status_code == 400
    assert "MALFORMED_JSON" in r.json()["body"]