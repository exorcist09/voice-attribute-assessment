"""Local CPU adapters and per-attribute abstention policies."""
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
import math
import re
import time

import numpy as np
import onnxruntime as ort

from app.audio import TARGET_SR, cpu_options
from app.models import Attribute, Quality

AGE_LABELS = ("18-30", "31-45", "46-60", "60+")
AGE_EDGES = np.array([31, 46, 60])
GENDER_LABELS = ("female", "male", "child")
LANGUAGE_ALIASES = {"iw": "he", "jw": "jv", "in": "id", "ji": "yi"}


class InferenceFailed(Exception):
    """Every attempted attribute model failed."""


def demographic_estimates(age: float, logits: np.ndarray, quality: Quality) -> dict[str, Attribute]:
    gender = bracket = Attribute()
    if logits.shape != (3,) or not np.isfinite(logits).all():
        return {"gender": gender, "age_bracket": bracket}
    probabilities = np.exp(logits - logits.max())
    probabilities /= probabilities.sum()
    winner = int(probabilities.argmax())
    if winner != 2:
        degraded = quality == "degraded"
        if probabilities[winner] >= (0.75 if degraded else 0.65):
            gender = Attribute(prediction=GENDER_LABELS[winner], confidence=float(probabilities[winner]))
        if math.isfinite(age) and 18 <= age <= 120:
            distance = min(abs(age - boundary) for boundary in (18, 31, 46, 60))
            score = (1 - math.exp(-distance / 7)) * (0.8 if degraded else 1)
            if score >= 0.30:
                bracket = Attribute(prediction=age_label(age), confidence=score)
    return {"gender": gender, "age_bracket": bracket}


def age_label(years: float) -> str:
    return AGE_LABELS[int(np.searchsorted(AGE_EDGES, years, side="right"))]


def language_estimate(log_probs: np.ndarray, labels: tuple[str, ...], quality: Quality) -> Attribute:
    if log_probs.shape != (len(labels),) or len(labels) < 2 or np.isnan(log_probs).any():
        return Attribute()
    with np.errstate(over="ignore", invalid="ignore"):
        scores = np.exp(log_probs)
    if not np.isfinite(scores).all() or not np.isclose(scores.sum(), 1, atol=0.01):
        return Attribute()
    best, second = np.argsort(scores)[-2:][::-1]
    top = min(float(scores[best]), 1.0)
    cutoff, margin = (0.75, 0.20) if quality == "degraded" else (0.60, 0.12)
    code = labels[best].partition(":")[0].strip().lower()
    code = LANGUAGE_ALIASES.get(code, code)
    if top < cutoff or top - scores[second] < margin or not re.fullmatch(r"[a-z]{2,3}", code):
        return Attribute()
    return Attribute(prediction=code, confidence=top)


class AgeGenderEstimator:
    def __init__(self, path: Path, threads: int):
        self.session = ort.InferenceSession(
            str(path), sess_options=cpu_options(threads), providers=["CPUExecutionProvider"],
        )
        self.input_name = self.session.get_inputs()[0].name

    def run(self, samples: np.ndarray) -> tuple[float, np.ndarray]:
        # The official ONNX package specifies raw mono float input and a null transform.
        age, gender = self.session.run(["logits_age", "logits_gender"], {
            self.input_name: samples[None, :],
        })
        return float(age.item() * 100), gender.reshape(-1)


class LanguageEstimator:
    def __init__(self, directory: Path, threads: int):
        import torch
        from hyperpyyaml import load_hyperpyyaml
        from speechbrain.inference.classifiers import EncoderClassifier

        torch.set_num_threads(threads)
        self.torch = torch
        with (directory / "hyperparams.yaml").open(encoding="utf-8") as source:
            params = load_hyperpyyaml(source)
        modules = params["modules"]
        for key in ("embedding_model", "classifier"):
            state = torch.load(directory / f"{key}.ckpt", map_location="cpu", weights_only=True)
            modules[key].load_state_dict(state)
        encoder = params["label_encoder"]
        encoder.load(directory / "label_encoder.txt")
        encoder.expect_len(params["out_n_neurons"])
        self.labels = tuple(encoder.ind2lab[i] for i in range(params["out_n_neurons"]))
        self.classifier = EncoderClassifier(modules=modules, hparams=params, run_opts={"device": "cpu"})

    def run(self, samples: np.ndarray) -> np.ndarray:
        with self.torch.inference_mode():
            waveform = self.torch.from_numpy(samples)[None, :]
            scores, _, _, _ = self.classifier.classify_batch(waveform)
        return scores.cpu().numpy().reshape(-1)


@dataclass
class Predictor:
    age_gender: AgeGenderEstimator
    language: LanguageEstimator

    @classmethod
    def load(cls, directory: Path, threads: int) -> "Predictor":
        predictor = cls(
            AgeGenderEstimator(directory / "age-gender" / "model.onnx", threads),
            LanguageEstimator(directory / "language", threads),
        )
        warmup = np.random.default_rng(0).normal(0, 0.05, 5 * TARGET_SR).astype(np.float32)
        age, gender = predictor.age_gender.run(warmup)
        scores = predictor.language.run(warmup)
        if (not math.isfinite(age) or gender.shape != (3,) or not np.isfinite(gender).all()
                or scores.shape != (len(predictor.language.labels),)
                or not np.isclose(np.exp(scores).sum(), 1, atol=0.01)):
            raise RuntimeError("model warmup produced unexpected outputs")
        return predictor

    def predict(self, samples: np.ndarray, quality: Quality, check_budget: Callable[[], None],
                timings: dict[str, int | str], *, raw_age: list[float] | None = None) -> dict[str, Attribute]:
        attributes = {key: Attribute() for key in ("gender", "age_bracket", "language")}
        failures = 0
        for name in ("age_gender", "language"):
            check_budget()
            start = time.perf_counter()
            try:
                if name == "age_gender":
                    age, gender = self.age_gender.run(samples)
                    if raw_age is not None and math.isfinite(age):
                        raw_age.append(age)
                    attributes.update(demographic_estimates(age, gender, quality))
                else:
                    scores = self.language.run(samples)
                    attributes["language"] = language_estimate(scores, self.language.labels, quality)
            except Exception:
                failures += 1
                timings[f"{name}_status"] = "failed"
            finally:
                timings[f"{name}_ms"] = int((time.perf_counter() - start) * 1000)
        if failures == 2:
            raise InferenceFailed
        return attributes
