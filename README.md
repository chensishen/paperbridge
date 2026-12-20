# PaperBridge

PaperBridge 是一款本地优先（Local-First）的英文学术论文阅读与可核验 AI 辅助 Web 应用。

核心定位：**阅读为主，AI 为辅，所有回答均受显式范围约束，并经后端逐字证据校验后才能作为依据展示**。

> [!WARNING]
> **共享数据库无多租户隔离 — 切勿对公网裸露实例**
>
> PaperBridge 不包含普通用户账号和多租户数据隔离。独立管理员账号只用于管理模型访问令牌和共享密码，整个服务实例仍共享同一个 SQLite 数据库（`paperbridge.db`）与论文存储目录（`papers/`），所有导入的论文、笔记、批注、翻译、术语表与授权记录均为全库共享。
>
> **部署时务必限制网络访问范围**（仅限 `127.0.0.1` 本机、内网 / VPN，或在 HTTPS 反向代理层前置身份认证 / IP 白名单）。`PB_LLM_PASSWORD` 仅用于保护大模型调用额度，不能替代实例级访问隔离。

---

## 核心功能

- **纯本地 PDF 连续滚动阅读器**：内置本地静态部署的 PDF.js v4 资源（Worker、CMap、Standard Fonts，零外部 CDN 请求），支持连续虚拟化滚动（仅渲染可视页 ±1 页）、50%–300% / 适应宽度缩放（保持视口中心不漂移）、阅读位置自动持久化与跳转返回栈（`Alt+←`）。
- **三层章节结构划分**：按 PDF 大纲（`outline`）→ 标题启发式（`heuristic`）→ 页范围兜底（`pagerange`）自动生成目录并标注来源，支持 FTS5 + BM25 全文检索。
- **可核验范围问答与解释**：
  - 显式三档范围：**选中文本 / 当前章节 / 全文**（不可用范围常驻说明原因）。
  - 选区解释支持 **入门（≤200字）/ 学术（≤350字）** 双级别，问答与解释支持 **简体中文 / English** 双语言输出。
  - **严格证据核验**：后端逐字校验每条证据的 `paragraph_id`、`start_offset..end_offset` 与 `quote`；不满足条件即降级为 `partial` 或 `unsupported`（证据不足时默认折叠模型文本且不展示引用卡）。
- **多格式模型 API 接入与密码门禁**：除离线演示模式 `mock` 外，原生支持 **OpenAI Chat Completions**、**OpenAI Responses API**、**Anthropic Messages API** 与 **Gemini `generateContent`** 四种协议格式；支持服务端 `PB_LLM_PASSWORD` 访问控制与云端首次发送授权弹窗，API 密钥绝不落库、不进日志、不暴露给前端。
- **章节与全文双语翻译 & 术语一致性**：
  - 支持选中文本、当前章节与全文翻译（自动跳过参考文献，全文大篇幅发送前二次确认，支持取消保留已译段落与跳过已译重试）。
  - **默认机器翻译与边界**：默认翻译系统独立于大模型通道，失败时**禁止隐式回退到大模型**。在非 `mock` 模式下，选区默认翻译若检测到浏览器内置翻译能力（如 Chrome `Translator` API）就绪，会优先**仅在浏览器本地**完成而不发送外网；若走服务端默认机器翻译，**需经用户明确同意**才会经后端将待译原文发送至外部公共翻译服务 **Google**（`translate.googleapis.com`）与 **MyMemory**（`api.mymemory.translated.net`，仅处理 ≤500 字符文本），且**无法保证远端服务删除已发送内容**。
  - 支持中英双向联动高亮、公式警告角标、论文级术语表 CRUD、译后术语一致性自动检查与“按术语表重译该段”。
- **可追溯笔记与 Markdown 导出**：引文只读（防混入 AI 内容），保存 AI 回答时自动快照使用范围（范围/级别/语言/提供方），批注支持本地草稿自动恢复与未保存离开保护；导出 UTF-8（无 BOM、LF）Markdown 前提供渲染/源码双视图预览。
- **无障碍与隐私控制**：遵循 WCAG 2.2 AA（详见 [A11Y_CHECKLIST.md](A11Y_CHECKLIST.md)），提供全键盘主流程、单键快捷键开关、浅色/深色主题切换、论文删除本地与云端四态跟踪面板。

