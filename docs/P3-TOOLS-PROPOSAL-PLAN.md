# P3 · AI 工具调用、提案与授权执行（REQ-017）实施方案

> 状态：`implemented`（2026-12-16，代码落地，`typecheck` + `build` 通过；待用户目检与 `verify:ai` / `smoke:data` 回归）。对应 `REQ-017`；依赖 `REQ-015`（P1 预设/任务）、`REQ-016`（P2 编译与只读上下文）。
> 依据：[总纲](NOVELAI-AGENT-MANGA-PLAN.md) P3、[P0 审查](P0-ARCHITECTURE-REVIEW.md) 接口边界、[P2 方案](P2-COMPILER-PLAN.md) 的只读上下文与预设拼装点。
> 日期：2026-12-16。本阶段**不碰 `gen:run` 链路内部、不建第二套写回、不触发生图以外的执行**。

## 1. 一句话结论

P3 在 P1/P2 的基础上补上「读 → 提案 → 确认 → 写回 → 授权生图」的闭环：

- 新增 `propose`（修改提案）任务与系统预设 `sys_propose_v1`，主进程把当前分段、参数与工具清单只读交给模型；
- 模型**只输出结构化提案**（按 `segmentId` 改哪一段、`before → after`、参数改动、可选生图请求），确认前不改任何数据；
- 用户点「应用」后，主进程按 `expectedRevision` + 逐段 `before` 双重校验写回，只动目标段的目标字段，其它段/停用段/注释原样保留，并记录回执；
- 生图请求以一次性授权票据（`argsHash`、5 分钟过期、一次性领取）走**现有 `gen:run`**，结果回执写回会话；
- 不新增 NAI 客户端、不新增生图历史、不新增图片写盘、不新增分段系统。

## 2. 影响判定（先判定，再动手）

### 2.1 会不会造成两套机制

| 风险 | 结论 |
|---|---|
| System Prompt 拼装 | 不会：仍只走 `presets.ts#composeSystemPrompt`，新增的只是 `tools` 只读变量槽位 |
| 提示词分段系统 | 不会：提案只改 `data/generate/settings.json` 里已有分段的字段，走 `main.ts` 同一个 `genSettings` 内存对象与 `writeGenSettings()` |
| 生图 / 历史 / 写盘 | 不会：授权后由渲染层调用现有 `api.genRun`（`gen:run`），记录仍由 `gen:run` 写入 `history.json` |
| 渲染层直接改磁盘 | 不会：AI 页没有文件写权限；写回只经主进程校验后的窄方法 |
| 模型自授权 | 不会：模型只能产出 `proposal`（提案）与 `action`（请求），票据只能由用户在界面上点击后签发，`always` 一律不存在 |

### 2.2 有没有更小的方案

已砍掉的部分：不实现服务商原生 function-calling 双向循环（只读工具由主进程在组 prompt 时直接执行并注入工具结果，模型侧只用结构化 JSON 表达提案/执行请求）；不新增分段、不删除分段、不重排、不改 `promptSegmentPresets`/`charCaptions`；参数只允许 `steps` 与 `model`；不提供一键撤销；不授权「保存到词库 / 导出 / 批量生成」。

### 2.3 数据契约变化（全部向后兼容）

| 契约 | 变化 | 兼容 |
|---|---|---|
| `AiTask` / `AI_TASKS` / `READY_TASKS` | 新增 `'propose'`（修改提案） | 旧会话 `task` 不受影响 |
| `AiRoutes` | 新增可选键 `propose`（空串回落 `chat`） | 旧 `providers.json` 缺键归一化为空串 |
| `AiErrorCode` | 新增 `'conflict'`（提案基线或分段内容已变化） | 旧 code 不变 |
| `AiMessage` | 新增可选 `baseRevision`（发送那一刻的创作数据修订号） | 旧消息无此字段，读回为 `undefined` |
| `AiSession` | 新增可选 `proposals: AiProposalRecord[]`、`actions: AiActionReceipt[]`（均限 50 条） | 旧会话缺字段按空数组归一化 |
| `AiPreset` 系统预设 | 新增 `sys_propose_v1`（propose，json） | 系统预设不进 `presets.json` |
| IPC 通道 | `ai:proposal-apply`、`ai:proposal-reject`、`ai:action-issue`、`ai:action-claim`、`ai:action-result`（85 → 90）；预加载新增事件 `gen:changed`（非 invoke 通道） | 旧通道全部保留 |
| `data/generate/settings.json` | 无新字段；只改已有分段的已有字段 | 旧文件直读 |

