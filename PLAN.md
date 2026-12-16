# Voice Attribute Inference Service — Implementation Plan

The implementation follows [AGENTS.md](AGENTS.md) and the [runbook](docs/RUNBOOK.md) for deployment and verification. The Next.js UI supports clip analysis, live streaming, and evaluation. Use `/healthz` and `/readyz` for liveness and readiness. See the [runbook](docs/RUNBOOK.md) for verification steps and [results](docs/RESULTS.md) for measured performance.

## 1. Project Objective

Build a containerized voice attribute inference service that accepts audio and predicts:

- **Gender:** `male`, `female`, or `unknown`
- **Age bracket:** `18-30`, `31-45`, `46-60`, `60+`, or `unknown`
- **Language:** language code such as `en`, `hi`, or `unknown`
- **Confidence:** confidence for each prediction
- **Audio quality:** whether the audio is suitable for inference
- **Processing time:** total inference time in milliseconds

The system must support two ways of analyzing audio:

1. HTTP audio upload for one-time analysis.
2. WebSocket audio streaming for progressive, real-time analysis.

Both must use the **same underlying audio processing and inference pipeline**.

The application must start with:

```bash
docker-compose up --build
```

No manual model downloads, database setup, or additional infrastructure should be required.

---

## 2. Core Requirements

### Functional requirements

- Accept audio uploads through an HTTP endpoint.
- Accept live audio through WebSocket streaming.
- Predict gender, age bracket, and language.
- Return confidence scores and audio quality information.
- Handle silence, background noise, short recordings, and invalid audio.
- Return `unknown` when the prediction is unreliable.
- Provide same-origin Next.js and TypeScript pages for upload, streaming, and evaluation.
- Include an evaluation harness to measure model performance.
- Include useful logs and processing-time measurements.

### Non-functional requirements

- CPU inference should be supported.
- Target under 500ms for a 5-second audio clip where feasible.
- Avoid storing uploaded or streamed audio.
- Load pretrained models automatically.
- Cache model weights between container restarts.
- Handle multiple requests without blocking the entire API.
- Keep the implementation simple and maintainable.

The latency target must be measured on actual hardware. Do not claim the target is achieved without benchmarks.

---

## 3. System Architecture

```text
              Same-origin browser UI
                        |
             -----------------------
             |                     |
        HTTP Upload           WebSocket
             |                     |
         POST /analyze      WS /websocket/analyze
             |                     |
             -----------------------
                        |
                  FastAPI Backend
                        |
                 Analyzer Service
                        |
                Shared Audio Pipeline
                        |
          -----------------------------
          |             |             |
       Decode        Quality       Preprocess
          |           Check            |
          -----------------------------
                        |
                  Model Inference
                        |
             -----------------------
             |          |          |
          Gender       Age       Language
             |          |          |
             -----------------------
                        |
              Confidence & Abstention
                        |
                 Response Builder
                        |
                   API Response
```

The REST and WebSocket endpoints must not implement separate inference pipelines.

Both should call the same analyzer service.

---

## 4. Technology Stack

### Backend

- Python 3.12
- FastAPI
- Uvicorn
- PyTorch
- ONNX Runtime
- SpeechBrain
- NumPy
- PyAV or FFmpeg for audio decoding
- Silero VAD for voice activity detection

### Models

**Age and gender**

Use:

`audeering/wav2vec2-large-robust-6-ft-age-gender`

Purpose:
- Estimate age.
- Predict gender-related vocal presentation.

Verify the actual model output labels and preprocessing requirements before implementing the estimator.

The model does not determine someone's gender identity. Predictions should be treated as estimates based on voice characteristics.

**Language identification**

Use:

- `Systran/faster-whisper-tiny` (CTranslate2 INT8)

Purpose:
- Identify the language spoken in the audio.
- Return a language code.
- Return `unknown` when confidence is insufficient.

Language identification is not accent identification. Do not treat them as the same task.

**Important model considerations**

- Verify model licenses before use.
- Document the non-commercial restriction of the audeering model's CC BY-NC-SA 4.0 license.
- Do not assume softmax confidence is calibrated.
- Implement confidence thresholds and abstention.
- Do not introduce external paid APIs or API keys.

