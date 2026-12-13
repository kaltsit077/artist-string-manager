# AI 创作助手：阶段 0 审计报告与阶段 1 实施计划

> 本文是《NAI5 AI 创作助手》方案的落地审计，**不含任何业务代码改动**。
> 结论以 `app_react/` 的真实代码与你本机的真实数据为依据；与方案原文冲突处都给出依据，不凭文件名推测。

---

## 一、结论摘要（先给判断）

1. **方案的大方向成立，但有一处前提是错的**：现项目不是「画师串 / 质量词 / 场景内容」三个输入框，而是**任意数量的提示词分段（`promptSegments`）**，三框只是旧版迁移兼容。你本机数据就是「2 段（第 1 段已停用）+ 段内 `//` 注释行」。按三框写回会直接破坏现有结构。（详见 §4.1）
2. **能复用的比方案预估的多**：历史记录里已经存着**每次出图的完整分段快照**（`history.json#fields`），不需要新建「历史适配层」；差异对比模块已存在（`lib/diff.ts`，目前只有一处用到）；密钥加密范式已有（`safeStorage`）；网络与代理、流式解析、备份轮转都有现成写法。
3. **真正缺的是一条「AI 侧」的竖线**：provider 配置、密钥、模型注册、会话、上下文、工具、授权、计费——仓库里**一行都没有**，也**没有任何** AI 相关依赖。
4. **最该砍的三件事**：四协议全适配、结构化预设编辑器的完整形态、模型能力自动探测。这三项是成本大头、收益在阶段 3 之后，且都会诱发第二套机制。
5. **最该守住的一条线**：生图链路**零改动**。AI 只写提示词分段与参数，出图仍走 `GenView.generate()` → `gen:run`。L4 生图由渲染层执行、主进程只签发一次性授权票据，不把 `gen:run` 拆成函数。

优先级按你给的顺序执行：**现有工具稳定性 > 数据与权限架构 > AI 功能完整性 > UI**。

---

## 二、审计方法与覆盖范围

### 2.1 我实际读过的本仓库代码

| 区域 | 文件 | 用途 |
| --- | --- | --- |
| 主进程 | `electron/main.ts`（1584 行，全文检索 + 关键段精读） | IPC 契约、设置/历史读写、密钥、生图链路、图片通道 |
| 桥 | `electron/preload.ts` | 63 个 `invoke` 方法 + `onGenProgress` + `filePath` |
| 纯模块 | `electron/lib/{prompt-parser,nai-api,nai-stream,lineage,png-metadata,tag-dictionary,gen-extras}.ts` | 解析、出图载荷、流帧、版本线、元数据 |
| 渲染层 | `App.tsx`、`components/gen/{GenView,GenParams}.tsx`、`components/history/HistoryView.tsx`、`components/ui/SettingsDialog.tsx` | 页签壳、分段与参数状态、历史消费、设置入口 |
| 领域/状态 | `src/lib/{api,format,diff,domain}.ts`、`src/store/library.tsx`、`src/types.ts` | 类型、拼装、差异、词库状态 |
| 规则 | `AGENTS.md`、`CONTRIBUTING.md`、`docs/{ARCHITECTURE,LAYERS,FRONTEND-LAYOUT-RULES}.md` | 分层、单一真相源、布局硬约束 |
| 真实数据 | `data/generate/{settings,history}.json`（372 条出图记录） | 分段结构、参数集、历史语料 |

### 2.2 参考仓库（2786886095/novelai-image-desktop）

只读了三个文件与 README，**没有**通读全库，因此本文对参考项目的描述只覆盖这三点：

- `src/agent/provider-catalog.ts`：16 个预设服务商，映射到 4 种传输协议（`openai-compatible` / `openai-responses` / `anthropic-messages` / `google-gemini`）；能力字段有 `vision/reasoning`，并区分 `metadataSource: api | catalog | unknown`。运行适配用的是 `@ai-sdk/*` 全家桶。
- `src/agent/types.ts`：`AgentConversation`（含 `compactCount / lastCompactedAt / lastSummary / context: {used,limit,percent,danger,estimated}`）、`AgentMessage`（含 `usage: {input,output,reasoning,cacheRead,cacheWrite,cost,estimated}`）、`AgentToolExecution`、`AgentPermissionRequest`、`AgentEvent`（统一事件流，含 `permission` / `permission-resolved` / `apply-prompt`）。
- `electron/ipc/pi-agent-approval.ts`：授权是**挂在 AbortSignal 上的 Promise**，10 分钟超时、`respond('always')` 被明确拒绝（「每次操作都需单独确认」）、同一请求只会结算一次。