**不变量**：`revision` 是创作数据的内容摘要（`promptSegments`、`negativeSegments`、`steps`、`model`），不是新落盘的字段；写回时用实时计算的摘要与提案携带的 `baseRevision` 比对。

## 3. 工具注册表（`electron/lib/ai/tools.ts`）

工具按四级划分，P3 v1 的实际执行方式如下：

| 工具 | 级别 | P3 v1 行为 |
|---|---|---|
| `read_segments` / `read_params` / `read_artists` / `read_tag_library` / `read_history` | 只读（L0） | 主进程在拼 system prompt 前**直接执行**（复用 P2 的只读读取，仍不落盘、不暴露给渲染层），结果作为变量区注入；模型不自选只读工具 |
| `propose_edits` | 提案（L2） | 模型输出提案 JSON（`edits` / `paramEdits` / `artistSuggestions`）；只展示与等待确认，**不写任何数据** |
| `propose_generate` | 执行请求（L4 请求） | 模型输出 `action: { tool: 'generate', args }`；只展示授权条，不执行 |
| 「应用到分段」`ai:proposal-apply` | 写回（L3） | 用户点击后由主进程校验 revision + 逐段 `before`，写回 `genSettings` 并记回执 |
| 「授权并生成」`ai:action-issue → claim → gen:run → result` | 执行（L4） | 用户点击后签发一次性票据，领取后由渲染层调用现有 `gen:run`，结果写回执 |

`AI_TOOLS` 由 `composeSystemPrompt.vars.tools` 注入 `【可用工具】`，`PROGRAM_RULES` 第 3 条同步改为「不得自行修改数据或生图；修改与生图只能以提案/执行请求的形式提出，由用户确认后由应用层执行」。

> 说明：只读工具由主进程直接执行等价于「模型看到的只读工具结果」，但省掉了服务商兼容性参差的原生 tool-calling 往返；提案与执行仍是模型发起的结构化工具调用，只是确认与校验在应用层完成。未启用原生 function-calling 是本阶段的明确限制，不是已实现能力。

## 4. 提案协议（`AiProposal`）

定义在 `electron/lib/ai/types.ts`（类型），解析/校验/差异/修订号/写回计划在 `electron/lib/ai/proposals.ts`（纯模块，无 electron 依赖，主进程与渲染层共用同一份解析）。渲染层 `src/lib/proposal.ts` 只做再导出。

```ts
type AiProposal = {
  summary: string;                                   // 中文，一句话说明改了什么、为什么
  edits: Array<{
    target: 'prompt' | 'negative';
    segmentId: string;                               // 只认当前存在的分段 id
    field: 'text' | 'name' | 'enabled';
    before: string | boolean;                        // 必须是该分段当前值（防模型误读）
    after: string | boolean;
  }>;
  paramEdits?: Array<{ key: 'steps' | 'model'; before: string | number; after: string | number }>;
  artistSuggestions?: Array<{ name: string; reason: string }>;
  action?: {
    tool: 'generate';
    args: {
      prompt: string; negative?: string; model?: string;
      steps?: number; width?: number; height?: number; scale?: number;
      sampler?: string; seed?: number; seedMode?: 'fixed' | 'random';
    };
  };
  note?: string;                                     // 补充说明（可选）
};
```

- **输出约束**：`sys_propose_v1` 要求只输出一个 JSON 对象（可放 `json` 代码块）；字段裁剪上限统一在 `proposals.ts`：`edits ≤ 12`、`paramEdits ≤ 4`、`artistSuggestions ≤ 5`、正文 20000 字符（与 `normalizeSegmentList` 一致）。
- **触发规则**：没有可改之处就返回 `edits: []`；`action` 只在用户明确要求「生成/出图/画一张」时给出，且不写画师串与质量词（与 P2 铁律 5 一致）。
- **解析失败**：卡片不出现，消息流原样显示文本（与 P2 的容错策略一致，不重试、不自动修补）。

