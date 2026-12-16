"""Decode bounded audio and select a contiguous speech window."""
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Protocol

import av
import numpy as np
import onnxruntime as ort

from app.models import Quality

TARGET_SR = 16_000
DECODE_SECONDS = 10
WINDOW_SECONDS = 5
FRAME = 512
INPUT_FORMATS = "wav,mp3,matroska,webm,ogg,mov,mp4,m4a,3gp,3g2,mj2,aac,flac"


@dataclass(frozen=True)
class Audio:
    samples: np.ndarray
    source_rate: int
    codec: str
    clipped: bool = False


@dataclass(frozen=True)
class Speech:
    samples: np.ndarray
    quality: Quality


class VoiceDetector(Protocol):
    def scores(self, samples: np.ndarray) -> np.ndarray: ...


def cpu_options(threads: int) -> ort.SessionOptions:
    options = ort.SessionOptions()
    options.intra_op_num_threads = threads
    options.inter_op_num_threads = 1
    return options


class Silero:
    def __init__(self, path: Path):
        self.session = ort.InferenceSession(
            str(path), sess_options=cpu_options(1), providers=["CPUExecutionProvider"],
        )

    def scores(self, samples: np.ndarray) -> np.ndarray:
        # Silero v6 expects the previous 64 samples and recurrent state at 16 kHz.
        context = np.zeros(64, dtype=np.float32)
        state = np.zeros((2, 1, 128), dtype=np.float32)
        rate = np.array(TARGET_SR, dtype=np.int64)
        scores = []
        for start in range(0, samples.size, FRAME):
            frame = samples[start:start + FRAME]
            frame = np.pad(frame, (0, FRAME - frame.size))
            score, state = self.session.run(["output", "stateN"], {
                "input": np.concatenate((context, frame))[None, :], "state": state, "sr": rate,
            })
            scores.append(score.item())
            context = frame[-64:]
        return np.asarray(scores)


def decode(raw: bytes) -> Audio | None:
    """Decode at most ten seconds from the first supported audio stream."""
    if not raw:
        return None
    limit = TARGET_SR * DECODE_SECONDS
    samples = np.empty(limit, dtype=np.float32)
    size = 0
    clipped = False
    try:
        with av.open(BytesIO(raw), mode="r", options={
            "probesize": "1048576", "format_whitelist": INPUT_FORMATS,
            "protocol_whitelist": "none", "enable_drefs": "0",
        }) as container:
            if not container.streams.audio:
                return None
            stream = container.streams.audio[0]
            rate = stream.codec_context.sample_rate
            codec = stream.codec_context.name
            if not 0 < rate <= 384_000 or not 0 < stream.codec_context.channels <= 8:
                return None
            resampler = av.AudioResampler(format="fltp", layout="mono", rate=TARGET_SR)

            def append(frames: list[av.AudioFrame]) -> None:
                nonlocal size, clipped
                for frame in frames:
                    chunk = frame.to_ndarray().reshape(-1)[:limit - size]
                    samples[size:size + chunk.size] = chunk
                    size += chunk.size
                    clipped |= np.count_nonzero(np.abs(chunk) >= 0.999) >= max(4, chunk.size * 0.02)

            for frame in container.decode(stream):
                append(resampler.resample(frame))
                if size == limit:
                    break
            else:
                append(resampler.resample(None))
    except (av.FFmpegError, ValueError, OverflowError):
        return None
    samples = samples[:size]
    if not size or not np.isfinite(samples).all():
        return None
    np.clip(samples, -1.0, 1.0, out=samples)
    return Audio(samples, rate, codec, clipped)


def select_speech(audio: Audio | None, detector: VoiceDetector) -> Speech:
    empty = Speech(np.empty(0, dtype=np.float32), "insufficient")
    if audio is None or audio.samples.size < TARGET_SR or np.max(np.abs(audio.samples)) < 0.001:
        return empty
    samples = audio.samples
    voiced = detector.scores(samples) >= 0.5
    lengths = np.minimum(FRAME, samples.size - np.arange(voiced.size) * FRAME)
    width = WINDOW_SECONDS * TARGET_SR
    ends = np.minimum(np.arange(voiced.size) * FRAME + width, samples.size)
    cumulative = np.concatenate(([0], np.cumsum(voiced * lengths)))
    frames, tails = np.divmod(ends, FRAME)
    speech_counts = cumulative[frames] + tails * voiced[np.minimum(frames, voiced.size - 1)]
    counts = speech_counts - cumulative[:-1]
    first = int(np.argmax(counts))
    if counts[first] < TARGET_SR:
        return empty
    voiced_samples = np.repeat(voiced, FRAME)[:samples.size]
    if min(voiced_samples.sum(), (~voiced_samples).sum()) >= 5 * FRAME:
        signal = np.mean(samples[voiced_samples] ** 2)
        background = np.mean(samples[~voiced_samples] ** 2)
        noisy = signal < 10 * max(background, 1e-12)
    else:
        noisy = False
    clipped = audio.clipped or np.mean(np.abs(samples) >= 0.999) >= 0.02
    quality = "degraded" if clipped or noisy or audio.source_rate <= 8_000 else "good"
    return Speech(samples[first * FRAME:ends[first]], quality)
