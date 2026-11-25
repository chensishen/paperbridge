# PaperBridge 真人可用性测试执行指南（§12.4.2）

> 按开发手册规则 9，本目录交付完整测试材料与统计脚本；真人可用性测试由人工执行并填写 `observation_sheet.csv`，Agent 不编造任何参与者、计时或完成率数据。

## 执行步骤
1. **准备环境：** 在本地运行 `make fixtures && make run`，确认 `http://127.0.0.1:8765` 以 `PB_PROVIDER=mock`（演示模式）运行，并准备好 `backend/tests/fixtures/paper_outline.pdf`（若接入真实模型，须在报告中注明）。
2. **招募参与者：** 招募 6–8 名有英文论文阅读需求的大学生或研究生（未参与开发）；每人单独测试，总时长不超过 45 分钟。
3. **签署知情同意：** 向参与者出示 `consent_form.md`，分配匿名编号 `P01` 起。
4. **主持测试：** 主持人严格按照 `moderator_script.md` 宣读 `tasks.md` 中的 U1–U6 任务，**不得给出界面操作提示**；U3 从参与者读完题目起开始计时，直至其指向正确的原文高亮证据段落。
5. **记录数据：** 将每名参与者每个任务的结果填入 `observation_sheet.csv`（保留表头，不含 `# SYNTHETIC`）。
6. **统计分析与报告：**
   ```bash
   backend/.venv/bin/python usability/analyze.py --report usability/observation_sheet.csv
   ```
   将输出的 Markdown 结果粘贴至 `TEST_REPORT.md` 的“可用性测试”章节（可参考 `report_template.md`），对未达标任务提出整改项。

## 通过线
- 独立完成：任务在 180 秒内完成、主持人未给任何提示（`hints=0`）。
- 逐任务独立完成率 ≥ 80%（6 人 ≥ 5，7 人 ≥ 6，8 人 ≥ 7）。
- U3 在 30 秒内正确定位证据的达标率 ≥ 80%。
