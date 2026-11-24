# PaperBridge

PaperBridge 是一个本地优先、强调证据可核验的英文论文阅读工作台。原始 PDF 位于界面中心，解释、范围问答、翻译、证据回跳与笔记围绕原文展开。

> 每条 AI 回答都保留提交时的范围；每条引用都由后端重新校验。默认不上传论文，断网时仍可阅读、搜索、回跳证据和导出已有笔记。

![PaperBridge 阅读工作台](docs/screenshot.png)

## 核心原则

- **原文优先**：PDF 始终是主界面，AI 是围绕原文的辅助层。
- **证据可核验**：模型返回的引文必须通过范围、连续原文与长度校验，最终展示内容从原文重新截取。
- **本地优先**：论文、笔记、回答与索引默认存放在本机 SQLite 和数据目录。
- **失败不毁数据**：导入失败、导航失败与任务取消不会删除已有论文、笔记或阅读位置。
- **范围可追溯**：回答和导出笔记都会保留生成时使用的选中文本、章节或全文范围。

## 已实现

### P0

- 文本型 PDF 导入校验、页数与扫描件检测、重复导入恢复。
- PDF.js 连续阅读、页码跳转、缩放、搜索、阅读位置恢复。
- PDF 大纲、标题启发式与页范围三级章节划分。
- 选中文本、当前章节、全文三种问答范围。
- MockAdapter 确定性回答、解释、选区翻译与故障注入。
- 后端证据校验：段落在范围内、引文为连续原文；不通过时不显示引用。
- 证据卡、页码回跳、原文高亮与“返回原位置”。
- 笔记引文/辅助内容/批注分离、草稿恢复、删除确认、Markdown 预览与导出。
- 任务排队、进度、取消、重试、被取代状态，以及服务器重启恢复。
- 云调用授权对话框、后端二次校验、FakeCloud 测试钩子。
- 三栏响应式布局、窄屏抽屉、键盘流程、200%/400% 等效宽度重排。

### P1

- OpenAI 兼容适配器、中文问题英文检索改写、60 秒超时。
- 章节与全文逐段翻译、取消后保留已完成译段、跳过已有译文。
- 中英逐段对照、原文页码、公式警告、术语统一警告。
- 术语表增删入口、术语作为模型提示、低置信度标记。

## 技术栈

- 后端：Python 3.11+、FastAPI、Pydantic v2、PyMuPDF、SQLite FTS5。
- 前端：Vite、React 18、TypeScript strict、pdfjs-dist、Zustand、lucide-react。
- 测试：pytest、Vitest、Playwright、axe-core。

## 架构

```text
PDF ── PyMuPDF 解析 ── 章节 / 段落 / 锚点 ── SQLite + FTS5
                                             │
前端选择范围 ── POST 任务 ── 检索候选段落 ── ModelAdapter
                                             │
                                    候选证据 ── 后端逐条校验
                                             │
                              回答 + 原始引文 + 页码 + 回跳高亮
```

`ModelAdapter` 隔离 Mock 与 OpenAI 兼容模型。任务执行器负责排队、进度、取消、重试和 `superseded` 状态；前端只轮询任务状态，不使用 WebSocket 或 SSE。

## 快速开始

```bash
make setup
make fixtures
make test
make e2e
make run
```

打开 <http://127.0.0.1:8765>。

`make run` 会构建前端并由 FastAPI 托管，不启用测试钩子。`make dev` 同时启动：

- 后端 `http://127.0.0.1:8765`
- Vite `http://127.0.0.1:5173`

本机若存在 Google Chrome，Playwright 使用系统 Chrome；否则 `make setup` 尝试安装 Chromium。

## 数据与配置

复制 `.env.example` 为 `.env`，或直接通过环境变量启动。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PB_DATA_DIR` | `./data` | SQLite 与论文文件目录 |
| `PB_PROVIDER` | `mock` | `mock`、`openai_compat`，测试可用 `fake_cloud` |
| `PB_OPENAI_BASE_URL` | 空 | OpenAI 兼容接口，例如 `https://api.openai.com/v1` |
| `PB_OPENAI_API_KEY` | 空 | 只在后端读取 |
| `PB_OPENAI_MODEL` | 空 | 模型名 |
| `PB_MAX_PDF_MB` | `20` | PDF 大小上限 |
| `PB_MAX_PAGES` | `200` | PDF 页数上限 |
| `PB_FIXED_NOW` | 空 | 测试与截图的固定时间 |
| `PB_TEST_HOOKS` | 空 | 仅测试使用 |
| `PB_CONFIRM_CHARS` | `50000` | 全文翻译额外确认阈值 |

