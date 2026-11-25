# PaperBridge

PaperBridge 是一款本地优先（Local-First）的英文学术论文阅读与可核验 AI 辅助 Web 应用。  
核心定位：**阅读为主，AI 为辅，所有回答均受显式范围约束，并经后端逐字证据校验后才能作为依据展示**。

---

## 核心功能

- **纯本地 PDF 连续滚动阅读器**：内置本地静态部署的 PDF.js v4 资源（Worker、CMap、Standard Fonts，零外部 CDN 请求），支持连续虚拟化滚动（仅渲染可视页 ±1 页）、50%–300% / 适应宽度缩放（保持视口中心不漂移）、阅读位置自动持久化与跳转返回栈（`Alt+←`）。
- **三层章节结构划分**：按 PDF 大纲（`outline`）→ 标题启发式（`heuristic`）→ 页范围兜底（`pagerange`）自动生成目录并标注来源，支持 FTS5 + BM25 全文检索。
- **可核验范围问答与解释**：
  - 显式三档范围：**选中文本 / 当前章节 / 全文**（不可用范围常驻说明原因）。
  - 选区解释支持 **入门（≤200字）/ 学术（≤350字）** 双级别，问答与解释支持 **简体中文 / English** 双语言输出。
  - **严格证据核验**：后端逐字校验每条证据的 `paragraph_id`、`start_offset..end_offset` 与 `quote`；不满足条件即降级为 `partial` 或 `unsupported`（证据不足时默认折叠模型文本且不展示引用卡）。
