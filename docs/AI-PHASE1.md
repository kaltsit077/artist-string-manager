# AI 创作助手 · 阶段 1 交付说明

阶段 1 的目标是「能配置服务商、能选模型、能多轮对话、能停止、能重开接着聊」——基础设施先立住，不做图片反推与提示词提案。

- 审计结论与阶段规划见 [AI-ASSISTANT-PLAN.md](AI-ASSISTANT-PLAN.md)
- 模块边界与取舍理由见 [ARCHITECTURE.md](ARCHITECTURE.md)「AI 创作助手（阶段 1）」

---

## 1. 交付范围

| 编号 | 内容 | 状态 |
| --- | --- | --- |
| S1.1 | `data/ai/` 存储底座：原子写、按天备份（留 7 份）、`version` 字段、损坏文件另存 | 完成 |
| S1.2 | 密钥走 `safeStorage`，只回 `hasKey` + 尾 4 位；不可用时保存失败，不降级明文 | 完成 |
| S1.3 | Provider 配置 + 真实连接测试（`GET /models`，404/405/501 才降级探测） | 完成 |
| S1.4 | 模型注册：上下文窗口、最大输出、能力来源（declared / manual / probe）、默认聊天模型 | 完成 |
| S1.5 | SSE 流式：增量解析、`seq` 去重、真实 `AbortSignal` 取消、超时与空闲区分 | 完成 |
| S1.6 | 会话持久化：500ms 增量落盘（原子 rename）、启动把 `streaming` 改判 `aborted` | 完成 |
| S1.7 | AI 页签：三栏（会话 / 对话 / 状态）、可折叠左栏、窄窗右栏抽屉 | 完成 |
| S1.8 | 服务商与模型设置：AI 页内弹窗，不进「设置」 | 完成 |
| S1.9 | 上下文预算：窗口 × 0.6、80% 提示、发送前裁剪并回报丢弃条数 | 完成 |

阶段 1 **没有**改动的：生图链路（`GenView.generate()` → `gen:run`）、`promptSegments` 的数据结构、`history.json`、旧版 NovelAI Token 的存放方式。

---

## 2. 文件清单

### 新增（主进程，纯逻辑与通道分离）

| 文件 | 职责 |
| --- | --- |
| `electron/lib/ai/types.ts` | 纯类型层（只 `type`/`interface`，便于单测里 transpile） |
| `electron/lib/ai/store.ts` | `data/ai/` 读写：原子写、备份轮转、版本校验、损坏恢复 |
| `electron/lib/ai/secrets.ts` | Key 信封：`encrypt/decrypt/keyTail/maskKey`，注入 `SafeStorageLike` |
| `electron/lib/ai/providers.ts` | URL 归一、Key 脱敏、失败归类、模型 id 解析、结构归一与钳制 |
| `electron/lib/ai/http.ts` | `requestJson`：超时 / 取消 / 网络三类区分，报文脱敏 |
| `electron/lib/ai/sse.ts` | SSE 增量解析 + `data` 分片重组 + `[DONE]` 只触发一次 |
| `electron/lib/ai/tokens.ts` | 无 tokenizer 的估算（ASCII/4 + 每汉字 1），永远标 `estimated` |
| `electron/lib/ai/turn.ts` | `buildChatBody` + `streamChat`（流式、非流式回落、空闲超时） |
| `electron/lib/ai/context.ts` | 预算、裁剪、`toChatTurns` |
| `electron/lib/ai/sessions.ts` | 会话结构、脏数据归一、`markInterrupted`、`createSessionRepo` |
| `electron/ipc/ai.ts` | 14 个 `ai:*` 通道 + `ai:event` 广播；启动自检 |

### 新增（渲染层）

| 文件 | 职责 |
| --- | --- |
| `src/store/ai.tsx` | 会话列表、当前会话、流式增量、`seq` 去重、`pending` 缓冲与消费 |
| `src/components/ai/AiView.tsx` | 三栏容器、会话列表、页头（模型切换 / 设置 / 任务） |
| `src/components/ai/MessageStream.tsx` | 消息流、贴底滚动、用量行、aborted/error 留痕 |
| `src/components/ai/Composer.tsx` | 输入区：Enter 发送、Shift+Enter 换行、生成中变「停止」 |
| `src/components/ai/ProviderDialog.tsx` | 服务商 / 模型两页表单、测试、删除、默认聊天模型 |
| `src/styles/ai.css` | 本页样式，只用 `tokens.css` 令牌 |

