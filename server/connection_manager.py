from fastapi import WebSocket, WebSocketDisconnect
from typing import Optional
import asyncio

class ConnectionManager:
    def __init__(self):
       self.active_connections: dict[str, WebSocket] = {}

       self._lock = None
       self.stats = {"messages": 0, "duplicates": 0, "errors": 0}

    @property
    def lock(self):
        # Created on first use, when an event loop is already running
        # (needed on Python 3.9).
        if self._lock is None:
            self._lock = asyncio.Lock()
        return self._lock

    async def connect(self, username: str, websocket: WebSocket):
        await websocket.accept()
        async with self.lock:
            self.active_connections[username] = websocket

        print(f"{username} connected.")

    async def disconnect(self, username: str, websocket: Optional[WebSocket] = None):
        async with self.lock:
            current_connection = self.active_connections.get(username)

            if current_connection is not None:
                if websocket is None or current_connection is websocket:
                    del self.active_connections[username]
                    print(f"{username} disconnected.")

    async def send_personal_message(self, username: str, message: dict):
        websocket = self.active_connections.get(username)

        if websocket is None:
            return False

        try: 
            await websocket.send_json(message)
            return True

        except (WebSocketDisconnect, RuntimeError):
            await self.disconnect(username, websocket)
            return False

    def is_connected(self, username: str) -> bool:
        return username in self.active_connections

    def get_active_users(self) -> list[str]:
        return list(self.active_connections.keys())

    
    async def send_message(self, sender: str, recipient: str, message: dict):
    
        websocket = self.active_connections.get(recipient)

        if websocket is None:
            return False

        try:
            await websocket.send_json({
                "sender": sender,
                "recipient": recipient,
                "message": message
            })
            return True

        except (WebSocketDisconnect, RuntimeError):
            await self.disconnect(recipient, websocket)
            return False

    async def send_frame(self, username: str, frame: dict) -> bool:
        websocket = self.active_connections.get(username)

        if websocket is None:
            return False

        try:
            await websocket.send_json(frame)
            return True

        except Exception:
            await self.disconnect(username, websocket)
            return False