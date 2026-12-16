"""Evaluate a labeled local CSV using the warmed production analyzer."""
import argparse
from collections import Counter, defaultdict
import csv
from dataclasses import replace
from pathlib import Path
import re
from time import perf_counter
from uuid import uuid4

import numpy as np

from app.audio import Audio, decode
from app.inference import AGE_LABELS, LANGUAGE_ALIASES, age_label
from app.intake import BODY_LIMIT
from app.models import Attribute, AnalyzeResponse
from app.service import Analyzer, Settings
from eval.reporting import metadata, summary, write_report

ATTRIBUTES = ("gender", "age_bracket", "language")


def age_truth(row: dict[str, str]) -> tuple[str, float | None, bool]:
    age = row.get("age_years", "").strip()
    if age:
        years = float(age)
        if 18 <= years <= 120:
            return age_label(years), years, False
        return "", None, True
    bracket = row.get("age_bracket", "").strip()
    return (bracket, None, False) if bracket in AGE_LABELS else ("", None, bool(bracket))


def metric(records: list[tuple[str, Attribute]]) -> dict:
    answered = [(truth, item) for truth, item in records if item.prediction != "unknown"]
    correctness = np.asarray([truth == item.prediction for truth, item in answered], dtype=float)
    scores = np.asarray([item.confidence for _, item in answered])
    pairs = Counter((truth, item.prediction) for truth, item in records)
    labels = sorted({label for pair in pairs for label in pair})
    accepted_labels = sorted({label for truth, item in answered for label in (truth, item.prediction)})
    per_class = {}
    for label in accepted_labels:
        positive = pairs[label, label]
        predicted = sum(item.prediction == label for _, item in answered)
        actual = sum(truth == label for truth, _ in answered)
        per_class[label] = {
            "precision": positive / predicted if predicted else 0.0,
            "recall": positive / actual if actual else 0.0,
            "f1": 2 * positive / (actual + predicted),
            "accepted_support": actual,
        }
    ece = None
    calibration_bins: list[dict] = []
    if answered:
        ece = 0.0
        bins = np.minimum((scores * 10).astype(int), 9)
        for index in range(10):
            group = bins == index
            if group.any():
                mean_conf = float(scores[group].mean())
                emp_acc = float(correctness[group].mean())
                gap = abs(mean_conf - emp_acc)
                ece += float(group.mean() * gap)
                calibration_bins.append({
                    "bin": f"{index / 10:.1f}-{(index + 1) / 10:.1f}",
                    "count": int(group.sum()),
                    "mean_confidence": mean_conf,
                    "accuracy": emp_acc,
                    "gap": gap,
                })
    return {
        "labeled": len(records), "answered": len(answered), "correct": int(correctness.sum()),
        "coverage": len(answered) / len(records) if records else None,
        "accuracy": float(correctness.mean()) if answered else None,
        "macro_f1": float(np.mean([result["f1"] for result in per_class.values()])) if answered else None,
        "ece": ece, "brier": float(np.mean((scores - correctness) ** 2)) if answered else None,
        "calibration_bins": calibration_bins,
        "per_class": per_class,
        "confusion": {"labels": labels, "counts": [[pairs[a, b] for b in labels] for a in labels]},
    }


def verify_splits(rows: list[dict[str, str]]) -> None:
    for key in ("speaker", "source"):
        splits = defaultdict(set)
        for row in rows:
            if row.get(key) and row.get("split"):
                splits[row[key]].add(row["split"])
        if any(len(values) > 1 for values in splits.values()):
            raise ValueError(f"A {key} appears in multiple evaluation splits")


def variants(audio: Audio, rng: np.random.Generator) -> dict[str, Audio]:
    samples = audio.samples
    noise = rng.normal(0, max(float(np.sqrt(np.mean(samples ** 2))) / 2, 0.005), samples.shape)
    noisy = np.clip(samples + noise, -1, 1).astype(np.float32)
    even = samples[:samples.size - samples.size % 2].reshape(-1, 2).mean(axis=1)
    narrow = np.interp(np.arange(samples.size), 2 * np.arange(even.size), even).astype(np.float32)
    return {"added_noise": replace(audio, samples=noisy),
            "simulated_narrowband": replace(audio, samples=narrow, source_rate=8000)}


