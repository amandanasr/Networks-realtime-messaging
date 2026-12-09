"""Tests for server/protocol.py (run with: python -m pytest tests/test_protocol.py)."""
import json
import pytest
from server.protocol import parse_message, make_error, ProtocolError


def test_valid_msg():
    raw = json.dumps({"type": "msg", "id": "1", "from": "alice", "to": "bob", "body": "hi"})
    assert parse_message(raw)["body"] == "hi"


def test_broken_json():
    with pytest.raises(ProtocolError) as e:
        parse_message("{not json")
    assert e.value.code == "MALFORMED_JSON"


def test_not_an_object():
    with pytest.raises(ProtocolError) as e:
        parse_message("[1, 2, 3]")
    assert e.value.code == "MALFORMED_JSON"


def test_unknown_type():
    with pytest.raises(ProtocolError) as e:
        parse_message(json.dumps({"type": "banana"}))
    assert e.value.code == "UNKNOWN_TYPE"


def test_missing_field():
    raw = json.dumps({"type": "msg", "id": "1", "from": "alice", "body": "hi"})
    with pytest.raises(ProtocolError) as e:
        parse_message(raw)
    assert e.value.code == "MISSING_FIELD"
    assert e.value.detail == "to"


def test_body_too_large():
    raw = json.dumps({"type": "msg", "id": "1", "from": "a", "to": "b", "body": "x" * 10_001})
    with pytest.raises(ProtocolError) as e:
        parse_message(raw)
    assert e.value.code == "BODY_TOO_LARGE"


def test_encrypted_without_nonce():
    raw = json.dumps({"type": "msg", "id": "1", "from": "a", "to": "b", "body": "abc", "enc": True})
    with pytest.raises(ProtocolError) as e:
        parse_message(raw)
    assert e.value.code == "MISSING_FIELD"


def test_make_error_format():
    err = make_error(ProtocolError("MISSING_FIELD", "to"), to="alice")
    assert err["type"] == "error"
    assert err["body"] == "MISSING_FIELD: to"