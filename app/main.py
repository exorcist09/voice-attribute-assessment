"""FastAPI entry point for the caller attribute service."""
from uuid import uuid4

from fastapi import FastAPI, File, UploadFile
from fastapi.responses import JSONResponse

from app.models import AnalyzeResponse

app = FastAPI(title="Caller Attribute Inference")
app.state.ready = False


@app.get("/healthz")
async def healthz() -> dict:
    return {"ok": True}


@app.get("/readyz")
async def readyz() -> JSONResponse:
    ready = app.state.ready
    return JSONResponse({"ready": ready}, status_code=200 if ready else 503)


@app.post("/analyze", response_model=AnalyzeResponse)
async def analyze(audio: UploadFile = File(...)) -> AnalyzeResponse:
    await audio.close()
    return AnalyzeResponse(contact_id=uuid4())
