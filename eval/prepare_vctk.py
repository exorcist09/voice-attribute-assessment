"""Cache a small age-labeled subset of publicly available VCTK recordings."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import csv
import json
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

from app.audio import TARGET_SR, decode
from app.intake import BODY_LIMIT

DATASET = "julianyi1/VCTK"
REVISION = "31df4bf66042e6722a437cec487d1dd9bca9d5c4"
OFFSETS = (0, 1000, 2100, 3700, 5500, 7000, 9000, 11000, 13500, 16000, 19000, 23000)


def fetch(offset: int) -> tuple[dict, bytes] | None:
    query = urlencode({"dataset": DATASET, "config": "default", "split": "train", "offset": offset, "length": 8})
    with urlopen(f"https://datasets-server.huggingface.co/rows?{query}", timeout=45) as response:
        rows = json.load(response)["rows"]
    for record in rows:
        row = record["row"]
        if row["mic"] != "mic1" or not (18 <= int(row["age"]) <= 120):
            continue
        with urlopen(row["audio"][0]["src"], timeout=45) as response:
            raw = response.read(BODY_LIMIT + 1)
        audio = decode(raw) if len(raw) <= BODY_LIMIT else None
        if audio is not None and audio.samples.size >= 3 * TARGET_SR:
            gender = {"M": "male", "F": "female"}.get(row["gender"], "")
            metadata = {"file": f"vctk-{record['row_idx']}.{audio.codec}", "speaker": row["speaker_id"],
                        "age_years": row["age"], "gender": gender, "language": "en", "split": "test",
                        "source": f"vctk/{row['utterance_id']}"}
            return metadata, raw
    return None


def revision() -> str:
    with urlopen(f"https://huggingface.co/api/datasets/{DATASET}", timeout=45) as response:
        return json.load(response)["sha"]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path("datasets/vctk"))
    args = parser.parse_args()
    if revision() != REVISION:
        raise RuntimeError("The VCTK rows endpoint no longer points to the pinned mirror revision")
    with ThreadPoolExecutor(max_workers=4) as pool:
        selected = [record for record in pool.map(fetch, OFFSETS) if record is not None]
    if not selected or revision() != REVISION:
        raise RuntimeError("VCTK subset is unavailable or the mirror changed during the fetch")
    args.out.mkdir(parents=True, exist_ok=True)
    names = set()
    with (args.out / "manifest.csv").open("w", encoding="utf-8", newline="") as output:
        writer = csv.DictWriter(output, fieldnames=selected[0][0].keys())
        writer.writeheader()
        for item, raw in selected:
            if item["speaker"] in names:
                continue
            names.add(item["speaker"])
            (args.out / item["file"]).write_bytes(raw)
            writer.writerow(item)
    print(f"VCTK subset ({REVISION}): {len(names)} speakers, {args.out / 'manifest.csv'}")


if __name__ == "__main__":
    main()
