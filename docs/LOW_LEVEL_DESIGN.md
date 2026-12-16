# Low-level design

## HTTP contract

`POST /analyze` accepts multipart field `audio`. A completed analysis returns `200` with the starter's six fields.

| Field | Type and semantics |
| --- | --- |
| `contact_id` | Server-generated UUID string per request. |
| `gender` | `{prediction, confidence}` with `female`, `male`, or `unknown`. |
| `age_bracket` | `{prediction, confidence}` with `18-30`, `31-45`, `46-60`, `60+`, or `unknown`. |
| `language` | `{prediction, confidence}` with a canonical model language code or `unknown`. Preserve valid three-letter codes where applicable. |
| `processing_ms` | Nonnegative integer for elapsed server processing after multipart parsing, including queue wait if any. Measure upload-to-response latency independently from the HTTP client. |
| `audio_quality` | `good`, `degraded`, or `insufficient`. Independent of individual predictions. |

`confidence` is finite and in `[0, 1]`. `unknown` always carries `0.0`. Empty, silent, too short and corrupt audio parts return `200`, `insufficient`, and three unknown attributes. A missing `audio` field returns `422`, requests over the body cap return `413`, and admission overload and unready models return `503` with `Retry-After` where a retry interval is meaningful. Unexpected service errors use the framework's error path. A failed inference branch leaves its fields unknown when the other branch succeeds. A request where every attempted model branch fails returns a service error. `/healthz` stays live independently of model state. `/readyz` reports successful warmup of both runners.

## Repository responsibilities

| Path | Behavior to implement |
| --- | --- |
| `app/main.py` | Lifespan, routes, upload limits, admission policy, timing and error mapping. |
| `app/models.py` | Typed response fields and bounded confidence. |
| `app/audio.py` | Bounded file-like decode, sample normalization, quality flags and contiguous speech selection. |
| `app/inference.py` | Model adapters, score conversion, class mapping and independent abstention. |
| `frontend/` | Next.js App Router and TypeScript UI for clip analysis, live streaming, and evaluation. Docker builds a static export and FastAPI serves it on the API origin. |
| `scripts/` | Revision-pinned model preparation and repeatable HTTP benchmark/evaluation. |
| `tests/` | Contract, media, quality, deadlines, privacy and opt-in model smoke tests. |

## Request execution

1. Enforce a proposed **8 MiB total request cap** before multipart parsing, including requests without `Content-Length`. Count received bytes as well as checking a declared length. Use Compose tmpfs for any spool. Bound admitted analyses at the request boundary and use a small bounded wait or immediate `503`. Close the multipart upload on all paths.
2. Use PyAV to open a bounded file-like buffer and decode only the selected audio stream. Resample to 16 kHz mono `float32`, flush resampler output on normal EOF, reject unusable samples, and stop after the proposed **10-second decode cap**. Keep original stream rate for narrowband classification. Verify installed wheels decode WAV, MP3, WebM/Ogg Opus and MP4/AAC. [PyAV input API](https://pyav.org/docs/stable/api/_globals.html)
3. Use Silero VAD to find voiced segments. Start with **one second** of detected speech as the provisional minimum and a **five-second** contiguous analysis window. Keep enough adjacent context for natural features. Mark usable audio `degraded` when clipping, low estimated SNR, or phone-bandwidth conditions warrant it. Estimate SNR only when enough voiced and non-voiced frames exist. Use a per-call VAD state or reset/isolate model state between requests. Tune settings on real clips. [Silero VAD](https://github.com/snakers4/silero-vad)
4. Execute model work in a bounded worker outside the event loop. Start with sequential inference and a small number of admitted requests. Measure runtime thread counts before experimenting with parallel execution. Use an end-to-end service budget for queue admission and stage dispatch. An HTTP deadline can stop waiting on a native call, while the worker retains its capacity slot until it actually exits. Do not assume cancellation preempts native code.
5. Generate the minimal JSON response and anonymous logs. Log only operational metadata such as status, size bucket, codec, stage milliseconds and quality bucket. Exclude upload content, filenames, user IDs and prediction labels. Release decoded samples and upload storage with request/worker cleanup.

## Model adapters and scoring

- **Age and gender.** Load the selected multitask model and verify its input normalization, named outputs and label ordering against the publisher. Use its scalar age estimate and gender scores from one pass. Convert normalized age to years where specified by the checkpoint. Treat a dominant `child` output as unknown for both demographic fields, and abstain on adult age when the age estimate is below 18 or the bracket score is ambiguous. Map continuous ages via `[18,31)`, `[31,46)`, `[46,60)`, `[60,∞)` to the published labels. The contract labels overlap at 60, so assign exactly 60 to `60+` explicitly and cover it in tests. Apply independent acceptance thresholds to gender and age.
- **Age confidence.** Use held-out age residuals or bracket outcome data to estimate confidence around the predicted age. If there is too little calibration data, implement a documented heuristic based on distance to bracket boundaries and the quality flag, and label it an uncalibrated score. Use confidence and coverage plots to judge how often accepted bracket results are correct.
- **Language.** Use the SpeechBrain classifier's complete score vector. Interpret documented log probabilities on the linear scale before applying the top score and top-two margin checks. Canonicalize codes such as `iw` → `he` and `jw` → `jv`. Start with an open language set and evaluate any market-specific prior separately. [VoxLingua107 model](https://huggingface.co/speechbrain/lang-id-voxlingua107-ecapa)
- **Quality coupling.** Skip both runners on `insufficient`. Use more conservative thresholds on `degraded` when selected using tuning data. Resolve cases independently for each attribute, so good audio can still produce one or more unknown fields.

## UI and tests

`WS /websocket/analyze` accepts `{"type":"start","sample_rate":16000,"channels":1,"encoding":"pcm_s16le"}` followed by signed little-endian PCM16 binary frames of up to one second each. Wait for `{"type":"started"}` before sending audio. The server analyzes a rolling window of up to five seconds after two seconds of new input and emits `progress`. It keeps receiving frames while inference runs, then selects the newest window when the worker finishes. Send `{"type":"stop"}` to receive `final`. Both results include the six REST fields, the message `type` and `audio_seconds` for the session. One `contact_id` identifies the session. A `retry` event signals temporary analysis contention and leaves the session open. Invalid input, final-analysis overload, or the session timeout sends `error` and closes the connection. There are four session slots and a 60-second session lifetime by default.

Use the recorder's negotiated MIME type and the `audio` multipart field for both recording and upload. Release media tracks and local object URLs, present accessible busy and error states, and display estimates as three rows. Render `unknown` as a readable state, with a retry prompt when the audio is insufficient. Test browser permission denial and drawing the same result from either input path.

Use stubbed predictors for deterministic contract and failure tests, plus opt-in real-weight tests. Include uppercase suffixes or misleading filenames, short speech, native codecs, corruption, blocked admission, child/age boundary handling, model-specific failure, Linux container startup and cleanup of a large upload. For evaluation, use independent labeled held-out speech when possible and keep threshold tuning separate. Report coverage over eligible labeled clips and accuracy among answered clips, with denominators. Where dataset age labels span multiple project brackets, report interval-compatible results separately or exclude ambiguous rows and disclose the count.
