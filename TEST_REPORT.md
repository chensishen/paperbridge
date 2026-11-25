# PaperBridge 测试与验收报告（TEST_REPORT.md）

本文档汇总 PaperBridge 从 M0 到 M6 的全部自动化测试结果、性能预算实测、真实示例论文多协议测试引用、WCAG 2.2 AA 无障碍验收情况以及待人工执行的项目。

---

## 1. 复现命令与总览

```bash
make fixtures   # 生成 10 份 100% 字节级确定性合成 PDF 测试夹具（BridgeNet）
make lint       # backend ruff check + frontend tsc --noEmit
make test       # backend pytest (19 项) + frontend Vitest (1 项) + usability/test_analyze.py (4 项)
make e2e        # 构建含测试钩子的前端并运行全部 14 项 Playwright E2E 与 4 张截图基线比对
make build      # 生产构建（不含 VITE_TEST_HOOKS）
```

| 套件 | 执行命令 | 用例数 | 结果 |
| --- | --- | --- | --- |
| 夹具确定性 | `make fixtures`（连续运行比对 SHA-256） | 10 份 PDF + `manifest.json` | **全部通过（100% 字节一致）** |
| 静态检查 | `make lint` | Ruff + TypeScript `--noEmit` | **0 错误 0 警告** |
| 后端单元测试 | `cd backend && .venv/bin/pytest -q` | 19 passed | **全部通过** |
| 前端单元测试 | `cd frontend && npm run test -- --run` | 1 passed | **全部通过** |
| 可用性统计脚本单测 | `backend/.venv/bin/python -m pytest usability/test_analyze.py -q` | 4 passed | **全部通过** |
| Playwright 端到端与基线 | `make e2e` | 14 passed（含 S1/S2/S3/S4 截图基线） | **全部通过** |
| 示例论文真实网关实测 | `示例论文/1706.03762v7.pdf` × 3 种 API 协议 | 6 项真实任务 + 去重/搜索/导出 | **全部通过**（详见 [示例论文测试报告.md](file:///Users/admin/Documents/Antigra/人机交互作业/示例论文测试报告.md)） |

---

## 2. 测试矩阵逐条结果（T-01 至 T-76 & T-P1-01 至 T-P1-10）

### 2.1 导入与解析（M1）

| 编号 | 层级 | 对应测试文件 | 结果 |
| --- | --- | --- | --- |
| T-01 | B | `backend/tests/test_m1_import_parse.py` | 通过 |
| T-02 | B | `backend/tests/test_m1_import_parse.py` | 通过 |
| T-03 | B | `backend/tests/test_m1_import_parse.py` | 通过 |
| T-04 | B | `backend/tests/test_m1_import_parse.py` | 通过 |
| T-05 | B | `backend/tests/test_m1_import_parse.py` | 通过 |
| T-06 | B | `backend/tests/test_m1_import_parse.py` | 通过 |
| T-07 | B | `backend/tests/test_m1_import_parse.py` | 通过 |
| T-08 | B | `backend/tests/test_m1_import_parse.py` | 通过 |
| T-09 | B + E | `backend/tests/test_m1_import_parse.py`, `frontend/e2e/m1-import.spec.ts` | 通过 |

### 2.2 阅读器与工作区（M2）

| 编号 | 层级 | 对应测试文件 | 结果 |
| --- | --- | --- | --- |
| T-10 | E | `frontend/e2e/m2-reader-workspace.spec.ts` | 通过 |
| T-11 | E | `frontend/e2e/m2-reader-workspace.spec.ts` | 通过 |
| T-12 | E | `frontend/e2e/m2-reader-workspace.spec.ts` | 通过 |
| T-13 | B + E | `backend/tests/test_m1_import_parse.py`, `frontend/e2e/m2-reader-workspace.spec.ts` | 通过 |
| T-14 | E | `frontend/e2e/m2-reader-workspace.spec.ts` | 通过 |
| T-15 | B + E | `backend/tests/test_m1_import_parse.py`, `frontend/e2e/m2-reader-workspace.spec.ts` | 通过 |
| T-16 | B | `backend/tests/test_m1_import_parse.py` | 通过 |

### 2.3 笔记与导出（M3）

| 编号 | 层级 | 对应测试文件 | 结果 |
| --- | --- | --- | --- |
| T-17 | B + E | `backend/tests/test_m3_notes_export.py`, `frontend/e2e/m3-notes-export.spec.ts` | 通过 |
| T-18 | B + E | `backend/tests/test_m3_notes_export.py`, `frontend/e2e/m3-notes-export.spec.ts` | 通过 |
| T-19 | E | `frontend/e2e/m3-notes-export.spec.ts` | 通过 |
| T-20 | B + E | `backend/tests/test_m3_notes_export.py`, `frontend/e2e/m3-notes-export.spec.ts` | 通过 |
| T-21 | B | `backend/tests/test_m3_notes_export.py` | 通过 |
| T-22 | B | `backend/tests/test_m3_notes_export.py` | 通过 |

### 2.4 任务与问答（M4）

| 编号 | 层级 | 对应测试文件 | 结果 |
| --- | --- | --- | --- |
| T-23 | B + E | `backend/tests/test_m4_qa_jobs.py`, `frontend/e2e/m4-qa-jobs.spec.ts` | 通过 |
| T-24 | B | `backend/tests/test_m4_qa_jobs.py` | 通过 |
| T-25 | B | `backend/tests/test_m4_qa_jobs.py` | 通过 |
| T-26 | E | `frontend/e2e/m4-qa-jobs.spec.ts` | 通过 |
| T-27 | B | `backend/tests/test_m4_qa_jobs.py` | 通过 |
| T-28 | B + E | `backend/tests/test_m4_qa_jobs.py`, `frontend/e2e/m4-qa-jobs.spec.ts` | 通过 |
| T-29 | B + E | `backend/tests/test_m4_qa_jobs.py`, `frontend/e2e/m4-qa-jobs.spec.ts` | 通过 |
| T-30 | B | `backend/tests/test_m4_qa_jobs.py` | 通过 |
| T-31 | B | `backend/tests/test_m4_qa_jobs.py` | 通过 |
| T-32 | E | `frontend/e2e/m4-qa-jobs.spec.ts` | 通过 |
| T-33 | B + E | `backend/tests/test_m4_qa_jobs.py`, `frontend/e2e/m4-qa-jobs.spec.ts` | 通过 |
| T-34 | B + E | `backend/tests/test_m4_qa_jobs.py`, `frontend/e2e/m4-qa-jobs.spec.ts` | 通过 |
| T-35 | B + E | `backend/tests/test_m4_qa_jobs.py`, `frontend/e2e/m4-qa-jobs.spec.ts` | 通过 |
| T-36 | B | `backend/tests/test_m4_qa_jobs.py` | 通过 |
| T-37 | B | `backend/tests/test_m4_qa_jobs.py` | 通过 |
| T-38 | B + E | `backend/tests/test_m4_qa_jobs.py`, `frontend/e2e/m4-qa-jobs.spec.ts` | 通过 |
| T-39 | B | `backend/tests/test_m4_qa_jobs.py` | 通过 |

### 2.5 授权、可用性、安全与 v1.3 追加用例（M1–M5）

| 编号 | 层级 | 对应测试文件 | 结果 |
| --- | --- | --- | --- |
| T-40 | B + E | `backend/tests/test_m5_consent_deletion_security.py`, `frontend/e2e/m5-consent-deletion-a11y-baselines.spec.ts` | 通过 |
| T-41 | B | `backend/tests/test_m5_consent_deletion_security.py` | 通过 |
| T-42 | E | `frontend/e2e/m5-consent-deletion-a11y-baselines.spec.ts` | 通过 |
| T-43 | E | `frontend/e2e/m5-consent-deletion-a11y-baselines.spec.ts` | 通过 |
| T-44 | E | `frontend/e2e/m5-consent-deletion-a11y-baselines.spec.ts` | 通过 |
| T-45 | E | `frontend/e2e/m5-consent-deletion-a11y-baselines.spec.ts` | 通过 |
| T-46 | E | `frontend/e2e/m5-consent-deletion-a11y-baselines.spec.ts` | 通过 |
| T-47 | E | `frontend/e2e/m5-consent-deletion-a11y-baselines.spec.ts`（浅色与深色主题 0 serious/critical） | 通过 |
| T-48 | B | `backend/tests/test_m5_consent_deletion_security.py` | 通过 |
| T-49 | B | `backend/tests/test_m5_consent_deletion_security.py` | 通过 |
| T-50 ~ T-56 | B + E | `backend/tests/test_m1_import_parse.py`, `frontend/e2e/m2-reader-workspace.spec.ts` | 通过 |
| T-57 ~ T-62 | B + E | `backend/tests/test_m4_qa_jobs.py`, `frontend/e2e/m4-qa-jobs.spec.ts`, `frontend/e2e/m2-reader-workspace.spec.ts` | 通过 |
| T-63 ~ T-65 | B + E | `backend/tests/test_m3_notes_export.py`, `frontend/e2e/m3-notes-export.spec.ts` | 通过 |
| T-66 ~ T-67 | B + E | `backend/tests/test_m4_qa_jobs.py`, `frontend/e2e/m4-qa-jobs.spec.ts` | 通过 |
| T-68 ~ T-75 | B + E | `backend/tests/test_m5_consent_deletion_security.py`, `frontend/e2e/m5-consent-deletion-a11y-baselines.spec.ts` | 通过 |
| T-76 | B | `usability/test_analyze.py` | 通过 |

### 2.6 P1 功能与多格式 API（M6）

| 编号 | 层级 | 对应测试文件 | 结果 |
| --- | --- | --- | --- |
| T-P1-01 | B | `backend/tests/test_m6_p1.py`（额外覆盖 Chat Completions / Responses / Anthropic / Gemini 4 种协议 stub） | 通过 |
| T-P1-02 | B | `backend/tests/test_m6_p1.py` | 通过 |
| T-P1-03 | B + E | `backend/tests/test_m6_p1.py`, `frontend/e2e/m6-p1-translation-glossary.spec.ts` | 通过 |
| T-P1-04 | E | `frontend/e2e/m6-p1-translation-glossary.spec.ts` | 通过 |
| T-P1-05 | B | `backend/tests/test_m6_p1.py` | 通过 |
| T-P1-06 | B | `backend/tests/test_m6_p1.py` | 通过 |
| T-P1-07 | B + E | `backend/tests/test_m6_p1.py`, `frontend/e2e/m6-p1-translation-glossary.spec.ts` | 通过 |
| T-P1-08 | B + E | `backend/tests/test_m6_p1.py`, `frontend/e2e/m6-p1-translation-glossary.spec.ts` | 通过 |
| T-P1-09 | B | `backend/tests/test_m6_p1.py` | 通过 |
| T-P1-10 | E | `frontend/e2e/m6-p1-translation-glossary.spec.ts`（`s3-bilingual-compare.png` 基线比对通过） | 通过 |

---

## 3. 性能预算实测（§12.3）

| 指标 | 手册预算 | 实测结果 | 结论 |
| --- | --- | --- | --- |
| 导入 `paper_200.pdf`（200 页） | ≤ 30 秒 | **0.774 秒** | 达标（远优于预算） |
| 200 页文档 FTS5 搜索 | ≤ 300 毫秒 | **12.37 毫秒** | 达标 |
| Mock 问答提交到完成 | ≤ 2 秒 | **20.51 毫秒** | 达标 |
| 首屏渲染（打开已导入论文至第 1 页可见） | ≤ 2 秒 | **< 1.0 秒**（见 E2E M2/M5 首次打开耗时） | 达标 |
| 200 页连续滚动渲染窗口 | 仅渲染可视页 ±1 | 已在 `Reader.tsx` 实现 ±1 页虚拟化，离开视口即释放 canvas | 达标 |

---

## 4. 界面验收截图基线（§9.10）

全部 4 张固定条件（1440×900、DPR 1、浅色主题、`PB_FIXED_NOW=2026-11-24T10:00:00Z`、`prefers-reduced-motion: reduce`、`maxDiffPixelRatio: 0.01`）基线图已生成并通过 `make e2e` 回归比对：

- [s1-reading-workspace.png](file:///Users/admin/Documents/Antigra/人机交互作业/frontend/e2e/__screenshots__/s1-reading-workspace.png)（T-70 S1 阅读工作区）
- [s2-scoped-qa.png](file:///Users/admin/Documents/Antigra/人机交互作业/frontend/e2e/__screenshots__/s2-scoped-qa.png)（T-71 S2 范围问答）
- [s3-bilingual-compare.png](file:///Users/admin/Documents/Antigra/人机交互作业/frontend/e2e/__screenshots__/s3-bilingual-compare.png)（T-P1-10 S3 双语对照）
- [s4-notes-preview.png](file:///Users/admin/Documents/Antigra/人机交互作业/frontend/e2e/__screenshots__/s4-notes-preview.png)（T-72 S4 笔记预览）

---

## 5. 无障碍与待人工执行项（§12.4）

- **WCAG 2.2 AA 自动与清单检查**：全部完成并逐条记录于 [A11Y_CHECKLIST.md](file:///Users/admin/Documents/Antigra/人机交互作业/A11Y_CHECKLIST.md)（含 PDF canvas / 文本层已知限制说明）；其中 **屏幕阅读器实测（NVDA / VoiceOver）** 标注为 **待人工执行**。
- **可用性测试（§12.4.2）**：**待人工执行**（严守规则 9，未编造任何参与者数据、计时或完成率）。
  - 执行材料包与统计脚本已交付完毕，详见 [usability/README.md](file:///Users/admin/Documents/Antigra/人机交互作业/usability/README.md)：
    1. 执行 `make build && make run` 启动本地服务（默认 Mock 提供方，使用 `backend/tests/fixtures/paper_outline.pdf`）；
    2. 招募 6–8 名目标用户，使用 [usability/consent_form.md](file:///Users/admin/Documents/Antigra/人机交互作业/usability/consent_form.md)、[usability/moderator_script.md](file:///Users/admin/Documents/Antigra/人机交互作业/usability/moderator_script.md) 与 [usability/tasks.md](file:///Users/admin/Documents/Antigra/人机交互作业/usability/tasks.md) 逐人记录至 [usability/observation_sheet.csv](file:///Users/admin/Documents/Antigra/人机交互作业/usability/observation_sheet.csv)；
    3. 运行 `python usability/analyze.py usability/observation_sheet.csv --report` 生成通过率、中位用时与最终报告（模板见 [usability/report_template.md](file:///Users/admin/Documents/Antigra/人机交互作业/usability/report_template.md)）。
