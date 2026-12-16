from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.main import app
from app.models import Attribute


def test_liveness_and_readiness_are_independent():
    with TestClient(app) as client:
        assert client.get("/healthz").json() == {"ok": True}
        response = client.get("/readyz")
        assert response.status_code == 503
        assert response.json() == {"ready": False}


def test_analyze_returns_six_fields():
    with TestClient(app) as client:
        response = client.post("/analyze", files={"audio": ("empty.wav", b"")})
        assert client.post("/analyze").status_code == 422
    assert response.status_code == 200
    body = response.json()
    UUID(body.pop("contact_id"))
    unknown = {"prediction": "unknown", "confidence": 0.0}
    assert body == {
        "gender": unknown, "age_bracket": unknown, "language": unknown,
        "processing_ms": 0, "audio_quality": "insufficient",
    }


@pytest.mark.parametrize("confidence", [float("nan"), float("inf"), -0.1, 1.1])
def test_invalid_confidence(confidence):
    with pytest.raises(ValidationError):
        Attribute(prediction="en", confidence=confidence)


def test_unknown_confidence_is_zero():
    with pytest.raises(ValidationError):
        Attribute(confidence=0.5)
