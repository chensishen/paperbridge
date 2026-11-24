from __future__ import annotations

import argparse
import csv
import math
import statistics
import sys
from dataclasses import dataclass
from pathlib import Path

TASKS = ["U1", "U2", "U3", "U4", "U5", "U6"]


@dataclass
class Observation:
    participant_id: str
    task_id: str
    independent: bool
    hints: int
    time_sec: float
    located_correct: bool
    errors: int
    notes: str


def load(path: Path, *, report_mode: bool = False) -> tuple[list[Observation], bool]:
    lines = path.read_text(encoding="utf-8").splitlines()
    synthetic = bool(lines and lines[0].strip() == "# SYNTHETIC")
    if synthetic:
        if report_mode:
            raise ValueError("合成样例不能用于 --report 输出")
        lines = lines[1:]
    rows = []
    for row in csv.DictReader(lines):
        rows.append(
            Observation(
                participant_id=row["participant_id"].strip(),
                task_id=row["task_id"].strip().upper(),
                independent=row["independent"].strip().lower() == "true",
                hints=int(row["hints"] or 0),
                time_sec=float(row["time_sec"] or 0),
                located_correct=row["located_correct"].strip().lower() == "true",
                errors=int(row["errors"] or 0),
                notes=row["notes"].strip(),
            )
        )
    return rows, synthetic


def analyze(rows: list[Observation]) -> dict:
    participant_ids = sorted({row.participant_id for row in rows})
    count = len(participant_ids)
    if count < 6:
        raise ValueError("参与者不足 6 人，不给出通过结论")
    required = math.ceil(count * 0.8)
    tasks = {}
    for task in TASKS:
        task_rows = [row for row in rows if row.task_id == task]
        completed = sum(row.independent and row.hints == 0 and row.time_sec <= 180 for row in task_rows)
        tasks[task] = {
            "completed": completed,
            "total": count,
            "rate": completed / count,
            "median_time": statistics.median([row.time_sec for row in task_rows]) if task_rows else None,
            "passed": completed >= required,
        }
    u3_rows = [row for row in rows if row.task_id == "U3"]
    located = sum(row.located_correct and row.time_sec <= 30 for row in u3_rows)
    return {
        "participants": count,
        "required": required,
        "tasks": tasks,
        "u3_located": located,
        "u3_rate": located / count,
        "u3_passed": located >= required,
        "passed": all(item["passed"] for item in tasks.values()) and located >= required,
    }


def render(result: dict, *, synthetic: bool = False) -> str:
    marker = "SYNTHETIC SAMPLE\n\n" if synthetic else ""
    lines = [
        f"{marker}## 可用性结果",
        "",
        f"- 参与者：{result['participants']} 人",
        f"- 每任务通过人数要求：{result['required']} 人",
        "",
        "| 任务 | 独立完成 | 完成率 | 中位用时 | 结果 |",
        "| --- | ---: | ---: | ---: | --- |",
    ]
    for task, item in result["tasks"].items():
        median = f"{item['median_time']:.1f}s" if item["median_time"] is not None else "—"
        lines.append(
            f"| {task} | {item['completed']} / {item['total']} | "
            f"{item['rate'] * 100:.1f}% | {median} | "
            f"{'达到' if item['passed'] else '未达到'} |"
        )
    lines.extend(
        [
            "",
            (
                f"- U3 30 秒内正确定位：{result['u3_located']} / "
                f"{result['participants']} ({result['u3_rate'] * 100:.1f}%)"
            ),
            f"- 总体：{'达到通过线' if result['passed'] else '未达到通过线'}",
            "",
        ]
    )
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="汇总 PaperBridge 可用性观察表")
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--report", action="store_true")
    args = parser.parse_args()
    try:
        rows, synthetic = load(args.input, report_mode=args.report)
        print(render(analyze(rows), synthetic=synthetic))
    except (ValueError, KeyError, OSError, csv.Error) as exc:
        print(f"错误：{exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