## 5. 写回与冲突检测（`ai:proposal-apply`）

流程（主进程）：

1. 读会话与目标助手消息；要求 `status === 'complete'` 且能解析出提案。
2. 幂等：同一 `messageId` 已有 `applied` 回执直接返回该回执；`rejected` 不再允许应用。
3. **冲突检测（整体）**：用当前 `genSettings` 计算 `proposalRevision(snapshot)`，与消息上的 `baseRevision` 比较；不一致 → 记 `conflict` 回执，返回 `code: 'conflict'`，不改数据。
4. **冲突检测（逐段）**：`edits` 按目标列表（`promptSegments` / `negativeSegments`）找 `segmentId`；找不到、`field` 非法、`before` 与当前值不一致 → 同样 `conflict`，不改数据。全部通过后才生成新数组（先在克隆上改完再一次性提交）。
5. **写回**：只改目标段的 `field`；未改分段、停用段（`enabled:false`）、`group`/`locked`/`negative` 等其它字段原样保留；`paramEdits` 中 `steps` 夹到 1–50，`model` 必须在 NAI 模型清单内。写回经 `main.ts` 的 `aiGenApply` 更新同一个 `genSettings` 对象并调用 `writeGenSettings()`（沿用每日备份）。
6. **回执**：`session.proposals` 追加 `{ id, messageId, at, status: 'applied', summary, baseRevision, revisionAfter, applied: [{target, segmentId, field}], paramKeys: [] }`；`session.revision += 1`；`session.proposals` 超过 50 条丢最旧。
7. **通知渲染层**：主进程向所有窗口广播 `gen:changed`（`{ source: 'ai' }`）；生成页收到后清掉未落盘的分段防抖计时器并重读 `gen:settings` / `gen:history`，避免旧状态回写覆盖 AI 写回。

`ai:proposal-reject` 只把该 `messageId` 记为 `rejected` 回执（不改数据、不删消息）。没有 `edits`/`paramEdits` 的提案不显示「应用」按钮。

## 6. 授权执行与票据（`electron/lib/ai/approval.ts`）

| 步骤 | 通道 | 说明 |
|---|---|---|
| 1. 展示 | 渲染层 | 授权条展示模型请求的完整 `args`（提示词、负面、模型、步数、尺寸），用户看到的就是将要发送的内容 |
| 2. 签发 | `ai:action-issue({ sessionId, messageId })` | 主进程从该消息解析 `action`，经白名单 + 钳制归一化 `args`，算 `argsHash`，生成 `{ actionId, tool, argsHash, expiresAt = now + 5min }`；同消息的旧未用票据作废 |
| 3. 领取 | `ai:action-claim({ actionId })` | 一次性：只能从 `issued` 领一次，过期/已领/未知都失败并返回明确 code；返回 `{ args, argsHash, expiresAt }` |
| 4. 执行 | 渲染层 `api.genRun(args)` | 调用**现有** `gen:run`，不新增客户端/写盘/历史逻辑；`gen:run` 抛错或 `genBusy` 时按失败回执 |
| 5. 回执 | `ai:action-result({ actionId, status, argsUsed, record? , error? })` | 主进程重算 `argsUsed` 的 hash 与票据 `argsHash` 比对（不一致记 `match:false` 且不算成功）；票据置 `consumed`；`session.actions` 追加回执 `{ actionId, messageId, tool, argsHash, match, status, recordId?, files?, error?, at }` |

- 票据**只存内存**（进程退出即失效），不落盘、不可跨会话复用；没有 `respond('always')` 之类的永久授权。
- `normalizeGenerateArgs` 只放行 `prompt`（必填、非空、≤ 20000 字）、`negative`、`model`（必须在 NAI 模型清单，缺省不带、由 `gen:run` 回落当前模型）、`steps`（1–50）、`width`/`height`（64–2048）、`scale`（1–10）、`sampler`（非空短串）、`seed`（整数）、`seedMode`（`fixed`/`random`）；其它字段一律丢弃。
- 票据时间与过期判断做成纯工厂 `createTicketStore(now)`，便于 `verify:ai` 用假时钟测「一次性 / 过期 / 篡改」。

## 7. 逐文件改动清单

