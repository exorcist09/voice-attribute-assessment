"""Common report metadata and numeric summaries."""
from datetime import datetime, timezone
import json
from pathlib import Path
import platform
from tempfile import NamedTemporaryFile

import numpy as np

from app.audio import WINDOW_SECONDS
from app.model_assets import model_manifest


def summary(values: list[float]) -> dict:
    return {
        "count": len(values), "mean": float(np.mean(values)) if values else None,
        "p50": float(np.percentile(values, 50)) if values else None,
        "p95": float(np.percentile(values, 95)) if values else None,
    }


def metadata(cpu: str) -> dict:
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "cpu": cpu or platform.processor() or platform.machine(),
        "platform": platform.platform(), "python": platform.python_version(),
        "window_seconds": WINDOW_SECONDS,
        "models": {name: item["revision"] for name, item in model_manifest().items()},
    }


def write_report(path: Path, report: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, delete=False) as handle:
        pending = Path(handle.name)
        try:
            json.dump(report, handle, indent=2, allow_nan=False)
            handle.write("\n")
        except Exception:
            handle.close()
            pending.unlink(missing_ok=True)
            raise
    try:
        pending.replace(path)
    finally:
        pending.unlink(missing_ok=True)
