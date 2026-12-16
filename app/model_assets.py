"""Integrity checks for local, revision-pinned inference artifacts."""
import hashlib
import json
from pathlib import Path

MANIFEST = Path(__file__).with_name("model_manifest.json")


def model_manifest() -> dict:
    return json.loads(MANIFEST.read_text(encoding="utf-8"))


def matches(path: Path, sha256: str) -> bool:
    if not path.is_file():
        return False
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest() == sha256


def verify_models(directory: Path) -> None:
    for model, source in model_manifest().items():
        for name, digest in source["files"].items():
            if not matches(directory / model / name, digest):
                raise RuntimeError(f"Missing or invalid {model}/{name}. Run scripts.prepare_models.")
