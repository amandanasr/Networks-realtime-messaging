"""Run:  python -m uvicorn server.main:app --host 0.0.0.0 --port 8000"""
import logging
import os
from typing import Optional

from fastapi import FastAPI, WebSocket, WebSocketDisconnect

from fastapi import FastAPI, WebSocket, WebSocketDisconnect

from server.connection_manager import ConnectionManager
from server.message_store import MessageStore
from server.router import handle_frame
from server.routes.sse import router as sse_router

log = logging.getLogger("server")


def create_app(db_path: Optional[str] = None) -> FastAPI:
    app = FastAPI()
    app.state.manager = ConnectionManager()
    app.state.store = MessageStore(db_path or os.environ.get("MSG_DB", "messages.db"))
    app.include_router(sse_router)

    @app.websocket("/ws/{username}")
    async def websocket_endpoint(websocket: WebSocket, username: str):
        manager, store = app.state.manager, app.state.store
        await manager.connect(username, websocket)
        try:
            while True:
                raw = await websocket.receive_text()
                await handle_frame(raw, username, manager, store)
        except WebSocketDisconnect:
            pass                      # normal close
        except Exception:
            manager.stats["errors"] += 1
            log.exception("connection error for %s", username)
        finally:
            # removes only THIS client; everyone else keeps working
            await manager.disconnect(username, websocket)

    return app


app = create_app()