### 修改

| 文件 | 改动 |
| --- | --- |
| `electron/main.ts` | 仅 2 处：`import { registerAiIpc }` + 文件末尾 `registerAiIpc({ getRootDir })` |
| `electron/preload.ts` | 新增 14 个 `ai*` 方法 + `onAiEvent`（返回退订函数） |
| `src/lib/api.ts` | `ArtistApi` 增加同批方法，事件类型 `AiEvent` |
| `src/App.tsx` | `TabKey` 加 `ai`，页签数组加「AI 创作」，首次访问才挂载 `AiStoreProvider` |
| `src/main.tsx` | 样式列表末尾加 `./styles/ai.css` |
| `package.json` | 新增 `verify:ai` |
| `scripts/smoke-data.cjs` | 通道数基线 72 → **79**（+7 会话/对话通道） |
| `scripts/gui-smoke.cjs` | 页签断言 5 → **6**（新增 AI 创作） |
| `AGENTS.md` / `CONTRIBUTING.md` | 加「改 AI 模块 → `npm run verify:ai`」 |
| `docs/ARCHITECTURE.md` | 新增 AI 段落；补界面层、事件时序、启动自检时机、上下文口径 |

---

## 3. 架构

```
渲染层 src/                     preload 桥                   主进程 electron/
─────────────────────────      ──────────────────────       ──────────────────────────────
AiView / MessageStream          window.artistApp.aiSend      ipc/ai.ts  (14 通道)
Composer / ProviderDialog  ───► aiSession* / onAiEvent ───►  ├─ lib/ai/sessions.ts  → store.ts → data/ai/
                                                             ├─ lib/ai/context.ts   → turn.ts → sse.ts
store/ai.tsx  (seq/pending)                                  ├─ lib/ai/turn.ts     → http.ts (net.fetch)
                                                             └─ lib/ai/secrets.ts  → safeStorage
        ▲                                                            │
        └──────────────  ai:event (start/delta/done/trimmed/session) ◄┘
```

三条不变式：

1. 渲染层不出网。`src/` 里没有任何 `fetch(`；请求只能经由主进程。
2. 纯模块不碰 Electron。`lib/ai/*` 除 `ipc/ai.ts` 外不 import `electron` / `node:fs`，靠注入 `fetcher` 与 `safeStorage` 保持可测。
3. 一份状态一份真相。会话内容在主进程落盘，渲染层只持有内存副本；重开应用从磁盘恢复。

---

## 4. 数据结构

`data/ai/providers.json`

```json
{
  "version": 1,
  "providers": [{
    "id": "prv_xxx", "name": "DeepSeek", "protocol": "openai-compatible",
    "baseUrl": "https://api.deepseek.com", "keyCipher": "<safeStorage 密文 base64>",
    "enabled": true, "lastTest": { "at": "...", "ok": true, "code": "unknown", "message": "..." }
  }],
  "models": [{
    "id": "mdl_xxx", "providerId": "prv_xxx", "modelId": "deepseek-chat",
    "displayName": "DeepSeek Chat", "contextWindow": 128000, "maxOutputTokens": 8192,
    "caps": { "text": true, "vision": false, "tools": false, "json": true, "stream": true, "reasoning": false },
    "capsSource": "manual",
    "params": { "temperature": 0.8, "topP": null, "reasoningEffort": null }
  }],
  "routes": { "chat": "mdl_xxx" },
  "fallback": { "enabled": false, "order": [] }
}
```

- `keyCipher` 永不出主进程；`ai:providers` 返回的是 `hasKey` + `keyTail`。
- `caps.vision` 默认 `false`——不勾就不发图，系统不假装看得见。
- `params` 里为 `null` 的字段**不发送**（`buildChatBody` 只写显式设过的值），避免把「没填」变成「填了 0」。

`data/ai/sessions/<id>.json`

```json
{
  "version": 1, "id": "cs_xxx", "title": "第一句…", "createdAt": "...", "updatedAt": "...",
  "modelId": "mdl_xxx", "task": "chat", "status": "idle", "revision": 4,
  "messages": [{ "id": "msg_x", "role": "assistant", "parts": [{ "type": "text", "text": "…" }],
                 "status": "complete", "usage": { "input": 21, "output": 37, "estimated": false },
                 "modelId": "deepseek-chat", "createdAt": "...", "completedAt": "..." }],
  "context": { "used": 42, "limit": 19200, "estimated": true }
}
```

