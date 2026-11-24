from __future__ import annotations

import csv
import sys
import tempfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import analyze


def write_rows(path: Path, participants: int, synthetic: bool = True) -> None:
    with path.open("w", encoding="utf-8", newline="") as stream:
        if synthetic:
            stream.write("# SYNTHETIC\n")
        fieldnames = [
            "participant_id",
            "task_id",
            "independent",
            "hints",
            "time_sec",
            "located_correct",
            "errors",
            "notes",
        ]
        writer = csv.DictWriter(stream, fieldnames=fieldnames)
        writer.writeheader()
        for index in range(participants):
            for task in analyze.TASKS:
                writer.writerow(
                    {
                        "participant_id": f"P{index + 1:02d}",
                        "task_id": task,
                        "independent": "true",
                        "hints": 0,
                        "time_sec": 20 if task == "U3" else 40,
                        "located_correct": "true",
                        "errors": 0,
                        "notes": "",
                    }
                )


def test_requires_six_participants() -> None:
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "observations.csv"
        write_rows(path, 5)
        rows, _ = analyze.load(path)
        with pytest.raises(ValueError, match="不足 6 人"):
            analyze.analyze(rows)


@pytest.mark.parametrize(("participants", "required"), [(6, 5), (7, 6), (8, 7)])
def test_pass_threshold_scales_with_participants(participants: int, required: int) -> None:
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "observations.csv"
        write_rows(path, participants)
        rows, _ = analyze.load(path)
        result = analyze.analyze(rows)
        assert result["required"] == required
        assert result["passed"] is True


def test_report_mode_rejects_synthetic_input() -> None:
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "observations.csv"
        write_rows(path, 6)
        with pytest.raises(ValueError, match="合成样例"):
            analyze.load(path, report_mode=True)


def main() -> int:
    rows, _ = analyze.load(Path(__file__).with_name("sample_observations.csv"))
    print(analyze.render(analyze.analyze(rows), synthetic=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
