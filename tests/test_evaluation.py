import pytest

from app.models import Attribute
from scripts.evaluate import age_truth, metric, verify_splits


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
    assert result["confusion"] == {"labels": ["en", "th", "unknown"], "counts": [[1, 1, 0], [0, 0, 1], [0, 0, 0]]}
    assert metric([])["coverage"] is None


def test_age_ignores_ambiguous_metadata_and_preserves_exact_years():
    assert age_truth({"age_bracket": "twenties"}) == ("", None, True)
    assert age_truth({"age_years": "60"}) == ("60+", 60.0, False)


def test_splits_reject_speaker_leakage():
    with pytest.raises(ValueError, match="speaker"):
        verify_splits([{"speaker": "1", "split": "train"}, {"speaker": "1", "split": "test"}])
