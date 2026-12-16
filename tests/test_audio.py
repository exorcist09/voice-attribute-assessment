from io import BytesIO

import av
import numpy as np
import pytest

from app.audio import Audio, DECODE_SECONDS, FRAME, TARGET_SR, decode, select_speech


def encoded(format="wav", codec="pcm_s16le", seconds=2, rate=48_000, amplitude=0.25):
    sink = BytesIO()
    with av.open(sink, "w", format=format) as container:
        stream = container.add_stream(codec, rate=rate)
        stream.layout = "mono"
        for offset in range(0, rate * seconds, 1024):
            count = min(1024, rate * seconds - offset)
            samples = amplitude * np.sin(2 * np.pi * 220 * (offset + np.arange(count)) / rate)
            frame = av.AudioFrame.from_ndarray(samples.astype(np.float32)[None, :], "fltp", "mono")
            frame.sample_rate = rate
            container.mux(stream.encode(frame))
        container.mux(stream.encode())
    return sink.getvalue()


@pytest.mark.parametrize(("format", "codec"), [
    ("wav", "pcm_s16le"), ("mp3", "libmp3lame"), ("webm", "libopus"),
    ("ogg", "libopus"), ("mp4", "aac"),
])
def test_decode_codecs(format, codec):
    audio = decode(encoded(format, codec))
    assert audio is not None
    assert abs(audio.samples.size - 2 * TARGET_SR) < 1024
    assert audio.samples.dtype == np.float32
    assert audio.samples.ndim == 1
    assert audio.source_rate == 48_000


class Detector:
    def scores(self, samples):
        return np.ones((samples.size + FRAME - 1) // FRAME)


def test_corrupt_empty_silent_and_short_inputs():
    assert decode(b"") is None
    assert decode(b"broken audio") is None
    assert select_speech(decode(encoded(amplitude=0)), Detector()).quality == "insufficient"
    assert select_speech(Audio(np.ones(8_000), 16_000, "pcm"), Detector()).quality == "insufficient"


def test_decode_and_window_caps():
    audio = decode(encoded(seconds=12, rate=TARGET_SR))
    assert audio.samples.size == DECODE_SECONDS * TARGET_SR
    speech = select_speech(audio, Detector())
    assert speech.quality == "good"
    assert speech.samples.size == 5 * TARGET_SR


def test_clipping_and_phone_bandwidth_are_degraded():
    for audio in (decode(encoded(rate=8_000)), decode(encoded(amplitude=1.1))):
        assert select_speech(audio, Detector()).quality == "degraded"


def test_window_prefers_concentrated_speech():
    samples = np.repeat(np.r_[np.full(100, 0.001), np.full(100, 0.2)], FRAME)

    class EnergyDetector:
        def scores(self, samples):
            return samples[::FRAME] > 0.1

    speech = select_speech(Audio(samples, TARGET_SR, "pcm"), EnergyDetector())
    assert speech.quality == "good"
    assert np.count_nonzero(speech.samples == 0.2) == 100 * FRAME
    assert speech.samples.size <= 5 * TARGET_SR