结论：**设计可以借鉴，依赖不要借鉴**。我们不需要 `@ai-sdk/*`（Electron 主进程 `net.fetch` 已经能拿到真正的 `ReadableStream`，`nai-stream.ts` 就是自己解帧的），也不需要酒馆（lorebook / 角色卡 / persona）那一整套。

---

## 三、现有系统实测

### 3.1 运行时与边界

```text
React 页签 (src/App.tsx)
  -> window.artistApp（electron/preload.ts，63 invoke + 1 event）
  -> ipcMain.handle（electron/main.ts，65 个 handler）
  -> data/*.json / images / OS 能力
```

- 窗口：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`，主窗 `minWidth 1120 / minHeight 650`（`main.ts:419`）。
- CSP：`default-src 'self'; connect-src 'self' https:`（`index.html:6`）。技术上网可以直连，但**纪律上渲染层不联网**——`src/` 里 `fetch(` 出现 0 次，全部网络在主进程。
- 页签：`gen / history / library / dict / comic`，**首次访问才挂载、之后只切显隐**（`App.tsx:45-48`）。跨页投递按 `at` 去重、消费后清空（`prefill / droppedImage / DictIntent`）。

### 3.2 提示词数据模型（关键）

```ts
// src/lib/format.ts:5
type PromptSegment = { id, name, text, negative?, group?, enabled?, locked? }
```

- 分段的**数量、顺序、启停**由用户决定；`buildPrompt(segments, mode)` 是唯一拼装点（`format.ts:217`），正面与负面各一套列表。
- 旧三框只作为迁移兼容存在（`LEGACY_SEGMENT_KEYS`，`format.ts:57`），不是现行模型。
- 你本机 `data/generate/settings.json#promptSegments` 实际是 **5 段**：第 1 段 `enabled:false`（保留的旧版画师串），其余段里含 `// 1. 核心画风…` 注释行和 `1.4:: semi-realistic, 2.5d, … ::` 这种**多词条权重块**。（初版审计写「2 段」是截断日志导致的误读，2026-12-11 复核实为 5 段，`segments.length === 5`。）
- 权重语法只有两处解析：渲染层 `format.ts#parseTagWeight`（认 `1.2::tag::` 与 `(tag:1.2)`）、主进程 `prompt-parser.ts#splitTopLevel`（**能保住 `15::a, b, c::` 块不被逗号切开**）。`format.ts#splitPromptTags` 按逗号先切，**不认块**——不能拿它做差异分析。

### 3.3 出图链路

```text
GenView.generate()
  -> buildGenerationPayload({ prompt: buildPrompt(segments,'lines'), fields: segments, ...params })
  -> api.genRun -> ipcMain['gen:run']（main.ts:1021）
       -> nai.applyEffort -> nai.buildPayload -> genExtras.applyGenerateExtras
       -> generateBuiltStream（流式帧推送 gen:progress）/ 回退 generateBuilt
       -> 落盘 data/generate/images/<id>_<n>.png
       -> appendLineage + writeGenHistory
```

- 一次点击 = 一个版本；`files[]` 与 `params.seeds[]` 一一对应。
- 进度事件只发给发起窗口（`event.sender.send('gen:progress')`），**渲染层卸载就收不到**——这条对「AI 流式」是同一个坑（见 §5.7）。

### 3.4 历史记录（现成的语料）

`data/generate/history.json` 一条记录的真实字段：

```
id, createdAt, model, prompt, negative, effort,
reference, precise, vibe, group,
fields: PromptSegment[]      <-- 生成当时的完整分段快照
params: { width,height,steps,scale,sampler,seed,seeds,count,strength,noise,batchCount,interval }
files: string[], workId, parentId, number, branchId, branchNumber,
operation: { kind: 'generate'|'img2img'|... }, images, trashed
```

- 当前 372 条；保留策略 `lineage.trimHistory` 默认 **60 条作品线 / 2000 条记录**（`lineage.ts:257`）。
- 「长期画像」如果只读这张表，超过上限就会被裁掉；且 `gen:save-history` 允许渲染层**整包回写**，Agent 绝不能走这条路。

### 3.5 设置与密钥

- `data/generate/settings.json`：`apiKey / model / endpoint / groups / accounts / activeId / steps / proxy / subscription / promptSegments / negativeSegments / promptSegmentPresets / charCaptions / stylePresets / ...`。
- **NovelAI API Key 是明文**存在 `settings.json#accounts[].key`（`ARCHITECTURE.md` 也这么写）。`gen:settings` 只回 `hasKey + tail`，但文件本身没加密。
- 唯一用 `safeStorage` 的是**翻译**密钥（`main.ts:47-55`，`translation-settings.json`）。这是个可以直接照抄的范式。
- `stylePresets` 是「风格提示词预设」（`{name, prompt}`），**不是**方案里的任务预设，两者不能混用同一个字段。

### 3.6 已有可借用的小机制

| 机制 | 位置 | 能否给 AI 用 |
| --- | --- | --- |
| 数据备份轮转 | `backupRoot` / `backupFile` / `GEN_BACKUP_KEEP`（`main.ts:249,251,681`） | 直接复用，AI 数据同样按天备份 |
| JSON 读写 | `writeJsonFile` / `readJsonArray`（`234/265`） | 复用；但**非原子**，会话文件要 tmp + rename |
| 系统代理 + `net.fetch` | `naiFetch`（`778`） | 思路复用，**不要**复用 `session.fromPartition('nai-proxy')`（那是 NAI 中转专用规则） |
| 流式增量解析 | `nai-stream.ts`（length-prefix + msgpack） | 协议不同（AI 是 SSE），但「不缓存整包、逐帧产出」的做法照抄 |
| 图片转 base64 | `image:base64`（`1217`） | **有洞**：`path.isAbsolute(input)` 放行任意路径（§5.4） |
| 差异对比 | `lib/diff.ts#segmentDiffs(64) / diffTokens(27)` | 已实现但目前只有 `backfillDiff` 在用，正好给提案用 |
| 一次性投递 | `prefill + at`（`GenView.tsx:209-247`） | AI 写回可以直接接，但只有「追加 / 整组替换」两种粒度 |
| 校验脚本 | `scripts/verify-*.cjs`（transpile + vm 跑纯函数） | 新模块的确定性单测照这个写，不引入 jest/vitest |

---

## 四、方案与现状的逐条对照

### 4.1 必须先纠正：不存在「三个输入框」

方案第 12、15、16 节反复要求「AI 写回画师串 / 质量词 / 场景内容三个区域」。实际：

- 数据里是 `promptSegments: PromptSegment[]`，**段数任意**，可启停、可锁定；
- 你的真实数据是 2 段、第 1 段停用、段内含注释行与权重块；
- 三框只在 `LEGACY_SEGMENT_KEYS` 里作为旧数据迁移路径存在。

**因此写回契约必须改成**：AI 提案以 `{ segmentId, name, text | negative }` 为单位，`name/group` 只用于让模型理解语义（「这一段是画师串」），**不作为定位依据**；对不存在的段只能「追加新段」，不能「按名字重建三段」。临时指令与预设里的「画师串 / 质量词 / 场景」只是**语义提示**，不是结构。

这一条如果不先定，后面所有写回、差异、撤销都会长在三框这个假前提上。

### 4.2 可复用（不用新建）

| 方案要求 | 现状 | 复用方式 |
| --- | --- | --- |
| 读取历史图片的提示词与参数 | `history.json` 已有 `prompt/negative/params/fields` | 直接读 `readGenHistory()`，**不建新历史系统** |
| 提示词语法 / 权重 | 主进程 `prompt-parser.ts`，渲染层 `format.ts` | 工具侧用 `parsePrompt`（块感知）；拼装仍走 `buildPrompt` |
| 词库 / 画师 / 词典查询 | 主进程内存 `groups` + `dict.search` | 只读工具直接查，不用新 IPC 端口 |
| 应用提示词到编辑器 | `prefill` 一次性投递 | 复用去重规则，扩展成「按段 patch」 |
| 差异展示 | `lib/diff.ts` | 段落级直接用；token 级由主进程算（§5.6） |
| 密钥加密 | `safeStorage`（翻译密钥） | 照抄范式，新文件 `data/ai/providers.json` |
| 生成执行 | `gen:run` + `GenView.generate()` | **零改动**，渲染层在授权后调用 |
| UI 壳 | `Modal / Confirm / Toast / tokens.css / lucide-react` | 直接复用，「朱砂档案」不变 |
| 验证 | `verify-*.cjs` 模式 | 新增 `verify:ai` |

### 4.3 必须新建（仓库里 0 行）

| 模块 | 现状证据 |
| --- | --- |
| Provider 配置 / 协议适配 / 连接测试 | `preload.ts` 无任何 `ai:*` 通道；依赖只有 `react / react-dom / lucide-react` |
| 模型注册与能力标记 | 只有 NAI 出图模型列表 `nai.MODELS`，与 LLM 无关 |
| 会话与消息持久化 | `data/` 下无会话文件；无 `sessions` 概念 |
| Agent 循环 / 工具注册 / 授权 | 无 |
| 上下文预算与压缩 | 无；`gen` 也不需要 |
| Token / 费用账本 | 无 |
| 视觉输入通道（受限） | 只有 `image:base64`（宽口径）与 `png:read`（只读元数据） |
| 任务模式 / 任务预设 | `stylePresets` 是出图风格预设，语义不同 |
| 长期画像 / 偏好 / 知识库 | 无 |
| 图片引用对象（稳定 ID） | 历史图身份 = `rec.id + files[i]`，删除记录会 `unlink` 文件（`gen:delete`） |

### 4.4 明确的冲突点（不能"照方案实现"）

| # | 方案原文 | 冲突 | 处理 |
| --- | --- | --- | --- |
| 1 | 「三个主要输入区域」 | 见 §4.1 | 改按段写回 |
| 2 | 「API Key 必须安全保存」 | 现有 NAI Key 明文 | 新模块只走 `safeStorage`；**不迁移旧 Key**（迁移=改数据契约），并在 UI 里如实标注两条路径 |
| 3 | 「AI 不允许访问本地文件」 | `image:base64` 放行任意绝对路径 | 新开 `ai:image`（只认 `gen images` / `images` 下的相对路径 + 会话内已登记引用） |
| 4 | 「Agent 执行生图」 | `gen:run` 是带 `genBusy` + 进度推送 + lineage 的闭包 | 由渲染层在授权后调 `generate()`，主进程不抽函数 |
| 5 | 「不要为 Agent 破坏三个输入区域」 | 实际是 N 段 | 保留全部手动编辑能力，AI 只做「提案 + 应用」 |
| 6 | 「预设不能只是一个文本框」 | 结构化编辑器会把 systemPrompt 拆成多块再拼 | 收敛到唯一拼装函数 `composeSystemPrompt()`（§6.6） |

---

## 五、我认为不合理、成本过高或风险较大的设计

按「会不会造成两套机制 / 会不会改数据契约」排序。

### 5.1 【高】「三框写回」会直接破坏现有结构
依据见 §4.1。你本机的停用段 + 注释行 + 权重块，在「重建三段」的实现下会全部丢失。**必须改成按段 id 的 patch。**

### 5.2 【高】长期画像不能只靠 `history.json`
`trimHistory` 会裁到 60 条作品 / 2000 条记录。方案要求「长期习惯」，但数据源会随时间被裁。
建议：画像统计**增量累加**进 `data/ai/memory.json`（每次出图后按 `id` 去重追加一条轻量样本：权重分布、画师共现、质量词、负向词），而不是每次重扫全表。重扫只作为「重建统计」按钮的显式操作。

### 5.3 【中】密钥双轨会被用户当成"已加密"
新增 Provider 用 `safeStorage`，旧 NAI Key 仍明文。如果设置页只写「密钥已安全保存」，是误导。
建议：AI 页标注「本模块密钥由系统安全存储加密；NovelAI Token 仍是旧版明文存储」，并给一条后续统一迁移的待办（不在阶段 1 做）。

### 5.4 【高】`image:base64` 是权限漏洞
`main.ts:1222` 的 `|| path.isAbsolute(input)` 让渲染层能把**任意本地文件**读成 base64。现在只被 img2img 用，一旦被 Agent 的「视觉引用」复用，等于把「模型不能读本地文件」这条硬约束直接作废。
建议：新增 `ai:image({ sessionId, refId })`，refId 必须在会话 `refs` 里登记过；路径必须 `startsWith(genImages())` 或 `startsWith(imageRoot())`；返回前按长边缩放到 ≤1536 再编码（省 token、防超大 PNG）。

### 5.5 【中】四协议全适配是阶段 1 的成本陷阱
参考项目靠 `@ai-sdk/*` 抹平协议差异，我们不引这套依赖。手写四套（OpenAI Chat / OpenAI Responses / Anthropic Messages / Gemini）意味着四套消息结构、四套流式事件、四套 usage 字段。
建议：**阶段 1 只做 `openai-compatible`（含 Chat Completions + 主流中转）**；`protocol` 字段留着，`adapters/` 目录留空接口。Responses / Anthropic / Gemini 在阶段 3 之后按真实需求补。

### 5.6 【中】token 级差异不能用 `splitPromptTags`
它按逗号切，遇到 `15::masterpiece, best quality, aesthetic::` 会切成三条假词条，差异高亮会指错位置。
建议：差异在**主进程**用 `prompt-parser#splitTopLevel` 算好，渲染层只渲染（新增 `ai:diff`）。否则就得在 `lib/format.ts` 补一个块感知版本——那就是第二套解析，违反 `LAYERS.md`。

### 5.7 【高】流式 + keep-alive 会丢消息
`gen:progress` 只发给发起窗口，页签切走若卸载就断。AI 页签必须遵守现有 keep-alive 规则（首次访问挂载后常驻），并且**流式增量要落在 `store/ai` 里**，不能只存在组件 state；主进程按 `sessionId` 缓存最近事件，切回可续。

### 5.8 【中】「预设结构化编辑器」会催生第二套 prompt 拼装
方案列了 10 个区块 + 变量注入 + 三级优先级 + 版本。如果每块各拼一段，再加上「临时指令」「用户画像」「任务模式」——就是 4 套规则在拼同一个 system prompt，正是仓库纪律最忌讳的形态。
建议（§6.6）：`sections` 只是**数据形状**，拼装只有 `composeSystemPrompt(preset, task, vars)` 一处；高级模式编辑的是「拼装后的全文」，保存时整体存 `override`，不做反向拆解。

### 5.9 【中】模型能力"自动探测"会烧钱且不可靠
方案要求区分「声明 / 手标 / 探测」。真实可做的只有：`/models` 列表 + 预设目录 + 用户手标 + **失败后归类提示**（400 报「不支持图片输入」→ 标 `vision:false` 并建议换模型）。真正的「试跑一张图」等于付费探测，不做。

### 5.10 【低】费用只能估算
本地没有 tokenizer，也不该引入。用「字符估算（ASCII/4 + CJK×1.1）+ 用户可配价格表」得到 `estimated: true` 的数字，界面上明确写「估算」。不能出现"账单"措辞。

### 5.11 【低】第 6 个页签的宽度预算
主窗 `minWidth 1120`。AI 页若要「左会话 + 中消息 + 右任务栏」，1120 下三栏都会挤。
建议：左栏可折叠（默认 216px，折叠成 44px 图标条），右栏在 <1280px 时折叠进「任务」按钮抽屉；与 `FRONTEND-LAYOUT-RULES` 的「控件占满、按钮不换行」一起在阶段 1 定死，避免后期返工。

### 5.12 建议**不做**的部分（阶段 1–6 外）
- 漫画分镜工作流（方案自己也说别挤占）；
- 酒馆角色卡 / lorebook / persona（方案明确排除）；
- 把 `history.json` 扩成 AI 专用表（会改数据契约）；
- 任何让渲染层直接联网的实现（破坏分层与 CSP 心智）。

---

## 六、适配本项目的目标架构

### 6.1 目录落位（新增文件，主进程只加一行注册）

```text
app_react/
  electron/
    ipc/ai.ts                 // registerAiIpc(ctx)：所有 ai:* 通道在这里注册
    lib/ai/
      types.ts                // 纯类型（provider/model/session/message/tool/permission）
      providers.ts            // 协议归一化 + 预设目录（照参考项目，但不含 SDK 字段）
      secrets.ts              // safeStorage 加解密 + 可用性探测
      store.ts                // data/ai/*.json 读写（原子写）、备份、迁移
      http.ts                 // net.fetch 封装：JSON / SSE / AbortSignal / 超时
      sse.ts                  // 0 依赖 SSE 增量解析
      models.ts               // 模型注册表 + 能力（declared/manual/probe）+ 路由
      sessions.ts             // 会话与消息持久化、切页状态
      context.ts              // 预算估算、裁剪、摘要（纯函数优先）
      presets.ts              // 任务预设 + composeSystemPrompt（唯一拼装点）
      tools/index.ts          // 工具注册表（schema / level / executor）
      tools/read.ts           // L0 只读：history / library / dict / current prompt
      tools/propose.ts        // L2 提案：纯产出，不写任何数据
      approval.ts             // 一次性票据（argsHash + 过期 + 取消）
      turn.ts                 // 单轮 agent loop：流式、工具循环、预算、取消
      usage.ts                // 调用账本（estimated）
      memory.ts               // 画像样本、偏好、案例（阶段 5）
  src/
    components/ai/            // AiView / ConversationList / MessageStream / Composer /
                              // ReferenceBar / ProposalCard / ApprovalBar / TaskPanel / ProviderPanel
    lib/ai-client.ts          // 只调 window.artistApp.ai*
    store/ai.tsx              // 会话 + 流式增量 + 待授权（切页不丢）
  data/ai/                    // 新数据根：providers.json / sessions/ / presets.json / memory.json / usage.json
```

`electron/main.ts` 只加：
```ts
import { registerAiIpc } from './ipc/ai';
registerAiIpc({ rootDir, getGroups: () => groups, readGenHistory, imageRoot, genImages, backupFile });
```
（`main.ts` 已经 1584 行，Agent 逻辑一行都不该再塞进去。）

### 6.2 数据契约草案

**`data/ai/providers.json`**（密钥密文，`gen:settings` 永不返回）
```ts
{
  version: 1,
  providers: [{ id, name, protocol: 'openai-compatible', baseUrl,
                keyCipher, enabled, lastTest: { at, ok, message } }],
  models: [{ id, providerId, modelId, displayName,
             contextWindow, maxOutputTokens,
             caps: { vision, tools, json, stream, reasoning },
             capsSource: 'declared'|'manual'|'probe',
             params: { temperature, topP, reasoningEffort } }],
  routes: { chat, reverse, optimize, diagnose, style, batch },   // task -> modelId
  fallback: { enabled, order: modelId[] }
}
```

**`data/ai/sessions/<id>.json`**
```ts
{ id, title, createdAt, updatedAt,
  task, modelId, presetId, presetVersion,          // 版本一致性：产物记版本
  messages: [{ id, role, parts: [{type:'text'|'image'|'tool-call'|'tool-result'}], usage, status }],
  artifacts: [{ id, kind:'image-analysis'|'prompt-proposal'|'param-proposal'|'diagnosis', at, data }],
  refs: [{ id, kind:'gen-record'|'image'|'tag'|'combo',
           recordId?, file?, sha1?, label, unavailable?:'deleted'|'missing'|'replaced' }],
  context: { summary, summarizedUpTo, used, limit, estimated },
  budget: { calls, promptTokens, completionTokens, costEstimated }
}
```
`refs` 里**必须**有 `sha1` 与 `unavailable`：历史记录删除会 `unlink` 图片，引用不能"默默指向另一张同名文件"（这点直接抄参考项目的三态设计）。

**`data/ai/presets.json`**：`{ version, presets: [{ id, task, scope:'system'|'user', name, sections:{role,goal,procedure,depth,output,syntax,habits,vision,constraints}, override?, currentVersion, versions:[{version,at,snapshot}] }] }`

**`data/ai/usage.json`**：`{ version, entries:[{ at, sessionId, modelId, in, out, images, costEstimated }] }`（按天聚合，保留 90 天）

### 6.3 IPC 草案（全部 `ai:` 前缀，窄方法）

| 通道 | 作用 | 权限 |
| --- | --- | --- |
| `ai:providers` / `ai:provider-save` / `ai:provider-test` | 服务商 CRUD 与**真实**连通测试 | L0 |
| `ai:models` / `ai:model-save` / `ai:model-refresh` | 模型注册、`/models` 拉取、能力手标 | L0 |
| `ai:routes` / `ai:route-save` | 任务默认模型 / 备用顺序 | L0 |
| `ai:presets` / `ai:preset-save` / `ai:preset-version` | 预设与版本 | L0 |
| `ai:sessions` / `ai:session` / `ai:session-new` / `ai:session-delete` | 会话 | L0 |
| `ai:send` / `ai:cancel` | 一轮对话 / 取消（AbortSignal 贯穿） | L0 |
| `ai:approve` / `ai:reject` | 一次性票据应答 | — |
| `ai:refs` / `ai:ref-meta` | 解析引用、读元数据（**不产生视觉费用**） | L0 |
| `ai:image` | 视觉引用（显式、受限、缩放） | L1 |
| `ai:diff` | 主进程算 token 级差异 | L0 |
| `ai:action-claim` / `ai:action-result` | L4 执行票据与回执 | L3/L4 |
| `ai:memory` / `ai:memory-rebuild` / `ai:usage` | 画像与账本（阶段 5） | L0 |
| 事件 `ai:event` | `{ sessionId, kind:'delta'|'reasoning'|'tool'|'permission'|'usage'|'done'|'error' }` | — |

事件通道照 `onGenProgress` 的写法：返回 `unsubscribe`，带 `sessionId` + `seq`，渲染层按 seq 去重。

### 6.4 权限模型（防"模型自授权"）

- **L0 读取**：`ai:*` 内部直接执行（历史、词库、词典、当前分段、参数）。
- **L1 分析**：视觉引用必须先由 `ai:image` 显式登记，且 UI 上标注「将上传 N 张图，估算 ¥x」。
- **L2 提案**：工具只返回结构化提案，**不写任何数据**。
- **L3 应用**：提案被用户在 `ProposalCard` 上确认 → 渲染层写回分段（走 `PromptPatch` 通道，`at` 去重、消费后清空）→ 回执给主进程记入 `artifacts`。
- **L4 生图 / 存词条 / 导出**：主进程只签发 `{ actionId, tool, argsHash, expiresAt }`，**不执行**；渲染层 `ai:action-claim` 拿到一次性 token 后调用现有 `generate()` / 现有词库写入路径，再 `ai:action-result` 回执。
  - `argsHash` 校验参数未被改写；`actionId` 为一次性、5 分钟过期；取消即作废。
  - `respond('always')` 一律拒绝（照参考项目）。

### 6.5 上下文管理

- 预算 = `contextWindow × 0.6`（留输出 + 工具结果）；字符估算，标 `estimated`。
- 裁剪顺序：旧工具结果 → 旧图片引用 → 早期对话（保留最近 6 轮）→ 生成 summary 存 `context.summary`，**原始消息永不删除**。
- 摘要用当前任务模型做一次普通调用，失败就退化成「截断 + 提示」，不阻塞对话。

### 6.6 预设的唯一拼装点

```ts
composeSystemPrompt({ task, preset, vars }) -> string
// 顺序：程序硬约束（安全/权限/不改数据） -> 系统预设 -> 用户预设 -> 临时指令
// vars 只注入：当前提示词分段、当前参数、用户画像摘要、引用清单、深度/格式选项
```
结构化编辑只编辑 `sections` 字段；「高级模式」编辑拼装后的全文，保存为 `override`。**任何组件都不许自己拼 system prompt。**

---

## 七、阶段 1 详细实施计划（模型管理与基础 Agent）

### 7.1 范围（只做这些）

Provider 配置 · 密钥（safeStorage）· 模型注册与连接测试 · 文本流式对话 · 多轮 · 会话持久化 · 模型切换 · 基础上下文预算 · 取消。

**不做**：视觉输入、工具调用、授权票据、预设编辑器、历史工具、写回、记忆、费用账本 UI（只落记账结构）。

### 7.2 任务拆分

| 步 | 内容 | 主要文件 | 验收 |
| --- | --- | --- | --- |
| S1.1 | `data/ai` 底座：原子写（tmp+rename）、`version` 字段、`backupFile` 轮转、缺文件即空结构 | `lib/ai/store.ts`、`lib/ai/types.ts` | 写入后重启可读；坏文件不覆盖，落 `.bak` |
| S1.2 | 密钥：`safeStorage` 可用性探测、密文存取、不可用时明确报错（不静默降级明文） | `lib/ai/secrets.ts` | `providers.json` 中无明文；`ai:providers` 只回 `hasKey` + 尾 4 位 |
| S1.3 | Provider 协议归一化 + 预设目录（只 `openai-compatible`）+ 真实连通测试（`/models`，失败再试最小 chat） | `providers.ts`、`http.ts` | 401 / 404 / DNS / 超时 四类错误各自可读；「URL 填了但没 key」不算通过 |
| S1.4 | 模型注册与路由：能力字段三源分离（declared/manual/probe）、任务默认模型、切换不清会话 | `models.ts` | 切到 `vision:false` 模型时，视觉请求被**拒绝并提示**，不假装看到图 |
| S1.5 | 对话链路：SSE 增量解析、AbortSignal 取消、超时、错误归类；`ai:event` 推送 | `sse.ts`、`turn.ts`、`ipc/ai.ts` | 取消 200ms 内停止且不写残缺消息；流式 delta 不重复、不乱序 |
| S1.6 | 会话持久化：消息落盘（**不**逐 delta 写盘，按 500ms 合并 + 结束时强制落盘）、标题自动取首句 | `sessions.ts` | 重启后可继续；`status:'streaming'` 的残留消息在启动时改判 `aborted` |
| S1.7 | 渲染层 AI 页签：keep-alive 接入、左会话/中消息/右任务栏（窄窗折叠）、底部输入 | `App.tsx`、`components/ai/*`、`store/ai.tsx` | 切走再切回，流式不丢、滚动位置保留 |
| S1.8 | Provider/模型设置 UI（AI 页内抽屉，不进 `SettingsDialog`） | `components/ai/ProviderPanel.tsx` | 保存即时生效；测试按钮有真实结果 |
| S1.9 | 上下文预算：估算 + 超 60% 提示 + 超限前截断（摘要留阶段 2） | `context.ts` | 估算标 `estimated`；截断只影响请求，不改本地原文 |

### 7.3 交付前验证（按 `AGENTS.md`，不默认全量）

```bash
cd app_react
npm run typecheck && npm run build          # 底线
node scripts/verify-ai.cjs                  # 新增：纯逻辑单测（见下）
npm run smoke:data                          # 改了 data/ai 读写路径
npm run smoke:gui                           # 改了全局壳层（新页签）
```

`verify-ai.cjs`（照 `verify-quick.cjs` 的 transpile + vm 写法）覆盖：
- 协议归一化（`baseUrl` 去尾斜杠、`/v1/v1` 不重复拼）；
- 能力门禁（`vision:false` + 图片请求 → 抛明确错误）；
- 上下文裁剪顺序与预算计算（含 0 值、超长单条）；
- SSE 帧解析（把一帧拆成三段喂进去，输出必须一致）；
- 票据 `argsHash` 变化即失效、过期即失效、二次应答被拒。

渲染层改动一律用**独立 `ARTIST_DATA_DIR` 副本**目检（导航、会话、流式、切页、窄窗）。

### 7.4 阶段 1 完成的判定（对应方案的验收）

1. 配置一个服务商（Base URL + Key）→ 连接测试返回真实模型列表；
2. 多轮对话，流式输出；
3. 中途切换模型，**会话上下文不丢**；
4. 关闭软件重开，会话与消息完整，滚动位置与选中的会话都在；
5. 任何时刻「停止」都能在 200ms 内中断，且不会留下半截消息；
6. `providers.json` 里看不到明文 Key，`gen:settings` 的输出里也没有 AI 的任何密钥字段。

---

## 八、需要你拍板的四件事

1. **AI 工作台的落位**：第 6 个页签（推荐，便于 keep-alive 与全宽三栏）／并入生图页做右侧抽屉（会挤画布，且与「生图」语义重叠）。
2. **密钥策略**：新增只走 `safeStorage`、旧 NAI Token 维持明文并在 UI 明示（推荐）／阶段 1 就把 NAI 账户迁移到加密（改数据契约，需带迁移与回滚）。
3. **L4 生图执行点**：渲染层拿一次性票据后调现有 `generate()`（推荐，生图链路零改动）／主进程把 `gen:run` 抽成函数复用（要重跑 `verify:lineage / verify:effort / verify:i2i`，风险高）。
4. **阶段 1 要不要「任务模式」**：建议只保留 `task` 字段与默认模型路由，六种模式的真正形态留到阶段 2 与预设一起做；否则阶段 1 就会为了「六模式」先造一套空壳预设系统。

---

## 九、附：本次审计发现的两处文档漂移（顺手记录，未修改）

- `docs/LAYERS.md` 写「preload 58 方法」，实际 63 个 `invoke` + `onGenProgress` + `filePath`（`quick-preload.ts` 另有 5 个）。
- `ARCHITECTURE.md` §Generation 写「历史保留 last 200 runs」，实际 `lineage.trimHistory` 默认 60 条作品线 / 2000 条记录。
