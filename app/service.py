"""Shared analysis pipeline and bounded off-event-loop execution."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import json
import logging
import os
from dataclasses import dataclass
from pathlib import Path
from time import perf_counter
from uuid import UUID

from app.audio import Audio, FRAME, Silero, TARGET_SR, VoiceDetector, decode, select_speech
from app.inference import Predictor
from app.models import AnalyzeResponse

import numpy as np

LOG = logging.getLogger("uvicorn.error")


@dataclass(frozen=True)
class Settings:
    model_dir: Path = Path(".models")
    threads: int = 2
    workers: int = 1
    queue: int = 1
    analysis_budget: float = 20.0
    upload_timeout: float = 15.0
    session_timeout: float = 60.0
    sessions: int = 4

    @classmethod
    def from_env(cls) -> "Settings":
        settings = cls(
            model_dir=Path(os.getenv("MODEL_DIR", ".models")),
            threads=int(os.getenv("MODEL_THREADS", "2")),
            workers=int(os.getenv("ANALYSIS_WORKERS", "1")),
            queue=int(os.getenv("ANALYSIS_QUEUE", "1")),
            analysis_budget=float(os.getenv("ANALYSIS_BUDGET_SECONDS", "20")),
            upload_timeout=float(os.getenv("UPLOAD_TIMEOUT_SECONDS", "15")),
            session_timeout=float(os.getenv("STREAM_TIMEOUT_SECONDS", "60")),
            sessions=int(os.getenv("STREAM_SESSIONS", "4")),
        )
        if (settings.workers != 1 or settings.queue < 0 or settings.threads < 1 or settings.sessions < 1
                or any(not np.isfinite(n) or n <= 0 for n in (
                    settings.analysis_budget, settings.upload_timeout, settings.session_timeout,
                ))):
            raise ValueError("invalid analysis service settings (one worker per model instance)")
        return settings


class Busy(Exception):
    """The service has no free analysis slot."""


class Deadline(TimeoutError):
    """The analysis budget expired."""


@dataclass
class Analyzer:
    detector: VoiceDetector
    predictor: Predictor

    @classmethod
    def load(cls, settings: Settings) -> "Analyzer":
        from app.model_assets import verify_models

        verify_models(settings.model_dir)
        detector = Silero(settings.model_dir / "vad" / "silero_vad.onnx")
        scores = detector.scores(np.zeros(TARGET_SR, dtype=np.float32))
        if len(scores) != (TARGET_SR + FRAME - 1) // FRAME or not np.isfinite(scores).all():
            raise RuntimeError("speech detector warmup failed")
        return cls(detector, Predictor.load(settings.model_dir, settings.threads))

    def analyze(self, source: bytes | Audio, contact_id: UUID, started: float,
                deadline: float, *, profile: dict[str, int | str] | None = None,
                raw_age: list[float] | None = None) -> AnalyzeResponse:
        def check_budget() -> None:
            if perf_counter() >= deadline:
                raise Deadline

        timings: dict[str, int | str] = {"status": "failed"}
        try:
            check_budget()
            now = perf_counter()
            audio = decode(source) if isinstance(source, bytes) else source
            timings["decode_ms"] = round((perf_counter() - now) * 1000)
            timings["codec"] = audio.codec if audio is not None else "unavailable"
            check_budget()
            now = perf_counter()
            speech = select_speech(audio, self.detector)
            timings["quality_ms"] = round((perf_counter() - now) * 1000)
            timings["quality"] = speech.quality
            estimates = {}
            if speech.quality != "insufficient":
                estimates = self.predictor.predict(speech.samples, speech.quality, check_budget, timings, raw_age=raw_age)
            check_budget()
            timings["status"] = "ok"
            return AnalyzeResponse(
                contact_id=contact_id, processing_ms=int((perf_counter() - started) * 1000),
                audio_quality=speech.quality, **estimates,
            )
        except Deadline:
            timings["status"] = "deadline"
            raise
        finally:
            timings["processing_ms"] = round((perf_counter() - started) * 1000)
            if profile is not None:
                profile.update(timings)
            LOG.info("analysis %s", json.dumps(timings, separators=(",", ":")))


class AnalysisPool:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.executor = ThreadPoolExecutor(max_workers=settings.workers, thread_name_prefix="analysis")
        self.pending = 0

    async def run(self, analyzer: Analyzer, source: bytes | Audio, contact_id: UUID,
                  started: float) -> AnalyzeResponse:
        if self.pending >= self.settings.workers + self.settings.queue:
            raise Busy
        deadline = started + self.settings.analysis_budget
        if deadline <= perf_counter():
            raise Deadline
        future = asyncio.get_running_loop().run_in_executor(
            self.executor, analyzer.analyze, source, contact_id, started, deadline,
        )
        self.pending += 1

        def release(done: asyncio.Future) -> None:
            self.pending -= 1
            if not done.cancelled():
                done.exception()

        future.add_done_callback(release)
        try:
            return await asyncio.wait_for(asyncio.shield(future), max(0, deadline - perf_counter()))
        except TimeoutError:
            raise Deadline from None

    async def close(self) -> None:
        await asyncio.to_thread(self.executor.shutdown, cancel_futures=True)
