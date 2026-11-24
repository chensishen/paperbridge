# PaperBridge 真实模型测试结果

测试日期：2026-11-24  
模型网关：Magpie `http://127.0.0.1:3425/v1`  
模型：`group/auto-dfmodel`  
提供方：`openai_compat`  
浏览器：Google Chrome 158，1440×900

## 1. 测试范围

本轮只执行需要模型的用例，并继续使用以下两篇论文：

- **Attention Is All You Need**：15 页真实论文。
- **BridgeNet: A Synthetic Test Paper**：12 页确定性测试论文。

不重复导入、目录、缩放等不需要模型的用例。完整操作说明见
[`TWO_PAPER_TEST_PLAYBOOK.md`](TWO_PAPER_TEST_PLAYBOOK.md)。

## 2. 环境确认

```bash
PB_PROVIDER=openai_compat
PB_OPENAI_BASE_URL=http://127.0.0.1:3425/v1
PB_OPENAI_API_KEY=magpie
PB_OPENAI_MODEL=group/auto-dfmodel
```

网关连通性：

```bash
curl http://127.0.0.1:3425/v1/models \
  -H 'Authorization: Bearer magpie'
```

模型列表中确认存在 `group/auto-dfmodel`。应用设置接口返回：

```json
{
  "name": "openai_compat",
  "is_cloud": true,
  "model": "group/auto-dfmodel",
  "configured": true
}
```

## 3. 真实模型问答

| ID | 论文 | 范围 | 提示词 | 状态 | 证据 | 耗时 |
| --- | --- | --- | --- | --- | ---: | ---: |
| R-01 | Attention | 选中文本 | 这篇论文提出了什么架构？它为什么重要？ | `supported` | 4 | 12.1s |
| R-02 | Attention | 当前章节 | RNN 的主要并行化限制是什么？ | `supported` | 2 | 16.1s |
| R-03 | Attention | 全文 | What are the main WMT 2014 English-to-German results? | `supported` | 3 | 10.1s |
| R-04 | BridgeNet | 选中文本 | 编码器堆叠了多少个相同层？依据是什么？ | `supported` | 1 | 9.1s |
| R-05 | BridgeNet | 当前章节 | What happens after self-attention in each encoder layer? | `supported` | 1 | 8.1s |
| R-06 | BridgeNet | 全文 | What is the main purpose of BridgeNet? | `supported` | 2 | 7.1s |

所有展示引文均由后端从 `paragraphs.text` 重新截取，`dropped_evidence=0`。

### 回答摘录

R-01：

> 论文提出了 Transformer 架构。它是一种仅基于注意力机制、完全摒弃循环和卷积的简单网络架构……

R-04：

> 编码器堆叠了十二个相同层（twelve identical layers），层间带残差连接。

R-06：

> The main purpose of BridgeNet is to serve as a compact translation architecture for
> constrained edge devices……

## 4. 两级解释

同一选区：BridgeNet 第 5 页编码器首段。

| 级别 | 状态 | 证据 | 耗时 | 结果 |
| --- | --- | ---: | ---: | --- |
| 入门 | `supported` | 1 | 11.1s | 用通俗语言说明十二层、残差、自注意力与前馈网络 |
| 学术 | `supported` | 1 | 12.1s | 说明信息流与局限，并指出不能据此推断参数共享、归一化与头数 |

学术解释实际内容：

> 所选文本描述编码器结构：由 12 个结构相同的层堆叠而成，层间使用残差连接；
> 每层先做自注意力，再进入前馈网络……原文未说明 12 层是否共享权重，
> “identical”通常指结构相同而非参数共享。

## 5. 选区翻译

输入原文：

```text
The encoder stacks twelve identical layers with residual connections.
Each layer applies self-attention before a feed-forward network.
```

真实译文：

```text
编码器堆叠了十二个相同的层，并带有残差连接。
每一层在前馈网络之前先应用自注意力。
```

结果：

- 状态：`succeeded`
- 演示模式：`false`
- 提供方：`openai_compat`
- 范围：选中文本 · 第 5 页
- 耗时：18.2s

## 6. 章节与全文翻译

| 任务 | 范围 | 进度 | 耗时 | 结果 |
| --- | --- | --- | ---: | --- |
| 章节翻译 | BridgeNet 2 Method（含子章节） | 20 / 20 | 177.3s | 20 段写入译文 |
| 全文翻译 | BridgeNet 正文，跳过 References | 45 / 45 | 192.5s | 25 段新译，20 段复用 |

全文翻译结果：

```json
{
  "translated": 25,
  "skipped": 20,
  "fallback_to_source": 0
}
```

## 7. 真实浏览器检查

Playwright 使用生产构建与系统 Chrome 检查：

- 设置接口返回 `group/auto-dfmodel`。
- 回答卡显示“已有证据”，不再显示“演示模式”徽标。
- 真实回答证据卡存在，页码为原文页码。
- 译文面板显示真实中文，不含“【演示译文】”。
- 浏览器控制台错误：0。

## 8. 测试中发现并修复的问题

### 8.1 证据段落 ID 带页码

模型最初返回：

```text
paragraph_id: "a476... | p.1"
```

后端把该值当作完整 ID，导致 5 条证据全部被丢弃。修复后：

- 提示词用 XML 式段落边界，只暴露纯 ID。
- 适配器在解析时清理 ` | p.N` 后缀。
- 复测得到 4 条有效证据，状态 `supported`。

### 8.2 翻译出现解释和 Markdown 标记

模型对只有标题的段落曾返回：

```text
**原文** 2.1 Encoder
**简体中文译文** 2.1 编码器
```

修复：

- 系统提示要求只输出纯译文，不解释、不引用原文、不加 Markdown。
- 增加异常响应检测：空响应、Markdown 围栏、`**原文**`、
  `**简体中文译文**`、异常超长内容。
- 异常时保留原文并标记 `low_confidence`，任务结果显示 `fallback_to_source`。

复测章节翻译：`20 / 20` 完成，异常回退 `0`，标题段正确输出“2.1 编码器”。

## 9. 不适用于真实模型的用例

以下用例依赖 `PB_PROVIDER=mock` 的故障注入，不能用来判断真实模型：

- `[[mock:invalid_evidence]]`
- `[[mock:partial]]`
- `[[mock:slow]]`
- `[[mock:error]]`

真实模型路径已用本地 stub 覆盖正常 JSON、无效 JSON、超时与鉴权错误；
这些测试仍属于自动化回归。

## 10. 自动化回归

```text
Python lint: PASS
TypeScript: PASS
pytest: 21 passed
Vitest: 3 passed
Playwright: 4 passed
axe: no serious/critical
```

## 11. 已知限制

- `group/auto-dfmodel` 是 Magpie 路由组，实际后端可能随路由变化。
- 章节与全文翻译为逐段同步调用，20 段约需 3 分钟；长论文需要更长等待。
- 真实模型仍可能返回无法通过证据校验的引用，此时界面会正确显示“证据不足”。
- API Key 只保存在本地 `.env`，不进入前端、日志或 Git。
