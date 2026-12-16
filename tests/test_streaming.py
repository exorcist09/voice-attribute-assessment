import numpy as np
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.main import create_app
from app.service import Analyzer, Settings
from app.streaming import START
from tests.test_analyze import await_ready, stub_client
from tests.test_audio import Detector

ROUTE = "/websocket/analyze"


def test_stream_progress_final_and_contact_id(stub_client):
    pcm = np.full(16_000, 3600, dtype="<i2").tobytes()
    with stub_client.websocket_connect(ROUTE) as socket:
        socket.send_json(START)
        assert socket.receive_json() == {"type": "started"}
        socket.send_bytes(pcm)
        socket.send_bytes(pcm)
        progress = socket.receive_json()
        assert progress["type"] == "progress"
        assert progress["audio_seconds"] == 2
        assert progress["language"]["prediction"] == "en"
        socket.send_json({"type": "stop"})
        assert socket.receive_json() == {**progress, "type": "final"}


def test_rejects_wrong_format_and_partial_pcm_samples(stub_client):
    for start in (START | {"sample_rate": 44100}, START):
        with stub_client.websocket_connect(ROUTE) as socket:
            socket.send_json(start)
            if start == START:
                assert socket.receive_json()["type"] == "started"
                socket.send_bytes(b"x")
            assert socket.receive_json()["type"] == "error"
            with pytest.raises(WebSocketDisconnect) as error:
                socket.receive_json()
            assert error.value.code == 1008


def test_browser_origin_is_checked(stub_client):
    with pytest.raises(WebSocketDisconnect):
        with stub_client.websocket_connect(ROUTE, headers={"origin": "https://example.invalid"}):
            pytest.fail("cross-origin browser connected")


def test_session_cap_timeout_and_recovery():
    application = create_app(Settings(sessions=1, session_timeout=0.30),
                             lambda _: Analyzer(Detector(), None))
    with TestClient(application) as client:
        await_ready(client)
        with client.websocket_connect(ROUTE) as first:
            first.send_json(START)
            assert first.receive_json()["type"] == "started"
            with pytest.raises(WebSocketDisconnect):
                with client.websocket_connect(ROUTE):
                    pytest.fail("a second session connected above the cap")
            assert first.receive_json()["type"] == "error"
        with client.websocket_connect(ROUTE) as second:
            second.send_json(START)
            assert second.receive_json()["type"] == "started"
            second.send_json({"type": "stop"})
            assert second.receive_json()["audio_quality"] == "insufficient"