数据库默认位置：

```text
data/
  paperbridge.db
  papers/{paper_id}/original.pdf
```

删除论文会先取消任务，再原子移动论文目录、清理本地数据并记录云端删除状态。

## 接入真实模型

### 本机 Magpie 网关

截图对应的 Magpie 配置如下，写入项目根目录 `.env`（已被 Git 忽略）：

```bash
PB_PROVIDER=openai_compat
PB_OPENAI_BASE_URL=http://127.0.0.1:3425/v1
PB_OPENAI_API_KEY=magpie
PB_OPENAI_MODEL=group/auto-dfmodel
```

确认 Magpie 网关可用：

```bash
curl http://127.0.0.1:3425/v1/models \
  -H 'Authorization: Bearer magpie'
```

随后执行 `make run`。首次云调用需要在界面中授权；密钥只在后端读取，不会返回前端。

### 其他 OpenAI 兼容服务

```bash
PB_PROVIDER=openai_compat \
PB_OPENAI_BASE_URL=https://api.openai.com/v1 \
PB_OPENAI_API_KEY=... \
PB_OPENAI_MODEL=gpt-4.1-mini \
make run
```

适配器要求模型返回 JSON：

```json
{
  "answer": "回答正文",
  "evidence": [
    {"paragraph_id": "后端提供的段落 ID", "quote": "原文逐字摘录"}
  ]
}
```

模型返回的引文不会直接展示。后端会重新检查段落范围、连续原文和长度，并从 `paragraphs.text` 截取最终引文。

## Mock 的已知局限

- Mock 不做真实翻译，只返回“【演示译文】”加原文前 200 字符。
- Mock 检索不做语义词理解。中文问题改写返回空后，会退化为范围内顺序取前 8 段。
- Mock 每个段落最多取 2 个合格句子，总计最多 3 条证据。
- Mock 用于验收交互、证据校验与离线流程，不代表模型质量。

## 快捷键

| 操作 | 快捷键 |
| --- | --- |
| 聚焦搜索 | `/`（仅在开启单键快捷键且不在输入控件时） |
| 下一段 / 上一段 | `J` / `K`（阅读区聚焦时） |
| 跳转页码 | `Ctrl/Cmd+G` |
| 放大 / 缩小 | `Alt+=` / `Alt+-` |
| 左侧目录 / 搜索 / 笔记 | `Alt+1` / `Alt+2` / `Alt+3` |
| 折叠左栏 / 助手 | `Alt+[` / `Alt+]` |
| 聚焦提问框 | `Alt+Q` |
| 返回原位置 | `Alt+←` |

所有快捷键都有可点击等价控件。设置面板可关闭 `/`、`J`、`K` 单键快捷键。

## 测试

```bash
make test        # pytest + Vitest + 可用性统计脚本
make e2e         # 生产构建 + Playwright + axe
make e2e-baseline
```

截图基线在 `frontend/e2e/__screenshots__/`，固定 1440×900、浅色主题、Mock 提供方与固定时间。仅在界面有意变更时执行 `make e2e-baseline`。

双论文逐项测试提示词、操作和实际结果见
[docs/TWO_PAPER_TEST_PLAYBOOK.md](docs/TWO_PAPER_TEST_PLAYBOOK.md)。

真实 Magpie 模型的逐项结果见
[docs/REAL_MODEL_TEST_RESULTS.md](docs/REAL_MODEL_TEST_RESULTS.md)。

## 项目结构

```text
backend/app/      FastAPI、PDF 管线、任务、检索、证据校验、导出
backend/tests/    离线 fixture 生成与 pytest
frontend/src/     React 阅读工作台
frontend/e2e/     Playwright 与截图基线
usability/        真人可用性测试材料和统计脚本
```

## 已知限制

- PDF canvas 的图表与公式没有替代文本；辅助技术读取的是 PDF.js 文本层。
- PDF.js 文本层的阅读顺序可能与视觉顺序不同。
- 真人可用性测试需由人执行，当前结果见 `TEST_REPORT.md`。
- 通用 OpenAI 兼容接口没有统一远端删除协议，因此 `openai_compat.supports_remote_deletion=false`。
