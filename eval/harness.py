"""Run the voice attribute evaluation harness on Mozilla Common Voice or manifests and print accuracy + calibration."""
import argparse
from pathlib import Path
from time import perf_counter

from app.service import Analyzer, Settings
from eval.evaluate import evaluate, format_report_summary, load_manifests, verify_splits
from eval.prepare_common_voice import DEFAULT_LANGUAGES, load_local_tsv, prepare as prepare_common_voice
from eval.reporting import metadata, write_report


def resolve_rows(args: argparse.Namespace) -> tuple[list[dict[str, str]], str]:
    if args.common_voice_dir is not None:
        tsv = args.common_voice_dir / args.tsv
        clips = args.common_voice_dir / "clips"
        if not tsv.is_file() or not clips.is_dir():
            raise FileNotFoundError(f"Expected {tsv} and {clips} in Mozilla Common Voice directory")
        rows = load_local_tsv(tsv, clips, args.languages[0], args.limit)
        verify_splits(rows)
        label = args.dataset or f"Mozilla Common Voice local ({args.common_voice_dir.name})"
        return rows, label

    manifests = list(args.manifests)
    if not manifests:
        cv_dir = args.cache_dir
        manifest = cv_dir / "manifest.csv"
        if args.refresh or not manifest.is_file():
            manifest = prepare_common_voice(cv_dir, tuple(args.languages), args.per_language)
        manifests = [manifest]
        label = args.dataset or f"Mozilla Common Voice 17.0 ({', '.join(args.languages)})"
    else:
        label = args.dataset or "Custom evaluation manifests"
    rows = load_manifests(manifests, args.split)
    if args.limit is not None:
        rows = rows[:args.limit]
    return rows, label


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifests", type=Path, nargs="*", help="optional manifest CSVs; defaults to Mozilla Common Voice")
    parser.add_argument("--common-voice-dir", type=Path, default=None, help="local Mozilla Common Voice folder containing test.tsv and clips/")
    parser.add_argument("--tsv", default="test.tsv", help="TSV filename inside --common-voice-dir (default: test.tsv)")
    parser.add_argument("--cache-dir", type=Path, default=Path("datasets/common_voice"), help="cache directory for fetched Common Voice clips")
    parser.add_argument("--languages", nargs="+", default=list(DEFAULT_LANGUAGES), help="Common Voice language codes to fetch")
    parser.add_argument("--per-language", type=int, default=8, help="clips per language when fetching Common Voice")
    parser.add_argument("--limit", type=int, default=None, help="maximum clips to evaluate")
    parser.add_argument("--refresh", action="store_true", help="re-fetch the Common Voice subset")
    parser.add_argument("--dataset", default="", help="dataset name shown in output and JSON report")
    parser.add_argument("--split", default="test")
    parser.add_argument("--out", type=Path, default=Path("reports/evaluation.json"))
    parser.add_argument("--cpu", default="")
    parser.add_argument("--variants", action="store_true", help="also evaluate noisy and narrowband variants")
    args = parser.parse_args()

    rows, dataset_label = resolve_rows(args)
    if not rows:
        parser.error("no evaluation rows found")

    settings = Settings.from_env()
    started = perf_counter()
    analyzer = Analyzer.load(settings)
    cold_ms = (perf_counter() - started) * 1000

    results = evaluate(analyzer, rows, Path.cwd(), settings, args.variants)
    report = {
        **metadata(args.cpu),
        "dataset": dataset_label,
        "split": args.split,
        "manifest_rows": len(rows),
        "model_threads": settings.threads,
        "cold_model_load_ms": cold_ms,
        **results,
    }
    write_report(args.out, report)
    print(format_report_summary(report))
    print(f"\nReport written to: {args.out}")


if __name__ == "__main__":
    main()
