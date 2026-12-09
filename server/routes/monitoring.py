"""Monitoring routes: /metrics (JSON) and /dashboard (live page)."""
from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import FileResponse

import metrics

router = APIRouter()
STATIC_DIR = Path(__file__).parent.parent / "static"


@router.get("/metrics")
def get_metrics():
    return metrics.snapshot()


@router.get("/dashboard")
def dashboard():
    return FileResponse(STATIC_DIR / "dashboard.html")