| 文件 | 现状 | 目标 |
|---|---|---|
| `electron/lib/ai/types.ts` | 四任务就绪、无提案/票据类型 | 加 `propose` 任务/路由/错误码 `conflict`；`AiProposal*`、`AiProposalRecord`、`AiActionReceipt`；消息 `baseRevision`、会话 `proposals`/`actions` |
| `electron/lib/ai/proposals.ts` | 不存在 | 新建（纯）：`parseProposal`、`proposalRevision`、`diffTags`、`applyProposalEdits`、`normalizeGenerateArgs`、`hashArgs` |
| `electron/lib/ai/tools.ts` | 不存在 | 新建（纯）：工具注册表 `AI_TOOLS` / `toolsForTask` |
| `electron/lib/ai/approval.ts` | 不存在 | 新建（纯）：一次性票据工厂 `createTicketStore` |
| `electron/lib/ai/providers.ts` | `normalizeRoutes` 七键 | 加 `propose` 键 |
| `electron/lib/ai/presets.ts` | 六系统预设 | 加 `sys_propose_v1`；`defaultOutput('propose')` 为 json；`composeSystemPrompt` 支持 `tools` 槽位；`PROGRAM_RULES` 第 3 条同步 |
| `electron/lib/ai/sessions.ts` | 不认 proposal/action 字段 | `normalizeSession` 归一化 `proposals`/`actions`/`baseRevision` |
| `electron/ipc/ai.ts` | 21 通道 | `runTurn` 为 propose 注入只读上下文 + 工具清单、发送时记 `baseRevision`；新增 5 个通道（提案应用/忽略、票据签发/领取/回执） |
| `electron/main.ts` | `genSettings` 模块内私有；`registerAiIpc({ getRootDir })` | 提供 `aiGenSnapshot` / `aiGenApply` / `notifyGenChanged` 回调注入 AI 模块；写回走同一 `genSettings` 与 `writeGenSettings()` |
| `electron/preload.ts` | 无提案/票据方法 | 加 `aiProposalApply`、`aiProposalReject`、`aiActionIssue`、`aiActionClaim`、`aiActionResult`、`onGenChanged` |
| `src/lib/api.ts` | 无对应类型 | 补方法声明与返回类型 |
| `src/lib/proposal.ts` | 不存在 | 新建：再导出 `proposals.ts` 的运行时函数（单一解析实现，主进程/渲染层共用） |
| `src/store/ai.tsx` | 发送/停止/预设 | 加 `applyProposal`、`rejectProposal`、`runAction`（issue→claim→genRun→result） |
| `src/components/ai/ProposalCard.tsx` | 不存在 | 新建：提案卡（摘要、逐段 diff、参数改动、画师串建议、应用/忽略、授权生成条与回执状态） |
| `src/components/ai/MessageStream.tsx` | 仅 compile 卡片 | propose 任务的助手消息解析为提案卡；解析失败回落原文；把会话的回执传给卡片 |
| `src/components/ai/TaskPanel.tsx` | 三路由 | 加「修改提案」任务选项 + 「提案模型（全局路由）」 |
| `src/components/ai/AiView.tsx` | 任务标签表缺 `compile` | 补 `compile` 与 `propose` |
| `src/components/ai/PresetDialog.tsx` | 任务枚举四项 | 加 `propose`（任务选项与标签） |
| `src/components/gen/GenView.tsx` | 分段/历史只在挂载时读 | 订阅 `onGenChanged`：取消未落盘的分段防抖并重读设置与历史 |
| `src/styles/ai.css` | 无提案样式 | 加提案卡、diff 芯片、授权条、回执样式 |
| `scripts/verify-ai.cjs` | 到 P2 断言 | 加提案解析 / 修订号 / 写回保真 / 冲突 / 票据一次性与过期 / 工具清单 / 新预设断言 |
| `scripts/smoke-data.cjs` | 断言 85 通道 | 更新为 90（+5 提案与票据通道） |
| `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`、`PROJECT_STATE.md` | 到 P2 | 追加 P3 说明与状态 |

明确不改：`gen:run` 内部、`nai-api.ts`、`gen-extras.ts`、`history.json` 写法、`image:base64`、`paintScene`、分段预设规则、`composeSystemPrompt` 之外的 system prompt 拼装。

