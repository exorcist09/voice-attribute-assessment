# Repository instructions

## Project scope

- Deliver voice-based estimates for `gender`, `age_bracket`, and `language` using public pretrained weights. The [assessment brief](README.md) asks for one attribute and offers a second as a bonus. This project targets all three by choice.
- Preserve the `POST /analyze` multipart field `audio` and the six existing response fields. Use the [low-level design](docs/LOW_LEVEL_DESIGN.md) for labels and error behavior. Unknown predictions use confidence `0.0`.
- Use FastAPI and a Next.js App Router frontend in TypeScript. Serve the frontend's static export and the API from the same Compose service. Follow the browser and runtime verification steps in [the runbook](docs/RUNBOOK.md). Keep `/healthz` compatible with the starter and use `/readyz` for model readiness.

## Start here

1. Read [PLAN.md](PLAN.md) for the next milestone and its acceptance criteria. Track work in [tasks/todo.md](tasks/todo.md).
2. Read [high-level design](docs/HIGH_LEVEL_DESIGN.md) for the system boundaries and [low-level design](docs/LOW_LEVEL_DESIGN.md) for the contract and module responsibilities.
3. Read the [model decision](docs/decisions/001-public-models.md) before choosing, pinning, exporting, or quantizing a checkpoint. Follow [SETUP.md](SETUP.md) for the assessment's Gemini CLI workflow. Runtime inference uses local weights.

## Implementation and verification

- Decode and assess quality once per request. Use one shared age/gender forward pass and a separate language classifier. Load models during startup, run blocking work off the event loop and keep queued and running analysis work bounded.
- Keep caller audio and filenames out of logs, persistent storage, fixtures and outbound traffic. Use synthetic or consented, redistribution-compatible fixtures. Keep model licenses, revisions and checksums alongside the download configuration.
- Wire each change through the real endpoint. Keep deterministic tests free of model downloads. Run `python -m pytest -q -m "not models"` once the marker and test setup are in place. Run real-model tests and Compose smoke checks after weights are available. Verify WAV, MP3, actual browser recordings, silence, corrupt audio, oversized input and overload.
- Measure warm HTTP latency separately from cold startup. Record p50, p95, CPU, concurrency, sample counts, codec, analysis window and model revisions. Report accuracy and coverage together for each attribute. Only call a score calibrated after verifying it on held-out data.
- Update the runbook, API behavior and design notes when implementation changes their assumptions. Follow repo-local patterns first. Adopt ideas from the reference fork through the original library and model interfaces, with the required attribution for any reuse.
