"""Run:  py -m uvicorn server.main:app --host 0.0.0.0 --port 8000 --ws-ping-interval 5 --ws-ping-timeout 5
(the ping flags make the server notice dead phones within ~10 s)"""
import logging
import os
import time
from typing import Optional
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles

from server import metrics
from server.connection_manager import ConnectionManager
from server.message_store import MessageStore
from server.router import handle_frame
from server.routes.auth import router as auth_router
from server.routes.monitoring import router as monitoring_router
from server.routes.sse import router as sse_router

log = logging.getLogger("server")


def create_app(db_path: Optional[str] = None) -> FastAPI:
    app = FastAPI()
    app.state.manager = ConnectionManager()
    app.state.store = MessageStore(db_path or os.environ.get("MSG_DB", "messages.db"))
    app.include_router(monitoring_router)   # /metrics and /dashboard
    app.include_router(auth_router)         # /api/register, /api/login, /api/users, /api/history
    app.include_router(sse_router)          # /api/send and /api/stream (Protocol B)

    @app.websocket("/ws/{username}")
    async def websocket_endpoint(websocket: WebSocket, username: str):
        manager, store = app.state.manager, app.state.store
        await manager.connect(username, websocket)
        metrics.connection_opened()
        try:
            while True:
                raw = await websocket.receive_text()
                t0 = time.perf_counter()
                await handle_frame(raw, username, manager, store)
                metrics.record_latency((time.perf_counter() - t0) * 1000)
        except WebSocketDisconnect:
            pass                      # normal close
        except Exception:
            manager.stats["errors"] += 1
            log.exception("connection error for %s", username)
        finally:
            # removes only THIS client; everyone else keeps working
            metrics.connection_closed()
            await manager.disconnect(username, websocket)
    # LAST on purpose: serves the phone page (client/) at http://<ip>:8000/
    app.mount("/", StaticFiles(directory=str(Path(__file__).parent.parent / "client"), html=True), name="client")
    return app


app = create_app()