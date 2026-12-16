# Caller Attribute Inference — Dialflo Engineering Assessment

Thanks for taking the time. This is a **hands-on, AI-assisted build**.

This submission estimates gender, adult age bracket, and spoken language from an audio upload or a PCM stream. FastAPI serves the API from one CPU-only Compose service using local audEERING, SpeechBrain, and Silero weights. OpenCode has a [Next.js and TypeScript frontend scaffold and implementation handoff](step_frontend.md).

```bash
docker compose up --build
```

Open [the API documentation](http://localhost:8000/docs) after the service becomes healthy. Once the Next.js pages are in place, the same command builds and serves them at [http://localhost:8000](http://localhost:8000). On first startup, the container downloads and checksums public model files. The `models` volume keeps them between restarts. The included audEERING checkpoint is licensed for non-commercial use. [Model sources and licenses](docs/decisions/001-public-models.md)

| Route | Behavior |
| --- | --- |
| `GET /evaluation/report.json` | Read an aggregate evaluation report when one is available. |
| `POST /analyze` | Send multipart field `audio` and receive the six-field response below. |
| `WS /websocket/analyze` | Stream mono 16 kHz signed little-endian PCM16. |
| `GET /healthz` | Check API liveness. |
| `GET /readyz` | Check whether the models have warmed up. |

```bash
curl -F 'audio=@clip.wav' http://localhost:8000/analyze
```

WAV, MP3, WebM/Ogg Opus, AAC/M4A, and FLAC are supported. Silence, corrupt audio, and insufficient speech return `200` with `insufficient` quality and three `unknown` attributes. Missing audio returns `422`. The multipart body limit is 8 MiB. Busy workers, warming models, and analysis deadlines return `503` with `Retry-After`.

The models estimate acoustic characteristics. Gender and age results are uncertain and age coverage depends on how close the estimate falls to a bracket boundary. Language is single-label, so mixed speakers and code-switching can produce uncertain results. Scores are uncalibrated and the service abstains independently for each attribute.

The service keeps uploads and decoded samples in bounded request memory and uses container tmpfs for the multipart spool. WebSocket audio stays in a bounded memory buffer. Logs contain operational timings, codec, and quality.

See the [runbook](docs/RUNBOOK.md) for model setup, test commands, and how to reproduce the [measured latency and labeled evaluation](docs/RESULTS.md). The [implementation plan](PLAN.md), [high-level design](docs/HIGH_LEVEL_DESIGN.md), and [API and streaming contract](docs/LOW_LEVEL_DESIGN.md) describe the application. The original assessment brief follows.

---

## Background

To personalize a voice AI call, our agents need to infer **caller attributes from audio alone**, with no prior data about the contact. Your task is a backend service that takes caller audio and returns an estimated attribute, with a confidence score.

## Your task

**Pick ONE** of these to implement well:

1. **Gender** — `male | female | unknown`
2. **Age bracket** — `18-30 | 31-45 | 46-60 | 60+ | unknown`
3. **Language / accent** — best-effort language or accent of the speaker

Build a service around the attribute you chose:

- **Task 1 — Audio ingestion.** Accept audio over HTTP (`multipart` upload is fine). Handle real-world conditions: noisy environments, compressed codecs.
- **Task 2 — Inference.** Estimate your chosen attribute from the audio. Any approach: a pretrained model, acoustic feature extraction, or a hybrid pipeline. Reason about your choice.
- **Task 3 — API.** Expose a clean `POST /analyze` returning the contract below, with a confidence score and an `audio_quality` flag. Low-latency enough for real-time calls.
- **Task 4 — A simple UI.** A small page where someone can **record or upload audio and see the prediction + confidence**. Wire it front-to-back. Keep it minimal — function over polish.
- **Task 5 — Reliability & ops.** Fail gracefully, add basic logging/timing, and containerize (`docker compose up` should work with only public model weights).

### API contract

`POST /analyze` — multipart audio upload. Return the attribute you implemented; leave the others as `"unknown"`.

```json
{
  "contact_id": "uuid",
  "gender":      { "prediction": "male|female|unknown", "confidence": 0.87 },
  "age_bracket": { "prediction": "18-30|31-45|46-60|60+|unknown", "confidence": 0.63 },
  "language":    { "prediction": "en|hi|...|unknown", "confidence": 0.5 },
  "processing_ms": 142,
  "audio_quality": "good|degraded|insufficient"
}
```

## Constraints & considerations

**Time:** up to **6 hours**\
· **AI:** [Gemini CLI](https://github.com/google-gemini/gemini-cli) routed through a key we give you (see [SETUP.md](https://github.com/digicrowapp/voice-attribute-assessment/blob/main/SETUP.md)).\
Use it however you'd actually work.

- **Real-world audio** — calls have background, road, and environmental noise. Degrade gracefully and surface `audio_quality` rather than silently returning garbage.
- **Latency** — aim for end-to-end inference under **500ms** on a 5-second chunk.
- **Privacy** — treat audio as PII; don't persist it beyond the request. Note how you ensure that.
- **Portability** — runs via `docker compose up` with no external deps beyond public model weights.

## Bonus

- **Real-time streaming** — a WebSocket endpoint emitting progressive predictions as chunks arrive.
- **A second attribute** — add one of the other two.
- **Eval harness** — a script that runs your model against a public dataset (e.g. Mozilla Common Voice) and prints accuracy + confidence calibration.

## Submitting your work

Reply to your invitation email with the repo link and we'll get back to you.

## Suggested tools

`pyannote.audio` · `SpeechBrain` · `openSMILE` · `librosa` · `Whisper` · `FastAPI` · `ffmpeg` · Mozilla Common Voice · VoxCeleb — but use anything you like.

## A note

**Use the provided key** (see `SETUP.md`) for your AI usage.

Good luck, and have fun with it.
