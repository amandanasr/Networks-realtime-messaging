"""Server metrics: in-memory counters, safe to call from any thread.
The server (main.py) calls the record_* functions; /metrics returns snapshot()."""
import threading
import time
from collections import deque

_lock = threading.Lock()
_started_at = time.time()

_active_connections = 0
_total_messages = 0
_bytes_in = 0
_bytes_out = 0
_errors = 0
_message_times = deque()        # timestamps of recent messages, for messages/sec
_latencies = deque(maxlen=500)  # recent latencies in ms, for avg latency

RATE_WINDOW_SECONDS = 10


def connection_opened():
    global _active_connections
    with _lock:
        _active_connections += 1


def connection_closed():
    global _active_connections
    with _lock:
        _active_connections = max(0, _active_connections - 1)


def record_message(bytes_in=0, bytes_out=0):
    """Call once per message handled."""
    global _total_messages, _bytes_in, _bytes_out
    with _lock:
        _total_messages += 1
        _bytes_in += bytes_in
        _bytes_out += bytes_out
        _message_times.append(time.time())


def record_error():
    global _errors
    with _lock:
        _errors += 1


def record_latency(ms):
    with _lock:
        _latencies.append(ms)


def snapshot():
    """Return all metrics as a plain dict (JSON-ready)."""
    now = time.time()
    with _lock:
        while _message_times and now - _message_times[0] > RATE_WINDOW_SECONDS:
            _message_times.popleft()
        rate = len(_message_times) / RATE_WINDOW_SECONDS
        avg_latency = sum(_latencies) / len(_latencies) if _latencies else 0.0
        return {
            "active_connections": _active_connections,
            "total_messages": _total_messages,
            "messages_per_second": round(rate, 2),
            "bytes_in": _bytes_in,
            "bytes_out": _bytes_out,
            "errors": _errors,
            "avg_latency_ms": round(avg_latency, 2),
            "uptime_seconds": int(now - _started_at),
        }


def reset():
    """Zero everything (used by tests and benchmarks)."""
    global _active_connections, _total_messages, _bytes_in, _bytes_out, _errors, _started_at
    with _lock:
        _active_connections = _total_messages = _bytes_in = _bytes_out = _errors = 0
        _message_times.clear()
        _latencies.clear()
        _started_at = time.time()