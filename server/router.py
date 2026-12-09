import json
import time
import uuid
from server import metrics

from .connection_manager import ConnectionManager
from .message_store import MessageStore


def frame(type_: str, to: str, body: str = "", id_: str = "", seq: int = 0) -> dict:
    
    return {"type": type_, "id": id_, "from": "server", "to": to,
            "ts": int(time.time() * 1000), "body": body, "seq": seq}


def validate_msg(m: dict):
   
    for field in ("id", "to", "body"):
        if not isinstance(m.get(field), str) or not m[field]:
            return f"Invalid message format: missing '{field}' field"
    return None


async def handle_frame(raw: str, user: str, manager: ConnectionManager,
                       store: MessageStore):
    try:
        m = json.loads(raw)
        if not isinstance(m, dict):
            raise ValueError
    except ValueError:
        manager.stats["errors"] += 1
        await manager.send_frame(user, frame("error", user, "Malformed JSON"))
        return

    if "type" not in m and "recipient" in m:
        m = {"type": "msg", "id": str(uuid.uuid4()),
             "to": m.get("recipient"), "body": m.get("message")}

    if m.get("type") == "sync":
        last = m.get("seq", m.get("since", 0))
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
            await manager.send_frame(user, frame("error", user, error, m.get("id") or ""))
            return

        msg = {"id": m["id"], "from": user,       
               "to": m["to"], "body": m["body"],  
               "ts": m["ts"] if isinstance(m.get("ts"), int) else int(time.time() * 1000)}

        seq, is_new = store.save(msg)             
        await manager.send_frame(user, frame("ack", user, "stored", msg["id"], seq))
        if not is_new:                           
            manager.stats["duplicates"] += 1
            return
        manager.stats["messages"] += 1
        
        fwd = {"type": "msg", **msg, "seq": seq}
        metrics.record_message(bytes_in=len(m["body"].encode("utf-8")),
                               bytes_out=len(json.dumps(fwd).encode("utf-8")))
        await manager.send_frame(msg["to"], fwd)
        return

    manager.stats["errors"] += 1
    await manager.send_frame(user, frame("error", user,
                                         f"Unknown type '{m.get('type')}'"))