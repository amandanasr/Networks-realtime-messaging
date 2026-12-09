"""Dev tool: runs only the monitoring routes with fake traffic to preview /dashboard."""
import random
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "server"))

import uvicorn
from fastapi import FastAPI

import metrics
from routes.monitoring import router

app = FastAPI()
app.include_router(router)


def fake_traffic():
    for _ in range(3):
        metrics.connection_opened()
    while True:
        metrics.record_message(bytes_in=random.randint(50, 200), bytes_out=random.randint(50, 200))
        metrics.record_latency(random.uniform(5, 40))
        time.sleep(random.uniform(0.2, 1))


if __name__ == "__main__":
    threading.Thread(target=fake_traffic, daemon=True).start()
    uvicorn.run(app, port=8000)