---

## 5. API Design

### 5.1 HTTP Analysis

**Endpoint**

`POST /analyze`

Accept an audio file using multipart form data.

Example:

```bash
curl -X POST http://localhost:8000/analyze \
  -F "file=@sample.wav"
```

Expected response:

```json
{
  "contact_id": "uuid",
  "gender": {
    "prediction": "male",
    "confidence": 0.87
  },
  "age_bracket": {
    "prediction": "31-45",
    "confidence": 0.63
  },
  "language": {
    "prediction": "en",
    "confidence": 0.95
  },
  "processing_ms": 142,
  "audio_quality": "good"
}
```

The exact response schema should preserve any mandatory fields required by the original assessment.

Requirements:

- Validate file type and size.
- Decode audio into a standard format.
- Handle invalid or corrupted audio.
- Return meaningful HTTP errors.
- Never persist uploaded audio.
- Include processing time in the response.

### 5.2 WebSocket Streaming

**Endpoint**

`WS /websocket/analyze`

This endpoint supports live audio streaming.

The browser should capture microphone audio and send audio frames to the backend.

Use:
- Mono audio.
- 16 kHz sample rate.
- PCM signed 16-bit little-endian encoding.

**Suggested protocol**

1. Client connects to `/websocket/analyze`.
2. Client sends a JSON configuration message.
3. Client streams binary PCM audio frames.
4. Backend maintains a bounded in-memory audio buffer.
5. Backend processes audio at suitable intervals.
6. Backend sends progressive predictions.
7. Client sends a stop message.
8. Backend performs final analysis and returns the final result.

Example configuration:

```json
{
  "type": "start",
  "sample_rate": 16000,
  "channels": 1,
  "encoding": "pcm_s16le"
}
```

Example progressive response:

```json
{
  "type": "progress",
  "contact_id": "uuid",
  "gender": {
    "prediction": "unknown",
    "confidence": 0.0
  },
  "age_bracket": {
    "prediction": "unknown",
    "confidence": 0.0
  },
  "language": {
    "prediction": "en",
    "confidence": 0.95
  },
  "processing_ms": 142,
  "audio_quality": "good"
}
```

Example stop message:

```json
{
  "type": "stop"
}
```

The server should then send:

```json
{
  "type": "final",
  "contact_id": "uuid",
  "gender": {
    "prediction": "male",
    "confidence": 0.91
  },
  "age_bracket": {
    "prediction": "31-45",
    "confidence": 0.78
  },
  "language": {
    "prediction": "en",
    "confidence": 0.96
  },
  "audio_quality": "good",
  "processing_ms": 342
}
```

The exact protocol can be refined during implementation, but it must be documented and consistent between the frontend and backend.

**Streaming requirements**

- Do not run inference for every tiny audio frame.
- Use a minimum audio window before making predictions.
- Use sliding windows for progressive predictions.
- Avoid unbounded audio buffers.
- Avoid concurrent inference on the same session.
- Handle disconnects and invalid messages gracefully.
- Clean up session state after disconnect.
- Apply a configurable session timeout.
- Do not persist streamed audio.

The frontend must convert microphone audio into the required PCM format. Do not assume browser MediaRecorder output is already PCM16.

---

## 6. Shared Audio Processing Pipeline

Create one reusable pipeline used by both HTTP and WebSocket analysis.

### Step 1: Audio decoding

Support common input formats such as:

- WAV
- MP3
- WebM
- OGG

Convert audio into:

- 16 kHz sample rate
- Mono channel
- Consistent floating-point representation for model inference

### Step 2: Audio validation

Check:

- Empty audio.
- Invalid audio.
- Duration.
- Sample rate.
- Number of channels.
- Audio amplitude.

Reject files that cannot be processed.

### Step 3: Audio quality assessment

Implement basic quality checks:

- Silence detection.
- Voice activity detection.
- Signal-to-noise ratio estimation.
- Clipping detection.
- Minimum speech duration.

Use Silero VAD to identify speech regions.

Return a quality classification such as:

- `good`
- `degraded`
- `insufficient`

Do not run unreliable predictions on audio that contains insufficient speech.

