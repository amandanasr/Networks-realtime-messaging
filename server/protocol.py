"""
protocol.py - message validation (owned by Member 3).

Every incoming message, from WebSocket (Protocol A) or HTTP (Protocol B),
goes through parse_message(). It checks the rules in docs/protocol.md
and returns either a clean dict or raises a ProtocolError with an error code.
"""
import json

# Allowed values for the "type" field
VALID_TYPES = {"register", "login", "msg", "ack", "sync", "history", "error"}

# Fields that must be present for each type (from docs/protocol.md)
REQUIRED_FIELDS = {
    "register": ["type", "from", "body"],
    "login": ["type", "from", "body"],
    "msg": ["type", "id", "from", "to", "body"],
    "sync": ["type", "from", "seq"],
    "history": ["type", "from"],
    "ack": ["type", "id", "seq"],
    "error": ["type", "body"],
}

MAX_BODY_LENGTH = 10_000


class ProtocolError(Exception):
    """Raised when a message breaks the protocol rules."""

    def __init__(self, code, detail=""):
        self.code = code
        self.detail = detail
        super().__init__(f"{code}: {detail}")


def parse_message(raw, default_from=None):
    """
    Validate one incoming message.

    raw: a JSON string (or bytes).
    default_from: for connection-based clients (WebSocket) the server already
        knows who is connected, so it passes the username here and it is used
        as "from" (overriding any fake value the client sent).
    Returns: the message as a dict if it is valid.
    Raises: ProtocolError with a code from docs/protocol.md if not.
    """
    # 1. Must be valid JSON
    try:
        msg = json.loads(raw)
    except (json.JSONDecodeError, TypeError, UnicodeDecodeError):
        raise ProtocolError("MALFORMED_JSON", "not valid JSON")

    # 2. Must be a JSON object, not a list or a number
    if not isinstance(msg, dict):
        raise ProtocolError("MALFORMED_JSON", "message must be a JSON object")

    # Server knows who is connected: fill in (and override) "from"
    if default_from is not None:
        msg["from"] = default_from

    # 3. The type must be one we know
    msg_type = msg.get("type")
    if msg_type not in VALID_TYPES:
        raise ProtocolError("UNKNOWN_TYPE", str(msg_type))

    # 4. All required fields for that type must be present
    for field in REQUIRED_FIELDS[msg_type]:
        if field not in msg or msg[field] is None:
            raise ProtocolError("MISSING_FIELD", field)

    # 5. The body must be a string and not too long
    body = msg.get("body", "")
    if not isinstance(body, str):
        raise ProtocolError("MALFORMED_JSON", "body must be a string")
    if len(body) > MAX_BODY_LENGTH:
        raise ProtocolError("BODY_TOO_LARGE", f"max {MAX_BODY_LENGTH} characters")

    # 6. If encrypted, a nonce must come with it
    if msg.get("enc") is True and not msg.get("nonce"):
        raise ProtocolError("MISSING_FIELD", "nonce")

    return msg


def make_error(err, to=None):
    """Build the error message to send back, matching docs/protocol.md."""
    return {
        "type": "error",
        "from": "server",
        "to": to,
        "body": f"{err.code}: {err.detail}",
        "seq": 0,
    }