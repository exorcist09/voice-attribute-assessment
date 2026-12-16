"""Fetch and verify public weights into the configured cache."""
import argparse
import os
from pathlib import Path, PurePosixPath
import shutil
from tempfile import TemporaryDirectory
from time import sleep
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from zipfile import ZipFile

from app.model_assets import matches, model_manifest


def download(url: str, destination: Path, digest: str) -> None:
    for attempt in range(3):
        try:
            request = Request(url, headers={"User-Agent": "voice-attribute-assessment/1.0"})
            with urlopen(request, timeout=60) as response, destination.open("wb") as output:
                shutil.copyfileobj(response, output, length=1024 * 1024)
            break
        except (URLError, TimeoutError, OSError) as error:
            if attempt == 2 or (isinstance(error, HTTPError) and error.code in (401, 403, 404)):
                raise
            sleep(2 ** attempt)
    if not matches(destination, digest):
        raise ValueError(f"Checksum mismatch for {destination.name}")


def prepare(directory: Path, smoke_fixture: bool = False) -> None:
    for model, source in model_manifest().items():
        target = directory / model
        target.mkdir(parents=True, exist_ok=True)
        files = source["files"] | (source.get("smoke_fixture", {}) if smoke_fixture else {})
        missing = {name: digest for name, digest in files.items() if not matches(target / name, digest)}
        if not missing:
            continue
        print(f"Preparing {model} ({source['revision']})", flush=True)
        with TemporaryDirectory(dir=target) as temporary:
            staging = Path(temporary)
            if "archive_sha256" in source:
                archive = staging / "publisher.zip"
                download(source["url"], archive, source["archive_sha256"])
                with ZipFile(archive) as zipped:
                    for member in zipped.namelist():
                        name = PurePosixPath(member).name
                        if name in missing and not member.endswith("/"):
                            with zipped.open(member) as reader, (staging / name).open("wb") as output:
                                shutil.copyfileobj(reader, output)
            else:
                for name, digest in missing.items():
                    path = source.get("sources", {}).get(name, name)
                    asset_url = path if path.startswith("https://") else source["url"] + path
                    download(asset_url, staging / name, digest)
            for name, digest in missing.items():
                if not matches(staging / name, digest):
                    raise ValueError(f"Checksum mismatch for {model}/{name}")
                (staging / name).replace(target / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-dir", type=Path, default=Path(os.getenv("MODEL_DIR", ".models")))
    parser.add_argument("--smoke-fixture", action="store_true", help="also cache the publisher's Thai sample")
    args = parser.parse_args()
    prepare(args.model_dir, args.smoke_fixture)
