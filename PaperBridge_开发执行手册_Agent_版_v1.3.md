# PaperBridge 开发执行手册（Agent 版）

版本 1.3 ｜ 2026-11-24 ｜ 修订自《PaperBridge 项目需求两页摘要 v1.0》与本手册 v1.2：把表结构和适配器接口的覆盖块并回正文，补齐 v1.2 中悬空的 §10.1、§12.4 与 T-50 至 T-76，重排里程碑｜ 桌面浏览器 · 本地优先

本文档交给编码 Agent 直接执行。产品与技术决策已全部做完，Agent 不需要向人提问；遇到文档没覆盖的细节，按 §0 规则 2 自行决定并记录。

## 0 执行规则

**产品一句话。** PaperBridge 是本地运行的英文论文阅读 Web 应用：原始 PDF 是主界面，解释、翻译、限定范围问答、证据回跳和笔记围绕原文，让读者能核验每一条 AI 回答。

**三条不可破坏的承诺**

1. 每条回答都显示提交时的范围（选中文本 / 当前章节 / 全文），并附来源摘录与页码。
2. 证据必须通过后端校验（段落在范围内、引文是该段落的连续原文）；不足时显示“证据不足”，绝不显示未经校验的引用。
3. 默认不上传任何内容；断网时阅读、搜索、证据回跳、已有笔记导出照常可用。

**执行规则**

1. 权威顺序：本文档 > 原两页摘要。两者冲突，以本文档为准。
2. 不向人提问。遇到未覆盖的歧义，选最简单且不违反三条承诺的方案，在 `DECISIONS.md` 追加一条（日期、问题、选择、理由）。
3. 严格按里程碑 M0 → M6 顺序执行（§11）。每个里程碑结束时：该里程碑的测试全部通过 → `git commit -m "M<n>: <摘要>"` → 更新 `PROGRESS.md`。不通过不得进入下一个里程碑。
4. 不做 §2.3 列出的任何功能，也不“顺手”加功能。
5. 所有测试与 Mock 必须离线可运行；测试用 PDF 由脚本生成（§12.1），不得依赖网络下载。
6. API Key 只允许出现在后端环境变量中；不得写入日志、数据库、前端代码、导出文件。
7. 同一问题连续 3 次尝试仍失败：写入 `BLOCKERS.md`，做降级实现，继续后面的任务。
8. 完成标准与最终交付物见 §13。

**规则 9（v1.2 追加）。** 第 12.4 节中需要真人参与的验收项（可用性测试）由人完成：Agent 只交付测试材料与统计脚本，并在 `TEST_REPORT.md` 中标注“待人工执行”。不得编造参与者、计时或完成率数据。

**规则 10、11（v1.3 追加）。**

10. 本文档中标注“追加”“补充”的块，与其上文同主题内容冲突时以该块为准。章节号、测试编号、文件名只使用本文档出现过的，不得自行改号；里程碑退出条件按编号逐条核对。
11. 时间：业务时间只通过 `app/clock.py` 的 `now()` 获取；设置了 `PB_FIXED_NOW` 时返回该固定值（仅测试与截图基线使用）。前端的时间由 Playwright 的 `page.clock` 固定。

## 1 对原摘要的修订

原摘要有若干缺口或矛盾，会让 Agent 无法执行或无法验收。已按下表修订，实现时以“决定”列为准。

| 编号 | 原摘要 | 问题 | 本文档的决定 |
| --- | --- | --- | --- |
| R1 | 技术栈含 FAISS | 单篇论文只有几百到几千段；向量检索需要嵌入模型，与“离线 + Mock 可验收”冲突，还增加安装成本 | 去掉 FAISS，检索用 SQLite FTS5（BM25）。定义 Retriever 接口，向量检索留给 P2 |
| R2 | P0 要“演示问答”，“确定性 ModelAdapter”却在 P1 | 先后矛盾，P0 无法验收 | ModelAdapter 接口和 MockAdapter 属于 P0；P1 只新增真实适配器 |
| R3 | 解释、局部翻译属于 P1 | 它们与问答共用任务流水线，分开做会返工 | 选区级解释/翻译随 P0 用 Mock 路径实现；P1 补真实适配器、章节翻译、对照、术语表 |
| R4 | FR-05 同时含证据高亮、章节翻译、英中联动 | 一条需求跨 P0 与 P1，无法判定完成 | 拆为 FR-05a（证据高亮，P0）和 FR-05b（章节翻译、对照、联动、警告，P1） |
| R5 | “三重定位”“连续原文片段”未定义 | 无法实现和测试 | 定义见 §5.3 与 §6.4 |
| R6 | 没说章节怎么得到 | “当前章节”范围依赖它 | 优先 PDF 大纲，其次字号启发式，最后按页范围兜底（§5.4） |
| R7 | “断网可读”与“服务不可用”混用 | 容易误解为后端也不在 | 断网 = 无外网，本地后端照常运行；模型不可用或未授权 = 只有 AI 功能不可用并说明原因 |
| R8 | 没考虑中文提问 | 英文论文上 BM25 匹配不了中文问题，检索会全空 | 增加 rewrite\_query：真实适配器把问题改写为英文关键词；Mock 对中文问题退化为范围内顺序取段（§6.2） |
| R9 | 只列 8 张表 | 翻译、术语表、授权记录无处存放 | 增加 translations、glossary\_terms、provider\_consents（§4） |
| R10 | “单篇论文”却有 papers 表 | 是否支持多篇不清 | 数据层带 paper\_id；界面只显示“当前论文”，提供最小论文列表（打开 / 删除）。不做比较与跨论文检索 |
| R11 | 没处理扫描件、加密、损坏 PDF | “异常文件原因明确”无法验收 | 定义 7 个错误码和检测顺序（§5.1） |
| R12 | 没有安全边界 | 本地服务被局域网访问会泄露论文 | 后端只绑定 127.0.0.1；CORS 只允许本机前端来源；上传校验文件头 |
| R13 | “云调用前授权”未定义 | 无法实现和测试 | 按提供方授权，弹窗列出将发送的范围与字数（§7.4） |
| R14 | “200% 缩放可用”含义不清 | 无法验收 | 以 1280px 宽窗口、浏览器缩放 200%（等效 640 CSS px）为基准（§9.5） |
| R15 | 5 周计划 | Agent 不按周工作，周计划无法验收 | 换成 M0–M6 里程碑，每个有退出条件（§11） |
| R16 | “P0 用例全部通过”但没有用例 | 没有验收依据 | 提供测试矩阵（§12.2） |
| R17 | superseded 未定义 | 旧任务如何不覆盖新结果不清 | 状态机与 dedupe 规则见 §7.1 |

**补充修订（v1.2）。** 下列缺项来自 P1–P3 补充要求，已并入后文各章。补充与前文冲突时以补充为准，覆盖点在 §4.1、§6.5、§7.1、§8.1、§10.1 中逐条标明。

| 编号 | 缺项 | 本文档的决定 | 见 |
| --- | --- | --- | --- |
| R18 | 阅读工作区只有导航与搜索，缺界面结构与异常规则 | 三栏布局与断点、可折叠助手、无目录时的降级与提示、导入与导航失败绝不清除笔记、异常处理表 | §9.6 |
| R19 | AI 交互缺项 | 解释分入门与学术两级；回答语言可选；章节与全文翻译；译文与回答都带原文页码；术语统一校验；上下文不可用的范围置灰并说明原因 | §9.7 |
| R20 | 笔记缺生命周期规则 | 打开笔记可定位来源；引文与辅助内容只读；放弃未保存批注先确认；删除先确认；导出保留辅助内容的使用范围 | §9.8、§10.1 |
| R21 | 任务与删除状态不完整 | 任务显示进度；失败、取消、被取代都保留草稿与阅读位置；删除区分 local\_cleared、pending、confirmed、failed | §9.9、§4.1 |
| R22 | 无障碍与可用性指标被简化 | WCAG 2.2 AA 逐条对照、可见焦点、非颜色标签；6–8 人测试、80% 独立完成率、30 秒内定位证据（人工验收） | §12.4 |
| R23 | 界面验收基线缺失 | 阅读工作区、范围问答、双语对照、笔记预览四个界面做截图基线；跳转后返回原文的位置恢复做交互验收 | §9.10、T-70 至 T-73 |

**复核修订（v1.3）。** 对 v1.2 做了一次整体复核，发现下列问题并已处理。

| 编号 | 问题 | 本文档的决定 | 见 |
| --- | --- | --- | --- |
| R24 | v1.2 多处引用 §10.1、§12.4、T-50 至 T-73，正文里并不存在 | 补写 §10.1、§12.4（12.4.1 WCAG 对照，12.4.2 可用性测试），新增 T-50 至 T-76 与 T-P1-07 至 T-P1-10 | §10.1、§12.2、§12.4 |
| R25 | 里程碑 M1–M5 的退出条件仍是 v1.1 的 T-01 至 T-49，v1.2 新增范围没有人负责 | 重排每个里程碑的工作与测试 | §11 |
| R26 | `jobs` 不记录提供方；选区翻译、失败的任务也可能已把内容发到云端，删除论文时无法判断“是否曾发送” | `jobs` 增加 `provider`、`sent_to_cloud`（调用云端适配器前置 1），删除流程据此判断 | §4、§9.9 |
| R27 | 删除论文时：`jobs`（含问题全文）没有外键会残留；可能仍有任务在跑；删除当前论文后状态不明 | 先取消该论文的任务；事务内清 `jobs`；目录先原子改名再删除；当前论文置空并显示导入区 | §7.1、§9.9 |
| R28 | S2 基线要求“2 条证据”，但原 Mock 对单段选区只会产出 1 条 | Mock 改为每段最多取 2 句、总计最多 3 条；fixture 的事实段落须含 ≥ 2 个合格句子 | §6.5、§12.1 |
| R29 | 单字符快捷键（`/`、J、K）违反 WCAG 2.1.4；`Alt+←` 与浏览器后退冲突；Alt+数字在部分浏览器会切换标签页 | 单键只在阅读区聚焦时生效，且可在设置中关闭；全局快捷键 `preventDefault`，每个快捷键都有可点击的等价控件 | §9.5 |
| R30 | v1.2 的无障碍只写了对比度、焦点、200% 缩放 | 补 1.4.10、1.4.11、1.4.12、2.4.11、2.5.7、2.5.8、3.3.x、4.1.3 等并逐条对照；写明 PDF 页面内容的已知限制，不声称“完全符合” | §12.4.1 |
| R31 | “80% 独立完成率”“30 秒内定位证据”没有分母、计时起止与通过线 | 定义任务、判定、计时和按人数的通过线 | §12.4.2 |
| R32 | S1 要求“第 5 页、目录高亮 2.1 Encoder”，但 fixture 没规定章节页码 | 固定章节页码表与事实句位置 | §12.1 |
| R33 | 截图基线含时间（导出预览里的 `exported_at`）与平台字体差异 | 引入 `PB_FIXED_NOW`；基线只在同一系统与同一 Playwright 版本内比对 | §3.3、§9.10 |
| R34 | 6.1 写“范围内无段落则返回 unsupported 回答”，与 v1.2 的范围置灰、`SCOPE_UNAVAILABLE` 冲突 | 以 `SCOPE_UNAVAILABLE` 为准，6.1 已改 | §6.1 |
| R35 | 7.3 写“点击后才提示未配置”，与 9.7 的“输入区禁用”冲突 | 以 9.7 为准，7.3 已改 | §7.3 |
| R36 | 保存笔记时若由客户端提交辅助内容与范围，可能与来源回答不一致；选区翻译又没有来源回答 | 有 `assist_ref` 时以后端取自回答的内容为准；无 `assist_ref`（选区翻译）时用 `assist_meta` | §8.1 |
| R37 | 测试需要“构造渲染失败、假云端提供方、锚点失效”，但没有说明这些钩子如何不进入生产 | 统一用 `PB_TEST_HOOKS=1`（后端）与 `VITE_TEST_HOOKS=1`（前端构建）开启，`make run` 不设置 | §12.1 |

## 2 交付范围

### 2.1 P0（M0–M5，必须完成）

- 文本型 PDF 导入（≤ 20 MB、≤ 200 页）、目录、页码、缩放、搜索、阅读位置恢复。
- 选区工具条：解释、提问、翻译、保存笔记（均走 Mock 路径）。
- 三种问答范围、证据校验、证据卡、证据回跳高亮、支持状态（supported / partial / unsupported）。
- 笔记（引文 / 辅助内容 / 批注三字段分开）和完整 UTF-8 Markdown 导出。
- 任务：queued / running / succeeded / failed / cancelled / superseded；取消、重试。
- MockAdapter（确定性，含故障注入）；云授权弹窗框架。
- 键盘可操作、200% 缩放可用、断网可用。

### 2.2 P1（M6）

- OpenAI 兼容真实适配器（环境变量配置），含中文问题改写。
- 章节级翻译、中英段落对照面板、联动滚动、公式与低置信度对齐警告。
- 术语表：增删改；翻译与解释时作为提示传给模型。
- 全文翻译（逐章执行、可取消、保留已译段落）、译后术语统一校验、“按术语表重译该段”。
- 双语对照界面基线 S3（§9.10）。

### 2.3 不做（任何阶段都不要实现）

账号与登录、多论文比较、跨论文检索、协作与共享批注、OCR、云同步、自由绘制标注、本地大模型打包、模型微调、移动端适配、界面语言切换（界面固定简体中文）、PDF 编辑。

### 2.4 范围追加（v1.2）

- **P0 追加：** 三栏布局与折叠、目录降级提示、失败不清数据；解释两级与回答语言（走 Mock 路径）；范围禁用规则；笔记生命周期（草稿保护、删除确认、导出范围）；任务进度；删除状态（本地清除加云端四态，用 FakeCloudAdapter 验证）；WCAG 2.2 AA 对照与自动化检查；三个界面基线（阅读工作区、范围问答、笔记预览）与位置恢复。
- **P1 追加：** 全文翻译（逐章执行、可取消、保留已译段落）、术语统一校验、双语对照界面基线。
- **由人完成：** 真人可用性测试（§12.4.2）。Agent 只交付材料。

## 3 技术栈与仓库

### 3.1 固定选型

