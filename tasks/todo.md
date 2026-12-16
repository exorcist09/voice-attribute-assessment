# Caller attribute implementation tasks

- [x] Establish the response contract and separate liveness from readiness.
- [x] Verify bounded decoding for WAV, MP3, WebM/Ogg Opus, and AAC/M4A with generated fixtures.
- [x] Pin the three public model artifacts, their notices, revisions, and SHA-256 checksums.
- [x] Integrate shared age/gender, language, and isolated Silero VAD inference. Verify the partial failure path, confidence thresholds, request limits, and worker deadlines.
- [x] Add bounded WebSocket streaming and test progress, final, rejected input, session capacity, and timeout recovery.
- [x] Verify a clean Compose startup and real-weight inference.
- [ ] Implement and verify the Next.js and TypeScript frontend in OpenCode using [step_frontend.md](../step_frontend.md).
- [ ] Run the benchmark and labeled evaluation. Record p50/p95, coverage and accuracy, test scope, model revisions, and limitations.
- [ ] Repeat the final tests and update the submission with measured results.
