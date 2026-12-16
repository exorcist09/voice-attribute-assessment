# Development and verification runbook

The [assessment CLI](../SETUP.md) is separate from the runtime service. At runtime the API uses checksummed local weights and makes no external inference calls. Model download locations, revisions, licenses, and SHA-256 checksums live in [app/model_manifest.json](../app/model_manifest.json).

## Start the service

```powershell
docker compose up --build
```

From a second terminal, verify liveness, model readiness, and `POST /analyze`:

```powershell
docker compose ps
curl.exe --fail-with-body http://localhost:8000/healthz
curl.exe --fail-with-body http://localhost:8000/readyz
curl.exe --fail-with-body -F "audio=@clip.wav" http://localhost:8000/analyze
```

The first startup downloads and verifies the pinned public weights (~410 MB total across `age-gender`, `language`, and `vad`) into the `models` volume. `/healthz` responds immediately; `/readyz` flips to `200` after model warmup completes. Docker builds the Next.js static export (`frontend/out`) and FastAPI serves both the UI and API from the same origin (`http://127.0.0.1:8000`). The container runs as unprivileged user `voiceapp` with a read-only root filesystem and a 32 MiB `/tmp` tmpfs for transient multipart spools. `docker compose down` stops the container while keeping the cached `models` volume.

| Setting | Default | Purpose |
| --- | --- | --- |
| `MODEL_DIR` | `.models` locally, `/models` in Compose | Verified artifact cache. |
| `MODEL_THREADS` | `2` | CPU threads for each attribute runner. |
| `ANALYSIS_QUEUE` | `1` | Extra queued slot alongside one running inference worker. |
| `ANALYSIS_BUDGET_SECONDS` | `20` | Time limit after multipart parsing or live window submission. |
| `UPLOAD_TIMEOUT_SECONDS` | `15` | Request body receive limit in seconds. |
| `STREAM_SESSIONS` | `4` | Simultaneous WebSocket sessions. |
| `STREAM_TIMEOUT_SECONDS` | `60` | Maximum lifetime of a WebSocket session. |
| `FRONTEND_DIST` | `frontend/out` locally, `/app/frontend/out` in Compose | Location of the Next.js static export. |
| `REPORT_PATH` | `reports/evaluation.json` locally, `/reports/evaluation.json` in Compose | Aggregate report shown by `/evaluation`. |

### Browser smoke checks

Once `/readyz` returns `200`:

1. **Clip analysis (`http://localhost:8000/`):** Upload a WAV or MP3 clip, test silence and corrupt audio (`audio_quality: "insufficient"` and three `unknown` predictions), and record a 3–10 s microphone clip.
2. **Live stream (`http://localhost:8000/live/`):** Start live analysis (`WS /websocket/analyze` with `{"type":"start","sample_rate":16000,"channels":1,"encoding":"pcm_s16le"}`), speak until progressive predictions appear, and click **Stop and finalize** to receive the final result. Leaving the page stops microphone tracks.
3. **Evaluation (`http://localhost:8000/evaluation/`):** Verify that a generated `reports/evaluation.json` renders metrics, calibration, and confusion matrices (or shows the missing-report empty state when absent).

## Tests

Run deterministic backend tests locally without model weights, and run both deterministic and real-model smoke tests inside the running container:

```powershell
python -m pip install -r requirements.txt
python -m pytest -q -m "not models"
docker compose exec -T api python -m pytest -q -m "not models" -p no:cacheprovider
docker compose exec -T api python -m scripts.prepare_models --smoke-fixture
docker compose exec -T api python -m pytest -q -m models -p no:cacheprovider
```

For local real-model tests outside Docker, install `-r requirements.txt -r requirements-models.txt` (`faster-whisper`, `ctranslate2`, `tokenizers`, `huggingface-hub`), run `python -m scripts.prepare_models --smoke-fixture`, and select `-m models`. The optional smoke fixture is the Thai speech clip `udhr_th.wav`, tested end-to-end through `/analyze` alongside Silero VAD state isolation.

## Evaluation harness

The evaluation harness lives in [eval/](../eval/README.md) (`eval/harness.py`). By default it fetches a deterministic, speaker-diverse subset of **Mozilla Common Voice 17.0** (`fixie-ai/common_voice_17_0`, `en`, `hi`, `es`), runs the warmed production `Analyzer`, prints accuracy, coverage, macro F1, Expected Calibration Error (ECE), Brier score, and per-bin confidence calibration tables to stdout, and writes `reports/evaluation.json` for `/evaluation`.

```powershell
New-Item -ItemType Directory -Force datasets,reports | Out-Null
docker compose run --rm -T -v "${PWD}/datasets:/datasets" -v "${PWD}/reports:/output" api python -m eval.harness --cache-dir /datasets/common_voice --variants --cpu "CPU model" --out /output/evaluation.json
```

To evaluate a local Mozilla Common Voice directory (`test.tsv` / `validated.tsv` + `clips/`):

```powershell
docker compose run --rm -T -v "${PWD}/datasets:/datasets:ro" -v "${PWD}/reports:/output" api python -m eval.harness --common-voice-dir /datasets/cv-corpus-17.0/en --languages en --limit 50 --out /output/evaluation.json
```

To combine Mozilla Common Voice with **FLEURS** (`en_us`, `hi_in`) and **VCTK** (exact speaker ages):

```powershell
docker compose run --rm -T -v "${PWD}/datasets:/datasets" api python -m eval.prepare_fleurs --out /datasets/fleurs
docker compose run --rm -T -v "${PWD}/datasets:/datasets" api python -m eval.prepare_vctk --out /datasets/vctk
docker compose run --rm -T -v "${PWD}/datasets:/datasets:ro" -v "${PWD}/reports:/output" api python -m eval.harness /datasets/common_voice/manifest.csv /datasets/fleurs/manifest.csv /datasets/vctk/manifest.csv --dataset "Common Voice 17.0, FLEURS, and VCTK" --variants --cpu "CPU model" --out /output/evaluation.json
```

Ambiguous age bands that overlap multiple target brackets (such as Common Voice `thirties` or `fourties`) are excluded from bracket accuracy and counted in `excluded_age_labels`. Keep downloaded dataset audio inside the ignored `datasets/` directory.

## Latency benchmarks

Measure cold startup from the container's `model_ready` log, and run warm HTTP + WebSocket benchmarks separately:

```powershell
docker compose exec -T api python -m eval.benchmark /datasets/benchmark.wav --url http://127.0.0.1:8000 --requests 20 --concurrency 1 --stream --cpu "CPU model" --out /output/benchmark-serial.json
docker compose exec -T api python -m eval.benchmark /datasets/benchmark.wav --url http://127.0.0.1:8000 --requests 20 --concurrency 2 --cpu "CPU model" --out /output/benchmark-concurrent.json
```
