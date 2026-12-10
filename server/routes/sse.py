"""
sse.py - Protocol B: HTTP POST + Server-Sent Events (owned by Member 3).

  POST /api/send    : client sends a msg envelope, gets the ack (or error) back.
  GET  /api/stream  : client opens a one-way stream; server pushes messages.

Both reuse Member 1's handle_frame(), so storing, acking, forwarding and
duplicate detection are the same as in Protocol A (WebSocket).
"""
import asyncio
import json
from typing import Optional

from fastapi import APIRouter, Header, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse

from server.protocol import ProtocolError, make_error, parse_message
from server.router import handle_frame

router = APIRouter(prefix="/api")

KEEPALIVE_SECONDS = 15  # comment line sent when idle so the connection stays open


class SSEConnection:
    """Looks like a WebSocket to ConnectionManager: it only needs send_json()."""

    def __init__(self):
        self.queue: asyncio.Queue = asyncio.Queue()

    async def send_json(self, frame: dict):
        await self.queue.put(frame)


class ReplyCapture:
    """
    Wraps the real ConnectionManager for one POST request.
    handle_frame() sends the ack/error to the sender through send_frame().
    We catch those two so they can be the HTTP response; everything else
    (e.g. forwarding the message to the recipient) goes to the real manager.
    """

    def __init__(self, real_manager, user: str):
        self._real = real_manager
        self._user = user
        self.replies = []
        self.stats = real_manager.stats

    async def send_frame(self, username: str, frame: dict) -> bool:
        if username == self._user and frame.get("type") in ("ack", "error"):
            self.replies.append(frame)
            return True
        return await self._real.send_frame(username, frame)


def _sse_event(frame: dict) -> str:
    """Format one frame as an SSE event. Only msg frames carry an id: line
    (their seq), because the browser sends that back as Last-Event-ID."""
    head = ""
    if frame.get("type") == "msg" and "seq" in frame:
        head = f"id: {frame['seq']}\n"
    return f"{head}data: {json.dumps(frame)}\n\n"


@router.post("/send")
async def send(request: Request):
    raw = await request.body()
    manager = request.app.state.manager
    store = request.app.state.store

    # 1. Validate with the shared validator (Task 3)
    try:
        msg = parse_message(raw)
        if msg["type"] != "msg":
            raise ProtocolError("UNKNOWN_TYPE", "/api/send only accepts type msg")
    except ProtocolError as err:
        manager.stats["errors"] += 1
        return JSONResponse(make_error(err, to=None), status_code=400)

    # 2. Reuse the WebSocket logic: store, ack, forward
    capture = ReplyCapture(manager, msg["from"])
    await handle_frame(raw.decode("utf-8"), msg["from"], capture, store)

    # 3. The ack (or error) becomes the HTTP response
    if not capture.replies:
        return JSONResponse({"type": "error", "from": "server",
                             "body": "INTERNAL: no reply"}, status_code=500)
    reply = capture.replies[0]
    return JSONResponse(reply, status_code=400 if reply["type"] == "error" else 200)


@router.get("/stream")
async def stream(
    request: Request,
    user: str = Query(..., min_length=1),
    last_seq: int = 0,
    last_event_id: Optional[str] = Header(None),
):
    manager = request.app.state.manager
    store = request.app.state.store

    # Reconnect: the browser sends Last-Event-ID automatically; use the larger value
    start = last_seq
    if last_event_id and last_event_id.isdigit():
        start = max(start, int(last_event_id))

    async def event_stream():
        conn = SSEConnection()
        # Register first so no message is missed while we replay history
        async with manager.lock:
            manager.active_connections[user] = conn
        try:
            sent_seq = start
            # 1. Replay everything the client missed
            for old in store.messages_since(user, start):
                sent_seq = max(sent_seq, old["seq"])
                yield _sse_event(old)
            # 2. Then push new frames live
            while True:
                try:
                    frame = await asyncio.wait_for(conn.queue.get(), KEEPALIVE_SECONDS)
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
                    continue
                # Skip a msg already sent during the replay (no duplicates)
                if frame.get("type") == "msg":
                    if frame.get("seq", 0) <= sent_seq:
                        continue
                    sent_seq = frame["seq"]
                yield _sse_event(frame)
        finally:
            # Removes only THIS stream; other clients are not affected
            await manager.disconnect(user, conn)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )