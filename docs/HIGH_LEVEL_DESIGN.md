# High-level design

## Goal and boundaries

Accept one caller audio clip and estimate gender, age bracket and spoken language. Support short, noisy and compressed clips with a quality result and an explicit `unknown` outcome per attribute. The UI serves as the end-to-end demonstration. The service runs locally in one CPU-backed Compose container and targets warm HTTP latency below 500 ms for a five-second clip.

```mermaid
flowchart LR
    Browser[Record, upload, or stream in browser] --> API[FastAPI HTTP and WebSocket]
    Caller[HTTP or WebSocket client] --> API
    API --> Media[Bounded PyAV decode or rolling PCM window]
    Media --> Quality[Silero VAD and quality checks]
    Quality -->|Usable speech| AgeGender[Shared age and gender model]
    Quality -->|Usable speech| Language[Spoken language model]
    Quality -->|Insufficient| Response[Response assembly]
    AgeGender --> Response
    Language --> Response
    Response --> Browser
    Response --> Caller
```

## Components and deployment

| Component | Responsibility |
| --- | --- |
| Browser | The Next.js App Router frontend uses TypeScript. Its static export provides MediaRecorder and file upload for one-shot analysis, PCM16 streaming through an AudioWorklet, and an aggregate evaluation page. |
| API layer | Bound input and concurrency, dispatch blocking work, map outcomes to HTTP and record anonymous stage timings. Expose health and readiness. |
| Media and quality | Decode from memory, resample once, find speech and characterize noise and clipping. Give both models a bounded contiguous speech window. |
| Inference | Keep one warm age/gender runner and one language runner per process. Compute per-field confidence and abstention independently. |
| Packaging and evaluation | Cache pinned public model files and notices. Ship a single Compose service and local scripts for cold model loading, warm HTTP latency and labeled evaluation. |

Use the same origin for the page and API. Keep caller audio in request-scoped memory or the container's volatile upload spool, release it at the end of the request, and exclude audio, filenames, labels and contact IDs from logs. Keep model downloads in a separate build/cache path. Browser recordings stay in browser memory until submission. The default runtime makes no inference requests to external services.

## Trade-offs and how to measure them

- **Speed versus age accuracy.** Begin with five seconds. Benchmark a four-second window and evaluate the change in age accuracy and coverage before selecting it. Compare quantized and baseline outputs on the same clips before shipping an optimized variant.
- **Accuracy versus coverage.** A higher threshold may reduce the number of usable answers. Show both metrics by attribute, with counts, and break them out by clean speech, compressed/noisy speech and phone-bandwidth audio. Include in-domain and independent clips when comparing models.
- **Recording robustness.** Test native WAV and a real browser capture. Add phone-bandwidth and background-noise variants of labeled clips. Keep variants of each source clip in the same evaluation split.
- **Interpretation.** Gender and age predictions describe how a voice sounds to the model. They are estimates for the demonstration. Age labels can be coarse, and code-switching and mixed speakers make a single language estimate ambiguous.

See the [model decision](decisions/001-public-models.md), [implementation plan](../PLAN.md) and [low-level design](LOW_LEVEL_DESIGN.md).
