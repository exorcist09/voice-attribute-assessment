# Caller Attribute Inference

This Dialflo assessment submission estimates three attributes from speech on a local CPU: perceived vocal gender, adult age bracket, and spoken language. The browser supports file uploads, microphone recordings, and live streaming. Every analysis reports audio quality, and each attribute can independently return `unknown` with zero confidence.

## Start and try it

```bash
docker compose up --build
```

Open [http://localhost:8000](http://localhost:8000/) once [`/readyz`](http://localhost:8000/readyz) reports `{"ready":true}`. Docker builds the Next.js frontend and FastAPI backend together. The first start downloads about 420 MB of public model weights, verifies their checksums, and warms up the models. The `models` volume keeps the verified files for future starts.

| Page | What to test |
| --- | --- |
| [Clip analysis](http://localhost:8000/) | Upload a WAV or MP3, or select **Record clip** to capture up to 10 seconds. Select **Analyze** to see the estimates, confidence scores, quality, and processing time. |
| [Live stream](http://localhost:8000/live/) | Select **Start live analysis**, allow microphone access, and speak until a progressive estimate appears. Select **Stop and finalize** to get the final estimate. |
| [Evaluation](http://localhost:8000/evaluation/) | View measured coverage, accuracy among answered clips, confusion matrices, and stage timings. Generate `reports/evaluation.json` using the [runbook](docs/RUNBOOK.md#evaluation) to populate this page on a fresh checkout. |

Try recording a few seconds of silence. Clip analysis should report `insufficient` quality and three unknown attributes. Microphone capture requires browser permission and a secure context such as localhost or HTTPS.

Compose shows the logs in this terminal. Press Ctrl+C to stop it. For background mode, use `docker compose up --build -d` and stop it later with `docker compose down`. The default port is bound to loopback.

## How it works

FastAPI serves the statically exported Next.js and TypeScript frontend and both inference endpoints from a single Compose service. Clip capture uses MediaRecorder. Live capture uses an AudioWorklet to send mono PCM16 over a same-origin WebSocket.

1. **Prepare audio.** PyAV decodes up to 10 seconds of uploaded audio into 16 kHz mono samples. A live session supplies the same analyzer with a bounded rolling PCM buffer.
2. **Assess quality.** Silero VAD selects up to five contiguous seconds around speech. The analyzer considers clipping, background noise, and narrowband input when assigning `good`, `degraded`, or `insufficient` quality.
3. **Estimate attributes.** The audEERING Wav2Vec2 ONNX model estimates age and gender in one pass. SpeechBrain VoxLingua107 ECAPA estimates spoken language. A bounded inference worker runs the warmed models and applies per-attribute thresholds. Insufficient speech skips the attribute models.

Uploads stay in request memory or the container's temporary upload spool. Live audio stays in the rolling buffer. Logs record timings, codec, and quality. The browser releases microphone tracks and temporary preview URLs when capture or the page ends. [Architecture design](docs/HIGH_LEVEL_DESIGN.md) · [Model revisions and licenses](docs/decisions/001-public-models.md)

## API

Send multipart field `audio` to `POST /analyze`. Supported inputs include WAV, MP3, WebM/Ogg Opus, AAC/M4A, and FLAC.

```powershell
curl.exe --fail-with-body -F "audio=@clip.wav" http://localhost:8000/analyze
```

Example response:

```json
{
  "contact_id": "2fc57360-bf67-4e47-9799-dff8129cf414",
  "gender": {"prediction": "female", "confidence": 0.87},
  "age_bracket": {"prediction": "unknown", "confidence": 0.0},
  "language": {"prediction": "en", "confidence": 0.95},
  "processing_ms": 1250,
  "audio_quality": "good"
}
```

Silence, corrupt audio, and insufficient speech return `200` with `insufficient` quality. A missing audio part returns `422`. The 8 MiB total multipart limit returns `413` when exceeded. Busy workers, unavailable models, and analysis deadlines return `503` with `Retry-After`.

| Endpoint | Purpose |
| --- | --- |
| `WS /websocket/analyze` | Accepts 16 kHz mono signed little-endian PCM16 and streams progressive and final estimates. |
| `GET /healthz` | Reports server liveness. |
| `GET /readyz` | Reports whether the models are ready for inference. |
| `GET /evaluation/report.json` | Returns the aggregate evaluation report when available. |

Try the HTTP API in [Swagger UI](http://localhost:8000/docs). See the [API and streaming contract](docs/LOW_LEVEL_DESIGN.md) for the WebSocket handshake and message formats.

## Verification

The integrated build passed 44 deterministic backend tests, frontend type checking, and a Chrome smoke test with a simulated microphone. The browser check covered WAV and MP3 uploads, corrupt input, recording, denied permissions, live progress and final results, cleanup, and the evaluation page.

```bash
docker compose exec api python -m pytest -q -m "not models" -p no:cacheprovider
docker compose exec api python -m scripts.prepare_models --smoke-fixture
docker compose exec api python -m pytest -q -m models -p no:cacheprovider
```

## Evaluation and benchmarks

Startup makes an existing report available at [Evaluation](http://localhost:8000/evaluation/). Run the evaluator separately to create or refresh it. After [preparing the FLEURS and VCTK datasets](docs/RUNBOOK.md#evaluation), run this from the repository root in PowerShell:

```powershell
docker compose run --rm -T -v "${PWD}/datasets:/datasets:ro" -v "${PWD}/reports:/output" api python -m scripts.evaluate /datasets/fleurs/manifest.csv /datasets/vctk/manifest.csv --dataset "FLEURS and VCTK pilot" --variants --out /output/evaluation.json
```

This writes `reports/evaluation.json`. Refresh the page to see the new report. The evaluator runs the local models on labeled audio and computes coverage and accuracy. The benchmark script measures latency separately.

The labeled pilot evaluated 32 source clips from FLEURS and VCTK, or 96 inputs including noisy and narrowband variants. Coverage counts how often the service answered. Accuracy here is calculated over the answered inputs.

| Attribute | Coverage | Accuracy among answered |
| --- | ---: | ---: |
| Gender | 83.3% (80/96) | 100% (80/80) |
| Age bracket | 38.9% (14/36) | 71.4% (10/14) |
| Language | 59.4% (57/96) | 89.5% (51/57) |

On the tested Intel Core i5-8250U, warm HTTP p95 for five-second inputs ranged from **3.25 s to 11.95 s** across the measured runs. The **500 ms target remains open**. Scores are uncalibrated, and the pilot's age labels span only 21–26 years. The audEERING checkpoint is licensed for non-commercial use. [Benchmark details and limitations](docs/RESULTS.md) · [Reproduction steps](docs/RUNBOOK.md)

The [implementation plan](PLAN.md) tracks the delivered audio pipeline, REST and streaming APIs, browser interface, Compose deployment, and evaluation. [Gemini CLI setup](SETUP.md) covers the assessment workflow. The running service uses local model artifacts.
