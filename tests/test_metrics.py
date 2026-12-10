import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent.parent / "server"))

import pytest
import metrics


@pytest.fixture(autouse=True)
def clean():
    metrics.reset()


def test_connections_up_and_down():
    metrics.connection_opened()
    metrics.connection_opened()
    metrics.connection_closed()
    assert metrics.snapshot()["active_connections"] == 1


def test_connections_never_negative():
    metrics.connection_closed()
    assert metrics.snapshot()["active_connections"] == 0


def test_message_counters():
    metrics.record_message(bytes_in=100, bytes_out=200)
    metrics.record_message(bytes_in=50)
    s = metrics.snapshot()
    assert s["total_messages"] == 2
    assert s["bytes_in"] == 150
    assert s["bytes_out"] == 200
    assert s["messages_per_second"] > 0


def test_errors_counted():
    metrics.record_error()
    assert metrics.snapshot()["errors"] == 1


def test_average_latency():
    metrics.record_latency(10)
    metrics.record_latency(30)
    assert metrics.snapshot()["avg_latency_ms"] == 20


def test_reset():
    metrics.record_message()
    metrics.reset()
    assert metrics.snapshot()["total_messages"] == 0