# Development and verification

The [assessment CLI](../SETUP.md) is separate from runtime. The service uses checksummed local weights and requires no credentials. Model download locations, revisions, and notices are in the [manifest](../app/model_manifest.json).

## Start the service

```powershell
docker compose up --build
```

From a second terminal, check the service and submit a clip.

```powershell
docker compose ps
curl.exe --fail-with-body http://localhost:8000/healthz
curl.exe --fail-with-body http://localhost:8000/readyz
curl.exe --fail-with-body -F "audio=@clip.wav" http://localhost:8000/analyze
```

The first run downloads about 420 MB of weights. The HTTP listener starts after downloading, and readiness changes to `200` after model warmup. Docker builds the Next.js static export and FastAPI serves it at the same origin as the API. The service binds to loopback, runs as an unprivileged user, and mounts its root filesystem read-only. The `models` volume is writable for artifacts. Multipart uploads may spill into the 32 MiB `/tmp` tmpfs and are closed when parsing or processing ends. Press Ctrl+C in the startup terminal to stop Compose. `docker compose down` keeps the model volume.

| Setting | Default | Purpose |
| --- | --- | --- |
| `MODEL_DIR` | `.models` locally, `/models` in Compose | Verified artifact cache. |
| `MODEL_THREADS` | `2` | CPU threads for each attribute runner. |
| `ANALYSIS_QUEUE` | `1` | Extra analysis slot alongside one running inference worker. |
| `ANALYSIS_BUDGET_SECONDS` | `20` | Time limit after multipart parsing or live window submission. |
| `UPLOAD_TIMEOUT_SECONDS` | `15` | Request body receive limit in seconds. |
| `STREAM_SESSIONS` | `4` | Simultaneous WebSocket sessions. |
| `STREAM_TIMEOUT_SECONDS` | `60` | Maximum lifetime of a WebSocket session. |
| `FRONTEND_DIST` | `frontend/out` locally, `/app/frontend/out` in Compose | Location of the Next.js static export. |
| `REPORT_PATH` | `reports/evaluation.json` locally, `/reports/evaluation.json` in Compose | Aggregate report shown by the UI. |

On a ready service, open [Clip analysis](http://localhost:8000/) and submit a known WAV or MP3. Submit silence and a corrupt audio file to exercise insufficient quality. Record a clip, then repeat with blocked microphone permission to check the recovery message. On [Live stream](http://localhost:8000/live/), verify that progress appears, Stop produces a final estimate, and leaving the page releases the microphone. On [Evaluation](http://localhost:8000/evaluation/), verify that a generated report renders and a missing report has an empty state. Follow the [API design](LOW_LEVEL_DESIGN.md) for overload and WebSocket behavior.

## Tests

Run deterministic tests without fetching weights. The pinned environment is Linux Python 3.12. The deterministic suite also works with a local Python 3.13 installation.

```powershell
python -m pip install -r requirements.txt
python -m pytest -q -m "not models"
docker compose exec api python -m scripts.prepare_models --smoke-fixture
docker compose exec api python -m pytest -q -m models -p no:cacheprovider
```

For local real-model tests, install `torch==2.8.0 torchaudio==2.8.0` from `https://download.pytorch.org/whl/cpu`, install `requirements-models.txt`, and run `python -m scripts.prepare_models --smoke-fixture` before selecting the `models` test marker. The optional fixture is the SpeechBrain publisher's Thai speech sample. The model test uses it for VAD isolation and Thai language identification through the real endpoint.

## Benchmark

Choose a consented or public five-second speech file. Measure cold model startup from the server's `model_ready` log and warm HTTP independently from the client. Pass the host CPU and the configured model thread count to the benchmark.

```powershell
python -m scripts.benchmark clip.wav --requests 20 --concurrency 1 --stream --cpu "CPU model" --out reports/benchmark-serial.json
python -m scripts.benchmark clip.wav --requests 20 --concurrency 2 --cpu "CPU model" --out reports/benchmark-concurrent.json
```

The HTTP report gives p50 and p95 among successful responses with status counts, input codec, decoded duration, analysis window, and model revisions. The optional streaming benchmark feeds PCM faster than real time and measures two-second window submission through the first result, then stop through the final result.

## Evaluation

[FLEURS](https://huggingface.co/datasets/google/fleurs) provides speech with gender and language metadata under CC BY 4.0. The preparation script selects the first five eligible files for each binary gender label in each of the pinned English and Hindi test archives, using archive order. FLEURS provides an official speaker-disjoint split and omits per-clip speaker IDs and age. Keep any dataset audio in the ignored `datasets/` directory.

The age evaluation uses a small [CSTR VCTK Corpus](https://datashare.ed.ac.uk/handle/10283/3443) subset. The preparation script fetches one recording per selected speaker from the public [VCTK mirror](https://huggingface.co/datasets/julianyi1/VCTK) and records the mirror revision. It contains English read speech and represents a limited age range.

To reproduce the [combined pilot](RESULTS.md) with Docker Desktop, keep the app running and open a separate PowerShell terminal in the repository. Prepare the datasets once, then run the evaluator whenever you want to regenerate the report.

```powershell
New-Item -ItemType Directory -Force datasets,reports | Out-Null
docker compose run --rm -T -v "${PWD}/datasets:/datasets" api python -m scripts.prepare_fleurs --out /datasets/fleurs
docker compose run --rm -T -v "${PWD}/datasets:/datasets" api python -m scripts.prepare_vctk --out /datasets/vctk
docker compose run --rm -T -v "${PWD}/datasets:/datasets:ro" -v "${PWD}/reports:/output" api python -m scripts.evaluate /datasets/fleurs/manifest.csv /datasets/vctk/manifest.csv --dataset "FLEURS and VCTK pilot" --variants --out /output/evaluation.json
```

The evaluator resolves audio paths relative to each manifest. It writes `reports/evaluation.json` on the host. Open [Evaluation](http://localhost:8000/evaluation/) or request `/evaluation/report.json` from the service. Refresh the report page after regeneration. You can also run the same scripts locally with the corresponding model dependencies and weights installed.

For an age-labeled test, supply a CSV with `file` and one or more of `gender`, `age_years`, `age_bracket`, and `language`. Use exact age where available or one of the four published brackets. Exclude broad age bands that overlap multiple brackets. Optional `speaker`, `source`, `split`, and `condition` columns support split isolation and stratified reporting. An input with an exact age contributes to MAE when the age model yields a finite estimate. Keep all variants of a speaker and source in the same split. The analyzer uses frozen thresholds for the run.

Coverage is answered divided by labeled clips. Accuracy, macro F1, precision, recall, top-label ECE, and Brier score are computed on answered clips. Confusion matrices include `unknown` as a predicted outcome. Quality and condition splits expose changes on noisy or narrowband variants. The report includes only aggregate counts and timings.
