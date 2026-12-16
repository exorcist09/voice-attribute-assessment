import numpy as np
import pytest

from app.inference import InferenceFailed, Predictor, age_label, demographic_estimates, language_estimate


@pytest.mark.parametrize(("age", "label"), [
    (17, "unknown"), (24, "18-30"), (31, "unknown"), (39, "31-45"),
    (53, "46-60"), (60, "unknown"), (68, "60+"),
])
def test_independent_age_and_gender(age, label):
    estimates = demographic_estimates(age, np.array([3.0, 0, 0]), "good")
    assert estimates["gender"].prediction == "female"
    assert estimates["age_bracket"].prediction == label


def test_child_abstains_and_uncertain_gender_preserves_age():
    child = demographic_estimates(40, np.array([0, 0, 3]), "good")
    assert all(value.prediction == "unknown" for value in child.values())
    uncertain = demographic_estimates(40, np.array([1, 1, 0]), "good")
    assert uncertain["gender"].prediction == "unknown"
    assert uncertain["age_bracket"].prediction == "31-45"


def test_age_mapping_places_sixty_in_oldest_bracket():
    assert age_label(59.99) == "46-60"
    assert age_label(60) == "60+"


def test_language_linear_scores_aliases_and_quality():
    labels = ("en: English", "iw: Hebrew", "yue: Cantonese")
    scores = np.log([0.26, 0.70, 0.04])
    assert language_estimate(scores, labels, "good").prediction == "he"
    assert language_estimate(scores, labels, "degraded").prediction == "unknown"
    assert language_estimate(np.log([0.03, 0.04, 0.93]), labels, "good").prediction == "yue"


class Broken:
    def run(self, samples):
        raise RuntimeError("internal error")


def test_one_failed_branch_preserves_other_attributes():
    class Language:
        labels = ("en", "he")

        def run(self, samples):
            return np.log([0.9, 0.1])

    timings = {}
    result = Predictor(Broken(), Language()).predict(np.ones(16_000), "good", lambda: None, timings)
    assert result["language"].prediction == "en"
    assert result["gender"].prediction == "unknown"
    assert timings["age_gender_status"] == "failed"
    with pytest.raises(InferenceFailed):
        Predictor(Broken(), Broken()).predict(np.ones(16_000), "good", lambda: None, {})
