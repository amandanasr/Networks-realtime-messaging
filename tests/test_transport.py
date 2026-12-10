import pytest
from fastapi.testclient import TestClient

from server.main import create_app


@pytest.fixture
def client(tmp_path):
    return TestClient(create_app(str(tmp_path / "test.db")))


def msg(id_, to, body):
    return {"type": "msg", "id": id_, "to": to, "body": body}


def test_ack_and_forward(client):
    with client.websocket_connect("/ws/lina") as a, client.websocket_connect("/ws/ahmed") as b:
        a.send_json(msg("1", "ahmed", "hi"))
        ack = a.receive_json()
        assert ack["type"] == "ack" and ack["id"] == "1" and ack["seq"] == 1
        got = b.receive_json()
        assert got["from"] == "lina" and got["body"] == "hi" and got["seq"] == 1


def test_duplicate_is_acked_but_not_forwarded_twice(client):
    with client.websocket_connect("/ws/lina") as a, client.websocket_connect("/ws/ahmed") as b:
        a.send_json(msg("1", "ahmed", "hi")); a.receive_json(); b.receive_json()
        a.send_json(msg("1", "ahmed", "hi"))          # sender retry
        assert a.receive_json()["type"] == "ack"
        a.send_json(msg("2", "ahmed", "next")); a.receive_json()
        assert b.receive_json()["id"] == "2"        # id 1 was not sent again


def test_offline_messages_arrive_on_sync(client):
    with client.websocket_connect("/ws/lina") as a:
        for i in range(3):
            a.send_json(msg(f"m{i}", "ahmed", str(i))); a.receive_json()
    with client.websocket_connect("/ws/ahmed") as b:
        b.send_json({"type": "sync", "seq": 1})
        assert [b.receive_json()["seq"] for _ in range(2)] == [2, 3]


def test_bad_input_and_disconnect_do_not_break_others(client):
    with client.websocket_connect("/ws/lina") as a:
        with client.websocket_connect("/ws/ahmed"):
            pass                                    # ahmed closes
        a.send_text("not json")
        assert a.receive_json()["type"] == "error"  # lina survives
        a.send_json({"type": "msg", "id": "x", "body": "no recipient"})
        assert "MISSING_FIELD: to" in a.receive_json()["body"]
        a.send_json(msg("y", "ahmed", "hello"))
        assert a.receive_json()["type"] == "ack"    # stored for offline ahmed


def test_sender_cannot_be_spoofed(client):
    with client.websocket_connect("/ws/lina") as a, client.websocket_connect("/ws/ahmed") as b:
        a.send_json({**msg("1", "ahmed", "hi"), "from": "mallory"})
        a.receive_json()
        assert b.receive_json()["from"] == "lina"