---

## 三种部署方式

PaperBridge 后端采用 **FastAPI 单进程** 架构（SQLite + 进程内异步任务队列 + 内存签名密钥与限速器），因此请始终保持单进程运行（`--workers 1`），不要多 worker 并发启动同一数据目录。

### 方式一：Docker Compose 单容器全栈同源部署（推荐自托管）

由根目录多阶段 [Dockerfile](Dockerfile) 在构建期编译前端静态产物（默认 `VITE_API_BASE_URL=""` 走同源 `/api`），运行时由 FastAPI（`PB_SERVE_STATIC=1`）单进程统一托管前端与接口。

[compose.yml](compose.yml) 默认配置了以下安全与运维基线：
- **非 root 运行**：以 `10001:10001`（`paperbridge`）用户启动，启用 `no-new-privileges` 并 `cap_drop: [ALL]`。
- **数据持久化**：使用命名卷 `paperbridge_data` 挂载到 `/app/data`，自动保持 `10001:10001` 属主可写。
- **默认回环绑定**：宿主机默认映射 `${PB_BIND_HOST:-127.0.0.1}:${PB_PORT:-8765}:8765`，避免把无账号隔离的实例直接暴露到公网。
- **健康检查**：内置每 30 秒探测 `/api/health` 的 `HEALTHCHECK`。

```bash
# 1. 复制并按需编辑环境变量（接入真实模型时务必设置 PB_LLM_PASSWORD）
cp .env.example .env

# 2. 构建并后台启动单容器服务
make docker-up
# 或：docker compose up -d --build

# 3. 检查健康状态与日志
docker compose ps
make docker-logs

# 4. 本机验证健康端点
curl -fsS http://127.0.0.1:8765/api/health
```

> 如需将命名卷替换为宿主机目录绑定挂载（例如 `./data:/app/data`），请先在宿主机确保目录权限对容器 UID/GID `10001:10001` 可写（`mkdir -p ./data && chown -R 10001:10001 ./data`）。

---

### 方式二：Vercel / Netlify 静态前端 + 自建 HTTPS 后端（前后端分离）

仓库根目录已提供 [vercel.json](vercel.json) 与 [netlify.toml](netlify.toml)，**无需更改平台 Root Directory（保持仓库根目录 `.`）**，平台会自动在仓库根执行 `cd frontend && npm ci && npm run build` 并发布 `frontend/dist`（含本地 PDF.js 资源与 SPA 路由 fallback）。

1. **部署自建 HTTPS 后端**（如使用 `compose.yml` + 下方 HTTPS 反向代理）：
   - 设置 `PB_ALLOWED_ORIGINS` 为逗号分隔的精确前端来源（**切勿使用 `*` 或带路径**；若留空仅允许默认本地开发端口 `8765`/`8766`/`5173`）：
     ```dotenv
     PB_ALLOWED_ORIGINS=https://your-app.vercel.app,https://your-site.netlify.app
     ```
   - 如后端仅提供 API，可设置 `PB_SERVE_STATIC=0`。
   - 接入真实大模型时务必设置强密码 `PB_LLM_PASSWORD`；位于可信反代后方时可设 `PB_TRUST_PROXY=1`。
2. **部署静态前端（Vercel 或 Netlify）**：
   - 导入本仓库，保持根目录 `.` 不变。
   - 在平台环境变量中设置 `VITE_API_BASE_URL` 为后端 **纯 origin**（仅协议 + 域名 + 可选端口，**不要**加路径如 `/api`）：
     ```text
     VITE_API_BASE_URL=https://api.example.com
     ```
   - 触发构建部署即可；浏览器会直接向 `VITE_API_BASE_URL/api/*` 发起跨域请求（后端需启用 HTTPS，否则 HTTPS 前端页面会被浏览器的混合内容策略拦截）。

---

### 方式三：本地源码单进程运行 / 本地开发模式

环境要求：**Python 3.11+**（SQLite 需启用 FTS5 扩展；默认使用系统 `python3`，也可通过 `PYTHON_SYS` 覆盖）与 **Node.js 20+**。

