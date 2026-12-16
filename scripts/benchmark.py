"""Benchmark warmed local HTTP uploads and optionally WebSocket analysis."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
from time import perf_counter
from urllib.parse import urlsplit, urlunsplit

import httpx
import numpy as np
from websockets.sync.client import connect

from app.audio import TARGET_SR, decode
from app.intake import BODY_LIMIT
from app.streaming import START
from scripts.reporting import metadata, summary, write_report


def benchmark(raw: bytes, url: str, requests: int, concurrency: int) -> dict:
    def upload(_: int) -> tuple[int, float, dict]:
        started = perf_counter()
        try:
            response = client.post("/analyze", files={"audio": ("benchmark-audio", raw)})
            elapsed = (perf_counter() - started) * 1000
            return response.status_code, elapsed, response.json() if response.is_success else {}
        except httpx.RequestError:
            return 0, (perf_counter() - started) * 1000, {}

    with httpx.Client(base_url=url, trust_env=False, timeout=40) as client:
        client.get("/readyz").raise_for_status()
        warmup_status = Counter(upload(0)[0] for _ in range(3))
        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            started = perf_counter()
            outcomes = list(pool.map(upload, range(requests)))
            elapsed = perf_counter() - started
    accepted = [(elapsed, body) for status, elapsed, body in outcomes if status == 200]
    return {
        "requests": requests, "concurrency": concurrency, "successes": len(accepted),
        "warmup_status_counts": dict(warmup_status),
        "status_counts": dict(Counter(status for status, _, _ in outcomes)),
        "qualities": dict(Counter(body["audio_quality"] for _, body in accepted)),
        "http_ms": summary([elapsed for elapsed, _ in accepted]),
        "server_ms": summary([body["processing_ms"] for _, body in accepted]),
        "throughput_per_second": len(accepted) / elapsed,
    }


def benchmark_stream(samples: np.ndarray, url: str, requests: int) -> dict:
    address = urlsplit(url)
    ws_url = urlunsplit(("wss" if address.scheme == "https" else "ws", address.netloc,
                        "/websocket/analyze", "", ""))
    frames = np.clip(samples * 32768, -32768, 32767).astype("<i2")
    if frames.size < 2 * TARGET_SR:
        raise ValueError("WebSocket benchmark requires at least two seconds of audio")
    progress = []
    final = []
    for attempt in range(requests + 1):
        with connect(ws_url, proxy=None, open_timeout=5, close_timeout=2) as socket:
            socket.send(json.dumps(START))
            assert json.loads(socket.recv(timeout=5))["type"] == "started"
            started = perf_counter()
            for second in range(2):
                socket.send(frames[second * TARGET_SR:(second + 1) * TARGET_SR].tobytes())
            interim = json.loads(socket.recv(timeout=22))
            progressive_ms = (perf_counter() - started) * 1000
            assert interim["type"] == "progress"
            for offset in range(2 * TARGET_SR, min(3 * TARGET_SR, frames.size), TARGET_SR):
                socket.send(frames[offset:offset + TARGET_SR // 2].tobytes())
            started = perf_counter()
            socket.send(json.dumps({"type": "stop"}))
            assert json.loads(socket.recv(timeout=22))["type"] == "final"
            final_ms = (perf_counter() - started) * 1000
            if attempt:
                progress.append(progressive_ms)
                final.append(final_ms)
    return {"requests": requests, "concurrency": 1, "first_two_second_window_ms": summary(progress),
            "stop_to_final_ms": summary(final)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path)
    parser.add_argument("--url", default="http://127.0.0.1:8000")
    parser.add_argument("--requests", type=int, default=20)
    parser.add_argument("--concurrency", type=int, default=1)
    parser.add_argument("--stream", action="store_true")
    parser.add_argument("--cpu", default="")
    parser.add_argument("--model-threads", type=int, default=2)
    parser.add_argument("--out", type=Path, default=Path("reports/benchmark.json"))
    args = parser.parse_args()
    address = urlsplit(args.url)
    if (address.scheme not in {"http", "https"} or address.hostname not in {"localhost", "127.0.0.1", "::1"}
            or address.username or address.password or address.path not in {"", "/"} or address.query or address.fragment):
        parser.error("--url must identify a local loopback service")
    if args.requests < 1 or args.concurrency < 1:
        parser.error("request count and concurrency must be positive")
    with args.audio.open("rb") as file:
        raw = file.read(BODY_LIMIT + 1)
    audio = decode(raw) if len(raw) + 1024 < BODY_LIMIT else None
    if audio is None:
        parser.error("the benchmark audio cannot be decoded within the upload limits")
    report = {
        **metadata(args.cpu), "model_threads": args.model_threads,
        "decoded_seconds": audio.samples.size / TARGET_SR, "codec": audio.codec,
        **benchmark(raw, args.url, args.requests, args.concurrency),
    }
    if args.stream:
        report["stream"] = benchmark_stream(audio.samples, args.url, args.requests)
    write_report(args.out, report)
    print(f"{report['successes']}/{args.requests} uploads succeeded. Report: {args.out}")


if __name__ == "__main__":
    main()
