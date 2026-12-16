import pytest

from app.models import Attribute
from eval.evaluate import age_truth, format_report_summary, metric, verify_splits
from eval.prepare_common_voice import load_local_tsv, normalize_age_bracket, normalize_gender


def test_metrics_count_abstention_coverage_and_correctness():
    result = metric([
        ("en", Attribute(prediction="en", confidence=0.9)),
        ("en", Attribute(prediction="th", confidence=0.8)),
        ("th", Attribute()),
    ])
    assert result["coverage"] == pytest.approx(2 / 3)
    assert result["accuracy"] == 0.5
    assert result["macro_f1"] == pytest.approx(1 / 3)
    assert result["ece"] == pytest.approx(0.45)
    assert result["brier"] == pytest.approx(0.325)
    assert result["calibration_bins"] == [
        {"bin": "0.8-0.9", "count": 1, "mean_confidence": pytest.approx(0.8), "accuracy": 0.0, "gap": pytest.approx(0.8)},
        {"bin": "0.9-1.0", "count": 1, "mean_confidence": pytest.approx(0.9), "accuracy": 1.0, "gap": pytest.approx(0.1)},
    ]
    assert result["confusion"] == {"labels": ["en", "th", "unknown"], "counts": [[1, 1, 0], [0, 0, 1], [0, 0, 0]]}
    assert metric([])["coverage"] is None


def test_age_ignores_ambiguous_metadata_and_preserves_exact_years():
    assert age_truth({"age_bracket": "twenties"}) == ("", None, True)
    assert age_truth({"age_years": "60"}) == ("60+", 60.0, False)


def test_splits_reject_speaker_leakage():
    with pytest.raises(ValueError, match="speaker"):
        verify_splits([{"speaker": "1", "split": "train"}, {"speaker": "1", "split": "test"}])


def test_common_voice_normalization_and_local_tsv(tmp_path):
    assert normalize_gender("female_feminine") == "female"
    assert normalize_gender("male_masculine") == "male"
    assert normalize_age_bracket("twenties") == "18-30"
    assert normalize_age_bracket("fifties") == "46-60"
    assert normalize_age_bracket("seventies") == "60+"
    assert normalize_age_bracket("thirties") == "thirties"

    clips = tmp_path / "clips"
    clips.mkdir()
    (clips / "a.mp3").write_bytes(b"fake")
    (clips / "b.mp3").write_bytes(b"fake")
    tsv = tmp_path / "test.tsv"
    tsv.write_text(
        "client_id\tpath\tage\tgender\tlocale\n"
        "spk1\ta.mp3\ttwenties\tfemale_feminine\ten\n"
        "spk1\tb.mp3\tthirties\tmale_masculine\ten\n",
        encoding="utf-8",
    )
    rows = load_local_tsv(tsv, clips, "en")
    assert len(rows) == 1
    assert rows[0]["age_bracket"] == "18-30"
    assert rows[0]["gender"] == "female"
    assert rows[0]["language"] == "en"


def test_format_report_summary_includes_accuracy_and_calibration():
    attr = metric([("en", Attribute(prediction="en", confidence=0.92))])
    report = {
        "dataset": "Common Voice smoke",
        "split": "test",
        "clip_count": 1,
        "model_threads": 2,
        "cold_model_load_ms": 1200.0,
        "models": {"language": "rev1"},
        "counts": {"analysis_errors": 0, "file_errors": 0, "oversized": 0, "excluded_age_labels": 0},
        "attributes": {"gender": metric([]), "age_bracket": metric([]), "language": attr},
        "by_condition": {},
        "age_mae": {"count": 0, "years": None},
        "latency_ms": {},
    }
    text = format_report_summary(report)
    assert "Common Voice smoke" in text
    assert "ECE" in text
    assert "[0.9-1.0)" in text
    assert "100.0%" in text
