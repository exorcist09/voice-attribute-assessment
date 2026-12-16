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


def test_next_export_and_api_share_origin(monkeypatch, tmp_path):
    monkeypatch.setenv("FRONTEND_DIST", str(tmp_path))
    (tmp_path / "index.html").write_text("Exported index", encoding="utf-8")
    for route in ("live", "evaluation"):
        directory = tmp_path / route
        directory.mkdir()
        (directory / "index.html").write_text(f"Exported {route}", encoding="utf-8")
    assets = tmp_path / "_next" / "static"
    assets.mkdir(parents=True)
    (assets / "test.js").write_text("export {};", encoding="utf-8")
    report = tmp_path / "metrics.json"
    report.write_text('{"clip_count": 12}', encoding="utf-8")
    monkeypatch.setenv("REPORT_PATH", str(report))

    with TestClient(create_app(load_analyzer=lambda _: None)) as client:
        assert client.get("/").text == "Exported index"
        assert client.get("/live").text == "Exported live"
        assert client.get("/evaluation").text == "Exported evaluation"
        assert client.get("/_next/static/test.js").text == "export {};"
        assert client.get("/evaluation/report.json").json() == {"clip_count": 12}
        assert client.get("/healthz").json() == {"ok": True}
        assert client.post("/analyze").status_code == 422
