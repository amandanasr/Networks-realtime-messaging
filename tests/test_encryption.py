"""Encrypted messages must keep enc + nonce through storage, SSE send and sync replay."""
from fastapi.testclient import TestClient
from server.main import create_app

ENC_MSG = {"type": "msg", "id": "e1", "from": "alice", "to": "bob",
           "body": "q83vEjR0cipher==", "enc": True, "nonce": "bm9uY2U9PQ=="}


def make_client(tmp_path):
    return TestClient(create_app(str(tmp_path / "enc.db")))


def test_ws_forward_keeps_nonce(tmp_path):
    c = make_client(tmp_path)
    with c.websocket_connect("/ws/bob") as bob, c.websocket_connect("/ws/alice") as alice:
        alice.send_json(ENC_MSG)
        assert alice.receive_json()["type"] == "ack"
        got = bob.receive_json()
        assert got["enc"] is True
        assert got["nonce"] == ENC_MSG["nonce"]
        assert got["body"] == ENC_MSG["body"]


def test_sync_replay_keeps_nonce(tmp_path):
    c = make_client(tmp_path)
    r = c.post("/api/send", json=ENC_MSG)
    assert r.status_code == 200
    with c.websocket_connect("/ws/bob") as bob:
        bob.send_json({"type": "sync", "seq": 0})
        got = bob.receive_json()
        assert got["enc"] is True
        assert got["nonce"] == ENC_MSG["nonce"]


def test_plain_message_has_no_enc(tmp_path):
    c = make_client(tmp_path)
    plain = {"type": "msg", "id": "p1", "from": "alice", "to": "bob", "body": "hi"}
    c.post("/api/send", json=plain)
    with c.websocket_connect("/ws/bob") as bob:
        bob.send_json({"type": "sync", "seq": 0})
        got = bob.receive_json()
        assert "enc" not in got
        assert got["body"] == "hi"


def test_missing_nonce_rejected(tmp_path):
    c = make_client(tmp_path)
    bad = dict(ENC_MSG, id="e2")
    del bad["nonce"]
    r = c.post("/api/send", json=bad)
    assert r.status_code == 400
    assert "MISSING_FIELD" in r.json()["body"]
