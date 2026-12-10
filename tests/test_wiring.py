import time

from fastapi.testclient import TestClient

from server import metrics
from server.main import create_app


def test_connection_count_goes_up_and_down(tmp_path):
    metrics.reset()
    client = TestClient(create_app(str(tmp_path / "t.db")))
    with client.websocket_connect("/ws/alice"):
        assert client.get("/metrics").json()["active_connections"] == 1
    time.sleep(0.3)  # let the server's finally-block run
    assert client.get("/metrics").json()["active_connections"] == 0


def test_message_updates_metrics(tmp_path):
    metrics.reset()
    client = TestClient(create_app(str(tmp_path / "t.db")))
    with client.websocket_connect("/ws/alice") as a:
        a.send_json({"type": "msg", "id": "m1", "to": "bob", "body": "hi"})
        a.receive_json()  # the ack
    data = client.get("/metrics").json()
    assert data["total_messages"] == 1
    assert data["bytes_in"] > 0