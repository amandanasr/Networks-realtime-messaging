import json
import time
import uuid
from server import metrics

from .connection_manager import ConnectionManager
from .message_store import MessageStore
from .protocol import ProtocolError, make_error, parse_message


def frame(type_: str, to: str, body: str = "", id_: str = "", seq: int = 0) -> dict:

    return {"type": type_, "id": id_, "from": "server", "to": to,
            "ts": int(time.time() * 1000), "body": body, "seq": seq}


def validate_msg(m: dict):
    # Extra safety net: id/to/body must be non-empty strings
    for field in ("id", "to", "body"):
        if not isinstance(m.get(field), str) or not m[field]:
            return f"MISSING_FIELD: {field}"
    return None


def _upgrade_legacy(raw: str) -> str:
    """Old clients send {"recipient": ..., "message": ...} with no type.
    Convert that to the standard msg envelope before validating."""
    try:
        m = json.loads(raw)
    except (ValueError, TypeError):
        return raw
    if isinstance(m, dict) and "type" not in m and "recipient" in m:
        return json.dumps({"type": "msg", "id": str(uuid.uuid4()),
                           "to": m.get("recipient"), "body": m.get("message")})
    return raw


async def handle_frame(raw: str, user: str, manager: ConnectionManager,
                       store: MessageStore):
    # Shared validator (server/protocol.py): same rules and error codes
    # for Protocol A (WebSocket) and Protocol B (HTTP + SSE).
    try:
        m = parse_message(_upgrade_legacy(raw), default_from=user)
    except ProtocolError as err:
        manager.stats["errors"] += 1
        await manager.send_frame(user, make_error(err, to=user))
        return

    if m.get("type") == "sync":
        last = m.get("seq", 0)
        if not isinstance(last, int):
            last = 0
        for old in store.messages_since(user, last):
            if not await manager.send_frame(user, old):
                break
        return

    if m.get("type") == "msg":
        error = validate_msg(m)
        if error:
            manager.stats["errors"] += 1
            err_frame = frame("error", user, error, m.get("id") or "")
            await manager.send_frame(user, err_frame)
            return

        msg = {"id": m["id"], "from": user,
               "to": m["to"], "body": m["body"],
               "ts": m["ts"] if isinstance(m.get("ts"), int) else int(time.time() * 1000)}

        # Encrypted message: keep the flag and nonce so the receiver can decrypt.
        # The body is already ciphertext; the server never sees the plain text.
        if m.get("enc") is True:
            msg["enc"] = True
            msg["nonce"] = m["nonce"]

        seq, is_new = store.save(msg)
        await manager.send_frame(user, frame("ack", user, "stored", msg["id"], seq))
        if not is_new:
            manager.stats["duplicates"] += 1
            return
        manager.stats["messages"] += 1
                # Shown in the server window so the TA can see what the server handles.
        # For an encrypted message the body printed here is ciphertext.
        try:
            line = f"[msg] {user} -> {msg['to']} | enc={msg.get('enc', False)} | seq={seq} | body={msg['body'][:60]}"
            # backslashreplace: a window that cannot show Arabic prints \u escapes instead of failing
            print(line.encode("ascii", "backslashreplace").decode("ascii"), flush=True)
        except Exception:
            pass  # logging must never stop a message from being delivered

        fwd = {"type": "msg", **msg, "seq": seq}
        metrics.record_message(bytes_in=len(m["body"].encode("utf-8")),
                               bytes_out=len(json.dumps(fwd).encode("utf-8")))
        await manager.send_frame(msg["to"], fwd)
        return

    manager.stats["errors"] += 1
    err = ProtocolError("UNKNOWN_TYPE", f"'{m.get('type')}' is not handled on this connection")
    await manager.send_frame(user, make_error(err, to=user))