# Verification results

## Startup and warm latency

The service ran on an Intel Core i5-8250U with Docker Desktop WSL2, Linux Python 3.12, one inference worker, two model threads, and a five-second analysis window. The HTTP client ran on the Windows host against `http://127.0.0.1:8000`. Each series followed three warmup uploads of `datasets/benchmark.wav` or `datasets/benchmark.mp3`. All measured requests returned `200` and `good` quality. Runtime pins and model revisions are in the [Dockerfile](../Dockerfile) and [model manifest](../app/model_manifest.json).

| Codec | Concurrent clients | Successful / attempted | HTTP p50 | HTTP p95 | Processing p50 | Processing p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WAV PCM16 | 1 | 6 / 6 | 5.65 s | 6.46 s | 5.56 s | 6.35 s |
| WAV PCM16 | 2 | 8 / 8 | 5.53 s | 6.80 s | 5.47 s | 6.77 s |
| MP3 | 1 | 4 / 4 | 4.39 s | 5.29 s | 4.36 s | 5.23 s |

Replacing SpeechBrain `lang-id-voxlingua107-ecapa` with `Systran/faster-whisper-tiny` (CTranslate2 INT8) cut language inference latency from **1.82 s p50 / 4.37 s p95** down to **0.88 s p50 / 1.75 s p95**, reducing overall WAV p50 from 8.00 s to 5.65 s. Even so, the warm runs exceed the 500 ms target on this four-core mobile CPU; the default request budget remains 20 seconds.

Six serial WebSocket measurements (`WS /websocket/analyze`) gave p50 **1.85 s** and p95 **3.69 s** from a two-second PCM burst to the first `progress` result, and stop-to-final p50 **2.13 s** and p95 **2.68 s** (excluding microphone capture time).

Container `model_ready` warmup took **21.2 s** on cached weights (`38.8 s` on a cold restart) and **19.9 s** in the offline evaluator.

## Labeled evaluation (Mozilla Common Voice 17.0, FLEURS, and VCTK)

The combined evaluation (`eval/harness.py`) ran on **56 source clips** (168 inputs total including original, added noise, and simulated narrowband variants) with zero analysis errors:

- **Mozilla Common Voice 17.0** (`fixie-ai/common_voice_17_0`, revision `34f78a43893414e7b6e271ba94c1d5e05f18b239`): 24 test clips (`en`, `hi`, `es`, 8 distinct speakers per language where available). Three overlapping Common Voice `fourties` rows were excluded from bracket accuracy (`excluded_age_labels=3`).
- **FLEURS** (`google/fleurs`, revision `70bb2e84b976b7e960aa89f1c648e09c59f894dd`): 20 test clips (`en_us` and `hi_in`, 5 female + 5 male each).
- **VCTK** (`julianyi1/VCTK`, revision `31df4bf66042e6722a437cec487d1dd9bca9d5c4`): 12 English clips from distinct speakers (ages 21–26 years).

### Combined metrics (168 inputs)

| Attribute | Labeled | Answered | Coverage | Accuracy among answered | Macro F1 | ECE | Brier |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Gender | 108 | 95 | 88.0% | 96.8% | 0.967 | 0.036 | 0.035 |
| Age bracket | 48 | 23 | 47.9% | 52.2% | 0.188 | 0.205 | 0.257 |
| Language | 168 | 99 | 58.9% | 93.9% | 0.407 | 0.083 | 0.058 |

| Condition | Gender answered / labeled, correct | Age bracket answered / labeled, correct | Language answered / labeled, correct |
| --- | --- | --- | --- |
| Original | 34/36, 33 (97.1%) | 8/16, 5 (62.5%) | 42/56, 40 (95.2%) |
| Added noise | 28/36, 27 (96.4%) | 7/16, 4 (57.1%) | 26/56, 22 (84.6%) |
| Simulated narrowband | 33/36, 32 (97.0%) | 8/16, 3 (37.5%) | 31/56, 31 (100.0%) |

Continuous age MAE was **5.89 years** over 33 exact-age VCTK inputs with finite estimates (including variants).

### Mozilla Common Voice 17.0 standalone run (72 inputs)

| Attribute | Labeled | Answered | Coverage | Accuracy among answered | Macro F1 | ECE | Brier |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Gender | 12 | 12 | 100.0% | 75.0% | 0.429 | 0.242 | 0.239 |
| Age bracket | 12 | 8 | 66.7% | 0.0% | 0.000 | 0.435 | 0.211 |
| Language | 72 | 29 | 40.3% | 86.2% | 0.543 | 0.140 | 0.107 |

### Offline stage latencies (combined 168 inputs)

| Stage | Count | p50 | p95 |
| --- | ---: | ---: | ---: |
| Decode | 168 | 0.0 ms | 50.3 ms |
| Quality + Silero VAD | 168 | 83.5 ms | 288.6 ms |
| Age / gender (ONNX) | 153 | 1151.0 ms | 2372.0 ms |
| Language (Whisper tiny INT8) | 153 | 877.0 ms | 1745.8 ms |
| Total processing | 168 | 2102.0 ms | 4113.7 ms |

Confidence scores remain **uncalibrated** (though Whisper language calibration bins show monotonic empirical accuracy from `0.750` in `[0.5-0.6)` up to `1.000` in `[0.9-1.0)`). See the [runbook](RUNBOOK.md) and [eval README](../eval/README.md) to regenerate `reports/evaluation.json` and print full calibration bin tables.