def evaluate(analyzer: Analyzer, rows: list[dict[str, str]], root: Path,
             settings: Settings, add_variants: bool) -> dict:
    counts = Counter()
    records = {key: [] for key in ATTRIBUTES}
    qualities = defaultdict(lambda: {key: [] for key in ATTRIBUTES})
    conditions = defaultdict(lambda: {key: [] for key in ATTRIBUTES})
    latencies = defaultdict(list)
    age_errors = []
    rng = np.random.default_rng(42)
    for row in rows:
        try:
            with (root / row["file"]).open("rb") as file:
                raw = file.read(BODY_LIMIT + 1)
        except OSError:
            counts["file_errors"] += 1
            continue
        if len(raw) > BODY_LIMIT:
            counts["oversized"] += 1
            continue
        bracket, years, excluded = age_truth(row)
        gender = row.get("gender", "").strip().lower()
        language = row.get("language", "").strip().lower()
        truths = {
            "gender": gender if gender in {"female", "male"} else "",
            "age_bracket": bracket,
            "language": LANGUAGE_ALIASES.get(language, language) if re.fullmatch(r"[a-z]{2,3}", language) else "",
        }
        inputs = {row.get("condition") or "original": raw}
        if add_variants and (audio := decode(raw)) is not None and audio.samples.size >= 2:
            inputs.update(variants(audio, rng))
        for condition, source in inputs.items():
            raw_age = []
            profile = {}
            started = perf_counter()
            contact = uuid4()
            try:
                result = analyzer.analyze(source, contact, started, started + settings.analysis_budget,
                                          profile=profile, raw_age=raw_age)
                quality = result.audio_quality
                for key, value in profile.items():
                    if key.endswith("_ms"):
                        latencies[key[:-3]].append(value)
                if years is not None and raw_age:
                    age_errors.append(abs(years - raw_age[0]))
            except Exception:
                result = AnalyzeResponse(contact_id=contact)
                quality = "error"
                counts["analysis_errors"] += 1
            counts["clip_count"] += 1
            counts["excluded_age_labels"] += int(excluded)
            for attribute, truth in truths.items():
                if truth:
                    item = (truth, getattr(result, attribute))
                    records[attribute].append(item)
                    qualities[quality][attribute].append(item)
                    conditions[condition][attribute].append(item)
    return {
        "clip_count": counts["clip_count"],
        "counts": {key: counts[key] for key in ("file_errors", "oversized", "analysis_errors", "excluded_age_labels")},
        "attributes": {key: metric(value) for key, value in records.items()},
        "by_quality": {group: {key: metric(value) for key, value in items.items()} for group, items in qualities.items()},
        "by_condition": {group: {key: metric(value) for key, value in items.items()} for group, items in conditions.items()},
        "age_mae": {"count": len(age_errors), "years": float(np.mean(age_errors)) if age_errors else None},
        "latency_ms": {key: summary(values) for key, values in latencies.items()},
    }


def load_manifests(manifests: list[Path], split: str) -> list[dict[str, str]]:
    rows = []
    for manifest in manifests:
        with manifest.open(encoding="utf-8-sig", newline="") as file:
            for row in csv.DictReader(file):
                row["file"] = str((manifest.parent / row["file"]).resolve())
                rows.append(row)
    verify_splits(rows)
    return [row for row in rows if (row.get("split") or "test") == split]


def _fmt_pct(value: float | None) -> str:
    return "N/A" if value is None else f"{value * 100:5.1f}%"


def _fmt_dec(value: float | None) -> str:
    return "N/A" if value is None else f"{value:.3f}"


