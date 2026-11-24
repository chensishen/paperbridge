# Decisions

## 2026-11-24

### D-01 SQLite FTS 索引形态

- 问题：文档指定 FTS5/BM25，但段落使用 UUID 主键，外部内容表需要额外维护整数 rowid 映射。
- 选择：使用独立 FTS5 表，显式保存 `paragraph_id`、`paper_id`、`chapter_id` 与 `page`。
- 理由：删除、按论文过滤和测试更直接，检索行为仍为 BM25，不引入向量模型或外部服务。

### D-02 PDF 坐标转换

- 问题：PyMuPDF 坐标原点在左上，PDF.js viewport 采用 PDF 左下坐标。
- 选择：渲染时按页高做一次 Y 轴翻转，再交给 `convertToViewportRectangle`。
- 理由：选区、段落焦点框与证据高亮使用同一坐标系，避免高亮落到页面底部。

### D-03 浏览器测试运行时

- 问题：当前网络无法从 Playwright CDN 稳定下载 Chromium。
- 选择：macOS 且存在系统 Google Chrome 时，Playwright 使用系统 Chrome；其他平台仍回退到 Playwright Chromium。
- 理由：保持真实 Chromium 渲染与自动化能力，同时不把产品运行时绑定到某个下载源。

### D-04 加密 PDF fixture

- 问题：PyMuPDF 重新执行 AES 加密时会生成随机盐，导致同一脚本两次产物哈希不同。
- 选择：保存一个固定的最小加密 PDF 的 Base64 素材，fixture 脚本解码后写入 `encrypted.pdf`。
- 理由：测试仍由脚本生成，同时保证离线、可复现与字节确定。
