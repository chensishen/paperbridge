# PaperBridge 可用性测试材料

本目录供真人主持可用性测试使用。所有参与者数据必须匿名，以 `P01`、`P02` 等编号记录，不写入姓名、联系方式或论文内容。

## 准备

1. 准备 6–8 名未参与开发的英文论文阅读者。
2. 运行 `make run`，确认使用 Mock 提供方。
3. 提前导入 `backend/tests/fixtures/paper_outline.pdf`，或允许参与者在 U1 中自行导入。
4. 每位参与者单独进行，总时长不超过 45 分钟。
5. 主持人只宣读 `tasks.md` 和 `moderator_script.md` 中的文字，不提示界面操作。

## 记录

把每位参与者的结果逐行写入 `observation_sheet.csv`：

```text
participant_id,task_id,independent,hints,time_sec,located_correct,errors,notes
P01,U1,true,0,52,true,0,
P01,U3,true,0,22,true,1,"先看了页面中部，随后找到证据卡"
```

`independent=true` 表示 3 分钟内完成且主持人没有给出界面操作提示。`located_correct` 仅用于 U3。

## 统计

```bash
python3 usability/analyze.py --input usability/observation_sheet.csv
python3 usability/analyze.py --input usability/observation_sheet.csv --report
```

参与者少于 6 人时，脚本拒绝给出通过结论。`--report` 模式拒绝带 `# SYNTHETIC` 首行标记的合成数据。

## 通过线

- 每个任务独立完成率 >= 80%。
- U3 在 30 秒内定位正确证据的人数比例 >= 80%。
- 6 人至少 5 人达标，7 人至少 6 人，8 人至少 7 人。

完成测试后，把统计输出和自由评论摘要写入 `TEST_REPORT.md`。Agent 不得代填真人数据。