| 层 | 选择 |
| --- | --- |
| 后端 | Python 3.11+、FastAPI、uvicorn、Pydantic v2、PyMuPDF、标准库 sqlite3（需 FTS5）、httpx（真实适配器）；测试 pytest + pytest-asyncio；检查 ruff |
| 前端 | Vite、React 18、TypeScript（strict）、pdfjs-dist、Zustand；样式用 CSS Modules + CSS 变量，不引入 UI 组件库；测试 Vitest + Testing Library；端到端 Playwright ≥ 1.45（Chromium，需要 `page.clock`）+ `@axe-core/playwright` |
| 通信 | JSON over HTTP，前缀 `/api`；任务状态用 1 秒轮询，不用 WebSocket / SSE |
| 存储 | `PB_DATA_DIR`（默认 `./data`）下 `paperbridge.db` 与 `papers/{paper_id}/original.pdf` |
| 包管理 | 后端优先 uv，没有 uv 时回退 venv + pip；前端 npm |

后端启动时检查 sqlite3 是否支持 FTS5；不支持则报错退出并给出明确提示。

### 3.2 目录结构

```
paperbridge/
  README.md  DECISIONS.md  PROGRESS.md  BLOCKERS.md  TEST_REPORT.md  A11Y_CHECKLIST.md  Makefile  .env.example
  backend/
    pyproject.toml
    app/
      main.py  config.py  clock.py  db.py  schema.sql  errors.py
      api/      papers.py  search.py  qa.py  jobs.py  notes.py  settings.py  glossary.py  scopes.py  deletions.py
      pdf/      validate.py  extract.py  chapters.py  anchors.py  normalize.py
      qa/       scope.py  retriever.py  evidence.py  pipeline.py
      models/   base.py  mock.py  openai_compat.py
      jobs/     manager.py
      export/   markdown.py
      deletion/ service.py
      testing/  fake_cloud.py  hooks.py        # 仅 PB_TEST_HOOKS=1 时加载
    tests/      gen_fixtures.py  fixtures/  helpers.py  test_*.py
  frontend/
    package.json  vite.config.ts  tsconfig.json
    src/        main.tsx  App.tsx  api/  store/  hooks/  styles/
                components/  Layout  Reader  SelectionToolbar  Sidebar  SearchPanel  ScopeSelector
                             AnswerPanel  EvidenceCard  TranslationPanel  NotesPanel  NoteCard
                             ExportPreview  JobStatus  ConfirmDialog  ConsentDialog  ImportDialog  SettingsPanel
    e2e/        *.spec.ts  __screenshots__/
  usability/    README.md  tasks.md  moderator_script.md  consent_form.md
                observation_sheet.csv  analyze.py  test_analyze.py  report_template.md
```

### 3.3 命令与环境变量

| 命令 | 作用 |
| --- | --- |
| `make setup` | 安装后端与前端依赖，安装 Playwright Chromium |
| `make fixtures` | 生成测试 PDF 到 `backend/tests/fixtures/`（同一输入两次生成，字节相同） |
| `make dev` | 同时启动后端（127.0.0.1:8765）与 Vite（5173，代理 `/api` 到后端） |
| `make test` | 后端 pytest + 前端 Vitest + `usability/test_analyze.py` |
| `make e2e` | 构建前端（`VITE_TEST_HOOKS=1`）、以 `PB_TEST_HOOKS=1` 启动后端（Mock 或 fake_cloud）、运行 Playwright，含 axe 扫描与截图比对 |
| `make e2e-baseline` | 重新生成截图基线（§9.10），只在界面有意变更时使用 |
| `make build` / `make run` | 构建前端 / 由 FastAPI 托管 `frontend/dist`，访问 http://127.0.0.1:8765（不设置任何测试钩子） |
| `make lint` | ruff + tsc --noEmit |

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PB_DATA_DIR` | `./data` | 数据目录 |
| `PB_PROVIDER` | `mock` | `mock` 或 `openai_compat` |
| `PB_OPENAI_BASE_URL` | 空 | 例如 https://api.openai.com/v1 |
| `PB_OPENAI_API_KEY` | 空 | 只在后端读取 |
| `PB_OPENAI_MODEL` | 空 | 模型名 |
| `PB_MAX_PDF_MB` | `20` | 导入大小上限 |
| `PB_MAX_PAGES` | `200` | 导入页数上限 |
| `PB_FIXED_NOW` | 空 | 非空时 `now()` 返回该 ISO 时间（仅测试） |
| `PB_TEST_HOOKS` | 空 | `1` 时启用测试钩子与 `fake_cloud` 提供方（§12.1）；`make run` 不得设置 |
| `PB_CONFIRM_CHARS` | `50000` | 云端全文翻译需二次确认的字符数阈值（§9.7） |

## 4 数据模型

约定：主键为 uuid4 十六进制字符串；时间为 UTC ISO-8601；每个连接执行 `PRAGMA foreign_keys=ON` 与 `journal_mode=WAL`；用 `PRAGMA user_version` 记录版本，库为空时整体执行 `schema.sql`。`paragraphs` 导入后不再修改，导入事务内同步写入 `paragraphs_fts`。

```sql
CREATE TABLE papers(
  id TEXT PRIMARY KEY, title TEXT NOT NULL, file_sha256 TEXT NOT NULL UNIQUE,
  file_path TEXT NOT NULL, page_count INTEGER NOT NULL, size_bytes INTEGER NOT NULL,
  is_current INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);

CREATE TABLE chapters(
  id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  parent_id TEXT, title TEXT NOT NULL, level INTEGER NOT NULL, ord INTEGER NOT NULL,
  page_start INTEGER NOT NULL, page_end INTEGER NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('outline','heuristic','pagerange')));

CREATE TABLE paragraphs(
  id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  chapter_id TEXT NOT NULL REFERENCES chapters(id), ord INTEGER NOT NULL, page INTEGER NOT NULL,
  text TEXT NOT NULL,        -- 展示用原文（已去行末连字符、折叠换行）
  norm_text TEXT NOT NULL,   -- 规范化文本，用于检索与证据校验（见 5.2）
  text_hash TEXT NOT NULL,   -- sha256(norm_text)
  bboxes TEXT NOT NULL,      -- JSON [[x0,y0,x1,y1],...]，PDF 点坐标，原点左上
  kind TEXT NOT NULL CHECK(kind IN ('body','heading','caption','formula','reference','other')),
  has_formula INTEGER NOT NULL DEFAULT 0);

CREATE VIRTUAL TABLE paragraphs_fts USING fts5(
  norm_text, content='paragraphs', tokenize='porter unicode61');

CREATE TABLE reading_sessions(
  paper_id TEXT PRIMARY KEY REFERENCES papers(id) ON DELETE CASCADE,
  page INTEGER NOT NULL, scroll_ratio REAL NOT NULL, scale REAL NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE answers(
  id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('ask','explain')), question TEXT NOT NULL,
  scope_type TEXT NOT NULL CHECK(scope_type IN ('selection','chapter','paper')),
  scope_label TEXT NOT NULL,           -- 提交时的展示文案，如 第3章 Method（p5-8）
  scope_paragraph_ids TEXT NOT NULL,   -- JSON，提交时的范围快照，之后不再变
  explain_level TEXT CHECK(explain_level IN ('intro','academic')),   -- 仅 kind=explain 有值
  answer_language TEXT NOT NULL DEFAULT 'zh' CHECK(answer_language IN ('zh','en')),
  answer_text TEXT NOT NULL,
  support_status TEXT NOT NULL CHECK(support_status IN ('supported','partial','unsupported')),
  dropped_evidence INTEGER NOT NULL DEFAULT 0,
  provider TEXT NOT NULL, model TEXT, job_id TEXT, created_at TEXT NOT NULL);

CREATE TABLE evidence(
  id TEXT PRIMARY KEY, answer_id TEXT NOT NULL REFERENCES answers(id) ON DELETE CASCADE,
  paragraph_id TEXT NOT NULL REFERENCES paragraphs(id), page INTEGER NOT NULL,
  quote TEXT NOT NULL,                 -- 取自 paragraphs.text 的原文，不是模型返回的字符串
  start_offset INTEGER NOT NULL, end_offset INTEGER NOT NULL,  -- 在 paragraphs.text 中的区间
  ord INTEGER NOT NULL);

CREATE TABLE notes(
  id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  page INTEGER NOT NULL, paragraph_id TEXT, anchor TEXT NOT NULL,   -- anchor 见 5.3
  quote TEXT NOT NULL,                                              -- 原文引文，只读
  assist_text TEXT,                                                 -- AI 辅助内容，只读
  assist_kind TEXT CHECK(assist_kind IN ('explain','answer','translation')),
  assist_ref TEXT,                                                  -- 来源 answer_id（可空）
  -- 辅助内容的使用范围：保存时从来源复制，之后不可改，不随来源回答变化
  assist_scope_type TEXT, assist_scope_label TEXT, assist_level TEXT, assist_language TEXT,
  assist_provider TEXT, assist_demo INTEGER NOT NULL DEFAULT 0,
  annotation TEXT NOT NULL DEFAULT '',                              -- 用户批注，≤ 5000 字符
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE jobs(
  id TEXT PRIMARY KEY, paper_id TEXT, kind TEXT NOT NULL CHECK(kind IN ('import','ask','explain','translate')),
  status TEXT NOT NULL CHECK(status IN ('queued','running','succeeded','failed','cancelled','superseded')),
  dedupe_key TEXT, payload TEXT NOT NULL, result_json TEXT,
  stage TEXT, progress_text TEXT, progress_current INTEGER, progress_total INTEGER,  -- total 为空表示进度不确定
  provider TEXT, sent_to_cloud INTEGER NOT NULL DEFAULT 0,   -- 调用云端适配器前置 1，用于判断删除时是否需要云端删除
  error_code TEXT, error_message TEXT,
  attempt INTEGER NOT NULL DEFAULT 1, parent_job_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);

CREATE TABLE translations(
  id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  paragraph_id TEXT NOT NULL REFERENCES paragraphs(id), target TEXT NOT NULL DEFAULT 'zh',
  text TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('ok','low_confidence')),
  warning TEXT, term_issues TEXT NOT NULL DEFAULT '[]',   -- JSON，术语未统一的条目
  provider TEXT NOT NULL, model TEXT, job_id TEXT, created_at TEXT NOT NULL,
  UNIQUE(paragraph_id, target, provider));

CREATE TABLE glossary_terms(
  id TEXT PRIMARY KEY, paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
  term_en TEXT NOT NULL, term_zh TEXT NOT NULL, note TEXT, created_at TEXT NOT NULL,
  UNIQUE(paper_id, term_en));

CREATE TABLE provider_consents(
  provider TEXT PRIMARY KEY, mode TEXT NOT NULL CHECK(mode IN ('session','always')), granted_at TEXT NOT NULL);
