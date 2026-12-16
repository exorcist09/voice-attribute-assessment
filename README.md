# Caller Attribute Inference — Dialflo Engineering Assessment


To personalize a voice AI call, agents need caller attributes inferred from audio alone with no prior contact data. This repository builds a backend service and browser UI around that pipeline using local, checksummed public model weights.

## What was implemented

The original brief asked for **one** attribute well plus optional bonuses. This implementation delivers **all three attributes**, **all five core tasks**, and **all three bonus items**:

- **Gender** (`female | male | unknown`) — `audeering/wav2vec2-large-robust-6-ft-age-gender` (ONNX)
- **Age bracket** (`18-30 | 31-45 | 46-60 | 60+ | unknown`) — shared forward pass from the same audEERING ONNX model
- **Language** (`en | hi | es | ... | unknown`) — `Systran/faster-whisper-tiny` (CTranslate2 INT8)

### Core tasks

- **Task 1 — Audio ingestion (`app/intake.py`, `app/audio.py`):** Enforces an 8 MiB multipart upload limit, decodes WAV, MP3, WebM/OGG Opus, MP4/AAC, and FLAC in memory via PyAV, resamples to 16 kHz mono `float32` (10 s decode cap), and uses **Silero VAD v6.2** (ONNX) with clipping, SNR, and narrowband checks to select a 5 s speech window.
- **Task 2 — Inference (`app/inference.py`):** Runs one shared age/gender ONNX pass and one Whisper `tiny` INT8 language pass on CPU with independent confidence thresholds and `unknown` (`0.0` confidence) abstention.
- **Task 3 — API (`app/main.py`):** Exposes `POST /analyze` returning the six-field contract below, plus `/healthz`, `/readyz`, and `/evaluation/report.json`.
- **Task 4 — UI (`frontend/`):** Next.js App Router + TypeScript static export served from FastAPI on the same origin: clip upload & microphone recording (`/`), live streaming (`/live/`), and evaluation metrics (`/evaluation/`).
- **Task 5 — Reliability & ops (`app/service.py`, `Dockerfile`, `docker-compose.yml`):** Bounded worker + admission queue (`503` + `Retry-After`), 20 s analysis budget, structured anonymous stage-timing logs, non-root `voiceapp` container user, read-only root filesystem, `/tmp` tmpfs, and single-command `docker compose up --build` startup.

### Bonus items

- **Real-time streaming (`app/streaming.py`):** `WS /websocket/analyze` accepts 16 kHz mono `pcm_s16le` frames from a browser `AudioWorklet`, runs the same `Analyzer` pipeline over a rolling 5 s window, and emits `progress` (every 2 s) and `final` results.
- **Second (and third) attribute:** Implemented `gender`, `age_bracket`, and `language` with independent failure isolation and quality-coupled thresholds.
- **Eval harness (`eval/`):** `python -m eval.harness` runs the production analyzer against **Mozilla Common Voice 17.0** (plus FLEURS and VCTK) and prints accuracy, coverage, macro F1, Expected Calibration Error (ECE), Brier score, and per-bin confidence calibration while saving `reports/evaluation.json`.

## API contract

`POST /analyze` — multipart audio upload (`audio` field). Attributes that fall below threshold or fail inference return `"unknown"` with `0.0` confidence.

```json
{
  "contact_id": "6697d01f-4369-4cbe-8851-8315a38d4055",
  "gender": { "prediction": "female", "confidence": 0.995 },
  "age_bracket": { "prediction": "unknown", "confidence": 0.0 },
  "language": { "prediction": "en", "confidence": 0.877 },
  "processing_ms": 5561,
  "audio_quality": "good"
}
```

Silence, corrupt audio, and `<1 s` of speech return `200` with `audio_quality: "insufficient"` and three `unknown` predictions. Missing `audio` returns `422`, payloads over 8 MiB return `413`, and unready/busy/timed-out requests return `503` with `Retry-After`.

## Pipeline overview

```mermaid
flowchart LR
    Client["Browser UI / HTTP / WebSocket"] --> API["FastAPI (:8000)"]
    API --> Decode["PyAV 16 kHz Mono Decode (10 s Cap)"]
    Decode --> VAD["Silero VAD v6.2 + Quality Gate"]
    VAD -->|"insufficient"| Out["6-Field JSON (unknown, 0.0)"]
    VAD -->|"good / degraded (<=5 s)"| AgeGender["audEERING Wav2Vec2 ONNX (Age + Gender)"]
    VAD -->|"good / degraded (<=5 s)"| Language["Whisper Tiny INT8 (Language)"]
    AgeGender --> Abstain["Independent Thresholds & Abstention"]
    Language --> Abstain
    Abstain --> Out
```

