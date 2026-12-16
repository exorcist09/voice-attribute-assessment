"""Cache a small, deterministic, class-balanced FLEURS test subset."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import csv
from io import TextIOWrapper
from pathlib import Path, PurePosixPath
import shutil
import tarfile
from urllib.request import urlopen

REVISION = "70bb2e84b976b7e960aa89f1c648e09c59f894dd"
BASE = f"https://huggingface.co/datasets/google/fleurs/resolve/{REVISION}/data"
LANGUAGES = {"en_us": "en", "hi_in": "hi"}


def fetch(config: str, root: Path, per_gender: int) -> list[dict]:
    with urlopen(f"{BASE}/{config}/test.tsv", timeout=60) as response:
        metadata = {row[1]: (row[6].lower(), int(row[5])) for row in csv.reader(
            TextIOWrapper(response, encoding="utf-8"), delimiter="\t", quoting=csv.QUOTE_NONE,
        ) if len(row) == 7}
    counts = Counter()
    chosen = []
    # Tar streaming stops as soon as both classes are represented; only selected WAVs are cached.
    with urlopen(f"{BASE}/{config}/audio/test.tar.gz", timeout=90) as response:
        with tarfile.open(fileobj=response, mode="r|gz") as archive:
            for member in archive:
                name = PurePosixPath(member.name).name
                gender, duration_samples = metadata.get(name, ("", 0))
                if not (member.isfile() and 0 < member.size < 8 * 1024 * 1024 and duration_samples >= 80_000
                        and gender in {"female", "male"} and counts[gender] < per_gender):
                    continue
                counts[gender] += 1
                filename = f"{config}-{gender}-{counts[gender]:02d}.wav"
                with archive.extractfile(member) as source, (root / filename).open("wb") as output:
                    shutil.copyfileobj(source, output)
                chosen.append({"file": filename, "gender": gender, "language": LANGUAGES[config],
                               "split": "test", "source": f"fleurs/{config}/{name}"})
                if len(chosen) == per_gender * 2:
                    break
    if len(chosen) != per_gender * 2:
        raise RuntimeError(f"FLEURS archive has too few eligible clips for {config}")
    return chosen


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path("datasets/fleurs"))
    parser.add_argument("--per-gender", type=int, default=5)
    args = parser.parse_args()
    if args.per_gender < 1:
        parser.error("--per-gender must be positive")
    args.out.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=len(LANGUAGES)) as workers:
        batches = list(workers.map(lambda config: fetch(config, args.out, args.per_gender), LANGUAGES))
    path = args.out / "manifest.csv"
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=["file", "gender", "language", "split", "source"])
        writer.writeheader()
        for rows in batches:
            writer.writerows(rows)
    print(f"FLEURS test subset ({REVISION}): {path}")


if __name__ == "__main__":
    main()