```bash
# 1. 安装后端 Python 依赖、前端 npm 依赖（npm ci）、本地 PDF.js 资源与 Playwright Chromium
make setup
# 如需指定 Python 或 Playwright 下载镜像，可按需传参（无硬编码路径与强制镜像）：
# PYTHON_SYS=/path/to/python3 PLAYWRIGHT_DOWNLOAD_HOST=https://npmmirror.com/mirrors/playwright make setup

# 2. 生成离线确定性合成测试 PDF 夹具（backend/tests/fixtures/）
make fixtures
```

> 若根目录存在 `.env`，`make dev` 与 `make run` 会通过 `uvicorn --env-file .env` 仅向后端进程加载其中未在当前 shell 预先设置的变量（不会把服务端密码或 API 密钥传给前端 Vite 开发进程，命令行显式传入的环境变量优先级更高）。

- **本地单进程生产构建运行**：
  ```bash
  make build
  make run
  ```
  浏览器访问 `http://127.0.0.1:8765`（`make run` 会以空值强制覆盖 `PB_TEST_HOOKS=""` 与 `PB_FIXED_NOW=""`，启用 `PB_SERVE_STATIC=1` 并以 `--workers 1` 启动；`PB_DATA_DIR` 可按 `.env` 设置，未设置时默认 `./data`）。
- **本地前后端热重载开发**：
  ```bash
  make dev
  ```
  - 前端 Vite 开发服务：`http://127.0.0.1:5173`（`/api` 自动代理至 `127.0.0.1:8765`）
  - 后端 FastAPI 服务：`http://127.0.0.1:8765`（仅监听本机回环地址）

---

## HTTPS 反向代理配置

将服务发布到域名或供 Vercel / Netlify 前端直连时，必须在后端前放置支持 TLS 的反向代理（以保护管理员与模型访问密码、`Authorization: Bearer <token>` 令牌、PDF 文件与笔记数据），同时保持后端容器仅监听 `127.0.0.1:8765`。若代理正确覆盖 `X-Forwarded-For`，可将后端 `PB_TRUST_PROXY` 设为 `1` 以按真实客户端 IP 统计密码错误限速。

### Caddy 示例（自动签发并续期 HTTPS 证书）

```caddyfile
api.example.com {
    # 如有公网访问需求，强烈建议在此层叠加认证或 IP 白名单
    reverse_proxy 127.0.0.1:8765
}
```

### Nginx 示例

```nginx
server {
    listen 443 ssl http2;
    server_name api.example.com;

    ssl_certificate     /etc/letsencrypt/live/api.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/api.example.com/privkey.pem;

    # 需不小于 PB_MAX_PDF_MB（默认 20MB，适当留出 multipart 余量）
    client_max_body_size 25m;

    location / {
        proxy_pass http://127.0.0.1:8765;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;

        # 需大于 PB_MODEL_TIMEOUT_SEC（默认 55s）
        proxy_read_timeout 120s;
        proxy_send_timeout 120s;
    }
}
```

> **再次提醒**：若部署在公网域名下，由于单库无账号隔离，请在反代层或网络层增加访问限制（例如 VPN / Tailscale / WireGuard、Cloudflare Access、Authelia 或反代层 Basic Auth + IP 白名单），避免陌生人读写共用论文库。

---

## 大模型访问密码与权限边界（`PB_LLM_PASSWORD`）

PaperBridge 通过服务端环境变量 `PB_LLM_PASSWORD` 控制大模型调用权限（前端与仓库中不硬编码任何密钥或密码）：

| `PB_PROVIDER` 配置 | 是否配置 `PB_LLM_PASSWORD` | `GET /api/settings/provider` 返回 `llm_access` | 行为说明 |
| --- | --- | --- | --- |
| `mock` | 未配置 | `"open"` | 离线演示模式直接可用 |
| `mock` | 已配置 | `"password"` | 仍需输入密码解锁后才可执行 AI 能力 |
| 非 `mock`（真实模型） | 未配置 | `"disabled"` | 服务端直接禁用大模型调用，触发受保护操作返回 `403 LLM_DISABLED` |
| 非 `mock`（真实模型） | 已配置 | `"password"` | 需先输入密码解锁获取短期签名令牌 |

