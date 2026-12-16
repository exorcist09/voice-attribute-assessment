# Evaluation Harness

Run model evaluation and latency benchmarks against public speech datasets (`Mozilla Common Voice`, `FLEURS`, and `VCTK`).

## Quick start (Mozilla Common Voice)

Runs against a pinned public Mozilla Common Voice 17.0 subset (`en`, `hi`, `es`), prints accuracy, coverage, ECE, Brier score, and per-bin confidence calibration to the terminal, and saves `reports/evaluation.json` for the `/evaluation` page:

```powershell
docker compose run --rm -T -v "${PWD}/datasets:/datasets" -v "${PWD}/reports:/output" api python -m eval.harness --cache-dir /datasets/common_voice --variants --cpu "Intel Core i5-8250U, Docker Desktop WSL2" --out /output/evaluation.json
```

To point at a local Mozilla Common Voice directory (`test.tsv` / `validated.tsv` + `clips/`):

```powershell
docker compose run --rm -T -v "${PWD}/datasets:/datasets:ro" -v "${PWD}/reports:/output" api python -m eval.harness --common-voice-dir /datasets/cv-corpus-17.0/en --languages en --limit 50 --out /output/evaluation.json
```

## Combined Common Voice + FLEURS + VCTK evaluation

```powershell
docker compose run --rm -T -v "${PWD}/datasets:/datasets" api python -m eval.prepare_fleurs --out /datasets/fleurs
docker compose run --rm -T -v "${PWD}/datasets:/datasets" api python -m eval.prepare_vctk --out /datasets/vctk
docker compose run --rm -T -v "${PWD}/datasets:/datasets:ro" -v "${PWD}/reports:/output" api python -m eval.harness /datasets/common_voice/manifest.csv /datasets/fleurs/manifest.csv /datasets/vctk/manifest.csv --dataset "Common Voice 17.0, FLEURS, and VCTK" --variants --cpu "Intel Core i5-8250U, Docker Desktop WSL2" --out /output/evaluation.json
```

## Warm HTTP and WebSocket benchmarks

```powershell
docker compose exec -T api python -m eval.benchmark /datasets/benchmark.wav --requests 20 --concurrency 1 --stream --cpu "CPU model" --out /output/benchmark-serial.json
```

## Files

- `eval/harness.py` — Main evaluation harness CLI (`python -m eval.harness`).
- `eval/evaluate.py` — Dataset evaluation loop, noisy/narrowband variants, ECE/Brier/calibration bins, and terminal formatter.
- `eval/prepare_common_voice.py` — Deterministic Mozilla Common Voice 17.0 fetcher and local TSV loader.
- `eval/prepare_fleurs.py` — Deterministic FLEURS test subset fetcher.
- `eval/prepare_vctk.py` — Deterministic VCTK age-labeled subset fetcher.
- `eval/benchmark.py` — Warm HTTP and WebSocket latency benchmark.
- `eval/reporting.py` — Shared report metadata and atomic JSON writer.
