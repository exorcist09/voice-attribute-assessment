from fastapi.testclient import TestClient

from app.main import app


def test_same_origin_pages_and_scripts(monkeypatch, tmp_path):
    monkeypatch.setenv("REPORT_PATH", str(tmp_path / "missing.json"))
    with TestClient(app) as client:
        for route in ("/", "/live", "/evaluation"):
            page = client.get(route)
            assert page.status_code == 200
            assert '<script type="module" src="/assets/app.js">' in page.text
        assert client.get("/assets/pcm-worklet.js").status_code == 200
        assert client.get("/evaluation/report.json").status_code == 404
        report = tmp_path / "evaluation.json"
        report.write_text('{"clip_count": 12}', encoding="utf-8")
        monkeypatch.setenv("REPORT_PATH", str(report))
        assert client.get("/evaluation/report.json").json() == {"clip_count": 12}
