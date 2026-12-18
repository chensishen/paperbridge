# PaperBridge 架构与实现决策记录（DECISIONS.md）

本文档按《PaperBridge 开发执行手册（Agent 版）v1.3》§0 规则 2 记录未覆盖细节的自主技术决策。

| 日期 | 编号 | 问题 | 选择 | 理由 |
| --- | --- | --- | --- | --- |
| 2026-11-25 | D-01 | 仓库根目录位置 | 直接以工作区根目录作为仓库根，放置 `Makefile`、`backend/`、`frontend/`、`usability/` | 与当前工作目录一致，方便直接运行 `make setup` / `make test` / `make run`，并与 `示例论文/` 同级协作 |
| 2026-11-25 | D-02 | SQLite 级联删除与 FTS5 外部内容同步 | 为 `paragraphs.chapter_id`、`evidence.paragraph_id`、`translations.paragraph_id` 补充 `ON DELETE CASCADE`，并为 `paragraphs_fts` 建立 `AFTER INSERT/DELETE/UPDATE` 触发器 | 保证删除论文时外键级联顺序无冲突，且 FTS5 索引在同一事务内自动同步清理，不留脏索引 |
| 2026-11-25 | D-03 | 多格式模型 API 支持（OpenAI Chat / Responses / Anthropic / Gemini） | 除手册规定的 `mock` 与 `openai_compat`（Chat Completions）外，支持 `PB_PROVIDER=responses`、`anthropic`、`gemini` 以及 `PB_API_FORMAT` 协议切换；所有云端适配器均保持 `is_cloud=True`、二次授权校验与密钥隔离 | 满足多格式 API 接入需求（含本地 Magpie 网关的 Chat Completions、Responses、Anthropic Messages 端点），同时完全兼容手册 P0/P1 测试契约 |
| 2026-11-25 | D-04 | PDF 夹具生成字节级确定性 | `gen_fixtures.py` 固定随机种子、清空 PDF 元数据，并用 `garbage=4, deflate=True, no_new_id=True` 保存，同时规范化 trailer ID | 确保 `make fixtures` 连续两次运行生成的 PDF 字节与 SHA-256 完全一致 |