`status`：`complete` / `streaming` / `error` / `aborted`。`parts` 是数组，阶段 1 只有 `text`；阶段 3 加图片与工具时不必改结构。

`data/ai/usage.json`：`{ version, entries: [{ at, sessionId, modelId, input, output, estimated }] }`，只留最近 2000 条。

---

## 5. IPC 通道

| 通道 | 入参 | 返回 |
| --- | --- | --- |
| `ai:providers` | — | `{ providers, models, routes, encryption: { available } }` |
| `ai:provider-save` | `AiProviderInput` | `{ ok, provider }` / `{ ok: false, code, message }` |
| `ai:provider-test` | `{ id?, providerId?, baseUrl?, key?, modelId? }` | `{ ok, code, message, models?, latencyMs? }` |
| `ai:provider-delete` | `id` | `{ ok, providers, models, routes }` |
| `ai:model-save` | `AiModelInput` | `{ ok, model, routes }` |
| `ai:model-delete` | `id` | `{ ok, models, routes }` |
| `ai:route-save` | `{ chat }` | `{ ok, routes }` |
| `ai:sessions` | — | `{ ok, sessions: AiSessionMeta[] }` |
| `ai:session` | `id` | `{ ok, session }` / `not_found` |
| `ai:session-new` | `{ modelId? }` | `{ ok, session }` |
| `ai:session-model` | `{ id, modelId }` | `{ ok, session }`（只换模型，清不掉上下文） |
| `ai:session-delete` | `id` | `{ ok }`；正在生成的会先 abort |
| `ai:send` | `{ sessionId, text, modelId? }` | `{ ok, session, messageId }`，**立即返回**，正文走事件 |
| `ai:cancel` | `{ sessionId }` | `{ ok, cancelled }` |
| `ai:event`（主 → 渲染） | — | `{ sessionId, seq, kind: start/delta/done/trimmed/session, … }` |

错误统一 `{ ok: false, code, message }`，`code ∈ auth / not_found / network / timeout / cancelled / rate_limit / bad_request / provider / no_key / no_safe_storage / invalid_input / corrupt_data / unknown`。界面按 `code` 分支，不解析中文文案。

---

## 6. 持久化机制

- **原子写**：写 `<name>.tmp` → `rename` 覆盖；失败抛异常给调用方，不静默回落（`main.ts#writeJsonFile` 会回落，所以 AI 侧独立实现了约 20 行）。
- **备份**：`data/.backups/ai/`，按天戳轮转，每个文件留最近 7 份。会话文件每次流式合并都写，因此 `{ backup: false }`——不给高频写入制造上千份备份。
- **版本**：文件带 `version`，不一致时先另存再返回兜底结构，不静默改写用户文件；解析失败的坏文件改名为 `.corrupt-<stamp>.tmp` 保留现场。
- **流式增量**：增量先入内存，`500ms` 节流落盘一次；`done` 时强制收尾写一次。崩溃最多丢半秒内容。
- **启动自检**：`repair()` 扫 `sessions/`，把残留的 `streaming` 消息改判 `aborted`、`running` 会话改回 `idle` 并写回。**挂在 `app.whenReady()` 之后**——`rootDir` 是那时才赋值的，注册通道时调用只会拿到空串（详见 ARCHITECTURE.md）。

---

## 7. 流式与取消

- **请求**：`POST {baseUrl}/chat/completions`，`stream: true` + `stream_options.include_usage`；`baseUrl` 结尾的 `/v1` 不重复叠加。
- **增量**：`createSseParser` 处理跨块切分、多行 `data:`、注释行、`[DONE]`（只触发一次）。主进程按 60ms 批量 `emit`，避免每个 token 一次 IPC。
- **去重**：`seq` 按会话单调递增，渲染层丢弃 `seq <= lastSeq` 的事件。
- **先到的事件**：`ai:send` 的增量可能早于返回值，渲染层按 `messageId` 缓冲，合并后**立即清空**（否则第二次发送时旧增量会被再贴一遍）。
- **取消**：渲染层 `ai:cancel` → 主进程 `AbortController.abort()` → `net.fetch` 抛出 → 归类 `cancelled`，已收到的正文保留、状态标 `aborted`，界面显示「已停止，这条回答不完整」。实测 454–477ms 内生效（含一轮 IPC 往返与渲染）。
- **超时**：连接超时与空闲超时分开计时（每收到一块就重置空闲计时），`timeout` 与 `cancelled` 不混为一谈。
- **非流式回落**：服务商忽略 `stream` 直接回 JSON 时，也能拿到正文与用量，不当作失败。

