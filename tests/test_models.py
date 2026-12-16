from time import monotonic, sleep

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.audio import Silero, decode, select_speech
from app.main import create_app
from app.service import Settings

pytestmark = pytest.mark.models


def test_cached_models_thai_and_silero_state_isolation():
    settings = Settings.from_env()
    clip = settings.model_dir / "language" / "udhr_th.wav"
    if not clip.is_file():
        pytest.skip("run python -m scripts.prepare_models --smoke-fixture")
    raw = clip.read_bytes()
    detector = Silero(settings.model_dir / "vad" / "silero_vad.onnx")
    decoded = decode(raw)
    before = detector.scores(decoded.samples)
    detector.scores(np.zeros(16000, dtype=np.float32))
    np.testing.assert_array_equal(detector.scores(decoded.samples), before)
    assert select_speech(decoded, detector).quality != "insufficient"

    with TestClient(create_app(settings)) as client:
        deadline = monotonic() + 90
        while not client.get("/readyz").is_success and monotonic() < deadline:
            sleep(0.1)
        assert client.get("/readyz").is_success
        result = client.post("/analyze", files={"audio": ("test.wav", raw)})
    assert result.status_code == 200
    body = result.json()
    assert body["language"]["prediction"] == "th"
    assert body["audio_quality"] != "insufficient"