def format_report_summary(report: dict) -> str:
    """Format accuracy, coverage, confidence calibration, and latency for terminal output."""
    lines = [
        f"Dataset: {report['dataset']} (split={report['split']}, clips={report['clip_count']}, "
        f"threads={report['model_threads']}, cold_load={report['cold_model_load_ms']:.0f}ms)",
        f"Models:  {', '.join(f'{k}={v}' for k, v in report['models'].items())}",
        f"Counts:  errors={report['counts']['analysis_errors']}, "
        f"file_errors={report['counts']['file_errors']}, "
        f"oversized={report['counts']['oversized']}, "
        f"excluded_age_labels={report['counts']['excluded_age_labels']}",
        "",
        "Attribute    Labeled  Answered  Coverage  Accuracy  Macro F1    ECE  Brier",
        "-----------  -------  --------  --------  --------  --------  -----  -----",
    ]
    for name in ATTRIBUTES:
        item = report["attributes"][name]
        lines.append(
            f"{name:<11}  {item['labeled']:>7}  {item['answered']:>8}  "
            f"{_fmt_pct(item['coverage']):>8}  {_fmt_pct(item['accuracy']):>8}  "
            f"{_fmt_dec(item['macro_f1']):>8}  {_fmt_dec(item['ece']):>5}  {_fmt_dec(item['brier']):>5}"
        )
    if report["age_mae"]["count"]:
        lines.append(f"\nAge MAE: {report['age_mae']['years']:.2f} years (n={report['age_mae']['count']})")

    lines.append("\nConfidence calibration bins (answered clips):")
    for name in ATTRIBUTES:
        bins = report["attributes"][name].get("calibration_bins") or []
        if not bins:
            lines.append(f"  {name}: no answered clips")
            continue
        lines.append(f"  {name}:")
        for bucket in bins:
            lines.append(
                f"    [{bucket['bin']})  n={bucket['count']:>3}  "
                f"mean_conf={bucket['mean_confidence']:.3f}  "
                f"acc={bucket['accuracy']:.3f}  gap={bucket['gap']:.3f}"
            )

    if report.get("by_condition"):
        lines.append("\nBy condition:")
        for condition, attrs in report["by_condition"].items():
            parts = [
                f"{name}={attrs[name]['correct']}/{attrs[name]['answered']} answered "
                f"({_fmt_pct(attrs[name]['coverage'])} cov, {_fmt_pct(attrs[name]['accuracy'])} acc)"
                for name in ATTRIBUTES if name in attrs and attrs[name]["labeled"]
            ]
            if parts:
                lines.append(f"  {condition}: " + " | ".join(parts))

    if report.get("latency_ms"):
        lines.append("\nLatency (ms):")
        for stage, stats in report["latency_ms"].items():
            if stats["count"]:
                lines.append(f"  {stage:<11} n={stats['count']:>3}  p50={stats['p50']:>6.1f}  p95={stats['p95']:>6.1f}")
    return "\n".join(lines)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifests", type=Path, nargs="+")
    parser.add_argument("--dataset", required=True, help="dataset name and version shown in the report")
    parser.add_argument("--split", default="test")
    parser.add_argument("--out", type=Path, default=Path("reports/evaluation.json"))
    parser.add_argument("--cpu", default="")
    parser.add_argument("--variants", action="store_true")
    args = parser.parse_args()
    rows = load_manifests(args.manifests, args.split)
    if not rows:
        parser.error("no rows match the selected split")
    settings = Settings.from_env()
    started = perf_counter()
    analyzer = Analyzer.load(settings)
    cold_ms = (perf_counter() - started) * 1000
    results = evaluate(analyzer, rows, Path.cwd(), settings, args.variants)
    report = {
        **metadata(args.cpu), "dataset": args.dataset, "split": args.split, "manifest_rows": len(rows),
        "model_threads": settings.threads, "cold_model_load_ms": cold_ms, **results,
    }
    write_report(args.out, report)
    print(format_report_summary(report))
    print(f"\nReport written to: {args.out}")


if __name__ == "__main__":
    main()
