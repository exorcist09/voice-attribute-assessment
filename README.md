# Caller Attribute Inference

A local, CPU-only speech analysis service that estimates gender, adult age bracket, and spoken language. Upload a clip, record one in the browser, or stream microphone audio for progressive estimates. The app reports audio quality and can return `unknown` independently for each attribute.

## Run the app

```bash
docker compose up --build -d --wait
```

Open [the app](http://localhost:8000/). The first build installs the frontend and backend dependencies, and the first start downloads about 420 MB of public model artifacts. The `models` volume caches verified weights for later starts. The browser UI and API share port 8000. Use `docker compose logs -f api` to watch model loading and `docker compose down` to stop the service.

| Page | What to try |
| --- | --- |
| [Clip analysis](http://localhost:8000/) | Upload a WAV or MP3, or record up to 10 seconds. Select **Analyze** to see predictions, confidence, quality, and processing time. |
| [Live stream](http://localhost:8000/live/) | Allow microphone access, start a session, and speak for a few seconds. Stop to get a final estimate. |
| [Evaluation](http://localhost:8000/evaluation/) | Inspect coverage, accepted accuracy, confusion matrices, and stage timings when `reports/evaluation.json` is available. |
| [API documentation](http://localhost:8000/docs) | Try the HTTP endpoint or inspect its response schema. |

Browser recording requires localhost or HTTPS and microphone permission. The default Compose port is bound to loopback.

## Architecture and inference

The Next.js App Router frontend is written in TypeScript and compiled to a static export during the Docker build. FastAPI serves that export and handles inference in one running container. Browser recordings use MediaRecorder for clip analysis and a PCM16 AudioWorklet for WebSocket streaming.

```mermaid
flowchart LR
    U[File or recorded clip] --> HTTP[Multipart upload]
    M[Live microphone] --> WS[WebSocket PCM16]
    HTTP --> D[PyAV decode to 16 kHz mono]
    WS --> W[Bounded rolling PCM window]
    D --> Q[Shared analyzer and Silero VAD]
    W --> Q
    Q --> A[audEERING age and gender]
    Q --> L[SpeechBrain language]
    Q --> R[Insufficient speech response]
    A --> P[Thresholds and attribute estimates]
    L --> P
```

Clip analysis decodes at most 10 seconds. The analyzer applies VAD and selects up to five contiguous seconds of speech for the warmed models. It considers clipping, estimated background noise, and narrowband input when assigning quality. audEERING returns age and gender from one ONNX forward pass. SpeechBrain VoxLingua107 ECAPA returns the language scores. The analyzer runs on one bounded worker and applies attribute-specific abstention thresholds. [Design and model sources](docs/HIGH_LEVEL_DESIGN.md) · [Model revisions and licenses](docs/decisions/001-public-models.md)

Audio stays in request memory, the container’s temporary upload spool, or the bounded live buffer. Application logs contain operational timings, codec, and quality. The browser releases microphone tracks and recording previews when their session or page ends.

## API

Send multipart field `audio` to `POST /analyze`. Supported formats include WAV, MP3, WebM/Ogg Opus, AAC/M4A, and FLAC.

```powershell
curl.exe -F "audio=@clip.wav" http://localhost:8000/analyze
```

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

The response above illustrates the contract. Insufficient speech, silence, and corrupt audio return HTTP `200` with `insufficient` quality and three unknown estimates. A missing audio part returns `422`. The total multipart limit is 8 MiB (`413`). Busy workers, unavailable models, and analysis deadlines return `503` with `Retry-After`.

`WS /websocket/analyze` accepts 16 kHz mono signed little-endian PCM16 and returns progress and final messages. `GET /healthz` checks process liveness. `GET /readyz` checks model readiness. `GET /evaluation/report.json` returns the aggregate report when available. [API and WebSocket protocol](docs/LOW_LEVEL_DESIGN.md)

## Verify it

With the service ready, upload a clear speech file, then try a silent or corrupt clip and check the insufficient-quality state. Record a clip with the microphone and analyze it. Use the live page to check progress and the final estimate, then confirm the browser releases the microphone. To check the runtime models and deterministic backend suite in Compose, run:

```bash
docker compose exec api python -m pytest -q -m "not models" -p no:cacheprovider
docker compose exec api python -m scripts.prepare_models --smoke-fixture
docker compose exec api python -m pytest -q -m models -p no:cacheprovider
```

For a local frontend check, run `npm --prefix frontend ci`, `npm --prefix frontend run typecheck`, and `npm --prefix frontend run build`. Rebuild Compose to test the resulting interface against the live API. The [runbook](docs/RUNBOOK.md) covers generating a report, reproducing benchmarks, and troubleshooting startup.

## Plan coverage and limits

The [implementation plan](PLAN.md) covers the backend, media and model pipeline, REST and streaming APIs, Next.js frontend, Compose deployment, evaluation, and benchmarks. This implementation delivers those paths. The measured CPU latency remains above the 500 ms goal. The [published pilot](docs/RESULTS.md) gives latency, accuracy and coverage with sample counts. It includes English and Hindi from FLEURS and a limited exact-age range from VCTK.

Scores are uncalibrated. Estimates reflect acoustic model outputs and carry uncertainty, particularly for age, noise, mixed speakers, and code-switching. The included audEERING checkpoint uses a non-commercial license. [Evaluation and runtime limitations](docs/RESULTS.md) · [Model licensing](docs/decisions/001-public-models.md)

The assessment’s Gemini CLI setup is documented separately. The running speech service uses local model artifacts. [Gemini CLI setup](SETUP.md) · [Original assessment brief](https://github.com/exorcist09/voice-attribute-assessment/blob/e1dd002/README.md)
