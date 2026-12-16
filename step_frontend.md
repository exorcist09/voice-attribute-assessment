# Frontend implementation handoff

OpenCode, implement the three browser pages below against the existing FastAPI service. Read [AGENTS.md](AGENTS.md) and the [API and streaming contract](docs/LOW_LEVEL_DESIGN.md) first. Use HTML, CSS, and vanilla JavaScript with the existing Compose service and the FastAPI `/assets` mount. The frontend has no package installs or build step.

## File layout

Create these files in the existing scaffold. One HTML document can serve all three page routes. Use ES modules to keep each page's behavior separate.

```text
app/static/
  index.html
  css/
    style.css
  js/
    app.js
    clip.js
    live.js
    pcm-worklet.js
    evaluation.js
```

In `app/main.py`, add `GET /`, `GET /live`, and `GET /evaluation` to serve `app/static/index.html`. Use `/assets/css/style.css` and `/assets/js/app.js` for the stylesheet and entry module. Keep `/evaluation/report.json` and all existing REST, WebSocket, liveness, and readiness behavior intact. Navigation should work when loading each URL directly or refreshing it.

## Clip analysis at `/`

- Provide a file picker, microphone record and stop controls, and a single Analyze action for either input. Show the selected input and provide a local audio preview. Stop recordings after 10 seconds.
- Use the browser's supported `MediaRecorder` MIME type. Preserve the negotiated MIME type and use a matching filename extension. Accept WAV, MP3, WebM/Ogg Opus, AAC/M4A, and FLAC uploads. Use a conservative file size limit to leave room for multipart overhead within the 8 MiB total request limit.
- Send `FormData` with the file under `audio` to `POST /analyze`. Allow the browser to set the multipart `Content-Type` boundary. Prevent duplicate submissions while analysis is in progress.
- Display `gender`, `age_bracket`, and `language` using each attribute's `prediction` and `confidence`. Show Unknown for abstentions and label reported confidence as uncalibrated. Display `audio_quality` and `processing_ms`. For `insufficient`, suggest recording a few seconds of clear speech.
- Show recovery paths for denied microphone permission, absent microphone, unsupported recording, connection loss, and HTTP `413`, `422`, and `503`. Allow the user to retry with the same selection. Release media tracks after capture, error, or navigation. Revoke the old object URL when replacing the preview and release the current URL on navigation.

## Live analysis at `/live`

- Provide start and stop controls, connection status, elapsed audio duration, and progressive and final estimates using the same result layout as clip analysis.
- Derive a same-origin `ws:` or `wss:` URL for `/websocket/analyze` from the page origin. Send `{"type":"start","sample_rate":16000,"channels":1,"encoding":"pcm_s16le"}` and wait for `started` before sending audio.
- Use an `AudioWorklet` to produce mono PCM16 little-endian samples at 16 kHz. Account for the actual browser audio context sample rate. Send short binary chunks, for example 100 ms. Each frame must be an even number of bytes and at most one second long. Monitor `WebSocket.bufferedAmount` and fail recoverably if the backlog grows beyond a fixed bound.
- On Stop, flush queued microphone samples, send `{"type":"stop"}`, and wait for `final`. Handle `progress`, `retry`, `error`, and disconnects. The server limits sessions to 60 seconds by default. Stop capture early enough to allow final inference and handle the connection closing during that wait.
- Release tracks, worklet nodes, audio context, timers, and the socket when the session finishes or fails, and when the user navigates away. Keep microphone access on an explicit user action. Localhost and HTTPS are the supported browser recording contexts.

## Evaluation at `/evaluation`

- Fetch `GET /evaluation/report.json`. A `404` means the report has not been generated. Show a clear empty state and a link to the runbook or instructions for generating the report. Handle an unreadable response as a recoverable error.
- Use the evaluator's JSON fields. Show `dataset`, `clip_count`, and each attribute's labeled count, answered count, coverage, accepted accuracy, macro F1, ECE, and Brier score. Show age MAE with the exact-age sample count when available. Show the confusion matrices and the mean, p50, and p95 from `latency_ms`. Render `null` as unavailable and preserve measured zeros.
- The [runbook](docs/RUNBOOK.md) explains how to generate the aggregate report; [the evaluator](scripts/evaluate.py) defines its shape. Display only the generated measurements.

## Acceptance checks

- Use semantic controls, keyboard navigation, visible focus, readable status announcements, and a responsive layout that fits a narrow phone viewport. Use local assets and keep audio, predictions, and filenames out of browser persistence and telemetry.
- Run `python -m pytest -q -m "not models"`. Start the service with `docker compose up --build` and wait for `/readyz` before browser smoke tests.
- Upload a WAV and an MP3, record an actual clip with `MediaRecorder`, and verify each path submits `audio` to the same API. Try silence, corrupt data, an oversized upload, a busy service, and denied microphone permission.
- Exercise live progress and final results, then close or navigate away during recording. Confirm the microphone is released on all paths and object URLs are revoked after replacement. Check evaluation with a generated report and with the report absent.