- 解锁时向 `POST /api/settings/unlock` 提交 `{"password": "..."}` 或管理员签发的 `{"token": "pbllm_..."}`。成功返回 `token` 与 `expires_in`（秒），使用签发令牌解锁会沿用该令牌及剩余期限。后续受保护请求携带 `Authorization: Bearer <token>`。未解锁或令牌失效返回 `401 LLM_PASSWORD_REQUIRED`，连续试错触发 `429`。
- 浏览器只在页面内存中保留令牌，刷新页面需要重新解锁。点击“重新锁定”会调用 `POST /api/settings/lock` 撤销当前模型令牌，随后清除本地解锁状态。服务重启会撤销全部管理员和模型令牌。
- 解锁后可在顶部模型选择器中搜索和切换模型。所选模型只用于当前浏览器标签页随后的模型请求，包括问答、解释和 AI 翻译。刷新页面后恢复服务端默认模型。
- **受保护接口范围**：问答、选区解释、AI 翻译及各自的重试操作；**默认机器翻译**路径独立运行，禁止隐式回退到大模型（非 `mock` 模式下通过服务端转发至 Google 与 MyMemory 时需经用户明确同意，且无法保证远端删除；浏览器内置翻译则仅在本地执行）；原有的“云端首次发送授权弹窗”（`provider_consents`）依然保留。
- **网页修改共享密码（`PB_PASSWORD_MANAGEMENT=1`）**。
  - 默认关闭（`0`）。启用独立管理员账号后，`GET /api/settings/provider` 返回 `admin_enabled: true` 和 `password_management: false`，重置密码使用 `PUT /api/admin/password`。未启用管理员且已有共享密码时，可凭当前密码通过 `PUT /api/settings/password` 修改。
  - 新密码须为 **6–128 字符**，首尾无空白且无换行符，前导零会保留。旧接口还要求新密码不同于当前密码，与模型解锁共享失败限速。改密成功后，全部模型访问令牌立即失效。
  - 修改后的密码仅以加盐 `scrypt` 哈希形式（无明文）通过临时文件 + `os.replace` 原子写入 `<PB_DATA_DIR>/llm_password.json`（文件权限 `0600`），**绝不修改 `.env`、API 密钥或 SQLite 数据库**。该文件优先级高于环境变量 `PB_LLM_PASSWORD`，重启后继续生效；若该文件损坏或不可读，后端会直接禁用大模型访问（`403 LLM_DISABLED`、`password_management: false`），**绝不回退**到初始 `PB_LLM_PASSWORD` 或免密 `open` 模式。
- **共享密码文件恢复方式**（`llm_password.json` 损坏时）。
  1. 停止 PaperBridge 服务（本地运行中止进程，或执行 `docker compose stop paperbridge`）。
  2. 删除数据目录下的持久化密码文件 `<PB_DATA_DIR>/llm_password.json`（Docker Compose 可通过临时挂载卷删除：`docker run --rm -v <volume_name>:/data alpine rm -f /data/llm_password.json`）。
  3. 确认 `.env` / 运行环境中的 `PB_LLM_PASSWORD` 为期望的恢复口令（API 密钥与其他 `.env` 字段无需改动；如需禁止再次在线改密，可将 `PB_PASSWORD_MANAGEMENT` 设为 `0`）。
  4. 重新启动服务即可恢复使用环境变量 `PB_LLM_PASSWORD`（原已签发令牌会随重启轮换签名密钥而全部失效）。

### 独立管理员账号与令牌

在服务端设置 `PB_ADMIN_PASSWORD` 启用管理员，用户名 `PB_ADMIN_USERNAME` 默认为 `admin`，登录会话默认有效 30 分钟。给管理员设置独立强密码。启用后进入 `/#/admin`，可查看有效令牌及到期时间、撤销单个令牌、撤销除当前会话外的所有令牌，或在共享密码模式下签发有效期为 60–86400 秒的 `pbllm_` 模型令牌。签发结果只在创建时展示，请安全传递给使用者。

