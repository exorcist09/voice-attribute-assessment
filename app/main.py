"""FastAPI entry point for the caller attribute service."""
import asyncio
from collections.abc import Callable
from contextlib import asynccontextmanager
import os
from pathlib import Path
from time import perf_counter
from uuid import uuid4

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.intake import RETRY, UploadIntake
from app.models import AnalyzeResponse
from app.service import LOG, AnalysisPool, Analyzer, Busy, Deadline, Settings
from app.streaming import router as stream_router

STATIC = Path(__file__).with_name("static")


def create_app(settings: Settings | None = None, load_analyzer: Callable = Analyzer.load) -> FastAPI:
    settings = settings or Settings.from_env()

    @asynccontextmanager
    async def lifespan(application: FastAPI):
        application.state.pool = AnalysisPool(settings)

        async def load() -> None:
            started = perf_counter()
            try:
                application.state.analyzer = await asyncio.get_running_loop().run_in_executor(
                    application.state.pool.executor, load_analyzer, settings,
                )
            except Exception as error:
                LOG.error("model_startup_failed error_type=%s", type(error).__name__)
            else:
                LOG.info("model_ready startup_ms=%d", round((perf_counter() - started) * 1000))

        startup = asyncio.create_task(load())
        try:
            yield
        finally:
            await startup
            application.state.analyzer = None
            await application.state.pool.close()

    application = FastAPI(title="Caller Attribute Inference", lifespan=lifespan)
    application.state.analyzer = None
    application.state.settings = settings
    application.state.streams = 0
    application.include_router(stream_router)
    application.mount("/assets", StaticFiles(directory=STATIC), name="assets")
    application.add_middleware(UploadIntake, capacity=settings.workers + settings.queue,
                               timeout=settings.upload_timeout)

    @application.exception_handler(RequestValidationError)
    async def validation_error(request: Request, error: RequestValidationError) -> JSONResponse:
        return JSONResponse({"detail": "Provide a multipart file in the audio field"}, status_code=422)

    @application.get("/healthz")
    async def healthz() -> dict:
        return {"ok": True}

    @application.get("/readyz")
    async def readyz() -> JSONResponse:
        ready = application.state.analyzer is not None
        return JSONResponse({"ready": ready}, status_code=200 if ready else 503,
                            headers=None if ready else RETRY)

    @application.get("/", include_in_schema=False)
    @application.get("/live", include_in_schema=False)
    @application.get("/evaluation", include_in_schema=False)
    async def page() -> FileResponse:
        return FileResponse(STATIC / "index.html")

    @application.get("/evaluation/report.json", include_in_schema=False)
    async def evaluation_report() -> FileResponse:
        report = Path(os.getenv("REPORT_PATH", "reports/evaluation.json"))
        if not report.is_file():
            raise HTTPException(404, "No evaluation report is available")
        return FileResponse(report, media_type="application/json", headers={"Cache-Control": "no-store"})

    @application.post("/analyze", response_model=AnalyzeResponse)
    async def analyze(audio: UploadFile = File(...)) -> AnalyzeResponse:
        started = perf_counter()
        try:
            analyzer = application.state.analyzer
            if analyzer is None:
                raise HTTPException(503, "Analysis models are not ready", headers=RETRY)
            try:
                source = await audio.read()
            finally:
                await audio.close()
            return await application.state.pool.run(analyzer, source, uuid4(), started)
        except Busy:
            raise HTTPException(503, "Analysis capacity is busy", headers=RETRY) from None
        except Deadline:
            raise HTTPException(503, "Analysis exceeded its processing budget", headers=RETRY) from None
        except HTTPException:
            raise
        except Exception as error:
            LOG.error("analysis_failed error_type=%s", type(error).__name__)
            raise HTTPException(500, "Audio analysis failed") from None
        finally:
            if not audio.file.closed:
                await audio.close()

    return application


app = create_app()