### Step 4: Preprocessing

Prepare the audio for the individual models.

Keep model-specific preprocessing inside the respective estimator rather than mixing it into the general audio decoder.

---

## 7. Model Estimator Architecture

Keep each model behind a common interface.

Suggested structure:

```python
class Estimator:

    def load(self):
        raise NotImplementedError

    def predict(self, audio):
        raise NotImplementedError
```

Implement:

```text
GenderAgeEstimator
LanguageEstimator
```

Each estimator should:

- Load its model once at application startup.
- Accept preprocessed audio.
- Return a prediction and confidence.
- Handle inference errors.
- Avoid reloading models for every request.
- Each estimator can fail independently.
- An unavailable or unimplemented estimator must return unknown with 0.0 confidence.
- One estimator failing must not cause the entire analysis request to fail.
- contact_id is a valid UUID.
- All three attributes are always present.
- Attribute keys are named prediction and confidence.
- Unimplemented attributes return unknown.
- audio_quality only accepts the three specified values

The analyzer service combines their outputs.

### Age conversion

The age/gender model may return a continuous age estimate.

Convert it into the required brackets:

- 18-30
- 31-45
- 46-60
- 60+

Do not silently assign an age bracket if the estimate is unreliable or outside the supported range.

### Unknown predictions

`unknown` is a valid output.

Use configurable thresholds for each estimator.

Return `unknown` when:

- Confidence is below the threshold.
- Audio quality is insufficient.
- There is not enough speech.
- The model cannot produce a valid result.

Do not force every recording into a gender, age, or language category.

---

## 8. Next.js App Router Frontend

