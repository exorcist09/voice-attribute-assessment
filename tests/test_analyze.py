import asyncio
from concurrent.futures import ThreadPoolExecutor
import threading
from time import perf_counter, sleep
from uuid import uuid4
from uuid import UUID

import httpx
import numpy as np
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from starlette.datastructures import UploadFile

from app.inference import Predictor
from app.intake import BODY_LIMIT
from app.main import create_app
from app.models import AnalyzeResponse, Attribute
from app.service import AnalysisPool, Analyzer, Busy, Deadline, Settings
from tests.test_audio import Detector, encoded
from tests.test_inference import Broken

app = create_app(load_analyzer=lambda _: None)


class Language:
    labels = ("en", "th")

    def run(self, samples):
        return np.log([0.96, 0.04])


def await_ready(client):
    deadline = perf_counter() + 5
    while perf_counter() < deadline:
        if client.get("/readyz").is_success:
            return
        sleep(0.01)
    pytest.fail("stub models failed to become ready")


@pytest.fixture
def stub_client():
    analyzer = Analyzer(Detector(), Predictor(Broken(), Language()))
    with TestClient(create_app(load_analyzer=lambda settings: analyzer)) as client:
        await_ready(client)
        yield client


def test_liveness_and_readiness_are_independent():
    with TestClient(app) as client:
        assert client.get("/healthz").json() == {"ok": True}
        response = client.get("/readyz")
        assert response.status_code == 503
        assert response.json() == {"ready": False}


@pytest.mark.parametrize("raw", [b"", b"corrupt", encoded(amplitude=0)], ids=["empty", "corrupt", "silence"])
def test_analyze_returns_six_fields(stub_client, raw):
    response = stub_client.post("/analyze", files={"audio": ("EMPTY.WAV", raw)})
    assert response.status_code == 200
    body = response.json()
    UUID(body.pop("contact_id"))
    unknown = {"prediction": "unknown", "confidence": 0.0}
    assert body.pop("processing_ms") >= 0
    assert body == {
        "gender": unknown, "age_bracket": unknown, "language": unknown,
        "audio_quality": "insufficient",
    }


def test_successful_branch_and_anonymous_logs(stub_client, caplog):
    caplog.set_level("INFO", logger="uvicorn.error")
    response = stub_client.post("/analyze", files={"audio": ("private-name.txt", encoded("mp3", "libmp3lame"))})
    assert response.status_code == 200
    body = response.json()
    assert body["language"] == {"prediction": "en", "confidence": pytest.approx(0.96)}
    assert body["age_bracket"]["prediction"] == "unknown"
    assert body["audio_quality"] == "good"
    assert "private-name.txt" not in caplog.text
    assert body["contact_id"] not in caplog.text
    assert '"age_gender_status":"failed"' in caplog.text


def test_missing_unready_and_large_uploads():
    with TestClient(app) as client:
        assert client.post("/analyze").status_code == 422
        response = client.post("/analyze", files={"audio": ("x.wav", b"")})
        assert response.status_code == 503
        assert response.headers["retry-after"] == "1"
        assert client.post("/analyze", headers={"content-length": str(BODY_LIMIT + 1)}).status_code == 413


def test_chunked_request_size_is_bounded_without_content_length():
    async def exercise():
        async def chunks():
            block = b"x" * (1024 * 1024)
            for _ in range(9):
                yield block

        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            response = await client.post("/analyze", content=chunks())
            assert response.status_code == 413

    asyncio.run(exercise())


def test_deadline_does_not_release_a_running_worker():
    released = threading.Event()
    entered = threading.Event()

    class Blocking:
        def analyze(self, *args):
            entered.set()
            assert released.wait(2)

    async def exercise():
        pool = AnalysisPool(Settings(queue=0, analysis_budget=0.1))
        try:
            with pytest.raises(Deadline):
                await pool.run(Blocking(), b"", uuid4(), perf_counter())
            assert entered.is_set()
            with pytest.raises(Busy):
                await pool.run(Blocking(), b"", uuid4(), perf_counter())
        finally:
            released.set()
            await pool.close()

    asyncio.run(exercise())


def test_real_route_rejects_overload_while_liveness_remains_available():
    entered = threading.Event()
    release = threading.Event()

    class Blocking:
        def analyze(self, source, contact_id, started, deadline):
            entered.set()
            assert release.wait(5)
            return AnalyzeResponse(contact_id=contact_id)

    with TestClient(create_app(Settings(queue=0), lambda _: Blocking())) as client, ThreadPoolExecutor(1) as worker:
        await_ready(client)
        first = worker.submit(client.post, "/analyze", files={"audio": ("x.wav", b"")})
        try:
            assert entered.wait(5)
            assert client.get("/healthz").is_success
            response = client.post("/analyze", files={"audio": ("x.wav", b"")})
            assert response.status_code == 503
            assert response.headers["retry-after"] == "1"
        finally:
            release.set()
        assert first.result(timeout=5).status_code == 200


def test_large_multipart_spool_is_closed(stub_client, monkeypatch):
    closed = []
    original = UploadFile.close

    async def track_close(upload):
        rolled_to_disk = getattr(upload.file, "_rolled", False)
        await original(upload)
        closed.append((rolled_to_disk, upload.file.closed))

    monkeypatch.setattr(UploadFile, "close", track_close)
    response = stub_client.post("/analyze", files={"audio": ("test.wav", b"x" * (1024 * 1024 + 1))})
    assert response.status_code == 200
    assert closed and all(item == (True, True) for item in closed)


@pytest.mark.parametrize("confidence", [float("nan"), float("inf"), -0.1, 1.1])
def test_invalid_confidence(confidence):
    with pytest.raises(ValidationError):
        Attribute(prediction="en", confidence=confidence)


def test_unknown_confidence_is_zero():
    with pytest.raises(ValidationError):
        Attribute(confidence=0.5)
