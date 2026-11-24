# Test Report

日期：2026-11-24
环境：macOS arm64、Python 3.12.14、Google Chrome 158.0.8127.36、Playwright 1.65.1

## 自动化结果

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 后端核心回归 | `pytest -q backend/tests` | 21 passed |
| 前端单元测试 | `pnpm test` | 3 passed |
| TypeScript | `pnpm lint` | passed |
| Python lint | `ruff check backend` | passed |
| 生产构建 | `pnpm build` | passed |
| E2E 与截图比较 | `pnpm exec playwright test` | 4 passed |
| axe WCAG A/AA | Playwright + axe-core | 无 serious/critical |

## 双论文全功能验收

使用 `Attention Is All You Need` 与 `BridgeNet: A Synthetic Test Paper`
完成了导入、去重、切换、搜索、页码、缩放、选区、两级解释、三种范围问答、
证据回跳、笔记、翻译、术语表、故障注入、任务取消/重试、云授权和删除状态测试。

逐项提示词、操作、预期结果与实际结果见
[`docs/TWO_PAPER_TEST_PLAYBOOK.md`](docs/TWO_PAPER_TEST_PLAYBOOK.md)。

## 真实模型接入

本机 Magpie 网关已配置为 `openai_compat`：

- Base URL：`http://127.0.0.1:3425/v1`
- 模型：`group/auto-dfmodel`
- API 密钥：仅保存在未跟踪的 `.env`

真实调用已验证：英文回答返回 4 条有效证据，后端重新校验通过，
`support_status=supported`。API 响应和日志均不返回密钥。

完整真实模型问答、解释、选区/章节/全文翻译结果见
[`docs/REAL_MODEL_TEST_RESULTS.md`](docs/REAL_MODEL_TEST_RESULTS.md)。

## 覆盖的关键验收链

- 导入成功、7 类异常文件、重复导入与缺失文件恢复。
- 页眉页脚移除、章节来源、公式段、图注、参考文献、FTS 搜索。
- 选区、章节、全文范围；References 章节范围禁用。
- 正常、无效、部分证据；无效引用不入库。
- 问答复用范围快照、回答保存为笔记、批注不可改引文。
- Markdown 零笔记/有笔记导出、辅助内容使用范围与依据列表。
- 解释级别与回答语言、选区翻译。
- 锚点失效、论文删除与本地数据清理。
- S1/S2/S4 截图基线、640/320 px 重排、浅色主题 axe。

## 性能

本机 fixture 上：

- 12 页 PDF 导入与建索引低于 2 秒。
- 200 页 fixture 生成与解析已纳入离线测试素材；完整后端导入未做单独 30 秒门槛计时。
- Mock 问答端到端约 1 秒。

尚未在 CI 的干净机器上测量首屏 2 秒、200 页 30 秒和长期内存增长，保留为发布前性能复核项。

## 真人可用性测试

状态：**待人工执行**

材料位于 `usability/`。在至少 6 名参与者完成测试前，不宣称可用性达标。

## 尚未自动化的项

- NVDA/VoiceOver 屏幕阅读器实测。
- 真人键盘与拖拽辅助技术组合测试。
- 不同操作系统字体导致的截图差异；基线仅在同一系统与 Playwright 版本内比较。
- 真实第三方模型账号的云端删除协议与限额行为。
