# Verification results

## Startup and warm latency

The service ran on an Intel Core i5-8250U with Docker Desktop WSL2, Linux Python 3.12, one inference worker, two model threads and a five-second analysis window. The HTTP client ran on the Windows host. Each series followed three warmup uploads of a five-second excerpt from the [publisher's Thai smoke fixture](https://huggingface.co/speechbrain/lang-id-voxlingua107-ecapa/blob/0253049ae131d6a4be1c4f0d8b0ff483a0f8c8e9/udhr_th.wav). All measured requests returned `200` and good quality. Runtime pins and model revisions are in the [Dockerfile](../Dockerfile) and [model manifest](../app/model_manifest.json).

| Codec | Concurrent clients | Successful / attempted | HTTP p50 | HTTP p95 | Processing p50 | Processing p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WAV PCM16 | 1 | 6 / 6 | 8.00 s | 9.71 s | 7.69 s | 9.26 s |
| WAV PCM16 | 2 | 8 / 8 | 6.95 s | 11.95 s | 6.86 s | 11.87 s |
| MP3 | 1 | 4 / 4 | 2.72 s | 3.25 s | 2.71 s | 3.24 s |

The warm runs exceeded the 500 ms goal and varied substantially on this host. The input series were small and run in sequence, so they cannot establish a codec effect. The initial five-second budget rejected several uploads. The default now allows 20 seconds. Live sessions continue receiving samples during a bounded inference job.

Four serial WebSocket measurements gave p50 **1.14 s** and p95 **1.35 s** from a burst of two seconds of PCM to the first progressive result. Stop-to-final p50 was **1.15 s** and p95 **2.04 s**. These timings exclude microphone capture time.

Fresh-cache Compose startup took about **291 s** from container start to model readiness, including downloads. The model warmup log reported **42.1 s** after download and **40.1 s** on a later cached start. Measure fresh downloads separately from warmed request timing.

## Labeled pilot

The evaluation used 20 English and Hindi recordings from the official FLEURS test split and 12 English VCTK clips from distinct speakers. Each source was evaluated as recorded, with added noise, and with simulated narrowband audio. The 96 inputs represent 32 independent source clips. Two analyses failed and count as unanswered. The VCTK age labels span 21–26 years and all fall in `18-30`, so the pilot cannot establish age-bracket performance outside that bracket. [FLEURS dataset](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd) · [VCTK mirror](https://huggingface.co/datasets/julianyi1/VCTK/tree/31df4bf66042e6722a437cec487d1dd9bca9d5c4)

| Attribute | Coverage | Accuracy among answered |
| --- | ---: | ---: |
| Gender | 83.3% (80/96) | 100% (80/80) |
| Age bracket | 38.9% (14/36) | 71.4% (10/14) |
| Language | 59.4% (57/96) | 89.5% (51/57) |

| Condition | Gender answered / labeled, correct | Age bracket answered / labeled, correct | Language answered / labeled, correct |
| --- | --- | --- | --- |
| Original | 29/32, 29 | 4/12, 4 | 27/32, 23 |
| Added noise | 23/32, 23 | 5/12, 3 | 13/32, 11 |
| Simulated narrowband | 28/32, 28 | 5/12, 3 | 17/32, 17 |

Continuous age MAE was **6.03 years** over 31 exact-age inputs with usable estimates, including variants. In the offline evaluator, age/gender stage p50 and p95 were **2.19 s** and **5.27 s**. Language stage p50 and p95 were **1.82 s** and **4.37 s**. These stage metrics exclude HTTP transfer and queue wait. The analysis confidence scores remain uncalibrated. See the [runbook](RUNBOOK.md) to regenerate the aggregate JSON and its per-class and confidence metrics.
