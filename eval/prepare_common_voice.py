"""Cache a small, deterministic, speaker-diverse Mozilla Common Voice subset."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
import json
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

from app.audio import TARGET_SR, decode
from app.intake import BODY_LIMIT

DATASET = "fixie-ai/common_voice_17_0"
REVISION = "34f78a43893414e7b6e271ba94c1d5e05f18b239"
DEFAULT_LANGUAGES = ("en", "hi", "es")
GENDER_MAP = {
    "female": "female",
    "female_feminine": "female",
    "male": "male",
    "male_masculine": "male",
}
AGE_MAP = {
    "twenties": "18-30",
    "fifties": "46-60",
    "sixties": "60+",
    "seventies": "60+",
    "eighties": "60+",
    "nineties": "60+",
}


def normalize_gender(value: str) -> str:
    return GENDER_MAP.get(value.strip().lower(), "")


def normalize_age_bracket(value: str) -> str:
    cleaned = value.strip().lower()
    return AGE_MAP.get(cleaned, cleaned)


def revision() -> str:
    with urlopen(f"https://huggingface.co/api/datasets/{DATASET}", timeout=45) as response:
        return json.load(response)["sha"]


def fetch_language(language: str, out_dir: Path, per_language: int, max_scan: int) -> list[dict]:
    selected: list[dict] = []
    seen_speakers: set[str] = set()
    page_size = 50
    for offset in range(0, max_scan, page_size):
        if len(selected) >= per_language:
            break
        query = urlencode({
            "dataset": DATASET,
            "config": language,
            "split": "test",
            "offset": offset,
            "length": min(page_size, max_scan - offset),
        })
        with urlopen(f"https://datasets-server.huggingface.co/rows?{query}", timeout=45) as response:
            rows = json.load(response).get("rows", [])
        if not rows:
            break
        for record in rows:
            if len(selected) >= per_language:
                break
            row = record["row"]
            speaker = (row.get("client_id") or "").strip()
            if speaker and speaker in seen_speakers:
                continue
            audio_items = row.get("audio") or []
            if not audio_items:
                continue
            with urlopen(audio_items[0]["src"], timeout=45) as response:
                raw = response.read(BODY_LIMIT + 1)
            audio = decode(raw) if len(raw) <= BODY_LIMIT else None
            if audio is None or audio.samples.size < 3 * TARGET_SR:
                continue
            if speaker:
                seen_speakers.add(speaker)
            ext = "wav" if audio.codec.startswith("pcm") else ("mp3" if audio.codec.startswith("mp3") else audio.codec)
            filename = f"{language}-{record['row_idx']}.{ext}"
            (out_dir / filename).write_bytes(raw)
            selected.append({
                "file": filename,
                "speaker": speaker or f"{language}-{record['row_idx']}",
                "gender": normalize_gender(row.get("gender") or ""),
                "age_bracket": normalize_age_bracket(row.get("age") or ""),
                "language": (row.get("locale") or language).split("-")[0].lower(),
                "split": "test",
                "source": f"common_voice_17_0/{language}/{record['row_idx']}",
            })
    if not selected:
        raise RuntimeError(f"Common Voice subset returned no eligible clips for {language}")
    return selected


def load_local_tsv(tsv_path: Path, clips_dir: Path, language: str, limit: int | None = None) -> list[dict]:
    """Read a local Mozilla Common Voice TSV into evaluation manifest rows."""
    rows: list[dict] = []
    seen_speakers: set[str] = set()
    with tsv_path.open(encoding="utf-8-sig", newline="") as handle:
        for index, row in enumerate(csv.DictReader(handle, delimiter="\t")):
            rel = (row.get("path") or "").strip()
            if not rel:
                continue
            clip = clips_dir / rel
            if not clip.is_file():
                continue
            speaker = (row.get("client_id") or "").strip()
            if speaker and speaker in seen_speakers:
                continue
            if speaker:
                seen_speakers.add(speaker)
            locale = (row.get("locale") or language).split("-")[0].strip().lower()
            rows.append({
                "file": str(clip.resolve()),
                "speaker": speaker or f"{locale}-{index}",
                "gender": normalize_gender(row.get("gender") or ""),
                "age_bracket": normalize_age_bracket(row.get("age") or ""),
                "language": locale,
                "split": "test",
                "source": f"common_voice_local/{locale}/{rel}",
            })
            if limit is not None and len(rows) >= limit:
                break
    return rows


def prepare(out_dir: Path, languages: tuple[str, ...] = DEFAULT_LANGUAGES,
            per_language: int = 8, max_scan: int = 200) -> Path:
    if revision() != REVISION:
        raise RuntimeError("The Common Voice mirror no longer points to the pinned revision")
    out_dir.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=min(4, len(languages))) as pool:
        batches = list(pool.map(
            lambda lang: fetch_language(lang, out_dir, per_language, max_scan),
            languages,
        ))
    if revision() != REVISION:
        raise RuntimeError("The Common Voice mirror changed during the fetch")
    manifest = out_dir / "manifest.csv"
    fieldnames = ["file", "speaker", "gender", "age_bracket", "language", "split", "source"]
    with manifest.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fieldnames)
        writer.writeheader()
        for batch in batches:
            writer.writerows(batch)
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path("datasets/common_voice"))
    parser.add_argument("--languages", nargs="+", default=list(DEFAULT_LANGUAGES))
    parser.add_argument("--per-language", type=int, default=8)
    parser.add_argument("--max-scan", type=int, default=200)
    args = parser.parse_args()
    if args.per_language < 1 or args.max_scan < 1:
        parser.error("--per-language and --max-scan must be positive")
    manifest = prepare(args.out, tuple(args.languages), args.per_language, args.max_scan)
    print(f"Common Voice 17.0 subset ({REVISION}): {manifest}")


if __name__ == "__main__":
    main()