## Constraints & considerations

- **Real-world audio:** Silero VAD, clipping ratio, SNR estimation, and sample-rate checks classify inputs into `good`, `degraded`, or `insufficient` before running attribute models, with stricter abstention thresholds on `degraded` audio.
- **Latency:** Switching language detection from SpeechBrain VoxLingua107 (`1.82 s` p50) to `Systran/faster-whisper-tiny` INT8 (`0.88 s` p50) lowered warm WAV p50 from `8.00 s` to `5.65 s` on an Intel Core i5-8250U (Docker Desktop WSL2). The `<500 ms` target remains open on this mobile CPU without GPU acceleration or a smaller demographic backbone.
- **Privacy:** Audio stays in request memory or the container's transient `/tmp` spool and is closed/released at the end of each request. Filenames, audio bytes, contact IDs, and prediction labels are excluded from logs.
- **Portability:** `docker compose up --build` downloads and SHA-256-verifies all public weights into a persistent Docker `models` volume with no external runtime inference dependencies.

## What's here

```text
app/                    FastAPI routes, PyAV + Silero VAD pipeline, ONNX/CTranslate2 inference, WebSocket streaming
eval/                   Eval harness (Mozilla Common Voice, FLEURS, VCTK), calibration metrics, and latency benchmarks
frontend/               Next.js App Router + TypeScript UI (upload/record, live streaming, evaluation report)
scripts/                Pinned model downloader and SHA-256 verifier (prepare_models.py)
tests/                  46 deterministic contract/unit tests + 1 opt-in real-model smoke test
samples/README.md       How to obtain a local test clip
docs/                   RUNBOOK.md, RESULTS.md, and decisions/001-public-models.md
Dockerfile              Multi-stage Next.js static export + Python 3.12 runtime
docker-compose.yml      Single-service Compose definition with read-only rootfs and models volume
requirements.txt        Core API and test dependencies
requirements-models.txt Language model runtime dependencies (faster-whisper, ctranslate2, tokenizers)
```

## Running it

```powershell
docker compose up --build
```

Wait for [`GET /readyz`](http://localhost:8000/readyz) to return `{"ready":true}`, then open [http://localhost:8000](http://localhost:8000/) (or [Live stream](http://localhost:8000/live/) / [Evaluation](http://localhost:8000/evaluation/)) or send a clip:

```powershell
curl.exe --fail-with-body -F "audio=@clip.wav" http://localhost:8000/analyze
```

To run the backend locally outside Docker:

```powershell
pip install -r requirements.txt -r requirements-models.txt
python -m scripts.prepare_models
uvicorn app.main:app --reload
```

## Verification & evaluation summary

```powershell
python -m pytest -q -m "not models"
docker compose run --rm -T -v "${PWD}/datasets:/datasets" -v "${PWD}/reports:/output" api python -m eval.harness --cache-dir /datasets/common_voice --variants --out /output/evaluation.json
```

| Dataset / Run | Gender (cov / acc) | Age bracket (cov / acc / MAE) | Language (cov / acc) |
| --- | --- | --- | --- |
| **Combined (Common Voice 17.0 + FLEURS + VCTK, n=168)** | 88.0% / 96.8% | 47.9% / 52.2% / 5.89 yrs | 58.9% / 93.9% |
| **Mozilla Common Voice 17.0 standalone (en, hi, es, n=72)** | 100.0% / 75.0% | 66.7% / 0.0% | 40.3% / 86.2% |

See [docs/RESULTS.md](docs/RESULTS.md) for per-condition metrics, ECE/Brier calibration, and warm HTTP/WebSocket p50/p95 latencies, [docs/RUNBOOK.md](docs/RUNBOOK.md) for full test and benchmark commands, and [eval/README.md](eval/README.md) for eval harness flags.

## A note

- Assessment Gemini CLI workflow: [SETUP.md](SETUP.md)
- Model licenses & selection: [docs/decisions/001-public-models.md](docs/decisions/001-public-models.md) (`CC BY-NC-SA 4.0` for audEERING age/gender; `MIT` for Whisper `tiny` and Silero VAD)

