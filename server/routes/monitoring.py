"""Monitoring routes: /metrics (JSON) and /dashboard (live page)."""
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse

from server import metrics

router = APIRouter()
STATIC_DIR = Path(__file__).parent.parent / "static"


@router.get("/metrics")
def get_metrics(request: Request):
    data = metrics.snapshot()
    manager = getattr(request.app.state, "manager", None)
    if manager is not None:                      # her counters are the source for errors
        data["errors"] = manager.stats["errors"]
        data["duplicates"] = manager.stats["duplicates"]
    return data


@router.get("/dashboard")
def dashboard():
    return FileResponse(STATIC_DIR / "dashboard.html")