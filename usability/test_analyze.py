"""Tests for usability/analyze.py (T-76)."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))

from analyze import TASKS, analyze_csv_text, required_passes


def _make_synthetic_csv(n_participants: int, pass_count: int, u3_fast_count: int | None = None) -> str:
    if u3_fast_count is None:
        u3_fast_count = pass_count
    lines = [
        "# SYNTHETIC — automated test fixture only, NOT real human data",
        "participant_id,task_id,independent,hints,time_sec,located_correct,errors,notes",
    ]
    for idx in range(1, n_participants + 1):
        pid = f"P{idx:02d}"
        for tid in TASKS:
            ok = idx <= pass_count
            indep = "1" if ok else "0"
            hints = "0" if ok else "1"
            if tid == "U3":
                loc_ok = idx <= u3_fast_count
                t_sec = 20 + idx if loc_ok else 45
                loc = "1" if loc_ok else "0"
            else:
                t_sec = 30 + idx * 2
                loc = ""
            lines.append(f"{pid},{tid},{indep},{hints},{t_sec},{loc},0,synthetic")
    return "\n".join(lines) + "\n"


def test_insufficient_participants_rejected() -> None:
    csv_5 = _make_synthetic_csv(5, 5)
    with pytest.raises(ValueError, match="不足"):
        analyze_csv_text(csv_5, report_mode=False)


def test_pass_thresholds_by_participant_count() -> None:
    assert required_passes(6) == 5
    assert required_passes(7) == 6
    assert required_passes(8) == 7

    assert analyze_csv_text(_make_synthetic_csv(6, 5))["overall_passed"] is True
    assert analyze_csv_text(_make_synthetic_csv(6, 4))["overall_passed"] is False

    assert analyze_csv_text(_make_synthetic_csv(7, 6))["overall_passed"] is True
    assert analyze_csv_text(_make_synthetic_csv(7, 5))["overall_passed"] is False

    assert analyze_csv_text(_make_synthetic_csv(8, 7))["overall_passed"] is True
    assert analyze_csv_text(_make_synthetic_csv(8, 6))["overall_passed"] is False


def test_median_time_and_u3_30s_check() -> None:
    csv_6 = _make_synthetic_csv(6, 6, u3_fast_count=4)
    res = analyze_csv_text(csv_6, report_mode=False)
    assert res["tasks"]["U1"]["independent_rate"] == 1.0
    # U1 times for idx 1..6: 32, 34, 36, 38, 40, 42 -> median = 37.0
    assert res["tasks"]["U1"]["median_time_sec"] == 37.0
    assert res["u3_30s_passed"] is False
    assert res["overall_passed"] is False


def test_report_mode_rejects_synthetic_marker() -> None:
    csv_6 = _make_synthetic_csv(6, 6)
    with pytest.raises(ValueError, match="SYNTHETIC"):
        analyze_csv_text(csv_6, report_mode=True)