## 8. 分步任务

| 步骤 | 内容 | 文件 |
|---|---|---|
| S4.1 | 契约：任务/路由/错误码/提案与回执类型 | `types.ts`、`providers.ts`、`sessions.ts` |
| S4.2 | 纯逻辑：提案解析/修订号/写回计划/参数白名单/票据工厂/工具注册表 | `proposals.ts`、`tools.ts`、`approval.ts` |
| S4.3 | 预设：`sys_propose_v1`、工具槽位、程序约束更新 | `presets.ts` |
| S4.4 | 主进程：只读注入 + `baseRevision` + 5 通道 + gen 桥接 + `gen:changed` | `ipc/ai.ts`、`main.ts` |
| S4.5 | 桥接与状态：preload、api 类型、`proposal.ts` 再导出、store 动作 | `preload.ts`、`api.ts`、`store/ai.tsx` |
| S4.6 | 界面：提案卡、消息流接入、任务面板/预设枚举/AiView 标签、生成页重载、样式 | `ProposalCard.tsx`、`MessageStream.tsx`、`TaskPanel.tsx`、`AiView.tsx`、`PresetDialog.tsx`、`GenView.tsx`、`ai.css` |
| S4.7 | 收口：verify 断言、smoke 通道数、架构/需求/状态文档 | `verify-ai.cjs`、`smoke-data.cjs`、`docs/*` |

## 9. 验证与完成判定（DoD）

- `npm run typecheck`、`npm run build` 通过。
- `verify:ai` 新增断言：`parseProposal` 解析代码块/裸 JSON/非法文本返回 null；`diffTags` 给出增删；`proposalRevision` 随分段变化；`applyProposalEdits` 只改目标段目标字段、保留停用段/未改段/`group`/`locked`，`before` 不一致或段不存在返回冲突；`normalizeGenerateArgs` 白名单与钳制、`hashArgs` 稳定；票据「签发 → 领取一次 → 二次领取失败 / 过期失败 / 篡改 args 记 match:false」；`SYSTEM_PRESETS` 含 `sys_propose_v1`（task=propose, format=json）；`composeSystemPrompt` 注入工具清单；`normalizeTask('propose') === 'propose'`。
- `smoke:data`：通道数断言 90，主进程可正常加载。
- 界面目检（留给用户）：
  1. AI 创作切到「修改提案」→ 发送「帮我优化当前提示词」→ 得到提案卡（摘要 + 逐段 diff）；**此时分段未被改动**。
  2. 点「应用到分段」→ 提示已应用；切到生图页看到目标分段已改，其它分段/停用段未变。
  3. 应用前手动改一下该分段再点应用 → 提示冲突、卡片标记过期、数据未变。
  4. 提案里附带生图请求时（用户明确说「然后生成一张」）→ 授权条显示完整参数 → 点「授权并生成」→ 走现有生图、历史新增一条、卡片显示回执；再次点击不可重放（票据一次性）。
- 回归：chat / reverse / optimize / compile 行为与 token 预算不因 propose 注入而变化（只有 propose 读取项目上下文与工具清单）。

## 10. 非目标与风险（已知限制）

- **原生 function-calling 未启用**：只读工具由主进程直接执行并注入；若服务商对结构化 JSON 遵循差，解析失败只回落原文。
- **AI 生图的 prompt 就是 `args.prompt` 本身**：不替用户拼接画师串/质量词分段（不新增第二套提示词拼装），授权条原样展示最终 prompt；需要画师串时用户在提案/对话里把画师串作为文本带上，或生成前自行调整。
- 提案不新增/删除/重排分段，不改 `promptSegmentPresets`、`charCaptions`；这些留给 P4/P5 的漫画/多角色结构处理。
- 写回与生成页重载之间存在极窄的跨页竞态（用户在 AI 页点应用的同时在生图页刚改完未落盘的内容）：通过 `gen:changed` 立即清防抖 + 重读降低风险；不做分布式锁。
- 票据只存内存，应用重启即失效；没有「永久授权 / 全部允许」。
- `verify:ai` 与 `smoke:data` 按仓库约定由用户运行；本阶段报告中只声明 `typecheck` / `build` 结果。