- **多格式模型 API 接入**：除离线演示模式 `mock` 外，原生支持 **OpenAI Chat Completions**、**OpenAI Responses API**、**Anthropic Messages API** 与 **Gemini `generateContent`** 四种协议格式，均受云端首次授权弹窗 + 后端二次校验保护，密钥绝不落库、不进日志、不暴露给前端。
- **章节与全文双语翻译 & 术语一致性**：支持选中文本、当前章节与全文翻译（自动跳过参考文献，全文大篇幅云端发送前二次确认，支持取消保留已译段落与跳过已译重试），支持中英双向联动高亮、公式警告角标、论文级术语表 CRUD、译后术语一致性自动检查与“按术语表重译该段”。
- **可追溯笔记与 Markdown 导出**：引文只读（防混入 AI 内容），保存 AI 回答时自动快照使用范围（范围/级别/语言/提供方），批注支持本地草稿自动恢复与未保存离开保护；导出 UTF-8（无 BOM、LF）Markdown 前提供渲染/源码双视图预览。
- **无障碍与隐私控制**：遵循 WCAG 2.2 AA（详见 [A11Y_CHECKLIST.md](file:///Users/admin/Documents/Antigra/人机交互作业/A11Y_CHECKLIST.md)），提供全键盘主流程、单键快捷键开关、浅色/深色主题切换、论文删除本地与云端四态跟踪面板。

---

## 环境要求与安装

- **Python**：3.11+（SQLite 需启用 FTS5 扩展；本仓库使用 `uv` + Python 3.13）
- **Node.js**：20+ 与 `npm`

```bash
# 1. 安装后端 Python 依赖、前端 npm 依赖、本地 PDF.js 资源与 Playwright Chromium
make setup

# 2. 生成离线确定性合成测试 PDF 夹具（backend/tests/fixtures/）
make fixtures
```

---

## 启动运行

### 开发模式（前后端热重载）

```bash
make dev
```

- 前端 Vite 开发服务：`http://127.0.0.1:5173`（`/api` 代理至 `127.0.0.1:8765`）
- 后端 FastAPI 服务：`http://127.0.0.1:8765`（仅监听本机回环地址）

### 生产构建与本地单进程运行

```bash
make build
make run
```

- 浏览器访问：`http://127.0.0.1:8765`（`make run` 不含任何测试钩子 `PB_TEST_HOOKS` 或固定时钟 `PB_FIXED_NOW`）。

---

## 环境变量与多格式模型配置

复制 `.env.example` 为 `.env` 或在启动前通过环境变量传入：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PB_DATA_DIR` | `./data` | SQLite 数据库与导入论文 PDF 的本地存储目录 |
| `PB_PROVIDER` | `mock` | 模型提供方：`mock` / `openai_compat` / `responses` / `anthropic` / `gemini` |
| `PB_API_FORMAT` | `auto` | 可选协议覆盖：`auto` / `chat_completions` / `responses` / `anthropic` / `gemini` |
| `PB_OPENAI_BASE_URL` | 空 | OpenAI 兼容 / Responses 网关地址（如 `http://127.0.0.1:3425/v1`） |
| `PB_OPENAI_API_KEY` | 空 | OpenAI / 网关 API Key（仅存于后端进程环境，绝不写入日志或前端） |
| `PB_OPENAI_MODEL` | 空 | 模型名称（如 `group/auto-dfmodel`） |
| `PB_ANTHROPIC_BASE_URL` | 回退至 `PB_OPENAI_BASE_URL` | Anthropic Messages 接口地址 |
| `PB_ANTHROPIC_API_KEY` | 回退至 `PB_OPENAI_API_KEY` | Anthropic API Key |
| `PB_ANTHROPIC_MODEL` | 回退至 `PB_OPENAI_MODEL` | Anthropic 模型名称 |
| `PB_GEMINI_BASE_URL` | 回退至 `PB_OPENAI_BASE_URL` | Gemini 接口地址 |
| `PB_GEMINI_API_KEY` | 回退至 `PB_OPENAI_API_KEY` | Gemini API Key |
| `PB_GEMINI_MODEL` | 回退至 `PB_OPENAI_MODEL` | Gemini 模型名称 |
| `PB_MAX_PDF_MB` | `20` | 单文件最大体积（MB） |
| `PB_MAX_PAGES` | `200` | 单篇论文最大页数 |
| `PB_CONFIRM_CHARS` | `50000` | 云端全文翻译触发二次确认的字符阈值 |
| `PB_MODEL_TIMEOUT_SEC` | `55` | 单次模型 HTTP 请求超时时间（秒） |

### 接入本地网关 / 真实模型示例

1. **OpenAI Chat Completions (`/v1/chat/completions`)**：
   ```bash
   PB_PROVIDER=openai_compat PB_API_FORMAT=chat_completions \
   PB_OPENAI_BASE_URL=http://127.0.0.1:3425/v1 PB_OPENAI_API_KEY=magpie PB_OPENAI_MODEL=group/auto-dfmodel \
   make run
   ```
2. **OpenAI Responses API (`/v1/responses`)**：
   ```bash
   PB_PROVIDER=responses PB_API_FORMAT=responses \
   PB_OPENAI_BASE_URL=http://127.0.0.1:3425/v1 PB_OPENAI_API_KEY=magpie PB_OPENAI_MODEL=group/auto-dfmodel \
   make run
   ```
3. **Anthropic Messages API (`/v1/messages`)**：
   ```bash
   PB_PROVIDER=anthropic PB_API_FORMAT=anthropic \
   PB_ANTHROPIC_BASE_URL=http://127.0.0.1:3425/v1 PB_ANTHROPIC_API_KEY=magpie PB_ANTHROPIC_MODEL=group/auto-dfmodel \
   make run
   ```
4. **Gemini API (`:generateContent`)**：
   ```bash
   PB_PROVIDER=gemini PB_API_FORMAT=gemini \
   PB_GEMINI_BASE_URL=https://generativelanguage.googleapis.com/v1beta PB_GEMINI_API_KEY=<your-key> PB_GEMINI_MODEL=gemini-2.5-flash \
   make run
   ```

> 示例论文（*Attention Is All You Need*，`1706.03762v7.pdf`）在三种真实协议下的完整提示词、操作与实测结果见 [示例论文测试报告.md](file:///Users/admin/Documents/Antigra/人机交互作业/示例论文测试报告.md)。

---

## Mock 演示模式的已知限制

- `PB_PROVIDER=mock` 用于 100% 离线验证界面与证据校验管线，所有回答均明确标注“演示模式”。
- Mock 适配器不调用真实语言模型，其 `rewrite_query` 固定返回空列表：因此使用 **纯中文问题** 在 Mock 模式下检索英文全文时，不会产生英文关键词改写，检索将回退至候选范围内前 8 个正文段落；接入真实模型后，`rewrite_query` 会自动将中文问题改写为英文技术关键词再执行 BM25 检索。

---

## 键盘快捷键

| 快捷键 | 功能 | 说明 |
| --- | --- | --- |
| `Alt+[` / `Alt+]` | 折叠或展开左栏 / 右侧 AI 助手 | 任意位置生效 |
| `Alt+Q` | 聚焦 AI 提问输入框 | 任意位置生效 |
| `Alt+G` | 聚焦页码跳转输入框 | 任意位置生效 |
| `Alt+←` | 返回跳转前的原始阅读位置 | 已阻止触发浏览器后退 |
| `Ctrl/Cmd + +/-/0` | 放大 / 缩小 / 重置为 100% | 保持视口中心不变 |
| `/` | 聚焦全文搜索框 | 单键快捷键（仅阅读区聚焦时生效） |
| `J` / `K` | 在当前页段落间向下 / 向上移动焦点 | 单键快捷键（仅阅读区聚焦时生效） |
| `Enter` | 选中当前聚焦段落并打开选区工具条 | 单键快捷键（仅阅读区聚焦时生效） |
| `Esc` | 关闭对话框、选区工具条或清除返回位置条 | 任意位置生效 |

> 可在右上角 **设置 → 界面与交互** 中关闭“启用单键快捷键（`/`、`J`、`K`）”以满足 WCAG 2.1.4 要求；关闭后 `Alt+*` 组合键仍正常工作。

---

## 测试与验收命令

```bash
make fixtures      # 生成确定性合成 PDF 测试夹具
make lint          # 后端 Ruff + 前端 TypeScript 严格检查
make test          # 后端 pytest（含多格式 stub 与安全测试）+ 前端 Vitest + 可用性脚本单测
make e2e           # 构建测试版前端并运行全部 Playwright 端到端用例与截图基线比对
make e2e-baseline  # 仅在界面有意变更时更新截图基线
```

相关验收文档：
- [TEST_REPORT.md](file:///Users/admin/Documents/Antigra/人机交互作业/TEST_REPORT.md) — 全量测试矩阵、性能预算实测与待人工执行项
- [示例论文测试报告.md](file:///Users/admin/Documents/Antigra/人机交互作业/示例论文测试报告.md) — *Attention Is All You Need* 实测提示词、操作与结果
- [A11Y_CHECKLIST.md](file:///Users/admin/Documents/Antigra/人机交互作业/A11Y_CHECKLIST.md) — WCAG 2.2 AA 逐条对照与已知 PDF 限制
- [usability/README.md](file:///Users/admin/Documents/Antigra/人机交互作业/usability/README.md) — 真人可用性测试执行包与统计脚本
- [DECISIONS.md](file:///Users/admin/Documents/Antigra/人机交互作业/DECISIONS.md) / [PROGRESS.md](file:///Users/admin/Documents/Antigra/人机交互作业/PROGRESS.md)

---

## 常见问题（FAQ）

1. **提示“当前 PDF 为扫描件，暂不支持 OCR”？**  
   PaperBridge 仅处理含可提取文本层的英文学术 PDF，不内置 OCR 识别。
2. **目录来源显示“按标题识别”或“按页范围划分”？**  
   当原 PDF 不含书签大纲（Outline）时，系统自动降级为标题字体启发式识别或每 5 页分块，所有目录跳转与“当前章节”范围问答依然可用。
3. **云端授权弹窗出现但点“拒绝”后会怎样？**  
   拒绝授权后不会向第三方模型发送任何论文片段；本地阅读、全文搜索、笔记编辑、已有回答的证据回跳与 Markdown 导出均不受影响。
4. **如何清理或重置数据？**  
   可在 **设置 → 数据与删除** 中单篇删除论文并追踪云端删除四态，或直接停止服务后删除 `PB_DATA_DIR` 目录。
