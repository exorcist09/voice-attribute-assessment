from fastapi.testclient import TestClient

from app.main import create_app

app = create_app(load_analyzer=lambda _: None)


def test_evaluation_report_returns_local_json_or_404(monkeypatch, tmp_path):
    report = tmp_path / "evaluation.json"
    monkeypatch.setenv("REPORT_PATH", str(report))
    with TestClient(app) as client:
        assert client.get("/evaluation/report.json").status_code == 404
        report.write_text('{"clip_count": 12}', encoding="utf-8")
        response = client.get("/evaluation/report.json")
        assert response.json() == {"clip_count": 12}
        assert response.headers["cache-control"] == "no-store"
