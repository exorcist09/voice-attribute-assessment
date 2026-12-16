"""Bounded PCM streaming over the same analysis worker used by uploads."""
import asyncio
import json
from time import perf_counter
from urllib.parse import urlsplit
from uuid import uuid4

import numpy as np
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

from app.audio import Audio, TARGET_SR, WINDOW_SECONDS
from app.service import LOG, Busy, Deadline

router = APIRouter()
BYTES_PER_SECOND = TARGET_SR * 2
BUFFER_LIMIT = WINDOW_SECONDS * BYTES_PER_SECOND
PROGRESS_INTERVAL = 2 * BYTES_PER_SECOND
START = {"type": "start", "sample_rate": TARGET_SR, "channels": 1, "encoding": "pcm_s16le"}


class ProtocolError(Exception):
    pass


def control(message: dict) -> dict:
    if message["type"] == "websocket.disconnect":
        raise WebSocketDisconnect
    text = message.get("text")
    if text is None or len(text) > 256:
        raise ProtocolError("Expected a JSON control message")
    try:
        command = json.loads(text)
    except ValueError:
        raise ProtocolError("Invalid JSON control message") from None
    if not isinstance(command, dict):
        raise ProtocolError("Expected a JSON object")
    return command


@router.websocket("/websocket/analyze")
async def stream(websocket: WebSocket) -> None:
    app = websocket.app
    origin = websocket.headers.get("origin")
    if origin:
        try:
            source = urlsplit(origin)
            allowed = (source.scheme in {"http", "https"}
                       and source.netloc == websocket.headers.get("host"))
        except ValueError:
            allowed = False
        if not allowed:
            await websocket.close(code=1008)
            return
    if app.state.streams >= app.state.settings.sessions:
        await websocket.close(code=1013)
        return
    app.state.streams += 1
    try:
        await websocket.accept()
        if app.state.analyzer is None:
            await websocket.send_json({"type": "error", "detail": "Analysis models are not ready"})
            await websocket.close(code=1013)
            return
        async with asyncio.timeout(app.state.settings.session_timeout):
            await analyze_session(websocket)
    except WebSocketDisconnect:
        pass
    except ProtocolError as error:
        await websocket.send_json({"type": "error", "detail": str(error)})
        await websocket.close(code=1008)
    except (Busy, TimeoutError):
        await websocket.send_json({"type": "error", "detail": "Analysis capacity or session time limit reached"})
        await websocket.close(code=1013)
    except Exception as error:
        LOG.error("stream_analysis_failed error_type=%s", type(error).__name__)
        await websocket.send_json({"type": "error", "detail": "Audio analysis failed"})
        await websocket.close(code=1011)
    finally:
        app.state.streams -= 1


async def analyze_session(websocket: WebSocket) -> None:
    if control(await websocket.receive()) != START:
        raise ProtocolError("Start with mono 16 kHz pcm_s16le configuration")
    app = websocket.app
    contact_id = uuid4()
    await websocket.send_json({"type": "started"})
    audio = bytearray()
    total = 0
    previous = 0
    pending = None
    last = None

    def analyze_latest():
        samples = np.frombuffer(audio, dtype="<i2").astype(np.float32) / 32768.0
        return app.state.pool.run(
            app.state.analyzer, Audio(samples, TARGET_SR, "pcm_s16le"), contact_id, perf_counter(),
        )

    async def complete_progress():
        try:
            return await pending
        except (Busy, Deadline):
            return None

    async def send_result(result, event: str, size: int) -> None:
        await websocket.send_json({"type": event, "audio_seconds": size / BYTES_PER_SECOND,
                                   **result.model_dump(mode="json")})

    receive = asyncio.create_task(websocket.receive())
    try:
        while True:
            tasks = [receive, pending] if pending is not None else [receive]
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            if receive in done:
                message = receive.result()
                chunk = message.get("bytes")
                if chunk is None:
                    if control(message) != {"type": "stop"}:
                        raise ProtocolError("Expected a stop message or a PCM16 frame")
                    if pending is not None:
                        last = await complete_progress()
                    final = last if total == previous and last is not None else await analyze_latest()
                    await send_result(final, "final", total)
                    await websocket.close(code=1000)
                    return
                if not chunk or len(chunk) % 2 or len(chunk) > BYTES_PER_SECOND:
                    raise ProtocolError("Send even-length PCM16 frames of at most one second")
                audio.extend(chunk)
                if len(audio) > BUFFER_LIMIT:
                    del audio[:len(audio) - BUFFER_LIMIT]
                total += len(chunk)
                receive = asyncio.create_task(websocket.receive())
            if pending in done:
                last = await complete_progress()
                pending = None
                if last is None:
                    await websocket.send_json({"type": "retry", "detail": "Analysis capacity is busy"})
                else:
                    await send_result(last, "progress", previous)
            if pending is None and total - previous >= PROGRESS_INTERVAL:
                previous = total
                pending = asyncio.create_task(analyze_latest())
    finally:
        tasks = [receive, pending] if pending is not None else [receive]
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