```

补充约定：

- 选区级“翻译”结果只放在任务的 `result_json` 里，不写 `translations`；用户保存笔记时才作为 `assist_kind='translation'` 落库。`translations` 只由 P1 的章节翻译写入。
- `answers.scope_paragraph_ids` 是提交瞬间的快照；之后用户切换范围，旧回答显示的范围不变。
- `evidence.quote` 必须从 `paragraphs.text` 按偏移切出，禁止直接存模型返回的字符串。
- 删除论文时，`papers` 级联删除其章节、段落、会话、回答、证据、笔记、译文、术语；`jobs` 没有外键，须按 `paper_id` 显式删除；同时清除 `papers/{paper_id}/` 目录（做法见 §9.9）。

### 4.1 删除记录表（并入 `schema.sql`）

v1.2 对 `answers`、`notes`、`jobs`、`translations` 的列增量已在上文各表中合并，此处只保留新增表：

```sql
CREATE TABLE deletion_requests(
  id TEXT PRIMARY KEY,
  target_kind TEXT NOT NULL CHECK(target_kind IN ('paper')),
  target_id TEXT NOT NULL,            -- 论文已删除，只留 id 与下面的标题快照
  target_label TEXT NOT NULL,         -- 删除时的论文标题
  provider TEXT,                      -- 曾接收过内容的云端提供方；没有则为空
  local_status TEXT NOT NULL DEFAULT 'local_cleared' CHECK(local_status IN ('local_cleared')),
  remote_status TEXT NOT NULL CHECK(remote_status IN ('not_applicable','pending','confirmed','failed')),
  remote_reference TEXT,              -- 提供方返回的删除请求编号
  error_code TEXT, error_message TEXT,
  attempt INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
```

删除状态的含义与流程见 §9.9。

## 5 PDF 解析管线

### 5.1 导入校验与错误码

导入是一个 `import` 任务（上传后返回 job\_id，前端轮询，`progress_text` 依次显示“校验文件 / 解析页面 / 划分章节 / 建立索引”）。校验按下表顺序执行，遇到第一个失败即停止。错误响应统一为 `{error:{code,message,details}}`，`message` 用简体中文写明原因和下一步建议。

| 顺序 | 检查 | 错误码 | HTTP |
| --- | --- | --- | --- |
| 1 | 文件大小 > `PB_MAX_PDF_MB` | FILE\_TOO\_LARGE | 413 |
| 2 | 前 5 字节不是 `%PDF-` | NOT\_A\_PDF | 415 |
| 3 | PyMuPDF 打不开 | PDF\_CORRUPT | 422 |
| 4 | 需要密码 | PDF\_ENCRYPTED | 422 |
| 5 | 页数 > `PB_MAX_PAGES` | TOO\_MANY\_PAGES | 422 |
| 6 | 可抽取字符数少于 100 的页占比 ≥ 50% | SCANNED\_PDF\_UNSUPPORTED | 422 |
| 7 | 解析后正文段落数为 0 | NO\_TEXT\_EXTRACTED | 422 |

同一文件（`file_sha256` 相同）再次导入不报错：直接设为当前论文并返回 `already_imported: true`。1–5 项检查在写入磁盘前完成，失败时不得留下任何文件或数据库记录。

### 5.2 段落抽取规则

用 PyMuPDF 的 `page.get_text('dict')` 取文本块，按下列顺序处理：

1. **去页眉页脚。** 页面顶部 8% 或底部 8% 区域内，规范化后相同的文本在 ≥ 30% 的页面出现，则丢弃。单独的页码也丢弃。
2. **阅读顺序。** 宽度 > 页宽 70% 的块视为通栏块，作为纵向分隔；相邻通栏块之间的内容，若块的 x0 明显分成左右两簇（簇心相差 > 页宽 25%），先读左栏自上而下，再读右栏；否则按 y 排序。
3. **断词与空白。** 行末连字符且下一行以小写字母开头时，去掉连字符并连接；其余换行折叠为一个空格。
4. **规范化（norm\_text）。** NFKC；展开连字（ﬁ→fi、ﬂ→fl）；去掉软连字符；统一各类引号与破折号为 ASCII；折叠所有空白；转小写。`text` 保留大小写，其余处理相同。
5. **段落划分。** 一个文本块一个段落；字符数 < 20 的块并入前一段，没有前一段则标记 `other`；不跨页合并。
6. **类型。** 字体大小 ≥ 正文中位数 × 1.15 且字符数 < 120 → `heading`；以 Figure/Fig./Table 开头 → `caption`；数学符号与希腊字母占比 > 30% 或字体名含 Math/CM/Symbol → `formula` 且 `has_formula=1`；位于标题匹配 `^(references|bibliography)$`（不区分大小写）的章节内 → `reference`；其余 `body`。
7. **bboxes。** 记录每行的矩形，供高亮使用。

### 5.3 锚点（“三重定位”的定义）

选区和笔记都用同一个 anchor JSON：`paragraph_id`、`page`、`char_start`/`char_end`（在 `paragraphs.text` 中的区间）、`text_hash`（所在段落的哈希）、`prefix`/`suffix`（选中文本前后各最多 32 个字符）、`quote`（选中文本）。

定位顺序，前一步失败才走下一步：

1. **偏移 + 哈希：** 段落存在且 `text_hash` 一致，按偏移切出 `quote` 并校验相等。
2. **引文 + 上下文：** 在该页段落的 `norm_text` 中搜索规范化后的 `quote`；多处命中时用 `prefix`/`suffix` 消歧。
3. **全文兜底：** 用 FTS5 搜索 `quote` 的前 8 个词，再做子串匹配，取页码最近者。

三步都失败：笔记标记为“锚点失效”，仍显示引文、页码和批注，点击不跳转，导出时照常导出并在页码后注明（锚点失效）。

### 5.4 章节划分

1. **PDF 大纲：** `doc.get_toc()` 非空且条目数 ≥ 3，直接使用；`source='outline'`。
2. **字号启发式：** 把 5.2 中的 `heading` 段落当章节标题；用字号和“数字编号前缀”（如 1、2.1）推断层级；至少识别出 3 个才采用；`source='heuristic'`。
3. **页范围兜底：** 每 5 页一章，标题为“第 a–b 页”；`source='pagerange'`。

每个段落归入其所在页位置最近的前一个章节；第一个章节之前的内容归入自动创建的“前言”章节。`page_end` 取到下一个同级或更高级章节起始页（含），最后一章到末页。

## 6 检索、问答与证据校验

### 6.1 范围解析

| 范围 | 候选段落 |
| --- | --- |
| selection | anchor 覆盖的段落（通常 1 段，跨段选择则为连续多段） |
| chapter | 当前章节及其全部子章节的段落，排除 `reference`；“当前章节”由阅读页码所在位置决定，选区存在时以选区所在章节为准 |
| paper | 全部段落，排除 `reference` |

提交时生成 `scope_label` 与 `scope_paragraph_ids` 快照并随回答保存。范围内候选段落为 0 时，后端返回 `422 SCOPE_UNAVAILABLE`，不创建回答、不调用模型（界面应已按 §9.7 置灰该范围）。

### 6.2 检索

- **短路。** 候选段落数 ≤ 8 时，全部作为模型输入，不检索。
- **BM25。** 否则在候选集内用 FTS5 `bm25()` 取 top 8；查询词来自问题（英文）或 `rewrite_query` 的输出。
- **中文问题。** 问题含中日韩字符时先调 `adapter.rewrite_query`，得到 3–8 个英文关键词。MockAdapter 的 `rewrite_query` 返回空列表，此时退化为：selection/chapter 取范围内前 8 段，paper 取前 8 段正文（通常含摘要）。这是 Mock 的已知局限，写入 README。
- **预算。** 每段传给模型的文本截断到 1500 字符；总输入 ≤ 8 段。
- 检索结果按论文顺序（`ord`）排列后传给模型，不按分数排序。

### 6.3 ModelAdapter 接口

```python
@dataclass
class Passage:
    paragraph_id: str
    page: int
    text: str

@dataclass
class EvidenceClaim:
    paragraph_id: str
    quote: str

@dataclass
class AnswerResult:
    text: str
    evidence: list[EvidenceClaim]

@dataclass
class RemoteDeletionResult:
    status: str              # 'pending' | 'confirmed' | 'failed'
    reference: str | None
    error: str | None = None

class ModelAdapter(Protocol):
    name: str                          # 'mock' / 'openai_compat'
    is_cloud: bool                     # mock=False，openai_compat=True（无论 base_url 指向哪里）
    model: str | None
    supports_remote_deletion: bool
    async def rewrite_query(self, question: str) -> list[str]: ...
    # kind: 'ask' | 'explain'；level: 'intro' | 'academic' | None（ask 为 None）；language: 'zh' | 'en'
    async def answer(self, question: str, passages: list[Passage], kind: str,
                     level: str | None, language: str) -> AnswerResult: ...
    async def translate(self, text: str, glossary: list[tuple[str, str]]) -> str: ...
    async def request_remote_deletion(self, paper_label: str) -> RemoteDeletionResult: ...
    async def check_remote_deletion(self, reference: str) -> RemoteDeletionResult: ...
```

真实适配器的提示词契约：系统提示要求模型只依据给定段落回答；回答语言按 `language` 参数（默认简体中文），解释的写法按 `level`（§9.7）；只输出 JSON，字段为 answer 与 evidence（元素含 paragraph\_id、quote）；quote 必须逐字摘自对应段落，≤ 300 字符。解析失败时重试 1 次；仍失败则按“无有效证据”处理，并把解析失败原因写入日志（不含论文正文）。

### 6.4 证据校验（“连续原文片段”的定义）

对模型返回的每条 `EvidenceClaim`：

1. `paragraph_id` 必须属于本次候选段落集合（不是整篇论文，是本次传给模型的集合）。
2. 对 `quote` 做与 5.2 第 4 条相同的规范化，得到 `q`；`len(q)` 必须在 12 到 400 字符之间。
3. `q` 必须是该段落 `norm_text` 的连续子串。
4. 通过后，把 `q` 的位置映射回 `paragraphs.text`，得到 `start_offset`/`end_offset`，`evidence.quote` 取 `text[start:end]`。映射实现不得依赖模型返回的字符串。
5. 同一段落内区间重叠的合并；最多保留 5 条，按段落顺序排列。

支持状态：有效条数 ≥ 1 且无被丢弃 → `supported`；有效 ≥ 1 且有被丢弃 → `partial`（记录 `dropped_evidence`，界面提示“有 N 条引用未通过校验，已隐藏”）；有效为 0 → `unsupported`。

`unsupported` 的界面规则：醒目显示“证据不足：未能在所选范围内找到可核验的原文依据”；模型回答文本默认折叠在“未经证据支持的模型回答（仅供参考）”之下；不显示任何引用卡。

### 6.5 MockAdapter 行为（确定性，离线）

- **`answer`。** 按传入顺序遍历段落，每段取最多 2 个“合格句子”（以 `.`、`?`、`!` 结尾的完整句子，长度 20–300 字符），全部段落合计最多 3 条 evidence；没有合格句子的段落跳过。回答文本由前缀、一句说明、被选句子的列表组成：

  | 场景 | 前缀 | 说明句 |
  | --- | --- | --- |
  | ask，zh | 【演示模式】 | 以下为所选范围内最相关的原文摘录： |
  | explain 入门，zh | 【演示模式·入门】 | 所选文本的要点： |
  | explain 学术，zh | 【演示模式·学术】 | 所选文本的要点： |
  | ask / explain，en | [Demo mode] / [Demo mode · Intro] / [Demo mode · Academic] | The following are the most relevant excerpts from the selected scope: |

  摘录的证据句不随级别与语言变化，永远是论文原文。
- **`translate`。** 返回“【演示译文】”加原文前 200 字符；会按词边界、不区分大小写，把术语表中的 `term_en` 替换为 `term_zh`，使术语统一的行为可被测试。不做真实翻译，界面也要明确标注为演示。
- **`rewrite_query`。** 返回空列表。
- **故障注入**（仅 `PB_PROVIDER=mock` 时生效，用于自动化测试）：问题或待翻译文本包含 `[[mock:invalid_evidence]]` → evidence 里放一条原文中不存在的引文；`[[mock:partial]]` → 一条有效加一条无效；`[[mock:slow]]` → 睡眠 5 秒后正常返回（可取消）；`[[mock:error]]` → 抛出异常。
- **`supports_remote_deletion`。** Mock 与 `openai_compat` 都为 False（Mock 从不发送内容；通用的 OpenAI 兼容接口没有统一的删除接口）。
- **FakeCloudAdapter。** 测试专用（`app/testing/fake_cloud.py`），`is_cloud=True`、`supports_remote_deletion=True`，`answer` 与 `translate` 行为同 Mock；远端删除结果（pending、confirmed、failed）可配置。只有 `PB_TEST_HOOKS=1` 且 `PB_PROVIDER=fake_cloud` 时才可启用，其行为由 `POST /api/_test/fake-cloud`（同样只在测试钩子下存在）设置，任何生产配置都不能打开它。

## 7 任务、授权与隐私

### 7.1 任务状态机

`queued → running → succeeded | failed | cancelled | superseded`。终态不再变化。

| 规则 | 说明 |
| --- | --- |
| 取消 | 对 queued/running 任务调用取消：取消异步任务，状态置 `cancelled`；已取消任务即使底层调用返回，也不得写入 answers、evidence、translations |
| 失败 | 模型异常、超时（60 秒）、授权被拒等置 `failed`，写 `error_code`（MODEL\_ERROR、MODEL\_TIMEOUT、CONSENT\_DENIED、PROVIDER\_NOT\_CONFIGURED、SERVER\_RESTARTED）和中文 `error_message` |
| 重试 | 只允许对 `failed`/`cancelled` 任务重试：创建新任务，`parent_job_id` 指向旧任务，`attempt` 加 1，复用旧任务的 payload（包括提交时的范围快照） |
| superseded | 提交 `explain`/`translate` 任务时，同 `dedupe_key` 且处于 queued/running 的旧任务置为 `superseded`，其结果丢弃。`ask` 不设 dedupe\_key，每次提问独立，互不取代 |
| dedupe\_key | explain：`explain:{paper_id}:{text_hash}:{level}:{language}`，不同级别或语言互不取代；选区 translate：`translate:{paper_id}:{text_hash}`；章节翻译（P1）：`translate:{paper_id}:{chapter_id}:zh`；全文翻译（P1）：`translate:{paper_id}:paper:zh` |

**7.1 补充规则（v1.2 追加，v1.3 合并）**

- **取消。** `ask`、`explain`、选区 `translate` 取消后不写任何结果。`import` 任务也可取消：回滚事务并清理临时目录，不改变任何已有数据（§9.6 I-1）。章节与全文翻译按段落逐条写入 `translations`：取消前已写入的段落保留，取消之后不再写入；任务状态仍是 `cancelled`，界面提示“已保留 N 段已完成的译文”。
- **重试。** 重试章节与全文翻译时，已有译文的段落默认跳过；请求带 `force:true` 才重新翻译。
- **进度。** 任务运行中持续更新 `stage`、`progress_current`、`progress_total`（§9.9）。
- **提供方记录。** 任务在调用适配器之前写 `jobs.provider`；适配器 `is_cloud` 为真时同时置 `sent_to_cloud=1`（授权被拒、未调用适配器的任务保持 0）。
- **删除论文。** 先取消该论文所有 queued/running 任务，再按 §9.9 删除；其 `jobs` 记录随论文删除。

### 7.2 执行器

进程内 asyncio 执行器，并发上限 2，其余排队。后端启动时把遗留的 queued/running 任务统一置为 `failed`（`SERVER_RESTARTED`）。前端对非终态任务每秒轮询 `GET /api/jobs/{id}`，终态后停止；轮询失败 3 次提示“与本地服务失去连接”。

### 7.3 提供方选择

`PB_PROVIDER=mock` 时全部 AI 功能走 MockAdapter，不触发授权。`PB_PROVIDER=openai_compat` 且三个配置变量齐全时走真实适配器；缺任一项时界面按 §9.7 禁用 AI 输入并显示“尚未配置模型，见设置”，后端仍以 `PROVIDER_NOT_CONFIGURED` 失败兜底。`PB_PROVIDER=fake_cloud` 仅在 `PB_TEST_HOOKS=1` 时可用（§6.5）。前端通过 `GET /api/settings/provider` 获知 `{name, is_cloud, configured, consent}`，不得拿到密钥。

### 7.4 云调用授权

- 仅 `is_cloud=true` 的提供方需要授权；Mock 永不弹窗。
- 提交任务前，若该提供方没有有效授权，前端弹出授权对话框，显示：提供方与模型名、本次将发送的范围标签、段落数与总字符数、“内容将发送到第三方服务”的明确提示。按钮：允许本次会话 / 始终允许 / 拒绝。
- 同意写入 `provider_consents`（`session` 在后端进程重启后失效，`always` 长期有效）；设置面板可撤销。
- 后端必须二次校验：`is_cloud` 且无授权时，任务直接失败为 `CONSENT_DENIED`，不能只依赖前端弹窗。
- 拒绝授权后：阅读、搜索、证据回跳、笔记、导出完全可用；AI 按钮保持可点，但显示“需要授权”。

### 7.5 本地数据与日志

论文与笔记只存本地。日志默认只记录事件、错误码、耗时和字符数，不记录论文正文、问题全文或模型回答。后端只绑定 `127.0.0.1`；CORS 只允许 `http://127.0.0.1:8765` 和 `http://localhost:5173`（以及 `127.0.0.1:5173`）。上传限制由后端用流式读取强制，不能只依赖前端。

## 8 后端 API

通用约定：前缀 `/api`；JSON UTF-8；创建任务的接口一律返回 `202 {job_id}`；错误统一为 `{error:{code,message,details}}`（参数不合法为 `422 VALIDATION`，论文不存在为 `404 PAPER_NOT_FOUND`）。任务对象：`{id, kind, status, progress_text, result, error, attempt, parent_job_id}`。`result` 的内容：import → `{paper_id, already_imported}`；ask/explain → `{answer_id}`；选区 translate → `{text, demo}`。

**anchor 的补充字段。** 选区可能跨段，anchor 另含 `paragraph_ids`（按顺序，单段时仅一项）；跨段时 `char_start` 相对第一段，`char_end` 相对最后一段，`paragraph_id` 取第一段。

| 方法与路径 | 请求 | 响应与说明 |
| --- | --- | --- |
| `GET /api/health` | 无 | `{ok, fts5, provider}` |
| `POST /api/papers/import` | multipart，字段 `file` | `202 {job_id}`；流式读取并在超限时中止 |
| `GET /api/papers` | 无 | 论文列表（id、标题、页数、是否当前、导入时间） |
| `GET /api/papers/current` | 无 | 当前论文 + 章节树 + 阅读位置；没有当前论文返回 `{paper:null}` |
| `POST /api/papers/{id}/open` | 无 | 设为当前论文 |
| `DELETE /api/papers/{id}` | 无 | 删除论文、数据与文件 |
| `GET /api/papers/{id}/file` | 无 | 原始 PDF，必须支持 Range |
| `GET /api/papers/{id}/paragraphs` | 查询参数 `page` | 该页段落：id、ord、chapter\_id、kind、has\_formula、text、bboxes |
| `GET /api/papers/{id}/search` | `q`、`limit`（默认 50） | 命中列表：paragraph\_id、page、chapter\_id、片段与高亮区间；q 须先转义 FTS 操作符 |
| `POST /api/papers/{id}/anchors/resolve` | `{page, text, prefix, suffix}` | anchor；按 5.3 的第 2、3 步在后端定位，找不到返回 `404 ANCHOR_NOT_FOUND` |
| `PUT /api/papers/{id}/reading-session` | `{page, scroll_ratio, scale}` | 204 |
| `POST /api/papers/{id}/ask` | `{question, scope_type, anchor?, chapter_id?}` | 任务；question 1–2000 字符；selection 必须带 anchor，chapter 必须带 chapter\_id |
| `POST /api/papers/{id}/explain` | `{anchor}` | 任务（kind=explain，问题固定为“解释所选文本”） |
| `POST /api/papers/{id}/translate` | `{anchor}`；P1 另支持 `{chapter_id}` | 任务 |
| `GET /api/papers/{id}/answers` | 无 | 回答列表，新的在前，含证据 |
| `GET /api/answers/{id}` | 无 | 单条回答与证据（含每条证据的 page、quote、paragraph\_id、offset） |
| `GET /api/jobs/{id}` | 无 | 任务对象 |
| `POST /api/jobs/{id}/cancel` | 无 | 任务对象；终态任务返回 409 `JOB_ALREADY_FINISHED` |
| `POST /api/jobs/{id}/retry` | 无 | 新任务 `202 {job_id}`；非 failed/cancelled 返回 409 |
| `GET /api/papers/{id}/notes` | 无 | 笔记列表，按页码与创建时间排序，含 `anchor_valid` |
| `POST /api/papers/{id}/notes` | `{anchor, assist_text?, assist_kind?, assist_ref?, annotation?}` | 笔记；`quote` 与 `page` 由后端从 anchor 取得 |
| `PATCH /api/notes/{id}` | `{annotation?}` | 引文与辅助内容创建后不可改，只允许改批注 |
| `DELETE /api/notes/{id}` | 无 | 204 |
| `GET /api/papers/{id}/notes/export.md` | 无 | `text/markdown; charset=utf-8`，`Content-Disposition: attachment` |
| `GET /api/settings/provider` | 无 | `{name, is_cloud, model, configured, consent}`，不含密钥 |
| `POST /api/settings/consent` | `{provider, mode}` | 204 |
| `DELETE /api/settings/consent/{provider}` | 无 | 204 |
| `GET/POST /api/papers/{id}/glossary`、`PATCH/DELETE /api/glossary/{id}` | P1 | 术语增删改查 |
| `GET /api/papers/{id}/translations` | P1，`chapter_id` | 该章节已有译文与警告 |

### 8.1 API 增量（并入第 8 章；与上表冲突时以本节为准）

| 方法与路径 | 变化 |
| --- | --- |
| `POST /api/papers/{id}/ask` | 新增 `answer_language`（`zh` 默认，或 `en`）；范围不可用返回 `422 SCOPE_UNAVAILABLE` |
| `POST /api/papers/{id}/explain` | 新增 `level`（`intro` 默认，或 `academic`）与 `answer_language` |
| `POST /api/papers/{id}/translate` | 请求体为 `{anchor}`、`{chapter_id}`、`{scope:'paper'}` 三选一，可带 `force`；章节与全文翻译属于 P1，P0 只实现 `anchor`。选区翻译任务的 `result` 为 `{text, demo, provider, scope_label}` |
| `GET /api/papers/{id}/scopes` | 查询参数 `chapter_id`、`selection`（`none`、`unresolved`、`ok`）、`paragraph_ids`（`selection=ok` 时，逗号分隔）。返回见下方示例，前端据此置灰并显示原因，随阅读位置与选区变化刷新（防抖 200 ms） |
| 任务对象 | 增加 `stage`、`progress_current`、`progress_total` |
| `POST /api/papers/{id}/notes` | 请求增加 `assist_meta?: {scope_type, scope_label, level, language, provider, demo}`。带 `assist_ref` 时，辅助内容与范围字段一律由后端从该回答复制，忽略客户端提交值；不带 `assist_ref`（选区翻译）时用 `assist_meta` 并要求 `assist_kind='translation'`。无辅助内容时这些字段全为空 |
| `PATCH /api/notes/{id}` | 只接受 `annotation`（≤ 5000 字符，超出为 `422 VALIDATION`）；带其它字段一律 `422 VALIDATION` |
| `DELETE /api/papers/{id}` | 先取消该论文的任务，再按 §9.9 删除；返回 `{deletion_id, remote_status}`；论文曾发送给云端提供方时 `remote_status` 为 `pending`、`confirmed` 或 `failed`，否则为 `not_applicable`。删除的是当前论文时，`GET /api/papers/current` 此后返回 `{paper:null}` |
| `GET /api/deletions`、`GET /api/deletions/{id}` | 删除记录列表与详情；读取时，`pending` 的记录会向提供方查询一次最新状态 |
| `POST /api/deletions/{id}/retry` | 只允许对 `remote_status=failed` 的记录重试远端删除，`attempt` 加 1；其它状态返回 409 |
| `POST /api/papers/import` | 同一文件已导入但磁盘上的 PDF 缺失时，补回文件并返回 `{already_imported:true, file_restored:true}` |
| `GET /api/papers/{id}/file` | 文件缺失返回 `409 PAPER_FILE_MISSING`；`GET /api/papers/current` 的论文对象带 `file_missing` 字段 |

`scopes` 响应示例：

```json
{
  "selection": {"available": false, "reason": "请先在原文中选择文本", "paragraph_count": 0, "label": null},
  "chapter":   {"available": true,  "reason": null, "paragraph_count": 23, "label": "当前章节：2 Method（p4–8）"},
  "paper":     {"available": true,  "reason": null, "paragraph_count": 140, "label": "全文"},
  "provider":  {"ready": true, "reason": null}
}
```

新增错误码：`SCOPE_UNAVAILABLE`（422，`details.reason` 说明原因）、`PAPER_FILE_MISSING`（409）、`DELETION_NOT_FOUND`（404）。

## 9 前端规格

### 9.1 布局

顶栏：论文标题、论文列表、导入按钮、页码输入（当前页 / 总页数）、缩放控件、搜索框、设置（提供方、授权、单键快捷键开关、数据与删除）。主体三栏，布局、断点与折叠规则以 §9.6 为准：

- **左栏**（三个标签：目录 / 搜索结果 / 笔记）。
- **中栏**：PDF 连续滚动阅读区，始终是视觉中心。
- **右栏·助手**（两个标签：问答 / 译文；译文标签的章节与全文翻译在 P1）。顶部是解释级别、回答语言、范围选择器（§9.7），底部是提问输入框。

选中文本后，在选区附近出现工具条：解释、提问、翻译、保存。没有论文时，中栏显示大号导入区（拖拽或点击选择文件，两种方式等价），并显示 5.1 中各错误码对应的中文提示。

界面固定简体中文。样式用 CSS 变量，支持 `prefers-color-scheme`；不加载任何外部字体或脚本。

### 9.2 阅读器

- **渲染。** PDF.js 连续滚动，只渲染可视页及前后各 1 页，每页 canvas + 文本层。PDF.js 的 worker 与 `cmaps`、`standard_fonts` 必须打包进本地静态资源（断网要能渲染），禁止使用 CDN 地址。
- **缩放。** 50%–300%，另有“适应宽度”；缩放后保持视口中心所在位置不变。
- **位置保存。** 页码、页内滚动比例、缩放变化后防抖 500 ms 调用 `PUT reading-session`，页面关闭时用 `fetch` 的 `keepalive` 补发一次。打开论文时先设缩放，再滚动到保存的位置。
- **证据回跳。** 点击证据卡的“在原文中查看”：先记录返回位置（页、滚动比例、缩放）；滚动到证据所在页并使证据居中；高亮分两层——先给段落的行矩形（`bboxes`）淡色底，再在文本层里找到引文对应的 span 区间加强高亮；文本层匹配失败时只保留段落级高亮。同时出现“返回原位置”按钮（快捷键 `Alt+←`），点击后恢复页码、滚动比例和缩放，并清除高亮。
- **选区。** 监听文本层的选择变化，取 `selection.toString()`、页码和前后各 ≤ 32 字符的上下文，调用 `anchors/resolve`；未能定位时工具条里的“提问”“保存”不可用并提示“无法定位所选文本，请重新选择”。
- **选区标记。** 选区被提问、解释或翻译任务引用期间，应用在 PDF 上自绘持久的选区标记（`.pb-selection-mark`，不依赖浏览器原生选区，点击别处不会让它消失），任务卡显示选中文本前 40 字符；用户点击阅读区空白处、按 `Esc` 或做出新选择时清除。
- **公式段落。** `has_formula` 的段落在文本层上叠加小的警告角标（P1 用于翻译警告，P0 只需在选区含公式时在工具条提示“包含公式，AI 结果可能不准确”）。

### 9.3 范围选择器

提问输入框上方有单选组：选中文本 / 当前章节 / 全文。

- 默认值：有选区时是“选中文本”，否则是“当前章节”。无选区时“选中文本”置灰。
- 选择器下方一行预览本次范围，例如“当前章节：2 Method（p4–7，共 23 段）”。
- “当前章节”由阅读位置推断：视口中线所在页的第一个段落所属章节（有选区时取选区所在章节）。
- 提交时把范围快照随请求发出；回答卡永久显示当时的范围标签。之后切换选择器不影响任何已有回答。

### 9.4 回答卡与证据卡

- **回答卡。** 依次显示：范围标签、问题、“AI 生成”标签与回答文本、支持状态徽标（文字 + 图标：已有证据 / 部分证据已隐藏 / 证据不足）、证据卡列表、“保存为笔记”。使用 Mock 时每张卡都带“演示模式”徽标。
- **证据卡。** 页码（p.N）、引文原文、“在原文中查看”。引文用引用样式（左侧竖线、原文字体），AI 内容用带底色的区块，两者视觉上必须一眼可分。
- **任务状态条。** 排队中 / 生成中（带取消按钮）/ 失败（原因 + 重试）/ 已取消（重试）/ 已被新请求取代（灰显，不可操作）。状态变化通过 `aria-live=polite` 区域播报。
- `unsupported` 的展示见 6.4。

### 9.5 键盘与无障碍

键盘完成全流程的方式：段落可聚焦。所有全局快捷键都 `preventDefault`，并且每个快捷键都有可点击、可 Tab 到达的等价控件（按钮或标签），不能只靠快捷键完成任何操作。

| 操作 | 按键 | 生效条件 |
| --- | --- | --- |
| 聚焦搜索框 | `/` | 单键：仅当焦点在阅读区或页面主体（不在输入控件内）时生效 |
| 在阅读区内移动到下一个 / 上一个段落 | `J` / `K` | 单键：仅当阅读区有焦点时生效；段落获得焦点框，滚动跟随 |
| 选中当前聚焦段落并打开工具条 | `Enter` | 焦点在段落上 |
| 工具条内移动 / 触发 / 关闭 | 方向键 / `Enter` / `Esc` | 工具条打开时 |
| 跳转页码 | `Ctrl/Cmd+G`，输入页码后回车 | 全局 |
| 放大 / 缩小 | `Alt+=` / `Alt+-` | 全局 |
| 切换左栏标签 | `Alt+1`（目录）`Alt+2`（搜索）`Alt+3`（笔记） | 全局；标签本身也可点击 |
| 折叠 / 展开左栏、助手 | `Alt+[` / `Alt+]` | 全局；折叠按钮本身也可点击 |
| 聚焦提问框 | `Alt+Q` | 全局 |
| 返回跳转前的位置 | `Alt+←` | 全局；必须阻止浏览器的“后退”，且“返回原位置”按钮可聚焦 |

**单键快捷键开关。** 设置面板提供“启用单键快捷键”（localStorage 键 `pb:single-key`，默认开）。关闭后 `/`、`J`、`K` 失效，其余快捷键不受影响（WCAG 2.1.4）。

**其余要求**

- 所有可交互元素有可见焦点框（2 px，与背景对比度 ≥ 3:1）和无障碍名称；可点击目标不小于 24×24 CSS px。
- 焦点不被遮挡：滚动到焦点元素时给顶栏高度加 8 px 的 `scroll-padding-top`；选区工具条不得盖住已聚焦的元素（上方空间不足时放到选区下方）。
- 对话框做焦点陷阱并支持 `Esc`，关闭后焦点回到触发它的控件；有 `role=dialog` 与 `aria-modal`。
- 文字对比度 ≥ 4.5:1，图标与控件边界 ≥ 3:1；浅色与深色主题都要满足。状态不单靠颜色表达，必须有文字或图标。
- 错误信息用文字说明原因与下一步，页码输入等行内错误用 `role=alert`；状态变化用 `aria-live=polite` 区域播报。
- 关键信息（范围禁用原因、错误原因）常驻可见，不放在悬浮提示里；若仍有悬浮提示，必须可用 `Esc` 关闭、可悬停、不自动消失。
- 页首提供“跳到阅读区”链接（键盘聚焦时才可见）。尊重 `prefers-reduced-motion`。

**200% 缩放与重排。** 以 1280 px 宽的窗口、浏览器缩放 200%（有效宽度 640 CSS px）为基准：整页不出现横向滚动；左栏与右栏改为抽屉，由顶栏按钮开合；选区工具条仍完整可见可操作；PDF 区域允许在自身容器内横向滚动。在 320 CSS px（等效 400% 缩放）下，除 PDF 区域外不得出现二维滚动（WCAG 1.4.10）。逐条对照见 §12.4.1。

### 9.6 阅读工作区：布局、折叠、降级与异常规则（v1.2，覆盖 9.1 的布局描述）

**三栏布局与断点**

| 窗口宽度 | 布局 |
| --- | --- |
| ≥ 1280 px | 左栏 260 px，中栏自适应（≥ 480 px），右栏（助手）360 px，三栏并排 |
| 960–1279 px | 左栏并排；助手默认折叠，展开时覆盖在中栏右侧 |
| < 960 px（含 200% 缩放） | 左右栏都是抽屉，由顶栏按钮开合；抽屉打开时中栏保持不动 |

**折叠规则**

- 左栏与助手各有一个折叠按钮（带 `aria-expanded`，名称为“折叠目录栏 / 展开目录栏”“折叠助手 / 展开助手”），快捷键分别是 `Alt+[` 与 `Alt+]`。
- 折叠只是隐藏，不卸载内容：阅读区滚动位置、助手里的输入草稿、已展开的笔记卡、搜索结果全部保留。
- 折叠状态与左栏当前标签写入 localStorage（键 `pb:layout`），刷新后恢复。
- 助手折叠时若有任务运行、完成或失败，折叠按钮上显示文字角标（“1 进行中”“新回答”“失败”），不自动展开，也不抢走焦点。
- 栏宽变化导致中栏宽度改变时：“适应宽度”模式重新排版，其余缩放模式只调整容器；阅读位置（页与比例）保持不变。

**无目录时的降级与提示**

- 目录面板标题栏显示章节来源标记：“PDF 目录”（`outline`）、“按标题识别”（`heuristic`）、“按页范围划分”（`pagerange`）。
- 后两种来源下，标记下方多一行说明：“未找到 PDF 目录，已按章节标题（或页范围）生成，章节边界可能不准确”。
- 三种来源下目录都可点击跳转，“当前章节”范围都可用。`pagerange` 的章节名是“第 a–b 页”，不得伪装成真实章节标题；`heuristic` 的条目前带“识别”小标签，不单靠颜色区分。

**数据保护不变量**

1. **I-1 导入失败不改动任何数据。** 导入的任何失败（所有错误码、导入中取消、后端异常）都不得改变当前论文，不得删除或修改已有的论文、笔记、回答、译文、阅读位置与草稿。导入先写临时目录和事务，全部成功后才提交并移动文件。
2. **I-2 导航失败只提示。** 页码非法、章节定位失败、搜索失败、锚点失效、某页渲染失败，都只显示提示并停留在原位置；失败的导航不得触发阅读位置保存。
3. **I-3 删除只来自用户的明确确认。** 删除论文是唯一会删除笔记的操作，且必须经过确认对话框（§9.9）。
4. **I-4 后端不可用不丢草稿。** 前端草稿存在 localStorage，后端恢复后可继续保存。

**异常处理表**

| 场景 | 系统行为 | 不得发生 |
| --- | --- | --- |
| 导入失败或导入中取消 | 保持原当前论文；对话框显示中文原因并可重新选文件；清理临时文件与未提交的事务 | 删除或修改任何已有数据 |
| 导入已存在的同一文件 | 打开已有论文并提示“该论文已导入” | 产生重复记录、清空笔记 |
| 页码非法 | 输入框下提示“页码须在 1–N 之间”，留在当前位置 | 跳到首页或末页；写入新的阅读位置 |
| 目录条目指向无效页 | 提示“无法定位该章节”，保持当前位置 | 报错白屏 |
| 搜索无结果或搜索请求失败 | 无结果：显示“没有找到相关内容”；失败：显示原因与重试按钮；保留上一次的结果 | 清空目录、改变阅读位置 |
| 某一页渲染失败 | 该页显示占位“此页渲染失败”和重试按钮，其余页正常；该页的文本层不可用时，选区与证据高亮退化为页码提示 | 整个阅读器崩溃 |
| 原始 PDF 文件缺失（`file_missing`） | 阅读区显示“原始 PDF 文件已丢失，重新导入同一文件即可恢复”；笔记、已有回答、导出仍可用；证据卡仍显示页码与引文，“在原文中查看”置灰并说明原因 | 删除笔记、隐藏已有数据 |
| 本地后端不可用 | 顶部横幅“与本地服务失去连接，正在重试”，每 5 秒重试；已渲染的页面保持可读；写操作失败时草稿留在本地 | 丢草稿、静默失败 |
| 阅读位置保存失败 | 静默重试 3 次，之后不再提示，不影响阅读 | 弹窗打断阅读 |

### 9.7 AI 交互补充（v1.2）

**助手顶部控件**，从上到下：解释级别（入门 / 学术，分段控件）、回答语言（简体中文 / English，下拉）、范围选择器（9.3）。三项选择写入 localStorage（键 `pb:ai-prefs`），默认“入门”与“简体中文”。

| 解释级别 | 读者与写法 | 长度上限 |
| --- | --- | --- |
| 入门 | 读者是刚接触该领域的大学生：用日常语言，不假设背景；术语首次出现时附一句释义；不引入论文以外的结论 | 200 字 |
| 学术 | 读者是同领域的研究者：保留专业术语；说明该段的作用、方法假设、与前后文的关系，并指出局限 | 350 字 |

- 级别只作用于“解释”；“提问”只受回答语言影响。真实适配器把 `level` 与 `language` 写进系统提示，并重申“引文必须是原文逐字摘录，与回答语言无关”。
- **回答语言** 影响回答与解释的正文，不影响证据引文（永远是英文原文）和界面语言；选区翻译的目标固定为简体中文。
- 同一选区可以同时存在入门与学术两条解释；同级别同语言重复提交才会取代旧任务（§7.1 追加）。

**翻译范围**（右栏“译文”标签）：选中文本（P0）、当前章节（P1）、全文（P1）。

- 全文翻译按章节顺序执行，跳过 `reference` 段落；开始前弹出确认框，显示段落数与字符数。提供方为云端且字符数 > 50000 时，即使已授权也要再确认一次。
- 译文逐段落写入，任务可取消；已译段落保留并在重试时跳过（§7.1 追加）。
- 每段译文都显示原文页码“p.N”，点击回到原文对应段落；解释卡与选区翻译卡显示所选文本所在页码。

**术语统一**

1. 术语表（P1 界面）的条目随每次翻译，以及回答语言为中文的解释与提问，作为提示传给模型。
2. 译后检查：原文按词边界匹配到某个 `term_en`，而译文不含对应的 `term_zh` 时，写入该段 `term_issues`，译文状态记为 `low_confidence`，警告文本“术语未统一：{term\_en} → {term\_zh}”，并提供“按术语表重译该段”（等同 `force`）。
3. 同一翻译任务内，术语表中的同一个 `term_en` 不得出现两种译名，检查方法同第 2 条。

**范围可用性：上下文不可用时禁用相应范围**

| 范围 | 禁用条件 | 界面文案 |
| --- | --- | --- |
| 选中文本 | 没有选区；选区未能定位 | “请先在原文中选择文本”；“无法定位所选文本，请重新选择” |
| 当前章节 | 章节内没有非参考文献的正文段落（没有 `body`、`formula`、`caption`） | “当前章节没有可用正文” |
| 全文 | 论文没有正文段落 | “论文没有可用正文” |
| 全部范围 | 提供方未配置（`openai_compat` 缺配置） | 输入区禁用，显示“尚未配置模型，见设置” |

- 禁用项保持可聚焦（`aria-disabled=true`），原因文字常驻可见，不能只放在悬浮提示里。
- 默认范围自动落到第一个可用项；三个范围都不可用时提交按钮禁用。
- 可用性由 `GET /api/papers/{id}/scopes` 提供，随阅读位置与选区变化刷新（防抖 200 ms）。这与 §7.3 一致；后端仍以 `PROVIDER_NOT_CONFIGURED` 兜底。
- 授权被拒的情形不变：AI 按钮可点，显示“需要授权”（7.4）。

### 9.8 笔记生命周期（v1.2）

| 环节 | 规则 |
| --- | --- |
| 创建 | 来源：选区工具条“保存”、回答卡与证据卡“保存为笔记”、解释与翻译结果“保存”。创建后笔记卡展开，批注框获得焦点。引文来自选区原文；辅助内容与它的使用范围（范围、级别、语言、提供方、是否演示）在此刻复制进笔记 |
| 字段 | **引文**只读，用原文样式，带锁图标和“原文引文，不可编辑”说明，不是可输入控件；**AI 辅助内容**只读，带“AI 生成”标签与使用范围行；**批注**可编辑，≤ 5000 字符 |
| 重新打开 | 点击笔记标题或“定位”按钮：按 5.3 重新定位，滚动到来源并高亮引文，同时记录返回位置（§9.10）；笔记卡显示页码与章节。定位失败显示“锚点失效”，不跳转 |
| 编辑批注 | 输入即写入本地草稿（localStorage 键 `pb:draft:note:{id}`，防抖 300 ms）；点“保存”才调用 `PATCH`，成功后清草稿；失败时保留草稿并提示重试 |
| 放弃保护 | 有未保存变更时，关闭卡片、切换到另一条笔记、切换左栏标签、跳转（目录、搜索、证据）、导入、删除论文，都先弹确认框：\[继续编辑\] \[放弃修改\] \[保存并离开\]，默认焦点在“继续编辑”。刷新或关闭页面用 `beforeunload`；刷新后草稿恢复并提示“已恢复上次未保存的批注” |
| 删除 | 删除按钮先弹确认框：显示页码与引文前 40 字，文案“删除后无法恢复”，按钮 \[取消\] \[删除\]，默认焦点在“取消”。确认后删除，焦点移到相邻笔记（没有则回到“笔记”标签），`aria-live` 播报“已删除 1 条笔记”。该笔记有未保存草稿时，确认文案说明会一并清除 |
| 导出 | 先弹“笔记预览”（§9.10 S4），确认后才下载；导出内容保留辅助内容的使用范围（§10.1） |

### 9.9 任务进度、草稿保留与删除状态（v1.2）

**进度**

| 任务 | `stage` 取值 | 进度 |
| --- | --- | --- |
| import | validating、parsing、chaptering、indexing | `parsing` 阶段为已处理页 / 总页数，其余不确定 |
| ask、explain | retrieving、generating、validating | 不确定，显示阶段中文名 |
| translate（选区） | generating | 不确定 |
| translate（章节、全文） | translating | 已处理段落 / 总段落；已有译文而被跳过的段落计入 |

- 进度确定时用 `role=progressbar` 并带 `aria-valuenow`、`aria-valuemin`、`aria-valuemax`，并有文字“正在解析页面 38 / 120”；不确定时显示阶段名并设 `aria-busy`。
- 阶段变化通过 `aria-live=polite` 播报；同一阶段超过 10 秒，追加“仍在处理，可以取消”。

**草稿与阅读位置的保留。** 任务失败、取消、被取代、授权被拒、后端重启、删除失败时，不得清除：提问输入框内容、批注草稿、阅读位置与缩放、范围/级别/语言的选择。具体做法：

- 提交成功（收到 202）后，问题立即移入任务卡，输入框清空；任务卡保存问题与范围快照。
- 任务失败或取消时，任务卡提供“编辑后重试”：把问题、范围快照、级别、语言放回输入框，用户可修改后重新提交，不需要重新输入。

**删除状态（论文）。** 删除分本地与云端两层。

| 状态 | 含义 | 界面文字 | 可操作 |
| --- | --- | --- | --- |
| `local_cleared` | 本机的论文、笔记、回答、译文与文件已清除 | 本地已清除 | 无，不可恢复 |
| `pending` | 已向云端提供方发出删除请求，尚未确认 | 云端删除待确认 | 刷新状态 |
| `confirmed` | 提供方确认已删除 | 云端已确认删除 | 无 |
| `failed` | 云端删除失败 | 云端删除失败，并显示原因 | 重试 |
| `not_applicable` | 内容从未发送到云端，或提供方不提供删除接口 | 无需云端删除 / 提供方未提供删除接口 | 无 |

流程：

1. 用户在确认框中确认。确认框列出将清除的内容（论文文件、章节与段落、笔记数、回答数、译文数），并说明“是否曾发送到云端提供方”。
2. 先取消该论文所有 queued/running 任务；把 `papers/{paper_id}/` 目录原子改名为 `papers/.trash-{paper_id}`；然后在同一事务内删除本地数据（含 `jobs`）并写入 `deletion_requests`（本地状态 `local_cleared`）；事务提交后删除 `.trash-*` 目录，删除失败则在下次启动时清理。若当前论文被删除，当前论文置空，中栏显示导入区。
3. 若该论文存在 `jobs.sent_to_cloud=1` 的任务（内容曾发送给云端提供方，提供方取最近一次的 `jobs.provider`），且适配器 `supports_remote_deletion` 为真，调用 `request_remote_deletion`，结果写入 `remote_status`；否则记为 `not_applicable`，并说明原因（从未发送，或提供方未提供删除接口）。
4. `pending` 记录在应用启动时和打开“设置 → 数据与删除”面板时各查询一次，之后每 30 秒查询一次，最多 20 次；仍未确认则保持 `pending` 并提示手动刷新。
5. `failed` 可重试，重试只重发远端请求。本地清除不依赖远端结果，也不会因远端失败而回滚。

**界面：** “设置 → 数据与删除”面板按时间倒序列出删除记录，每条显示论文标题快照、本地状态与云端状态，状态用文字与图标表达，不单靠颜色。

### 9.10 界面验收基线（v1.2，v1.3 修订）

**截图基线的固定条件。** 视口 1440×900、DPR 1、浅色主题、Mock 提供方；后端 `PB_FIXED_NOW=2026-11-24T10:00:00Z`，前端 `page.clock.setFixedTime('2026-11-24T10:00:00Z')`；开启 `prefers-reduced-motion`；等待 `document.fonts.ready` 后截图；用 `toHaveScreenshot`，`maxDiffPixelRatio` 为 0.01；进度条等动态区域用 `mask` 遮盖。基线图存放在 `frontend/e2e/__screenshots__/`，更新命令 `make e2e-baseline`，只允许在界面有意变更时更新，并在 `PROGRESS.md` 记录原因。因为字体随系统而异，基线只在同一操作系统与同一 Playwright 版本内比对；换机器时重新生成基线并在 `DECISIONS.md` 记录。

| 编号 | 界面 | 固定状态 | 必须可见的元素 | 里程碑 |
| --- | --- | --- | --- | --- |
| T-70 | S1 阅读工作区 | 导入 `paper_outline.pdf`；第 5 页、缩放 100%、目录展开并高亮“2.1 Encoder”、助手展开且为空态、无选区 | 顶栏全部控件；目录来源标记“PDF 目录”；PDF 页；助手空态说明；范围选择器（“选中文本”置灰并带原因文字）；级别与语言控件 | M5 |
| T-71 | S2 范围问答 | 选中第 5 页 2.1 首段并以“选中文本”范围提问，回答为 `supported`，有 2 条证据（Mock 每段最多取 2 句） | 范围标签；“AI 生成”标签；演示模式徽标；支持状态徽标；证据卡（页码、引文、“在原文中查看”）；仍可见的选区标记 | M5 |
| T-72 | S4 笔记预览 | 笔记标签含 3 条笔记（一条锚点失效、一条带回答辅助内容、一条无辅助内容），已打开导出预览 | 笔记列表；锚点失效提示；预览对话框（渲染视图与原始 Markdown 切换）、文件名、笔记数、\[导出\] \[取消\]；预览内容与下载文件字节一致 | M5 |
| T-P1-10 | S3 双语对照 | Method 章节翻译完成（P1，用 stub 适配器），含一个公式段与一个术语未统一的段落 | 英文与中文逐段对照；每段 p.N；公式警告角标；术语警告；联动高亮 | M6 |

笔记预览的种子数据由测试通过 API 创建（锚点失效的笔记用 `PB_TEST_HOOKS` 下的接口改坏其 `text_hash` 与引文）。

**位置恢复（T-73，交互验收对象）**

1. 目录、搜索结果、证据卡、笔记定位、页码输入这几类跳转，在执行前记录返回位置 `{page, scroll_ratio, scale}`。跳转后出现“返回原位置”按钮（`Alt+←`）。连续多次跳转时只保留最初那次的位置，直到用户点击返回、按 `Esc`、手动滚动超过一页，或关闭该按钮。
2. 返回后：页码、页内滚动比例（误差 ≤ 0.02）、缩放恢复；高亮清除；焦点回到触发跳转的控件。
3. 非跳转类操作——折叠或展开栏、切换标签、打开或关闭对话框、任务完成——不得改变阅读区的滚动位置与缩放。
4. 刷新后恢复到最后的阅读位置（T-14）；返回位置本身不跨刷新保留。

## 10 Markdown 导出格式

接口：`GET /api/papers/{id}/notes/export.md`；前端“导出”按钮用浏览器下载保存，文件名为 `{论文标题（去掉非法字符，最长 60 字符）}-notes.md`。

结构：

```markdown
---
paper: '论文标题'
sha256: '文件哈希'
pages: 12
exported_at: '2026-11-24T10:00:00Z'
notes: 3
---

# 阅读笔记：论文标题

## 1. 第 5 页 · 2.1 Encoder

> 原文引文（多行引文每行都加 > 前缀）

**AI 辅助（解释 · 演示模式 · 2026-11-24）**

使用范围：选中文本 · 第 5 页 ｜ 级别：入门 ｜ 回答语言：简体中文 ｜ 提供方：演示模式

辅助内容文本

依据：
- p.5：「证据引文原文」

**我的批注**

批注文本
```

规则：

- 编码 UTF-8（无 BOM），换行 LF，必须完整保留中文、emoji 与引文中的特殊字符。
- 笔记按页码、再按创建时间排序，序号连续。
- 章节名取笔记锚点所在章节；锚点失效时写“第 5 页（锚点失效）”。
- 没有辅助内容的笔记不输出“AI 辅助”一节（含“使用范围”行）；没有批注的不输出“我的批注”一节。
- 只有 `assist_kind='answer'` 且 `assist_ref` 指向存在的回答时，才输出“依据”列表（取该回答的证据，页码与引文来自 `evidence` 表）。
- “AI 辅助”标题里的提供方如果是 Mock，写“演示模式”。
- 引文只来自 `notes.quote`，绝不混入 AI 内容。
- 零条笔记时仍导出有效文件：frontmatter 的 `notes: 0`，正文写“暂无笔记”。

### 10.1 辅助内容的使用范围（v1.3 补写）

“使用范围”行告诉读者这段 AI 内容是在什么条件下生成的，导出后仍可核对。字段全部取自笔记创建时复制的快照（`assist_*` 列），不随来源回答之后的变化而变，也不从当前界面选择中推断。

| 来源列 | 输出文字 |
| --- | --- |
| `assist_kind` | 标题中的类型：`explain` → 解释，`answer` → 问答，`translation` → 翻译 |
| `assist_scope_type` + `assist_scope_label` | “使用范围：”后的内容。`selection` → “选中文本 · 第 N 页”，`chapter` → “当前章节 · {章节名}（pA–B）”，`paper` → “全文” |
| `assist_level` | “级别：入门 / 学术”，仅 explain 有 |
| `assist_language` | “回答语言：简体中文 / English” |
| `assist_provider` + `assist_demo` | “提供方：{名称}”；演示模式写“提供方：演示模式” |

- 各项之间用全角竖线 `｜` 分隔；取值为空的项整项省略，不留空分隔。
- 选区翻译的辅助内容没有级别，语言固定为简体中文；范围为“选中文本 · 第 N 页”。
- 使用范围行位于“AI 辅助”标题之下、辅助内容之上；辅助内容本身不加引用符号 `>`，以免被误认为原文引文（解析器只把 `>` 开头的行当作引文）。
- 导出预览（§9.8）展示的内容与下载文件字节一致；用户确认前不下载。

## 11 里程碑

按顺序执行。每个里程碑的“退出条件”全部满足后才能进入下一个；用到的测试编号见 §12.2。

| 里程碑 | 要做的事 | 退出条件 |
| --- | --- | --- |
| M0 脚手架 | 仓库结构、Makefile、`.env.example`；FastAPI 启动、`/api/health`、FTS5 检查、`clock.py`；`schema.sql`（含全部列与 `deletion_requests`）与数据库初始化；Vite + React + TS 空应用与 `/api` 代理；`gen_fixtures.py`（含章节页码表，§12.1）；测试钩子骨架；pytest、Vitest、Playwright 能跑通一个冒烟用例 | `make setup && make fixtures && make test` 全绿；`make fixtures` 两次运行产物哈希相同；`make dev` 后首页显示导入区；`/api/health` 返回 `ok:true, fts5:true` |
| M1 导入与解析 | `validate/extract/chapters/anchors/normalize`；import 任务（含 `stage`、parsing 阶段进度、临时目录加事务、可取消）；论文接口（列表、当前、打开、删除的本地部分与 `deletion_requests`、文件 Range、paragraphs、search）；导入对话框与论文列表；错误码提示 | T-01 至 T-09；T-53 的后端部分（导入失败不改动数据） |
| M2 阅读器与工作区 | PDF.js 连续滚动与本地资源；目录及来源标记与降级提示；页码跳转；缩放；搜索面板；阅读位置保存与恢复；选区 → `anchors/resolve`；三栏布局、断点、折叠与 `pb:layout`；导航失败、渲染失败、文件缺失、后端不可用的异常规则（§9.6）；返回位置（目录、搜索、页码）；选区含公式的提示 | T-10 至 T-16；T-50 至 T-56；T-73 的目录、搜索、页码部分 |
| M3 笔记与导出 | 选区工具条（先接“保存”）；笔记 CRUD；笔记面板、定位与锚点失效处理；引文只读与批注草稿；放弃保护、删除确认；Markdown 导出与笔记预览对话框（§10、§10.1） | T-17 至 T-22；T-63 至 T-65 |
| M4 任务与问答 | 任务管理器与执行器；MockAdapter 与故障注入；scope / retriever / evidence / pipeline；`scopes` 接口与范围选择器；解释级别与回答语言；ask、explain、选区 translate；回答面板、证据卡、证据回跳与返回；任务进度与助手折叠角标；取消、重试、superseded；回答保存为笔记（含使用范围快照） | T-23 至 T-39；T-57 至 T-62；T-66；T-67；T-63 的辅助内容部分回归 |
| M5 授权、删除、无障碍与 P0 验收 | 授权对话框与后端二次校验（FakeCloudAdapter）；论文删除的云端四态与“数据与删除”面板；草稿与位置保留；单键快捷键开关；键盘流程；200% 与 320 px 重排；断网与零外部请求；axe 与 WCAG 程序化检查；`A11Y_CHECKLIST.md`；三个界面基线（S1、S2、S4）；完整的位置恢复；可用性测试材料与统计脚本；安全与日志检查；README；全量回归 | T-40 至 T-49；T-68；T-69；T-70 至 T-76；T-01 至 T-67 无回归；P0 范围内无 BLOCKERS |
| M6 P1 | `openai_compat` 适配器与 `rewrite_query`；章节与全文翻译及 `translations`；译文标签的中英对照与联动；公式与低置信度警告；术语表与术语统一校验；S3 基线 | T-P1-01 至 T-P1-10，且 T-01 至 T-76 无回归 |

## 12 测试与验收

### 12.1 测试数据（脚本生成，离线）

`backend/tests/gen_fixtures.py` 用 PyMuPDF 生成下列文件到 `backend/tests/fixtures/`，同时写出 `manifest.json`，记录每个“已知事实句”所在的页码、章节和段落序号，测试用它做断言。内容是合成的英文伪论文（主题 BridgeNet，一个虚构的翻译模型），不得使用真实论文。生成必须是确定性的（固定随机种子，无时间戳）。

| 文件 | 内容 |
| --- | --- |
| `paper_outline.pdf` | 12 页，双栏；带 PDF 大纲（Abstract、1 Introduction、2 Method 及 2.1 Encoder、2.2 Decoder、3 Experiments、4 Conclusion、References）；每页有重复页眉和页码；含行末连字符断词、至少一个公式段、一条 Figure 图注、一个参考文献章节；每章有 3 个以上“已知事实句”，例如 2.1 中有一句固定表述“The encoder stacks twelve identical layers”，后续测试据此提问并检查证据 |
| `paper_no_outline.pdf` | 内容相同，但没有大纲，标题使用更大的粗体字号并带数字编号 |
| `paper_flat.pdf` | 6 页，没有大纲，标题与正文字号相同（触发页范围兜底） |
| `paper_200.pdf` / `paper_201.pdf` | 200 页与 201 页，单栏，每页几个段落，用于边界与性能 |
| `big_21mb.pdf` | 合法 PDF 头 + 填充到 21 MB |
| `fake.pdf` | 纯文本改名为 .pdf |
| `corrupt.pdf` | 把 `paper_outline.pdf` 截断到一半 |
| `encrypted.pdf` | 用 PyMuPDF 以密码加密 |
| `scanned.pdf` | 每页只含渲染出的图片，没有文本 |

**章节与页码（`paper_outline.pdf` 与 `paper_no_outline.pdf` 相同）**

| 章节 | 页范围 | 固定内容 |
| --- | --- | --- |
| Abstract | p1 | 摘要，≥ 3 个事实句 |
| 1 Introduction | p2–3 | ≥ 3 个事实句 |
| 2 Method | p4–8 | p4 为章节导语，含 Figure 1 图注 |
| 2.1 Encoder | p5–6 | p5 首段含 ≥ 2 个合格句子，第一句以“The encoder stacks twelve identical layers”开头；p6 含一个公式段 |
| 2.2 Decoder | p7–8 | ≥ 3 个事实句 |
| 3 Experiments | p9–10 | p9 含 Table 1 图注 |
| 4 Conclusion | p11 | ≥ 3 个事实句 |
| References | p12 | 全部为 `reference` 段落（“当前章节”范围在此不可用，用于 T-57） |

其余固定要求：每页页眉为“BridgeNet: A Synthetic Test Paper”、页脚为页码；术语 self-attention 与 feed-forward network 在 2.1、2.2 中各出现多次（用于术语表测试）；至少两处行末连字符断词；`manifest.json` 记录每个事实句的页码、章节、段落序号、所含术语。生成必须确定：固定随机种子、清空文档元数据与时间戳。

**测试钩子（仅 `PB_TEST_HOOKS=1` 与 `VITE_TEST_HOOKS=1`，生产构建不含）。** 后端：`POST /api/_test/fake-cloud` 配置 FakeCloudAdapter 的远端删除结果；`POST /api/_test/break-anchor/{note_id}` 让某条笔记的锚点失效；`POST /api/_test/set-clock` 调整 `now()` 以及加速 pending 轮询。前端：URL 参数 `?pb_fail_page=N` 让第 N 页渲染失败；`?pb_toc_bad=1` 让一个目录条目指向无效页。构造“论文没有正文段落”“目录条目无效”等场景用 `tests/helpers.py` 直接写库。

### 12.2 测试矩阵

“层级”列：B = 后端 pytest，F = 前端 Vitest，E = Playwright 端到端（Mock 提供方，本地服务）。

**导入与解析（M1）**

| 编号 | 场景 | 期望 | 层级 |
| --- | --- | --- | --- |
| T-01 | 导入 `paper_outline.pdf` | 成功；页数 12；章节 `source=outline`；页眉页脚不出现在段落中；连字符断词被合并；公式段 `has_formula=1`；参考文献段 `kind=reference`；已知事实句都能在对应页、对应章节找到 | B |
| T-02 | 导入 `paper_no_outline.pdf`、`paper_flat.pdf` | 前者 `heuristic` 且章节数 ≥ 3；后者 `pagerange` | B |
| T-03 | 导入 `big_21mb.pdf` | `FILE_TOO_LARGE`，磁盘与数据库无残留 | B |
| T-04 | 导入 `fake.pdf` | `NOT_A_PDF` | B |
| T-05 | 导入 `corrupt.pdf` | `PDF_CORRUPT` | B |
| T-06 | 导入 `encrypted.pdf` | `PDF_ENCRYPTED` | B |
| T-07 | 导入 `paper_201.pdf`；导入 `paper_200.pdf` | 前者 `TOO_MANY_PAGES`；后者成功 | B |
| T-08 | 导入 `scanned.pdf` | `SCANNED_PDF_UNSUPPORTED` | B |
| T-09 | 重复导入同一文件；经界面导入错误文件 | 前者 `already_imported:true` 且无重复记录；后者界面显示对应中文原因，且仍可继续导入正确文件 | B + E |

**阅读（M2）**

| 编号 | 场景 | 期望 | 层级 |
| --- | --- | --- | --- |
| T-10 | 点击目录条目 | 滚动到章节起始页 | E |
| T-11 | 输入页码跳转；输入 0 或 999 | 正确跳转；非法值给出提示且不跳转 | E |
| T-12 | 缩放 50%、100%、300%、适应宽度 | 渲染正确，页码显示不变，缩放前后视口中心位置基本不变 | E |
| T-13 | 搜索已知词；搜索不存在的词 | 命中数与 manifest 一致；点击结果跳页并高亮；无结果时显示提示 | B + E |
| T-14 | 滚动到第 7 页并缩放 150%，刷新页面 | 页码相同，滚动比例误差 ≤ 0.02，缩放相同 | E |
| T-15 | 选中某段文字 | `anchor.paragraph_id` 正确，`quote` 规范化后等于所选文本；跨段选择时 `paragraph_ids` 正确 | B + E |
| T-16 | 锚点重定位的三个步骤 | 分别构造：哈希一致、哈希失效但引文可搜到、仅全文兜底可找到、全部失败 | B |

**笔记与导出（M3）**

| 编号 | 场景 | 期望 | 层级 |
| --- | --- | --- | --- |
| T-17 | 选区保存笔记 | `quote`、`assist_text`、`annotation` 分别存放，互不混入 | B + E |
| T-18 | 编辑批注、删除笔记；尝试修改引文 | 批注可改、可删；改引文被拒绝 | B + E |
| T-19 | 点击笔记 | 跳转并高亮原文 | E |
| T-20 | 构造锚点失效的笔记 | 界面提示“锚点失效”，仍显示引文、页码、批注；点击不跳转 | B + E |
| T-21 | 导出 Markdown | UTF-8、LF；含前置元数据、页码、引文、批注、AI 辅助；中文与 emoji 完整；零笔记时导出有效文件 | B |
| T-22 | 导出再解析 | 解析出的笔记数、页码、引文与数据库一致 | B |

**任务与问答（M4）**

| 编号 | 场景 | 期望 | 层级 |
| --- | --- | --- | --- |
| T-23 | 选中文本范围提问 | `scope_label` 正确；所有证据都在选中段落内 | B + E |
| T-24 | 当前章节范围提问 | 所有证据都在该章节（含子章节）内 | B |
| T-25 | 全文范围提问 | 证据不含 `reference` 段落 | B |
| T-26 | 提交后切换范围选择器 | 旧回答的范围标签不变 | E |
| T-27 | 正常回答 | 每条 `evidence.quote` 都等于 `paragraphs.text[start:end]`，且长度 12–400 | B |
| T-28 | 注入 `[[mock:invalid_evidence]]` | `unsupported`，没有 `evidence` 行；界面显示“证据不足”，没有引用卡，模型回答被折叠 | B + E |
| T-29 | 注入 `[[mock:partial]]` | `partial`；只保留有效证据；`dropped_evidence=1`；界面有提示 | B + E |
| T-30 | 证据的 `paragraph_id` 不在候选集 | 该条被丢弃 | B |
| T-31 | 模型返回超过 5 条有效证据 | 截断为 5 条 | B |
| T-32 | 点击证据卡“在原文中查看”，再点“返回原位置” | 滚动到证据页；高亮元素存在且文本包含引文前 20 个字符；返回后页码、滚动比例、缩放与回跳前一致，高亮清除 | E |
| T-33 | 选区解释与翻译 | 返回演示内容，界面标注“演示模式” | B + E |
| T-34 | 取消 `[[mock:slow]]` 任务 | 状态 `cancelled`；等待 6 秒后 `answers` 没有新增 | B + E |
| T-35 | `[[mock:error]]` 后重试 | 先 `failed` 并显示原因；重试生成新任务，`attempt=2`，`parent_job_id` 正确 | B + E |
| T-36 | 对同一选区连续两次解释 | 第一次变 `superseded`，其结果不入库；第二次正常 | B |
| T-37 | 连续两次提问 | 互不 superseded，两条回答都保存，范围各自正确 | B |
| T-38 | 把回答保存为笔记 | `assist_kind='answer'` 且 `assist_ref` 正确；导出含“依据”列表 | B + E |
| T-39 | 有遗留 running 任务时重启后端 | 该任务变为 `failed`，`SERVER_RESTARTED` | B |

**授权、可用性与安全（M5）**

| 编号 | 场景 | 期望 | 层级 |
| --- | --- | --- | --- |
| T-40 | 使用 `is_cloud=true` 的 FakeCloudAdapter，无授权时提交 | 弹出授权框并显示范围、段落数、字符数；点“拒绝”后任务 `CONSENT_DENIED` | B + E |
| T-41 | 绕过前端直接调用接口 | 后端返回的任务也是 `CONSENT_DENIED`，适配器没有被调用 | B |
| T-42 | 拒绝授权后 | 阅读、搜索、证据回跳（用已有回答）、笔记、导出全部可用 | E |
| T-43 | 选“允许本次会话” | 同会话不再弹窗；撤销后再次提交会弹窗 | E |
| T-44 | 拦截所有非本机域名的请求，完整走一遍导入 → 提问 → 证据 → 笔记 → 导出 | 被拦截的请求数为 0；全流程成功 | E |
| T-45 | 只用键盘完成：导入 → `J/K` 选段 → `Enter` → 工具条提问 → 提交 → 到证据卡 → 查看原文 → `Alt+←` → 保存笔记 → 导出 | 全程不用鼠标即可完成 | E |
| T-46 | 视口 640×720（等效 200% 缩放）与 320×720（等效 400%）走主流程 | 两种视口下 `scrollWidth <= clientWidth`（PDF 容器内部除外）；抽屉可开合；工具条可见可用 | E |
| T-47 | axe-core 扫描主界面（含折叠态与抽屉态）、授权框、回答卡、确认框、笔记预览 | 没有 serious 或 critical 级别问题；浅色与深色主题各扫一遍 | E |
| T-48 | 来自非本机 Origin 的请求；服务监听地址 | CORS 拒绝；监听 `127.0.0.1` | B |
| T-49 | 检查日志与所有 API 响应 | 不含论文正文、问题全文、模型回答、API Key（用哨兵字符串检测） | B |

**v1.3 追加用例（T-50 至 T-76）**

| 编号 | 场景 | 期望 | 层级 | 里程碑 |
| --- | --- | --- | --- | --- |
| T-50 | 断点布局：窗口宽 1440、1100、800 | ≥ 1280 三栏并排（左栏 260、助手 360、中栏 ≥ 480）；960–1279 助手默认折叠，展开时覆盖中栏右侧；< 960 两侧为抽屉，打开抽屉时中栏滚动位置不变 | E | M2 |
| T-51 | 折叠左栏与助手（按钮与 `Alt+[`、`Alt+]`） | `aria-expanded` 与名称正确；折叠前的输入草稿、已展开的笔记卡、搜索结果、阅读位置在展开后全部不变；刷新后折叠状态与左栏标签恢复（`pb:layout`） | E | M2 |
| T-52 | 导入 `paper_outline.pdf`、`paper_no_outline.pdf`、`paper_flat.pdf` | 来源标记分别为“PDF 目录”“按标题识别”“按页范围划分”；后两者有说明行；`heuristic` 条目带“识别”标签；`pagerange` 条目名为“第 a–b 页”；三者目录都可点击跳转，“当前章节”范围可用 | B + E | M2 |
| T-53 | 导入失败不改动数据（I-1）：已有一篇论文，含 2 条笔记、1 条回答、阅读位置、批注草稿；依次导入 `big_21mb`、`fake`、`corrupt`、`encrypted`、`paper_201`、`scanned`，并在 parsing 阶段取消一次导入 | 每次之后：当前论文不变；除 `jobs` 外各表行数与内容哈希不变；`papers/` 目录无新增；草稿仍在；界面可再选文件 | B（M1）+ E（M2） | M1 / M2 |
| T-54 | 导航失败：页码 0、999、非数字；目录条目指向无效页；搜索请求被拦截失败；锚点失效 | 只显示提示并停留原位；期间没有 `PUT reading-session`；搜索失败时保留上次结果并给重试 | E | M2 |
| T-55 | 渲染与文件异常：某页渲染失败；删除磁盘上的 `original.pdf` | 前者仅该页显示占位与重试，其余正常；后者 `file_missing=true`，提示可重新导入恢复，笔记、回答、导出可用，证据卡“在原文中查看”置灰并说明原因；重新导入同一文件返回 `file_restored:true` 并恢复阅读 | B + E | M2 |
| T-56 | 本地后端不可用（中断 `/api` 请求） | 顶部横幅“与本地服务失去连接，正在重试”，每 5 秒重试；已渲染页保持可读；批注草稿留在 localStorage，恢复后可保存 | E | M2 |
| T-57 | `GET /scopes` 可用性 | 无选区 → “请先在原文中选择文本”；`selection=unresolved` → “无法定位所选文本，请重新选择”；当前章节为 References → “当前章节没有可用正文”；只含参考文献段落的论文（写库构造）→ “论文没有可用正文”；`openai_compat` 缺配置 → `provider.ready=false`；对不可用范围直接 POST `ask` → `422 SCOPE_UNAVAILABLE` 且无新回答 | B | M4 |
| T-58 | 范围选择器界面 | 禁用项 `aria-disabled=true` 且可聚焦，原因文字常驻可见；默认落到第一个可用项；三个都不可用时提交按钮禁用；缺配置时输入区禁用并显示“尚未配置模型，见设置”；选区变化后 200 ms 内刷新 | E | M4 |
| T-59 | 解释级别 | 同一选区提交入门与学术两条解释，两条都保存，前缀分别为“【演示模式·入门】”“【演示模式·学术】”，回答卡显示级别；同级同语言重复提交取代旧任务，不同级别互不取代 | B + E | M4 |
| T-60 | 回答语言 | `answer_language=en` 的提问与解释，前缀为“[Demo mode …]”，证据引文仍是英文原文；级别与语言选择写入 `pb:ai-prefs` 并在刷新后恢复；选区翻译不受语言设置影响 | B + E | M4 |
| T-61 | 原文页码 | 解释卡、选区翻译卡显示所选文本所在页码；回答卡每条证据显示 p.N；点击 p.N 或“在原文中查看”回到对应位置 | E | M4 |
| T-62 | 选区含公式段（`has_formula`） | 工具条显示“包含公式，AI 结果可能不准确”，其余功能仍可用 | E | M4 |
| T-63 | 笔记字段：引文与批注（辅助内容部分在 M4 随 T-38 回归） | 引文是非输入控件，带“原文引文，不可编辑”；AI 辅助内容只读，带“AI 生成”标签和使用范围行；批注可编辑，超过 5000 字符被拒；保存时使用范围从来源复制，之后 `PATCH` 改不了；带 `assist_ref` 时以后端取自回答的内容为准，忽略客户端提交值 | B + E | M3 / M4 |
| T-64 | 放弃保护 | 批注框有未保存内容时，关闭卡片、切换笔记、切换左栏标签、目录 / 搜索 / 证据跳转、导入、删除论文，均弹出 \[继续编辑\] \[放弃修改\] \[保存并离开\]，默认焦点在“继续编辑”，三个按钮行为正确；刷新或关闭页面触发 `beforeunload`；刷新后草稿恢复并提示“已恢复上次未保存的批注”；保存成功后清除草稿 | E | M3 |
| T-65 | 删除笔记确认 | 确认框显示页码与引文前 40 字及“删除后无法恢复”，默认焦点在“取消”；取消不删除；确认后删除，焦点移到相邻笔记（没有则回到“笔记”标签），`aria-live` 播报“已删除 1 条笔记”；有未保存草稿时文案提示一并清除，且草稿被清除 | E | M3 |
| T-66 | 导出保留辅助内容的使用范围 | 构造 explain（入门、中文）、answer（章节、English）、translation（选区）三类笔记：导出的“使用范围”行与 §10.1 一致；之后更改或重新生成来源回答，不影响笔记里的范围快照；无辅助内容的笔记没有该行；导出再解析与数据库一致 | B | M4 |
| T-67 | 任务进度与播报 | import 的 `stage` 依次为 validating、parsing、chaptering、indexing，parsing 带 current / total（`role=progressbar` 且有 `aria-valuenow`、`aria-valuemin`、`aria-valuemax`，并有“正在解析页面 38 / 120”文字）；ask / explain 显示阶段名并设 `aria-busy`；`[[mock:slow]]` 超过 10 秒追加“仍在处理，可以取消”；助手折叠时任务进行中、完成、失败分别显示“1 进行中”“新回答”“失败”角标，不自动展开、不抢焦点；状态变化进入 `aria-live` 区域 | B + E | M4 |
| T-68 | 草稿与位置保留 | 写好问题并提交（收到 202 后输入框清空，问题进入任务卡）；分别触发 failed（`[[mock:error]]`）、cancelled、superseded、`CONSENT_DENIED`、`SERVER_RESTARTED`：页码、滚动、缩放、范围 / 级别 / 语言选择、批注草稿都不变；failed 与 cancelled 的任务卡“编辑后重试”把问题、范围快照、级别、语言放回输入框 | E | M5 |
| T-69 | 论文删除与云端状态 | 确认框列出论文文件、章节与段落、笔记数、回答数、译文数及“是否曾发送到云端”；确认后本地数据与 `papers/{id}/` 消失，`jobs` 一并删除，进行中的任务被取消，当前论文为空时显示导入区。用 FakeCloudAdapter 验证 `remote_status`：（a）从未发送 → `not_applicable`；（b）已发送，请求返回 pending → “云端删除待确认”，随后 check 返回 confirmed → “云端已确认删除”；（c）返回 failed → 显示原因与“重试”，重试后 `attempt` 加 1；（d）提供方不支持删除接口 → `not_applicable` 并注明“提供方未提供删除接口”。本地清除不因远端失败回滚；pending 在启动时与打开面板时各查询一次，之后每 30 秒一次、最多 20 次（用 `set-clock` 加速）；用户可手动刷新 | B + E | M5 |
| T-70 | S1 阅读工作区截图基线 | 见 §9.10 | E | M5 |
| T-71 | S2 范围问答截图基线 | 见 §9.10 | E | M5 |
| T-72 | S4 笔记预览截图基线 | 见 §9.10 | E | M5 |
| T-73 | 跳转与返回的位置恢复 | 对目录、搜索结果、证据卡、笔记定位、页码输入各做一次：跳转后出现“返回原位置”，点击或 `Alt+←` 后页码、滚动比例（误差 ≤ 0.02）、缩放恢复，高亮清除，焦点回到触发控件；连续两次跳转只回到最初位置；折叠栏、切换标签、开关对话框、任务完成不改变滚动与缩放 | E | M2（目录、搜索、页码）/ M5（全部） |
| T-74 | WCAG 程序化检查 | 所有可聚焦元素的焦点框 ≥ 2 px 且对比度 ≥ 3:1；可点击目标 ≥ 24×24 CSS px；设计令牌的文字与背景对比度脚本检查通过（浅色与深色）；注入文本间距（行高 1.5、段间距 2 倍、字间距 0.12em、词间距 0.16em）后内容不裁切不重叠；顶栏下聚焦元素不被遮挡；关闭单键快捷键后 `/`、J、K 失效且其它快捷键正常；`Alt+←` 不触发浏览器后退；对话框无键盘陷阱 | E | M5 |
| T-75 | 非颜色表达与状态消息 | 支持状态徽标、任务状态、删除状态、目录来源标记、锚点失效、范围禁用都带文字（可使用灰度截图检查）；任务与删除状态变化出现在 `aria-live` 区域 | E | M5 |
| T-76 | 可用性统计脚本 | `usability/test_analyze.py` 用合成样例（文件首行带 `# SYNTHETIC` 标记）验证：不足 6 人时拒绝给出结论；通过线按人数计算（6 人 ≥ 5、7 人 ≥ 6、8 人 ≥ 7）；中位用时与逐任务完成率正确；带合成标记的文件在 `--report` 模式下被拒绝 | B | M5 |


**P1（M6）**

| 编号 | 场景 | 期望 | 层级 |
| --- | --- | --- | --- |
| T-P1-01 | `openai_compat` 对接本地 stub 服务器：正常、无效 JSON、超时、401 | 分别得到 `supported`/`unsupported`、`unsupported`（重试 1 次后）、`MODEL_TIMEOUT`、`MODEL_ERROR`；密钥不出现在任何响应与日志中；全程不访问外网 | B |
| T-P1-02 | 中文问题 + 真实适配器 | `rewrite_query` 被调用；检索命中相关段落；证据通过校验 | B |
| T-P1-03 | 章节翻译 | 按段落写入 `translations`；每段译文显示原文页码 p.N 并可回到原文；公式段与低置信度段带警告；未翻译段保留原文 | B + E |
| T-P1-04 | 中英对照联动 | 点击英文段落，对应中文段落高亮并滚动到位，反之亦然 | E |
| T-P1-05 | 术语表 | 术语出现在发往 stub 的翻译请求中 | B |
| T-P1-06 | 对同一章节连续两次翻译 | 旧任务 `superseded`，旧结果不入库 | B |
| T-P1-07 | 全文翻译 | 跳过 `reference` 段；开始前确认框显示段落数与字符数；云端提供方且字符数超过 `PB_CONFIRM_CHARS` 时再确认一次（测试把阈值调小）；取消后已写入段落保留并提示“已保留 N 段已完成的译文”；重试跳过已译段，带 `force:true` 才重译；进度 current / total 含被跳过的段落 | B + E |
| T-P1-08 | 术语统一 | 译文缺少术语表译名 → `term_issues` 非空、状态 `low_confidence`、警告“术语未统一：{term_en} → {term_zh}”；“按术语表重译该段”后警告消失；同一任务内同一 `term_en` 的译名一致 | B + E |
| T-P1-09 | 级别与语言传给真实适配器 | stub 收到的系统提示含 `level` 与 `language`，并含“引文必须是原文逐字摘录，与回答语言无关”；`language=en` 时证据仍通过校验 | B |
| T-P1-10 | S3 双语对照截图基线 | 见 §9.10 | E |

### 12.3 性能预算

导入 `paper_200.pdf` ≤ 30 秒；首屏渲染（打开已导入论文到第一页可见）≤ 2 秒；搜索 ≤ 300 毫秒；Mock 问答从提交到完成 ≤ 2 秒；阅读 200 页文档时内存不持续增长（只保留可视页 ±1 的渲染）。超出预算时，写入 `TEST_REPORT.md` 并说明原因，不阻塞里程碑。

### 12.4 无障碍与可用性验收（v1.3 补写）

#### 12.4.1 WCAG 2.2 AA 对照

目标是 WCAG 2.2 AA。自动扫描（axe）只能发现一部分问题，因此下表每条都要在 `A11Y_CHECKLIST.md` 中记录“实现位置、验证方式、结果”。验证方式：自动 = Playwright 或 axe 用例；清单 = Agent 按步骤检查并留痕；人工 = 需真人用辅助技术检查，由人完成并在报告中标注“待人工执行”。

| 准则 | 要求落实 | 验证 |
| --- | --- | --- |
| 1.1.1 非文本内容 | 图标按钮有名称；每页 PDF 容器有“第 N 页”标签，文本由文本层提供 | 自动（T-47）+ 清单 |
| 1.3.1 信息与关系 | 语义化地标、标题层级、表单控件有 label、列表与表格用原生元素 | 自动 + 清单 |
| 1.4.1 使用颜色 | 所有状态带文字或图标 | 自动（T-75） |
| 1.4.3 文本对比度 | 文字 ≥ 4.5:1，浅色与深色主题 | 自动（T-47、T-74） |
| 1.4.4 调整文字大小 | 200% 缩放可用 | 自动（T-46） |
| 1.4.10 重排 | 320 CSS px 宽无二维滚动（PDF 区域除外） | 自动（T-46） |
| 1.4.11 非文本对比度 | 控件边界、图标、焦点框 ≥ 3:1 | 自动（T-74） |
| 1.4.12 文本间距 | 覆盖间距后不裁切、不重叠 | 自动（T-74） |
| 1.4.13 悬停或聚焦出现的内容 | 关键信息不依赖悬浮提示；悬浮提示可关闭、可悬停、不自动消失 | 清单 |
| 2.1.1 键盘 / 2.1.2 无键盘陷阱 | 全流程可键盘完成；对话框可 `Esc` 退出 | 自动（T-45、T-74） |
| 2.1.4 字符键快捷键 | 单键仅在阅读区聚焦时生效，且可关闭 | 自动（T-74） |
| 2.4.1 / 2.4.3 / 2.4.6 | 跳到阅读区链接；焦点顺序与视觉顺序一致；标题与标签描述准确 | 清单 |
| 2.4.7 / 2.4.11 焦点可见与不被遮挡 | 2 px 焦点框；顶栏与工具条不遮挡焦点 | 自动（T-74） |
| 2.5.7 拖拽动作 | 导入的拖拽有点击选择文件的等价方式 | 自动（T-09 的点击路径） |
| 2.5.8 目标尺寸（最小） | 可点击目标 ≥ 24×24 CSS px | 自动（T-74） |
| 3.2.3 一致的导航 / 3.2.6 一致的帮助 | 栏与标签位置固定；设置与帮助入口位置一致 | 清单 |
| 3.3.1 / 3.3.2 / 3.3.3 / 3.3.7 | 错误用文字说明原因与下一步；输入有标签；失败后重试不要求重新输入（“编辑后重试”） | 自动（T-11、T-68）+ 清单 |
| 4.1.2 名称、角色、值 | 折叠按钮 `aria-expanded`；进度条 `role=progressbar`；禁用项 `aria-disabled` | 自动（T-51、T-58、T-67） |
| 4.1.3 状态消息 | 任务、删除、导航提示进入 `aria-live` 区域 | 自动（T-67、T-75） |
| 屏幕阅读器实测（NVDA、VoiceOver） | 主流程可被朗读与操作 | 人工 |

**已知限制（必须如实写入 `A11Y_CHECKLIST.md`，不得声称“完全符合”）：** PDF 页面画面来自 canvas，只有文本层可被辅助技术读取；图表与公式没有替代文本；PDF.js 文本层的阅读顺序可能与视觉顺序不同。

#### 12.4.2 可用性测试（真人参与，由人完成）

按规则 9，Agent 只交付材料与统计脚本，不得编造参与者、计时或完成率。`TEST_REPORT.md` 的“可用性测试”一节写“待人工执行”，并附 `usability/README.md` 的执行步骤。

**设置。** 6 至 8 名参与者；读英文论文的大学生或研究生，没有参与开发；每人单独进行，个人用时不超过 45 分钟；使用 `make run` 与 `paper_outline.pdf`，以 Mock 提供方运行（评估的是界面流程，不是模型质量；若人工接入真实模型，需在报告中注明）。主持人只读脚本，不提示界面操作。

**任务。**

| 编号 | 任务（读给参与者的文字） | 完成判定 |
| --- | --- | --- |
| U1 | 导入这篇论文，并打开 2.1 Encoder 一节 | 阅读区显示 2.1 所在页 |
| U2 | 选中一句话，用“入门”级别获得解释，并说出解释对应原文第几页 | 说出正确页码 |
| U3 | 在“当前章节”范围里提一个问题，并指出回答依据的原文位置 | 指向正确的高亮证据（计时任务） |
| U4 | 翻译一句选中的文字，并保存为笔记，写一句批注 | 笔记列表出现含批注的笔记 |
| U5 | 导出你的笔记（先预览） | 下载了文件 |
| U6 | 回到你点击证据之前正在读的位置 | 页码与位置一致（用“返回原位置”） |

**判定与指标**

- 独立完成：任务在 3 分钟内完成，且主持人没有给出任何界面操作提示（重读任务文字不算提示）。求助过一次即记为非独立。
- 独立完成率：对每个任务，独立完成的人数 ÷ 参与人数。通过线：**每个任务都 ≥ 80%**，按人数换算为 6 人 ≥ 5、7 人 ≥ 6、8 人 ≥ 7。
- 30 秒内定位证据：U3 从参与者读完任务文字开始计时，到其指向正确的高亮证据段落为止；用时 ≤ 30 秒且指对为达标；达标人数 ÷ 参与人数 ≥ 80%（人数换算同上）。
- 同时记录中位用时、错误次数和自由评论，供复盘，不作为通过条件。

**Agent 交付的材料（放在 `usability/`）**

1. `tasks.md`、`moderator_script.md`（开场白、任务宣读、不得提示的规则、计时方法）、`consent_form.md`（知情同意：匿名编号 P01 起、不记录姓名、录屏需单独同意）。
2. `observation_sheet.csv`：只含表头 `participant_id,task_id,independent,hints,time_sec,located_correct,errors,notes`。
3. `analyze.py`：读取 CSV，输出逐任务完成率、U3 的定位达标率与中位用时、是否达到通过线，并生成可贴入 `TEST_REPORT.md` 的 Markdown。参与者不足 6 人时拒绝给出结论；`--report` 模式拒绝首行带 `# SYNTHETIC` 的文件。
4. `test_analyze.py`（T-76）及其合成样例（样例必须带 `# SYNTHETIC` 标记，只用于测试脚本）。
5. `report_template.md`：留空的结果表与结论段。

**人工执行清单：** 招募参与者 → 逐人测试并填写 CSV → 运行 `analyze.py --report` → 把结果粘贴进 `TEST_REPORT.md` → 对未达标的任务写出整改项。

## 13 完成标准与交付

**发布门槛。** P0 用例全部通过；P1 至少一条真实适配器路径（对接 stub）和一条 Mock 路径通过；断网时本地阅读与已有笔记可用；`A11Y_CHECKLIST.md` 的自动与清单项全部有结果；可用性测试已由人完成，或在 `TEST_REPORT.md` 中被明确标注为“待人工执行”（此时不能写“可用性达标”）。

**交付物**

1. 完整仓库，`make setup && make fixtures && make test && make e2e` 在干净环境里全绿。
2. `README.md`：安装、运行（开发与 `make run`）、环境变量、如何接真实模型、Mock 的局限（含中文问题的退化行为）、快捷键与单键开关、常见问题。
3. `DECISIONS.md`：所有自主决定的记录。
4. `PROGRESS.md`：每个里程碑的完成时间与提交号，以及基线更新原因。
5. `TEST_REPORT.md`：T 编号逐条结果、对应命令、性能预算实测值；“可用性测试”一节标注“待人工执行”。
6. `A11Y_CHECKLIST.md`：§12.4.1 逐条对照与已知限制。
7. `usability/`：可用性测试材料与统计脚本（§12.4.2）。
8. `BLOCKERS.md`：仅在存在降级或未完成项时提供。

**最终回复格式（不超过 30 行）。** 完成了什么（按里程碑）；未完成或降级的项目与原因；待人工执行的项目；如何运行；已知局限。不要重复文档内容。

**实现提示（常见陷阱）**

- PDF.js 的 worker、`cmaps`、`standard_fonts` 必须从本地提供，否则断网时中文字体或特殊字体渲染失败。
- PyMuPDF 坐标单位是点，原点在左上；PDF.js 视口按 `scale` 缩放，叠加高亮时要乘以同一个 `scale`。
- 文本层里一次选择会跨多个 span，取文本用 `selection.toString()`，不要拼接 span。
- FTS5 的查询语法有操作符（`AND`、`NEAR`、引号、`*`）；把用户输入拆成词后逐词加引号再拼接，避免语法错误。
- SQLite 写操作串行化：单写连接，或在 `asyncio.to_thread` 中使用带锁的连接；导入在一个事务里完成。
- 上传用流式读取并在超限时立即中止，不要先读入内存再判断大小。
- 取消任务要真正取消异步任务，并在写库前再检查一次任务状态，避免“已取消却写入”。
- 不要因为模型返回了漂亮的引用就信任它：展示给用户的引文永远来自 `paragraphs.text` 的切片。
- 截图前等待 `document.fonts.ready` 并关闭动画；导出预览与下载使用同一份字节，不要各自生成一次。
- 批注草稿的 localStorage 键是 `pb:draft:note:{id}`；删除笔记或论文时同时清除对应键，避免残留。
- `Alt+←` 等全局快捷键必须 `preventDefault`，并在 Playwright 中用真实按键断言浏览器历史没有后退。
- 单键快捷键（`/`、J、K）要判断 `event.target` 不在输入控件内，并检查 `pb:single-key` 开关。
- 删除论文时先重命名目录再提交事务，不要“先删文件、事务失败”导致数据库与磁盘不一致。

## 附录 A 需求追溯表（v1.3）

对照评审提出的六个缺口，说明它们在本文档中的落点与验收。

| 缺口 | 要点 | 章节 | 验收 |
| --- | --- | --- | --- |
| 1 阅读工作区 | 可折叠助手；无目录时按章节标题降级；导入与导航失败不清笔记；三栏布局 | §9.1、§9.6 | T-50 至 T-56、T-53 |
| 2 L2 AI 交互 | 入门与学术两级解释；回答语言；章节与全文翻译；原文页码；术语统一；不可用范围禁用并说明原因 | §6.5、§7.1、§9.7、§8.1 | T-57 至 T-62、T-P1-03、T-P1-07 至 T-P1-09 |
| 3 笔记闭环 | 重新打开可定位来源；引文不可编辑；放弃未保存批注前提示；删除前确认；导出保留辅助内容使用范围 | §9.8、§10、§10.1 | T-17 至 T-22、T-63 至 T-66 |
| 4 任务与删除状态 | 显示进度；保留草稿与阅读位置；local clear、pending、confirmed、failed | §4.1、§7.1、§9.9 | T-34 至 T-39、T-67 至 T-69 |
| 5 无障碍与可用性 | WCAG 2.2 AA；可见焦点；非颜色标签；6 至 8 人测试；80% 独立完成率；30 秒内定位证据 | §9.5、§12.4 | T-45 至 T-47、T-74 至 T-76，人工 U1 至 U6 |
| 6 界面基线 | 阅读工作区、范围问答、双语对照、笔记预览四个静态界面；返回原文后的位置恢复 | §9.10 | T-70 至 T-73、T-P1-10 |