| 接口 | 用途 |
| --- | --- |
| `POST /api/admin/login` | 使用 `{username,password}` 登录，返回 `{token,expires_in,username}` |
| `GET /api/admin/tokens` | 查看令牌元数据，签发和到期时间使用 Unix 秒 |
| `POST /api/admin/tokens` | 使用 `{name,ttl_seconds}` 签发模型令牌，名称 1–64 字符，返回 `{token,expires_in}` |
| `DELETE /api/admin/tokens/{id}` | 撤销指定令牌，包括其他管理员会话 |
| `DELETE /api/admin/tokens` | 撤销除当前管理员会话外的所有令牌 |
| `PUT /api/admin/password` | 使用 `{new_password}` 重置共享密码并撤销全部模型令牌，需 `PB_PASSWORD_MANAGEMENT=1` |
| `POST /api/admin/logout` | 撤销当前管理员会话 |

管理接口在登录后要求独立的管理员 Bearer 令牌。管理员与模型令牌的权限彼此独立，模型令牌仍受原有云端发送授权约束。

---

## 数据持久化、备份与升级

持久化目录（本地为 `PB_DATA_DIR`，Docker Compose 中为命名卷 `paperbridge_data` 挂载到 `/app/data`）包含：
- `paperbridge.db`（及 SQLite WAL 文件 `paperbridge.db-wal` / `paperbridge.db-shm`）
- `papers/`（导入的 PDF 原文及解析、翻译衍生文件）
- `llm_password.json`（可选，仅在启用 `PB_PASSWORD_MANAGEMENT=1` 并修改过共享密码后生成；`0600` 权限，仅存加盐 `scrypt` 哈希）

### 备份（推荐停机冷备，避免 WAL 热拷贝不一致）

```bash
# 1. 停止应用容器，确保 SQLite WAL 刷盘且无写入竞争
docker compose stop paperbridge

# 2. 将命名卷打包备份到当前目录 backups/
mkdir -p backups
docker run --rm \
  -v "$(docker compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["volumes"]["paperbridge_data"]["name"])' 2>/dev/null || echo "${PWD##*/}_paperbridge_data")":/data:ro \
  -v "$(pwd)/backups":/backup \
  alpine tar czf "/backup/paperbridge-$(date +%Y%m%d-%H%M%S).tar.gz" -C /data .

# 3. 恢复启动
docker compose start paperbridge
```

> 也可直接执行 `docker volume ls` 确认卷名后替换上述 `-v <volume_name>:/data:ro`。若需不停机热备数据库，请仅使用 `sqlite3 /app/data/paperbridge.db ".backup '/tmp/paperbridge-backup.db'"` 导出一致性快照，切勿直接 `cp` 正在写入的 `.db` 文件。

### 恢复

```bash
docker compose stop paperbridge
# 将 <volume_name> 与备份文件名替换为实际值
docker run --rm \
  -v <volume_name>:/data \
  -v "$(pwd)/backups":/backup:ro \
  alpine sh -c "rm -rf /data/* && tar xzf /backup/<backup-file>.tar.gz -C /data && chown -R 10001:10001 /data"
docker compose start paperbridge
```

### 升级

```bash
# 1. 先完成上述数据备份
# 2. 拉取最新代码并重建启动（单进程启动时会自动执行 schema 初始化与临时残留清理）
git pull --ff-only
make docker-up

# 3. 验证健康状态
curl -fsS http://127.0.0.1:8765/api/health
```

---

## 环境变量配置

