from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from server.connection_manager import ConnectionManager

app = FastAPI()

manager = ConnectionManager()


@app.websocket("/ws/{username}")
async def websocket_endpoint(websocket: WebSocket, username: str):
    await manager.connect(username, websocket)

    try:
        while True:
            
            data = await websocket.receive_json()

            recipient = data.get("recipient")
            message = data.get("message")

            if recipient and isinstance(message, str):
                await manager.send_message(
                    username,
                    recipient,
                    {"text": message}
                )


    except WebSocketDisconnect:
        await manager.disconnect(username, websocket)