The frontend uses the Next.js App Router and TypeScript. FastAPI serves its static export from the same origin as the REST and WebSocket endpoints. See the [browser verification steps](docs/RUNBOOK.md#start-the-service).

Avoid spending time on unnecessary design complexity.

### Page 1: Audio Analysis

Route: `/`

Features:

- Upload an audio file.
- Record audio using the microphone.
- Start analysis.
- Display loading state.
- Display gender, age bracket, and language.
- Display confidence scores.
- Display audio quality.
- Display processing time.
- Show API errors clearly.

### Page 2: Live Analysis

Route: `/live`

Features:

- Start microphone streaming.
- Stop microphone streaming.
- Display connection status.
- Display live audio duration.
- Display progressive predictions.
- Display final predictions.
- Handle WebSocket errors and disconnects.

### Page 3: Evaluation

Route: `/evaluation`

Display results generated by the evaluation harness:

- Gender accuracy and macro F1.
- Age MAE and age-bracket metrics.
- Language accuracy and macro F1.
- Coverage.
- Confusion matrices.
- Latency statistics.
- Confidence calibration metrics.

The page should read generated evaluation results. Do not fabricate metrics or display placeholder values as real results.

---

## 9. Evaluation Harness

Create a separate evaluation pipeline.

The purpose is to measure whether the models are actually performing well.

### Dataset

Use Mozilla Common Voice or another suitable publicly available speech dataset.

Investigate available metadata and labels before choosing the evaluation subset.

Use speaker-disjoint splits wherever speaker identifiers are available.

Do not download large datasets automatically during normal Docker startup.

### Evaluation metrics

**Gender**
- Accuracy.
- Precision.
- Recall.
- Macro F1.
- Confusion matrix.

**Age**
- Mean absolute error for continuous age estimates where ground truth is available.
- Age-bracket accuracy.
- Macro F1.

**Language**
- Accuracy.
- Macro F1.
- Confusion matrix.

**Confidence**
- Coverage.
- Expected calibration error (ECE).
- Brier score where applicable.

**Performance**
- Average processing time.
- p50 latency.
- p95 latency.

Measure model latency separately from end-to-end API latency.

### Evaluation output

Generate machine-readable JSON reports.

Example:

```text
reports/
    evaluation.json
    confusion_matrices/
    benchmark.json
```

The evaluation page consumes the aggregate evaluation JSON report.

Include instructions for downloading datasets and running evaluation independently.

---

## 10. Logging and Observability

Use structured logging.

Record:

- Analysis status.
- Codec.
- Audio quality.
- Model inference durations.
- Total processing time.
- Failure category.

Measure individual stages:

```text
audio_decode_ms
audio_quality_ms
gender_age_inference_ms
language_inference_ms
total_processing_ms
```

Do not log raw audio or sensitive audio content.

Provide:

- `GET /healthz` — process liveness.
- `GET /readyz` — model readiness.
- `GET /stats` — basic runtime statistics, if useful.

Keep observability lightweight. Do not introduce Prometheus, Grafana, or a separate metrics database unless genuinely needed.

---

## 11. Docker and Deployment

`docker compose up --build` starts one FastAPI service on port 8000. The Docker build bundles the Next.js static export into the service alongside the REST API and WebSocket route. The startup command downloads checksummed public artifacts into a persistent model volume, then starts the server. The models warm in the background and Compose checks `GET /readyz`. The service runs as an unprivileged user with a read-only image filesystem and tmpfs for temporary multipart spooling.

### Expected startup

```bash
docker compose up --build
```

Open [the API documentation](http://localhost:8000/docs). See the [runbook](docs/RUNBOOK.md) for checks and settings.

---

## 12. Repository Structure

- `app/` contains routes, decoding, inference, and service admission.
- `eval/` contains the public-dataset evaluation harness, dataset fetchers, and latency benchmarks.
- `frontend/` contains the Next.js and TypeScript UI for uploads, recording, live streaming, and evaluation.
- `scripts/` contains pinned model preparation (`prepare_models.py`).
- `tests/` contains deterministic and opt-in real-model tests.
- `docs/` records the runbook, model decision, and measured results.
- Local `datasets/` and generated reports stay outside Git.

---

## 13. Testing Strategy

### Backend tests

Test:

- Audio decoding.
- Invalid audio handling.
- Empty audio handling.
- Audio quality checks.
- Estimator output formats.
- Confidence thresholds.
- Age bracket conversion.
- Analyzer service.
- HTTP endpoint.
- WebSocket connection and protocol.
- WebSocket disconnect handling.

Use mocked estimators for unit tests. Use real model tests separately.

### Integration tests

Verify:

- Uploading a valid audio file returns all expected attributes.
- Invalid audio returns a meaningful error.
- Silence returns unknown or an appropriate quality result.
- WebSocket receives binary audio frames.
- WebSocket returns progressive and final messages.
- Both endpoints use the same analyzer.
- Multiple clients can connect without corrupting session state.

### Performance tests

Benchmark:

- Cold model startup time.
- Warm model inference time.
- 5-second audio processing.
- REST end-to-end latency.
- WebSocket progressive prediction latency.
- Concurrent requests.

Do not optimize prematurely. First establish a baseline.

---

## 14. Implementation Milestones

Implement in the following order.

### Milestone 1 — Repository Inspection and Backend Foundation

- Inspect the existing repository and assessment instructions.
- Understand the current code and preserve useful existing work.
- Set up FastAPI.
- Define response schemas.
- Add health and readiness endpoints.
- Add basic tests.

**Deliverable:** Running backend skeleton.

### Milestone 2 — Audio Processing

- Implement audio decoding.
- Convert audio to 16 kHz mono.
- Add validation.
- Implement VAD and quality checks.
- Add audio processing tests.

**Deliverable:** Reliable audio preprocessing pipeline.

### Milestone 3 — Model Integration

- Integrate Wav2Vec2 age/gender model.
- Integrate VoxLingua107 language model.
- Implement estimator interfaces.
- Load models once.
- Add confidence thresholds and unknown handling.

**Deliverable:** Working inference service.

### Milestone 4 — REST API

- Implement `POST /analyze`.
- Connect it to the shared analyzer.
- Add validation and error handling.
- Add processing-time measurements.
- Test using real audio samples.

**Deliverable:** Complete HTTP inference endpoint.

### Milestone 5 — WebSocket Streaming

- Implement `WS /websocket/analyze`.
- Define and document the streaming protocol.
- Receive PCM16 audio frames.
- Maintain bounded session buffers.
- Implement progressive inference.
- Implement final inference.
- Handle disconnects and timeouts.

**Deliverable:** Working streaming inference endpoint using the shared analyzer.

### Milestone 6 — Docker Compose

- Create one Dockerfile for FastAPI and the static UI.
- Configure Docker Compose.
- Configure persistent model cache.
- Add health checks and readiness handling.
- Verify a clean startup.

**Deliverable:** Entire application starts with one command.

### Milestone 7 — Next.js and TypeScript Frontend

- Build upload and recording UI.
- Connect REST endpoint.
- Build live streaming UI.
- Connect WebSocket endpoint.
- Display predictions and confidence.
- Build evaluation results page.

**Deliverable:** Usable frontend for both analysis modes.

### Milestone 8 — Evaluation Harness

- Select and document dataset.
- Implement evaluation script.
- Calculate model metrics.
- Generate JSON reports.
- Add latency benchmarking.
- Display actual results in the frontend.

**Deliverable:** Reproducible evaluation system.

### Milestone 9 — Optimization and Final Verification

- Profile CPU inference.
- Identify bottlenecks.
- Optimize preprocessing and inference where necessary.
- Consider ONNX Runtime or quantization only if benchmarks justify it.
- Test multiple clients.
- Verify no audio persistence.
- Update README with setup, architecture, endpoints, limitations, and benchmarks.

**Deliverable:** Tested and documented submission.

---

## 15. Scope Boundaries

Avoid unnecessary complexity.

Do not introduce:

- PostgreSQL.
- Redis.
- Kafka.
- Kubernetes.
- Separate microservices for each model.
- Paid external inference APIs.
- Unnecessary authentication.
- Complex frontend state management.
- A separate metrics infrastructure.

Keep inference inside one backend application.

### Optional future enhancement: Accent identification

Accent identification is a separate task from language identification.

Only consider it after the required gender, age, and language functionality is working and evaluated.

If implemented, document the supported accent classes and return `unknown` for unsupported or uncertain cases. Do not claim universal accent recognition.

---

## 16. Instructions for Codex

Before writing code:

1. Inspect the existing repository.
2. Read the original assessment requirements.
3. Identify existing useful code and preserve it.
4. Verify model availability, output format, dependencies, and licenses.
5. Propose a short implementation breakdown before making major changes.

During implementation:

- Follow the milestones in order.
- Keep code modular without overengineering.
- Use type hints and clear interfaces.
- Add tests alongside each major feature.
- Keep REST and WebSocket inference on the same analyzer service.
- Do not create a separate `/ws/analyze` endpoint.
- Do not invent model outputs or evaluation results.
- Do not store uploaded or streamed audio.
- Keep all configuration in environment variables where appropriate.
- Make sure the application works inside Docker, not only on the host machine.

After each milestone:

- Run relevant tests.
- Fix failures before proceeding.
- Update the README if architecture or setup changes.
- Report what was implemented and what remains.

## Definition of Done

The project is complete when:

- [x] `docker compose up --build` starts the application.
- [x] Models download automatically and are cached.
- [x] `POST /analyze` returns gender, age bracket, and language.
- [x] `WS /websocket/analyze` supports live audio streaming.
- [x] Both endpoints use the same analyzer pipeline.
- [x] Confidence and unknown handling work.
- [x] Audio quality is assessed.
- [x] Caller audio is request-scoped in memory or temporary upload storage.
- [x] The browser UI supports upload, recording, and live streaming.
- [x] Evaluation harness produces real metrics.
- [x] Latency is benchmarked and documented.
- [x] Tests pass.
- [x] Response preserves the original assessment API contract.
- [x] `contact_id` is included in every final response.
- [x] All three attributes are returned, including unknown values.
- [x] Attribute objects use `prediction` and `confidence` fields.
- [x] README explains setup, architecture, API usage, and limitations.

The feature milestones are implemented. The 500 ms warm HTTP target remains open on the measured CPU. The benchmark sample sizes, measured latency, and evaluation coverage are in [RESULTS.md](docs/RESULTS.md). The published age/gender ONNX baseline is the deployed model. The broader model comparison and quantization experiments remain follow-up work.

**Primary objective: deliver a reliable, measurable voice inference system—not just an API that returns predictions.**