复制 `.env.example` 为 `.env` 或在启动前通过环境变量传入：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `PB_DATA_DIR` | `./data`（Docker 内为 `/app/data`） | SQLite 数据库与导入论文 PDF 的存储目录 |
| `PB_SERVE_STATIC` | `1`（Compose 默认 `1`，开发可空） | `1` 时由后端同源托管 `frontend/dist`；分离部署后端可设为 `0` |
| `PB_BIND_HOST` | `127.0.0.1` | Compose 宿主机绑定地址，保持 `127.0.0.1` 可防止绕过反代 |
| `PB_PORT` | `8765` | Compose 宿主机映射端口 |
| `PB_ALLOWED_ORIGINS` | 空（回退本地开发/同源默认列表） | 逗号分隔精确允许来源（分离部署时填 Vercel / Netlify 来源，禁止 `*`） |
| `PB_LLM_PASSWORD` | 空 | 服务端大模型访问口令；非 `mock` 未配置时禁用模型调用 |
| `PB_PASSWORD_MANAGEMENT` | `0` | `1` 时允许管理员重置共享密码。若未启用管理员且已有共享密码，允许凭当前密码修改 |
| `PB_LLM_TOKEN_TTL_SEC` | `1800` | 解锁短期签名令牌有效期（秒，最小为 `1`） |
| `PB_ADMIN_USERNAME` | `admin` | 独立管理员用户名 |
| `PB_ADMIN_PASSWORD` | 空 | 独立管理员密码，留空时停用管理员后台 |
| `PB_ADMIN_TOKEN_TTL_SEC` | `1800` | 独立管理员会话有效期（秒，最小为 `1`） |
| `PB_TRUST_PROXY` | `0` | `1` 时信任反代 `X-Forwarded-For` 用于 429 限速；直连保持 `0` |
| `VITE_API_BASE_URL` | 空 | **前端构建期变量**：后端纯 origin（如 `https://api.example.com`），同源留空 |
| `PB_PROVIDER` | `mock` | 模型提供方：`mock` / `openai_compat` / `responses` / `anthropic` / `gemini` |
| `PB_API_FORMAT` | `auto` | 可选协议覆盖：`auto` / `chat_completions` / `responses` / `anthropic` / `gemini` |
| `PB_OPENAI_BASE_URL` | 空 | OpenAI 兼容 / Responses 网关地址（如 `https://api.openai.com/v1`） |
| `PB_OPENAI_API_KEY` | 空 | OpenAI / 网关 API Key（仅存于后端进程环境，绝不写入日志或前端） |
| `PB_OPENAI_MODEL` | 空 | 模型名称 |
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
   PB_OPENAI_BASE_URL=http://127.0.0.1:3425/v1 PB_OPENAI_API_KEY=<your-key> PB_OPENAI_MODEL=<your-model> \
   PB_LLM_PASSWORD=<your-strong-password> make run
   ```
2. **OpenAI Responses API (`/v1/responses`)**：
   ```bash
   PB_PROVIDER=responses PB_API_FORMAT=responses \
   PB_OPENAI_BASE_URL=http://127.0.0.1:3425/v1 PB_OPENAI_API_KEY=<your-key> PB_OPENAI_MODEL=<your-model> \
   PB_LLM_PASSWORD=<your-strong-password> make run
   ```
3. **Anthropic Messages API (`/v1/messages`)**：
   ```bash
   PB_PROVIDER=anthropic PB_API_FORMAT=anthropic \
   PB_ANTHROPIC_BASE_URL=http://127.0.0.1:3425/v1 PB_ANTHROPIC_API_KEY=<your-key> PB_ANTHROPIC_MODEL=<your-model> \
   PB_LLM_PASSWORD=<your-strong-password> make run
   ```
4. **Gemini API (`:generateContent`)**：
   ```bash
   PB_PROVIDER=gemini PB_API_FORMAT=gemini \
   PB_GEMINI_BASE_URL=https://generativelanguage.googleapis.com/v1beta PB_GEMINI_API_KEY=<your-key> PB_GEMINI_MODEL=gemini-2.5-flash \
   PB_LLM_PASSWORD=<your-strong-password> make run
   ```

> 示例论文（*Attention Is All You Need*，`1706.03762v7.pdf`）在三种真实协议下的完整提示词、操作与实测结果见 [示例论文测试报告.md](示例论文测试报告.md)。

---

## Mock 演示模式的已知限制

- `PB_PROVIDER=mock` 用于 100% 离线验证界面与证据校验管线，所有回答均明确标注“演示模式”。
- 全文和当前章节的概括问题会从所选范围内优先选取摘要和有代表性的研究正文，最多 8 段、每段最多 1500 字符。具体问题的候选段落超过 8 段时使用 BM25 检索，云端模型可将中文问题改写为英文关键词，Mock 模式只使用问题中已有的英文词。全文和当前章节检索无命中时也会选取代表性正文；缺少能支持回答的原文时会提示证据不足。

---

## 键盘快捷键

| 快捷键 | 功能 | 说明 |
| --- | --- | --- |
| `Alt+[` / `Alt+]` | 折叠或展开左栏 / 右侧 AI 助手 | 任意位置生效 |
| `Alt+1` / `Alt+2` / `Alt+3` | 切换左栏：目录 / 搜索 / 笔记 | 任意位置生效 |
| `Alt+Q` | 聚焦 AI 提问输入框 | 任意位置生效 |
| `Ctrl/Cmd+G` | 聚焦页码跳转输入框 | 任意位置生效 |
| `Alt+←` | 返回跳转前的原始阅读位置 | 已阻止触发浏览器后退 |
| `Alt+=` / `Alt+-` | 放大 / 缩小页面 | 保持视口中心不变 |
| `/` | 聚焦全文搜索框 | 单键快捷键（仅阅读区聚焦时生效） |
| `J` / `K` | 在当前页段落间向下 / 向上移动焦点 | 单键快捷键（仅阅读区聚焦时生效） |
| `Enter` | 选中当前聚焦段落并打开选区工具条 | 单键快捷键（仅阅读区聚焦时生效） |
| `Esc` | 关闭对话框、选区工具条或清除返回位置条 | 任意位置生效 |

> 可在右上角 **设置 → 界面与交互** 中关闭“启用单键快捷键（`/`、`J`、`K`）”以满足 WCAG 2.1.4 要求；关闭后 `Alt+*` 组合键仍正常工作。

---

## 开发、测试与 CI 命令

```bash
make setup          # 安装后端 venv 依赖、frontend npm ci 与 Playwright Chromium
make fixtures       # 生成确定性合成 PDF 测试夹具
make lint           # 后端 Ruff + 前端 TypeScript 严格检查
make test           # 后端 pytest + 前端 Vitest + 可用性脚本单测
make e2e            # 构建测试版前端并运行全部 Playwright 端到端用例与截图基线比对
make e2e-baseline   # 仅在界面有意变更时更新截图基线
make docker-config  # 校验 compose.yml 配置语法
make docker-build   # 构建多阶段生产 Docker 镜像
make docker-up      # 后台构建并启动容器
make docker-down    # 停止并移除容器（保留持久化命名卷）
```

GitHub Actions 工作流（[.github/workflows/ci.yml](.github/workflows/ci.yml)）在每次 Push（`main` / `master` / `renew`）与 Pull Request 自动执行，与本地 `Makefile` 检查一致：
1. **后端检查**：使用 Python 3.12 安装 `backend[dev]`，生成夹具后执行 `ruff check app tests`、`pytest -q` 与 `python -m pytest usability/test_analyze.py -q`。
2. **前端检查**：使用 Node 20 执行 `npm ci`、`npx tsc --noEmit`、`npm run test -- --run`，并分别验证同源与自定义 `VITE_API_BASE_URL` 两种 `npm run build` 构建。
3. **容器检查**：执行 `docker compose config -q`、`docker build`，并启动非 root（UID `10001`）容器验证 `/api/health` 返回 `ok: true` 与 `fts5: true`。

相关验收文档：
- [TEST_REPORT.md](TEST_REPORT.md) — 全量测试矩阵、性能预算实测与待人工执行项
- [示例论文测试报告.md](示例论文测试报告.md) — *Attention Is All You Need* 实测提示词、操作与结果
- [A11Y_CHECKLIST.md](A11Y_CHECKLIST.md) — WCAG 2.2 AA 逐条对照与已知 PDF 限制
- [usability/README.md](usability/README.md) — 真人可用性测试执行包与统计脚本
- [DECISIONS.md](DECISIONS.md) / [PROGRESS.md](PROGRESS.md)

---

## 常见问题（FAQ）

1. **提示“当前 PDF 为扫描件，暂不支持 OCR”？**

   PaperBridge 仅处理含可提取文本层的英文学术 PDF，不内置 OCR 识别。

2. **目录来源显示“按标题识别”或“按页范围划分”？**

   当原 PDF 不含书签大纲（Outline）时，系统自动降级为标题字体启发式识别或每 5 页分块，所有目录跳转与“当前章节”范围问答依然可用。

3. **云端授权弹窗出现但点“拒绝”后会怎样？**

   拒绝授权后不会向第三方模型发送任何论文片段；本地阅读、全文搜索、笔记编辑、已有回答的证据回跳与 Markdown 导出均不受影响。

4. **如何清理或重置数据？**

   可在 **设置 → 数据与删除** 中单篇删除论文并追踪云端删除四态，或停止服务后清理 `PB_DATA_DIR` 目录（Docker 部署可使用 `docker compose down -v` 删除数据卷，操作前请确认已备份）。
