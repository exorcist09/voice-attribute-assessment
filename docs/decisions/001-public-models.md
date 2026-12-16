# ADR 001 — Public models for three caller attributes

**Status:** Selected CPU baselines. See [RESULTS.md](../RESULTS.md) for verification results.

## Decision

Run the six-layer audEERING ONNX export for age/gender, Systran's CTranslate2 INT8 export of OpenAI Whisper `tiny` (`Systran/faster-whisper-tiny`) for spoken language identification, and Silero v6.2 ONNX for speech detection. The [model manifest](../../app/model_manifest.json) lists exact artifact revisions, SHA-256 checksums, and publisher notices. `scripts.prepare_models` verifies every artifact before making it available to the service. Keep the assessment gateway in the CLI workflow described by [SETUP.md](../../SETUP.md).

The [official audEERING export](https://zenodo.org/records/7761387) consumes raw 16 kHz mono float samples and has `logits_age` and `logits_gender` heads. The model metadata lists no external transform. Multiply the age output by 100 and apply softmax to the female, male, and child logits. The gender threshold starts at 0.65 for good audio and 0.75 for degraded audio. Adult age uses the heuristic `1 - exp(-distance / 7)`, where distance is in years to the nearest boundary, including 18. Degraded audio multiplies the score by 0.8. Accept scores from 0.30. These scores are uncalibrated.

`Systran/faster-whisper-tiny` (MIT) replaced the earlier `speechbrain/lang-id-voxlingua107-ecapa` baseline after evaluation showed VoxLingua107 misclassifying clean VCTK English clips as Welsh (`cy`) at >0.85 confidence and abstaining on ~40% of FLEURS/VCTK inputs while taking 1.82 s p50 on CPU. Whisper `tiny` INT8 runs via CTranslate2 without PyTorch or SpeechBrain in the container, cuts language inference latency roughly in half, and outputs a full distribution over supported language tokens. Require top probability at least `0.50` with a `0.10` top-two margin on `good` audio, increasing to `0.65` and `0.15` on `degraded` audio.

| Public checkpoint | Role and selection rule |
| --- | --- |
| [audEERING wav2vec2-large-robust-6-ft-age-gender](https://huggingface.co/audeering/wav2vec2-large-robust-6-ft-age-gender) | First CPU baseline for the non-commercial assessment where permitted. The publisher provides a six-layer ONNX export and reports age, female, male, and child outputs. The weights use CC BY-NC-SA 4.0, so preserve their notices and respect their use and distribution terms. [Publisher ONNX guide](https://github.com/audeering/w2v2-age-gender-how-to) |
| [Cis-Labs wav2vec2-large-robust-24-age-gender](https://huggingface.co/Cis-Labs/wav2vec2-large-robust-24-age-gender) | Apache-2.0 comparison candidate. Its model card reports better age MAE in its own evaluation and describes domain-match caveats. It is a 24-layer model with usage limitations described in the card. Verify suitability for this demo, availability of a reproducible CPU export, and whether measured accuracy justifies the CPU cost. |
| [Systran faster-whisper-tiny](https://huggingface.co/Systran/faster-whisper-tiny) | MIT-licensed Whisper `tiny` INT8 language baseline via CTranslate2. Predicts spoken language tokens from 16 kHz mono audio; keeps the full language probability distribution for margin-based abstention. |
| [Silero VAD](https://github.com/snakers4/silero-vad) | MIT-licensed speech detector used before the attribute models. Verify CPU execution and retain request isolation for VAD state. |

## Compare on the same workload

Measure age and gender coverage, accepted accuracy, and usable age MAE on the same labeled clips, separated by speaker where applicable. Use matching preprocessing, five-second input conditions and the same CPU. Include noisy and narrowband copies and avoid tuning on the reported split. Compare warm model-only and full HTTP p50/p95, cold load and peak memory. Document inability to export a candidate or insufficient independent evaluation data.

Start from the publisher-provided ONNX baseline where available and test a quantized build only if needed. Verify the age and gender heads and their label order after export or quantization. Prefer the candidate that improves accuracy/coverage at the required latency and permits the intended use. If public non-commercial weights are unsuitable for the deployment context, choose a suitable permissive model and report the measured latency even if it exceeds the target.
