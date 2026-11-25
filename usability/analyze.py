"""Usability observation sheet analyzer (§12.4.2, T-76).

Reads CSV observations and computes per-task independent completion rate,
U3 30-second evidence location pass rate, median completion time, and pass/fail verdict.
"""

from __future__ import annotations

import argparse
import csv
import io
import math
import statistics
import sys
from pathlib import Path
from typing import Any

TASKS = ["U1", "U2", "U3", "U4", "U5", "U6"]


def required_passes(n_participants: int) -> int:
    """80% threshold rounded up: 6->5, 7->6, 8->7."""
    return math.ceil(0.8 * n_participants)


def analyze_csv_text(raw_text: str, report_mode: bool = False) -> dict[str, Any]:
    lines = raw_text.splitlines()
    is_synthetic = bool(lines and lines[0].strip().startswith("# SYNTHETIC"))
    if report_mode and is_synthetic:
        raise ValueError("拒绝生成正式报告：输入文件带有 # SYNTHETIC 合成测试标记，请使用真实受试者数据。")

    filtered_lines = [ln for ln in lines if not ln.strip().startswith("#") and ln.strip()]
    reader = csv.DictReader(io.StringIO("\n".join(filtered_lines)))
    rows = list(reader)

    participants = sorted({r["participant_id"].strip() for r in rows if r.get("participant_id", "").strip()})
    n = len(participants)
    if n < 6:
        raise ValueError(f"参与者人数不足：当前仅 {n} 人，至少需要 6 名真实参与者才能给出可用性结论。")

    threshold = required_passes(n)
    task_stats: dict[str, dict[str, Any]] = {}

    for tid in TASKS:
        t_rows = [r for r in rows if r.get("task_id", "").strip() == tid]
        indep_count = 0
        times: list[float] = []
        errors_total = 0
        u3_located_within_30s = 0

        for r in t_rows:
            time_sec = float(r.get("time_sec", "0") or 0)
            hints = int(r.get("hints", "0") or 0)
            indep_flag = str(r.get("independent", "")).strip().lower() in ("1", "true", "yes", "y")
            located_flag = str(r.get("located_correct", "")).strip().lower() in ("1", "true", "yes", "y")
            err_cnt = int(r.get("errors", "0") or 0)

            # Independent completion (§12.4.2): <= 180s AND hints == 0 AND independent flag true
            is_indep = indep_flag and hints == 0 and time_sec <= 180.0
            if is_indep:
                indep_count += 1
            times.append(time_sec)
            errors_total += err_cnt

            if tid == "U3" and located_flag and time_sec <= 30.0:
                u3_located_within_30s += 1

        median_time = round(statistics.median(times), 1) if times else 0.0
        rate = indep_count / n
        passed = indep_count >= threshold

        stat: dict[str, Any] = {
            "task_id": tid,
            "participants": n,
            "independent_count": indep_count,
            "independent_rate": rate,
            "required_count": threshold,
            "median_time_sec": median_time,
            "total_errors": errors_total,
            "passed": passed,
        }
        if tid == "U3":
            stat["located_30s_count"] = u3_located_within_30s
            stat["located_30s_rate"] = u3_located_within_30s / n
            stat["located_30s_passed"] = u3_located_within_30s >= threshold
        task_stats[tid] = stat

    u3_loc_ok = bool(task_stats["U3"].get("located_30s_passed", False))
    overall_passed = all(s["passed"] for s in task_stats.values()) and u3_loc_ok

    return {
        "is_synthetic": is_synthetic,
        "participants": n,
        "required_passes": threshold,
        "tasks": task_stats,
        "u3_30s_passed": u3_loc_ok,
        "overall_passed": overall_passed,
    }


def render_markdown_summary(summary: dict[str, Any]) -> str:
    n = summary["participants"]
    req = summary["required_passes"]
    lines = [
        f"### 可用性测试统计结果（N = {n}，通过线 ≥ {req}/{n} 即 80%）",
        "",
        "| 任务 | 独立完成人数 | 独立完成率 | 中位用时 (s) | 错误总数 | 是否达标 |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for tid in TASKS:
        st = summary["tasks"][tid]
        verdict = "达标" if st["passed"] else "未达标"
        lines.append(
            f"| {tid} | {st['independent_count']}/{n} | {st['independent_rate']*100:.1f}% | "
            f"{st['median_time_sec']:.1f} | {st['total_errors']} | {verdict} |"
        )
    u3 = summary["tasks"]["U3"]
    u3_verdict = "达标" if summary["u3_30s_passed"] else "未达标"
    lines.extend(
        [
            "",
            f"- **U3 30 秒内定位证据达标率：** {u3['located_30s_count']}/{n}（{u3['located_30s_rate']*100:.1f}%）— {u3_verdict}",
            f"- **总体结论：** {'全部指标达标' if summary['overall_passed'] else '存在未达标项，需按复盘意见整改'}",
        ]
    )
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Analyze PaperBridge usability CSV")
    parser.add_argument("csv_path", nargs="?", default=str(Path(__file__).with_name("observation_sheet.csv")))
    parser.add_argument("--report", action="store_true", help="Strict report mode (rejects # SYNTHETIC)")
    args = parser.parse_args(argv)

    raw = Path(args.csv_path).read_text(encoding="utf-8")
    try:
        summary = analyze_csv_text(raw, report_mode=args.report)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2

    print(render_markdown_summary(summary))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