---

## 8. 上下文预算

- 预算 = `contextWindow × 0.6`（剩余留给输出与服务商自身开销）；非法窗口回落到 128k 口径。
- 估算口径：ASCII 约 4 字符 1 token，中日韩与全角字符 1 字符 1 token，每条消息 +4 固定开销；**始终标 `estimated: true`**，不冒充账单。
- 服务商回了 `usage` 就用真实值（界面不显示「估算」），没回才用估算值。
- 发送前裁剪：从最旧丢起、至少留最后一条，被丢条数通过 `trimmed` 事件提示；**本地历史永不删改**。
- 右栏显示「用量 / 预算」与百分比，达到预算 80% 变朱砂色。

---

## 9. 验证结果

| 项目 | 命令 | 结果 |
| --- | --- | --- |
| 类型与构建 | `npm run typecheck` / `npm run build` | 通过（565 kB，gzip 177 kB） |
| AI 模块单测 | `npm run verify:ai` | **45 项全过** |
| AI IPC 冒烟（临时脚本，未提交） | `node .scratch/verify-ai-ipc.cjs` | **15 项全过**（含「明文 Key 不落盘」「自检在 ready 之后执行」） |
| AI 端到端（临时脚本，未提交） | `node .scratch/e2e-ai.cjs` | **17 项全过** |
| 数据读写 | `npm run smoke:data` | **16 项全过**，真实 `data/` 三个核心 JSON 哈希不变 |
| GUI 壳层 | `npm run smoke:gui` | PASS（页签断言已更新为 6 个） |

端到端用本地假 OpenAI 服务端（SSE 逐字推送）跑真实窗口，覆盖：填 Key → 加密落盘 → 测试连接 → 发消息 → 中途增量在长（`len=5/29`）→ 完成后拼接与服务端输出逐字一致 → 用量取自服务商 → 会话落盘为 `complete` → 慢速档中途「停止」→ `aborted` 且保留半截 → 再发一条后第一条回答没有被重复拼接。

目检在独立 `ARTIST_DATA_DIR` 副本上进行（`.scratch/ai-visual-data`），未接触真实 `data/`：1440px 三栏 `216 / 946 / 264`；1120px 右栏转抽屉且对话区仍有 890px；左栏折叠为 44px 脊。

---

## 10. 已知限制

1. **只实现 `openai-compatible`**。协议列表里其余项是显式未实现，保存会被拒绝，不假装支持。
2. **没有 tokenizer**，全是字符估算；`usage` 优先用服务商返回值。
3. **思考过程不渲染**。`reasoning` 字段解析后未上屏，阶段 1 不展示思维链。
4. **右栏 `used` 略偏大**：它统计全部本地消息（含上一条失败的回答），而请求里会剔除 `error` 消息；方向保守，不会超窗。
5. **会话列表的条数在生成中不刷新**（`done` 之后才刷新），流式期间显示的是本轮开始前的数字。
6. **没有速率限制提示的专门 UI**，`rate_limit` 与其它错误一样显示文案。
7. 端到端与 IPC 冒烟脚本在 `.scratch/`（未提交）；仓库内保留的是 `npm run verify:ai` 的 45 项确定性单测。

---

## 11. 阶段 2 之前的准备

> 阶段 2 的完整方案见 [AI-PHASE2-PLAN.md](AI-PHASE2-PLAN.md)（预设系统与任务模式）。下面几条是它的前置项。

- 图片通道要新增 `ai:image` 受限读图（现有 `image:base64` 的 `path.isAbsolute` 分支等于任意本地文件读取，不能直接交给 AI 用），并先补模型的 `caps.vision` 判定。
- 提示词提案需要 `expectedRevision` / `conflict` 契约（已在 ARCHITECTURE.md 预留），并复用 `lib/domain.ts#cardParts` 的拼装，禁止另建一套。
- 长期记忆要增量累积到 `data/ai/memory.json`——`history.json` 会被 `trimHistory` 裁到 60 作品 / 2000 条，不能当作档案。
- 若接入工具调用，`parts` 里的 `tool` 类型已经预留，届时只需补主进程的工具执行与权限检查（业务层校验，不能只靠 UI 置灰）。
