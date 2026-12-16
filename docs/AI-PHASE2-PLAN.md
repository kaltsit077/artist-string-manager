# AI 创作助手 · 阶段 2 实施方案（预设系统与任务模式）

> 本文只写方案，**不改任何代码**。范围按原规格「阶段 2：预设系统与任务模式」。
> 阶段 1 的交付与边界见 [AI-PHASE1.md](AI-PHASE1.md)，模块边界见 [ARCHITECTURE.md](ARCHITECTURE.md)「AI 创作助手」。
> 阶段 2 的验收线仍是原规格那句：**同一张图，用两个不同的反推预设分别跑，各自得到符合自己规则的结果。**

---

## 1. 一句话结论

阶段 1 已经有「能连、能聊、能停、能存」的链路，但**发给模型的永远只有聊天记录，没有角色设定**——`runTurn` 调的是 `toChatTurns(trimmed.kept)`（`ipc/ai.ts:361`），`systemText` 参数一直空着。

阶段 2 就是把这条「角色设定」立起来，并且只立一处：**`composeSystemPrompt()`**。预设、任务模式、输出结构、临时指令全部汇进这一个函数；除此之外任何地方都不许拼 system prompt。同时补上阶段 2 的唯一新能力——**单张图片输入**（图片反推必须有视觉，否则这个任务模式是空壳）。

---

## 2. 影响判定（按 `CONTRIBUTING.md`「先判定，再动手」）

### 2.1 会不会造成两套机制

| 风险点 | 判断 | 处理 |
| --- | --- | --- |
| 预设拼系统提示词 vs. 现有提示词拼装 | **不会**，但要写清区别：`src/lib/format.ts#buildPrompt:217` 拼的是**发给 NovelAI 的出图提示词**；`composeSystemPrompt` 拼的是**发给 LLM 的角色设定**。两者输入、输出、消费方都不同，不合并、不互调 | 在 `LAYERS.md` 之外单独立一条：**禁止在组件里拼 system prompt**；`verify:ai` 加静态扫描 |
| 预设存储位置 | **会分叉**：塞进 `data/generate/settings.json` 会被 `writeGenSettings()` 整包覆盖（画布布局、账户都在这一个文件），且与 NAI 账户耦合 | 存 `data/ai/presets.json`（阶段 1 已建空结构 `AiPresetsFile`） |
| 图片读取 | **会分叉**：复用 `image:base64` 等于把「模型不能读本地文件」作废——它有 `|| path.isAbsolute(input)`（`main.ts:1223`），放行任意路径 | 新增 `ai:image`，只认会话内已登记的 `refId`；**不动** `image:base64`（img2img、参考图仍在用，改了要连带重跑生图链路） |
| 任务模型路由 | **会分叉**：另起 `taskModels` 字段 | 扩 `AiRoutes`（现在只有 `chat`），不新建字段 |
| 任务模式 | **会分叉**：六个任务各建一套会话/消息结构 | 仍是一个会话 + 一个 `task` 字段；任务只决定「用哪份预设、哪个模型、要什么输入」 |

### 2.2 有没有更小的方案（本方案已经砍过的）

- 预设编辑器**不做**拖拽排序、不做区块开关、不做区块级版本：空 section 就是不拼，`override` 就是整段覆盖。九区块是数据形状，不是界面复杂度。
- 任务模式**只把三个做到可用**（创作对话 / 图片反推 / 提示词优化），另外三个只留枚举与路由，UI 上明确标「后续阶段」，不做假流程。
- 图片**只支持单图**，且**不做历史引用**（历史引用 + 多图 + 元数据 + 工具调用是阶段 3 的事）。
- 阶段 2 **一次写回都不做**：优化结果只出文本，用户自己复制。写回、差异、撤销、授权生图都在阶段 3（2026-12-16 拍板统一为阶段 3，与 `types.ts:183` 注释一致；早期「阶段 4」措辞作废）。

### 2.3 会不会改数据契约（会，四处，全部向后兼容）

| 变更 | 兼容策略 |
| --- | --- |
| `data/ai/presets.json` 从空结构变成有内容 | 版本号仍是 `1`；`presets` 数组缺失时当空数组，旧文件照读 |
| `routes` 从 `{ chat }` 扩成 `{ chat, reverse?, optimize?, … }` | `chat` 字段保留且语义不变；新键缺省为空串表示「回落 chat」；`normalizeRoute` 改为 `normalizeRoutes`，保留已有键 |
| 会话加 `task` 枚举、`presetId` / `presetVersion` / `instruction` / `refs` | 全部**可选**，缺省值在 `normalizeSession` 里补（`task:'chat'`、`refs:[]`、`instruction:''`）；文件 `version` 不升，因为都是可选字段 |
| 消息 `parts` 出现 `image`（类型阶段 1 已预留 `types.ts:146`） | 老消息只有 `text`，读取路径不变；`messageContent()` 仍只取文本，图片单独走请求组装 |
| 内部通道 `ai:session-model` → `ai:session-patch` | 同一版本内改，渲染层唯一调用点 `switchModel` 跟着改；无历史包袱 |

**判定结论**：可以动手；前提是 `composeSystemPrompt` 必须是唯一拼装点，且图片只走新通道。

---

## 3. 现状基线（实证，不是推测）

| 事实 | 位置 |
| --- | --- |
| 会话类型里 `task` 硬编码为 `'chat'`，注释写着「六种任务模式留给阶段 2」 | `electron/lib/ai/types.ts:179` |
| `revision` 字段注释写着「阶段 3 预留：写入编辑器的修订号基线」 | `types.ts:183` |
| `AiRoutes` 只有 `chat`；`normalizeRoute` 只回 `{ chat }` | `types.ts:97`、`providers.ts:248` |
| `ai:session-model` 只改模型，注释明确「只换模型，清不掉上下文」 | `ipc/ai.ts:511` |
| `toChatTurns(messages, systemText)` **已支持** system 前缀，但 `runTurn` 没传 | `context.ts:79`、`ipc/ai.ts:361` |
| `messageContent()` 只拼 `text` part，图片 part 会被静默丢弃 | `context.ts:44` |
| `buildChatBody` 的 `content` 只能是字符串 | `turn.ts:52` |
| `presets.json` 已建空结构，但没有任何通道读写它 | `store.ts#emptyPresets`、`ipc/ai.ts#bootstrap` |
| 图片缩放已有现成写法：`nativeImage.createFromPath().resize()` | `main.ts:1205`（`gen:thumb`） |
| 块感知切分已存在（能保住 `15::a, b::c::` 不被逗号切开） | `prompt-parser.ts:847#splitTopLevel` |
| 拖放取路径走 `webUtils.getPathForFile`，渲染层已可用 | `preload.ts:85`、`GenView.tsx:789` |
| `img-src` 含 `file:` 与 `data:`，引用缩略图可直接用 `file://` | `index.html:6` |

缺的东西一句话：**没有 system prompt、没有预设、没有图片输入、没有任务路由**。

---

## 4. 目标架构

```
                       ┌──────────────────────────────┐
  AiView（页签内）      │  预设：系统（代码内，只读）    │
   ├ 任务切换 / 引用条   │        用户（presets.json）   │
   ├ MessageStream     └──────────────┬───────────────┘
   └ Composer                       │ sections / override / output
          │                         ▼
          │              composeSystemPrompt()  ← 唯一拼装点
          │                 ▲      ▲        ▲
          │      临时指令 ───┘      │        └─── 变量：当前分段 / 参数 / 引用清单
          │                 程序硬约束（代码常量，不可编辑）
          ▼
   window.artistApp.aiSend({ sessionId, text, refIds })
          │
          ▼
   ipc/ai.ts#runTurn
     ├─ trimToBudget（先丢旧图，再丢旧对话）
     ├─ toChatTurns(kept, systemPrompt)
     ├─ 图片 refId → vision.ts 缩放/编码 → content 数组
     └─ streamChat → SSE → 事件
```

新增文件（主进程只加 import 与注册，不往 `main.ts` 塞业务）：

```
electron/lib/ai/presets.ts   系统预设常量、normalizePreset、版本推进、composeSystemPrompt
electron/lib/ai/vision.ts    图片校验、缩放编码、sha1、图片 token 估算
src/components/ai/PresetDialog.tsx   预设编辑器（结构化 / 高级全文 / 版本）
src/components/ai/TaskPanel.tsx      右栏任务面板（任务、模型路由、输出、临时指令）
src/components/ai/RefBar.tsx         引用条（缩略图、加/删、上传提示）
```

---

## 5. 数据契约

### 5.1 `data/ai/presets.json`

```json
{
  "version": 1,
  "presets": [{
    "id": "ups_k3f9",
    "name": "我的反推（偏构图）",
    "task": "reverse",
    "cloneOf": "sys_reverse_structured_v1",
    "sections": {
      "role": "你是资深二次元图像分析助手。",
      "goal": "从图片反推出可用的 NovelAI 提示词。",
      "procedure": "先定画风与媒介，再定人物与构图，最后补光影与画质。",
      "depth": "只写看得见的元素，不猜测设定。",
      "output": "按 画风 / 人物 / 构图 / 光影 / 画质 分段给出。",
      "syntax": "词条用英文小写，逗号分隔，权重写成 1.2::tag::。",
      "habits": "",
      "vision": "",
      "constraints": "不要输出无关解释，不要编造画师名。"
    },
    "override": "",
    "output": { "language": "zh", "format": "blocks", "maxTags": 60, "includeExplanation": true },
    "currentVersion": 2,
    "versions": [
      { "version": 1, "at": "2026-12-11T09:00:00.000Z", "sections": { "…": "旧内容" }, "override": "", "output": { "…": "旧值" } }
    ],
    "createdAt": "2026-12-11T08:50:00.000Z",
    "updatedAt": "2026-12-11T09:10:00.000Z"
  }]
}
```

约束（在 `normalizePreset` 里钳制，不靠 UI 自觉）：

- 用户预设 ≤ 50 个；单个 section ≤ 4000 字；`override` ≤ 12000 字。
- `versions` 只留最近 10 份；`currentVersion` 单调递增，回滚 = 用旧快照**生成新版本**，不改历史（版本号不许倒流）。
- `task` 必须是枚举值之一，非法值落回 `chat`。
- 系统预设**不进文件**，写在 `presets.ts#SYSTEM_PRESETS` 里，带 `version`，只读、可克隆。

系统预设清单（阶段 2 随包发布）：

| id | task | 形态 | 用途 |
| --- | --- | --- | --- |
| `sys_chat_v1` | chat | 对话 + 追问 + 建议 | 默认创作对话 |
| `sys_reverse_brief_v1` | reverse | **只给词条**，一行逗号分隔，不解释 | 反推预设 A |
| `sys_reverse_structured_v1` | reverse | **分段 + 每段一句理由**，末尾附完整词条 | 反推预设 B |
| `sys_optimize_v1` | optimize | 逐段诊断 + 给出改写文本 | 提示词优化 |

> 两个反推预设就是验收里说的「两个不同的反推预设」：同一张图，A 只回一行词条、B 回分段加解释。开箱即用，用户还可以克隆再改。

### 5.2 会话新增字段（`data/ai/sessions/<id>.json`）

```json
{
  "version": 1,
  "id": "cs_x",
  "task": "reverse",
  "presetId": "ups_k3f9",
  "presetVersion": 2,
  "instruction": "这次重点看构图，别管画质。",
  "refs": [{
    "id": "ref_a1", "kind": "file", "label": "ref.png",
    "absPath": "D:/pics/ref.png", "width": 1024, "height": 1024,
    "bytes": 1834022, "sha1": "9c1e…", "addedAt": "2026-12-11T09:20:00.000Z"
  }],
  "messages": [{
    "id": "msg_u1", "role": "user", "status": "complete", "createdAt": "…",
    "parts": [
      { "type": "text", "text": "反推一下这张" },
      { "type": "image", "refId": "ref_a1" }
    ]
  }]
}
```

- `refs` 是**登记表**，`parts.image.refId` 是**引用关系**。删除 ref 不删消息里的 part（否则历史消息会被改写），只在渲染时显示「引用已移除」。
- 图片**不复制**到 `data/ai/`（避免一份图两处占空间），只存 `absPath + sha1`。三态：`missing`（文件没了）、`changed`（sha1 对不上，可能被覆盖）、`unreadable`（解码失败）——直接抄参考项目那套，不让引用「默默指向另一张同名图」。
- `presetVersion` 只是**记录与提示**，不是重放依据（理由见 §13.2）。

### 5.3 路由

```json
"routes": { "chat": "mdl_a", "reverse": "mdl_b", "optimize": "mdl_a" }
```

- 缺省为空串 → 回落 `routes.chat`。
- `reverse` 指向的模型必须 `caps.vision === true`；保存时校验，不满足直接拒绝（`invalid_input`，文案说清「这个模型没标视觉能力」）。
- `normalizeRoutes(next, models, previous)`：只接受已存在的模型 id，保留未提供的键，`chat` 行为与阶段 1 一致。

---

## 6. `composeSystemPrompt`：唯一拼装点

```ts
export type ComposeInput = {
  task: AiTask;
  preset: AiPreset | null;          // 系统或用户预设，可为空
  instruction?: string;             // 临时指令
  vars: {
    segments?: Array<{ id: string; name: string; text: string; negative?: string; enabled?: boolean }>;
    params?: Record<string, number | string | boolean>;
    refs?: Array<{ label: string; kind: string; unavailable?: string }>;
    output?: AiPresetOutput;        // 预设自带；为空用任务默认
  };
};

export function composeSystemPrompt(input: ComposeInput): string;
```

拼接顺序（**写死在函数里，不可配置**）：

1. **程序硬约束**（代码常量 `PROGRAM_RULES`，任何预设都改不掉）
   - 只能使用本轮实际提供的引用与分段；没有附图的轮次不得声称「看到了图」。
   - 不虚构工具、不虚构文件路径、不虚构已执行的生图。
   - 不得自行修改用户的提示词或数据；本阶段只输出建议文本。
   - 语言跟随 `output.language`（`auto` = 跟随用户输入）。
2. 预设主体：`override` 非空就用 `override`；否则 `sections` 非空字段按固定顺序拼（role → goal → procedure → depth → output → syntax → habits → vision → constraints）。
3. 输出结构：由 `output` 生成一行机器可读的约束（语言 / 形态 / 词条上限 / 是否解释）。
4. 变量区：当前分段（含 id、名、启停、正文，**原文不改一个字**）、当前参数、引用清单（含不可用标记）。
5. 临时指令：放最后，覆盖前面同类要求，但**不得越过第 1 条**。

边界规则：

- `sections` 是**数据形状**，不是界面结构；空字段直接不拼，不产生空标题。
- 高级模式编辑的是**拼装后的全文**，存 `override`；保存后**不做反向拆解**（反解会制造第二套解析）。
- 变量区里的分段原文按原样注入（含 `//` 注释行与 `15::a, b::` 权重块），不调用 `splitPromptTags`、不重排、不去重。
- 整个仓库只有 `runTurn` 一个调用点；`src/` 里出现 `role: 'system'` 即视为违规（`verify:ai` 静态扫描 `src/**/*.tsx?`）。

---

## 7. 任务模式

| task | 阶段 2 状态 | 输入 | 输出 | 必需能力 |
| --- | --- | --- | --- | --- |
| `chat` | **可用** | 文本 | 散文/建议 | 文本 |
| `reverse` | **可用** | 1 张图 +（可选）补充说明 | 按预设形态给词条 | `caps.vision` |
| `optimize` | **可用** | 当前分段 + 用户诉求 | 逐段诊断 + 改写文本（**不写回**） | 文本 |
| `diagnose` | 只建接口 | — | — | 阶段 5 |
| `style` | 只建接口 | — | — | 阶段 5 |
| `batch` | 只建接口 | — | — | 阶段 6 |

切换语义：

- 切 `task` 只改 `session.task` 与默认模型（`routes[task]` 有值就用它，否则 `routes.chat`），**消息不清空**——与阶段 1「切模型不清上下文」同一条规则。
- 从 `chat` 切到 `reverse` 且会话里没有图：输入框提示「先加一张图」，发送按钮置灰并说明原因，不静默失败。
- 从 `reverse` 切回 `chat`：历史里的图片 part 仍在（下次请求仍会带，按预算裁剪规则处理），UI 上标注「这条曾引用 1 张图」。
- 未实现的三个任务在菜单里 **disabled + 标注「阶段 5 / 阶段 6」**，不隐藏（隐藏会让人以为功能丢了）。

`task` 枚举进 `types.ts`，`AiSession.task` 由字面量 `'chat'` 改成 `AiTask`；`normalizeSession` 对非法值回落 `chat`。

---

## 8. 视觉通路（单图）与权限

### 8.1 只有一条读图路径

```
用户动作（拖入 / 点「加图」弹系统对话框）
  → ai:ref-add { sessionId, kind: 'drop' | 'dialog', path? }
      主进程：校验扩展名/大小/可解码 → sha1 → 尺寸 → 登记进 session.refs → 返回 { ref, url }
  → 渲染层把 { refId } 放进下一条用户消息
  → ai:send { sessionId, text, refIds }
      主进程：refId 必须在本会话 refs 里 → vision.ts 缩放编码 → content 数组
```

规则：

- **模型无法自己触发读图**：读图只有两个时机——`ai:ref-add`（校验、登记、算 sha1）与 `ai:send`（按 refId 解析并编码），中间不开放独立读图通道。原审计建议的 `ai:image({sessionId, refId})` 在这里被吸收掉：渲染层拿不到任何「给个 id 就吐 base64」的入口，攻击面更小，也不会出现「预览用的图」和「发出去的图」两条路径。`ai:ref-add` 的 `path` 只来自拖放（`webUtils.getPathForFile`）或主进程自己弹的 `dialog`；界面不提供「手输路径」输入框。
- 扩展名白名单 `png/jpg/jpeg/webp`；单文件 ≤ 20MB；解码失败给 `invalid_input`，不做静默降级。
- 缩放：长边 ≤ 1536，等比；输出 JPEG（q≈0.9）而不是 PNG（一张 2MB PNG 转 base64 约 2.7MB，纯属浪费）。复用 `main.ts:1205` 的 `nativeImage` 写法。
- 同一 `sha1` 的编码结果在主进程内存里缓存（最多 3 张），避免同一张图每轮重复编码。
- 上传前提示：输入区上方显示「将上传 1 张图（约 1.2k tokens）」；`caps.vision:false` 的模型**直接不允许**加图（按钮置灰 + 说明），不是发了再报错。
- 阶段 2 不做：多图、历史图引用、图片元数据回填、看图后自动写回。

### 8.2 请求形态

`buildChatBody` 的 `content` 从 `string` 扩成：

```ts
type ChatContent =
  | string
  | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>;
```

`toChatTurns` 增加可选 `resolveImage(refId) => string | null`（由 `runTurn` 注入，纯模块仍不碰 fs）：有图且能取到时返回数组形态，取不到就退化成文本并追加一行「（引用图已不可用）」，**不静默丢图**。

---

## 9. 输出结构控制

`output` 属于预设，不进会话（避免「两处真相」）：

```ts
type AiPresetOutput = {
  language: 'auto' | 'zh' | 'en';
  format: 'tags' | 'blocks' | 'prose';
  maxTags: number | null;        // 只对 tags/blocks 生效
  includeExplanation: boolean;
};
```

- 界面上的「输出」小面板直接改当前预设（改前提示「这会更新预设到 v3」），不改预设就换输出 → 走「克隆并改输出」。
- **不做** `session.output` 覆盖：一旦允许按会话改，就会出现「预设说 A、会话说 B、界面显示 C」，与本仓库单真相纪律冲突。

---

## 10. 上下文预算与图片裁剪

- 图片 token 粗估：`clamp(round(w*h/900), 200, 2000)`，1024×1024 ≈ 1165。永远标 `estimated`。
- 右栏用量 = 文本估算 + 未省略图片估算，和现在同一条口径。
- `trimToBudget` 增加一步「先丢图」：超预算时按「最旧消息的 image part」逐个丢弃（记 `omittedImages: string[]`），仍超再按现有规则丢整条消息。
  - 被丢的图**只影响本次请求**，本地消息与文件都不动；界面提示「本轮有 1 张图因超出预算未发送」。
  - 顺序按审计里的约定：旧工具结果 → **旧图片** → 早期对话（阶段 2 只有后两步，工具结果留给阶段 3）。

---

## 11. IPC 增量

| 通道 | 入参 | 返回 | 说明 |
| --- | --- | --- | --- |
| `ai:presets` | — | `{ ok, presets, system, routes }` | 用户预设全量 + 系统预设（只读） |
| `ai:preset-save` | `{ id?, name, task, sections, override, output }` | `{ ok, preset }` | 新建或更新，自动推进版本 |
| `ai:preset-delete` | `id` | `{ ok, presets }` | 只删用户预设 |
| `ai:preset-clone` | `{ fromId, name? }` | `{ ok, preset }` | 系统/用户预设都可克隆 |
| `ai:preset-restore` | `{ id, version }` | `{ ok, preset }` | 回滚 = 生成新版本 |
| `ai:session-patch` | `{ id, task?, presetId?, instruction?, modelId? }` | `{ ok, session }` | 白名单字段，**取代** `ai:session-model` |
| `ai:ref-add` | `{ sessionId, kind: 'drop'|'dialog', path?, name? }` | `{ ok, ref, session }` | `dialog` 时由主进程弹选择框；同时完成校验、sha1、尺寸 |
| `ai:ref-remove` | `{ sessionId, refId }` | `{ ok, session }` | 只摘登记，不改历史消息 |

变更：`ai:send` 入参加 `refIds?: string[]`；`ai:session-model` 删除（渲染层 `switchModel` 改走 `ai:session-patch`）。
通道总数：79 − 1 + 8 = **86**（`scripts/smoke-data.cjs` 断言同步改）。

错误沿用 `{ ok:false, code, message }`；新增两个码：`no_vision`（模型不支持视觉）、`image_unavailable`（引用失效）。

---

## 12. 界面（沿用朱砂档案，不新增令牌）

| 区域 | 改动 |
| --- | --- |
| 页头 | 模型下拉旁加「任务」切换（6 项，3 项 disabled 带阶段标注）；切换后会话头部显示「反推 · 预设名 v2」 |
| 输入区上方 | `RefBar`：缩略图 56×56、文件名、尺寸、「移除」；空态是一行「拖一张图进来，或点加图」 |
| 右栏 | 拆成 `TaskPanel`：任务与模型（含 `routes` 三项）、输出（语言/形态/词条上限/解释）、临时指令、上下文用量、引用清单（含失效标记） |
| 设置弹窗 | 加第三个页签「预设」：列表（系统/用户分区）、新建、克隆、编辑、删除、版本历史与回滚 |
| 窄窗 | 沿用阶段 1 规则：<1280px 右栏进抽屉；预设编辑器在 <1100px 用单栏滚动，按钮不换行 |

预设编辑器两档：**结构化**（九个 section，每个一个多行框，空的就空着）与**高级全文**（`override` 整段编辑，顶部一行说明「保存后不会再拆回九块」）。不出现第三档。

---

## 13. 分步任务

依赖关系：S2.1 → S2.2 → S2.3 → S2.4 是主链路（无 UI 也能测）；S2.5 → S2.6 是视觉支线；S2.7 → S2.8 是界面；S2.9 收口。

| 步 | 内容 | 文件 | 验收 |
| --- | --- | --- | --- |
| **S2.1** | `presets.ts`：`SYSTEM_PRESETS`（4 个）、`normalizePreset`、版本推进/裁剪、`composeSystemPrompt` | `electron/lib/ai/presets.ts` | 单测：空 section 不产生空行；`override` 覆盖主体但硬约束仍在最前；注入分段原文一字不改；`maxTags` 只对 tags/blocks 生效 |
| **S2.2** | 预设读写与五个通道；`presets.json` 首次使用自动建 | `ipc/ai.ts`、`store.ts` | 保存后重开可读；版本 +1；回滚生成新版本且 `currentVersion` 继续递增；超过 50 个被拒 |
| **S2.3** | `AiTask` 枚举、`routes` 扩展、`normalizeRoutes`、`ai:session-patch` | `types.ts`、`providers.ts`、`ipc/ai.ts` | 旧 `providers.json`（只有 `chat`）读取正常；`reverse` 指向无视觉模型被拒；非法 task 落回 chat |
| **S2.4** | `runTurn` 接入 `composeSystemPrompt` + 临时指令；`ai:send` 组装 system | `ipc/ai.ts` | 请求体里 `messages[0].role === 'system'`；切换预设后下一轮 system 变、历史消息不变；临时指令改动即时生效 |
| **S2.5** | `vision.ts` + `ai:ref-add/remove/image`；`caps.vision` 门禁 | `electron/lib/ai/vision.ts`、`ipc/ai.ts` | 非白名单扩展名被拒；>20MB 被拒；长边 1536 生效；sha1 一致命中缓存；`no_vision` 时**不发请求** |
| **S2.6** | `buildChatBody` / `toChatTurns` 支持 content 数组；`trimToBudget` 先丢图 | `turn.ts`、`context.ts` | 单图请求体是 `[{text},{image_url}]`；超预算时先丢旧图并回报条数；图不可用时退化成文本且带说明 |
| **S2.7** | 预设编辑器（结构化 / 高级全文 / 版本）+ 设置弹窗第三页签 | `PresetDialog.tsx`、`ProviderDialog.tsx` | 系统预设只读可克隆；编辑保存后版本 +1；高级全文保存后再打开仍是全文，不被拆块 |
| **S2.8** | 任务面板、引用条、页头任务切换、版本提示 | `TaskPanel.tsx`、`RefBar.tsx`、`AiView.tsx`、`ai.css` | 三项任务可切、三项 disabled 有说明；加图后发送带图；预设版本落后时显示提示与「按当前预设新建会话」 |
| **S2.9** | 验证与文档：`verify:ai` 扩展、e2e 两个反推预设、`ARCHITECTURE.md` 追加「预设与任务」、`AI-PHASE2.md` 交付记录 | `scripts/verify-ai.cjs`、`docs/*` | 见 §14 |

---

## 14. 验证计划

底线与定点，按改动范围跑（见 `AGENTS.md`）：

```bash
cd app_react
npm run typecheck && npm run build      # 底线
npm run verify:ai                       # 预设/拼装/路由/视觉/裁剪的单测（本阶段主力）
npm run smoke:data                      # 改了 data/ai 读写与通道数（79 → 87）
# 只在确实动了壳层时：
npm run smoke:gui
```

`verify:ai` 新增用例（确定性，不联网）：

1. 拼装：空 section 不出空行；只给 `override` 时主体被整段替换；硬约束永远在第 1 段；临时指令在最后；
2. 变量注入：带 `//` 注释行与 `15::a, b::` 权重块的分段原样出现（用 `splitTopLevel` 断言块未被切开）；
3. 预设归一：非法 task 回落；section 超长被截断；版本超过 10 份丢最旧；回滚不改旧版本；
4. 路由：旧 `{ chat }` 文件读出新键为空；`reverse` 指向 `vision:false` 被拒；
5. 视觉：扩展名/大小/尺寸校验；`w*h/900` 估算边界（200 / 2000）；sha1 缓存命中；
6. content 组装：单图 → 数组；图不可用 → 文本 + 说明；`trimToBudget` 先丢图再丢消息；
7. 静态扫描：`src/` 内不存在 `role: 'system'`（守住唯一拼装点）。

端到端（`.scratch/e2e-ai.cjs` 扩展，本地假 OpenAI 服务端）：

- 加图 → 发送 → 断言请求体含 `image_url` 且 base64 前缀正确、尺寸 ≤1536；
- **同一张图，切 `sys_reverse_brief_v1` 与 `sys_reverse_structured_v1` 各跑一次** → 断言两次 system prompt 不同、输出形态不同（一行词条 vs 分段+解释）；
- 切换任务后历史消息仍在，第二轮请求体里历史顺序不变；
- 预设保存 → 版本 +1 → 回滚 → 会话提示版本变化。

目检（独立 `ARTIST_DATA_DIR` 副本，禁止碰真实 `data/`）：桌面 1440（三栏）、1120（右栏抽屉）、预设编辑器窄态、引用条空/有图/失效三态。

---

## 15. 风险与取舍（写清理由，避免后期返工）

1. **版本号不是重放依据**。发送永远用「当前预设」，`session.presetVersion` 只用来提示「你这条会话建于 v2，预设已到 v3」。理由：要让旧版本可重放，就得把系统预设的历史版本全部随包保留，包会越滚越大，而真正的可复现重放是阶段 6「实验记录」的职责。
2. **系统预设放代码里**，好处是升级能改进默认规则，坏处是改版本会让旧会话提示「预设已更新」。这是有意的：宁可提示，不静默改变行为。
3. **不改 `image:base64`**。它的绝对路径分支确实是洞，但被 img2img 与参考图共用，动它要连带重跑生图链路（违反「生图零改动」）。阶段 2 只做「新通道更窄」，并在文档里如实标注旧洞仍在。
4. **图片会显著增加费用**。所以：默认单图、上传前提示 token 估算、预算超限先丢旧图、`vision:false` 直接禁。
5. **预设编辑器最容易长成第二套拼装**。三道锁：结构化只改字段、高级只改全文、`composeSystemPrompt` 唯一入口 + 静态扫描。
6. **任务模式不做六套界面**。只有 `task` 字段与三份预设，界面差异只体现在「要不要图 / 用哪个模型 / 输出形态」。
7. **临时指令存在会话里**（`session.instruction`），不进消息历史：避免「这条系统话术被当成用户说过的话」。
8. **切换任务不清空消息**与阶段 1 切模型同规则；若要干净上下文，用「新建会话」（页头已有按钮）。

---

## 16. 阶段 3 衔接（本阶段刻意不做）

- 历史图片引用、多图引用、图片元数据（`png:read` 已有，只差引用对象与稳定 ID）；
- 词库/词典/当前参数的**工具调用**（届时才需要工具注册表、授权票据、`parts.tool` 落地）；
- `ai:diff`（块感知 token 差异）——阶段 3 的提案才需要（2026-12-16 拍板），放在阶段 2 会是提前造轮子。

阶段 2 留下的接口正好够用：`refs` 已有 `kind`（阶段 3 加 `gen-record`）、`presetId/version` 已有、`task` 枚举已扩、`composeSystemPrompt` 的 `vars` 已能收引用清单。

---

## 17. 完成判定（DoD）

1. 同一张图，`sys_reverse_brief_v1` 与 `sys_reverse_structured_v1` 两次运行，输出形态与规则明显不同（原规格验收）。
2. 用户能克隆任一预设、改九区块或高级全文、保存后版本 +1、能回滚、能删除；系统预设不可编辑。
3. 切换任务保留消息，默认模型按 `routes[task]` 走，缺失回落 `chat`；`reverse` 绑定无视觉模型时保存被拒。
4. `caps.vision:false` 的模型上加图按钮不可用并说明原因；加图后请求体确实是多模态数组，长边 ≤1536。
5. 超预算时先丢旧图并明确提示；本地消息、图片文件均未被修改。
6. `src/` 中没有第二处 system prompt 拼装；`verify:ai` 全过；`smoke:data` 通道数 87；真实 `data/` 哈希不变。
7. 阶段 2 **没有**改动：`gen:run` 链路、`promptSegments` 结构、`history.json`、`image:base64`、NAI Token 存放方式。

---

## 18. 默认决策（如有异议，改这三条即可，其余不受影响）

| # | 决策 | 备选 |
| --- | --- | --- |
| 1 | 输出结构挂在预设上，不设 `session.output` | 允许会话覆盖（会出现两处真相） |
| 2 | `reverse` / `optimize` 各要一个模型路由，缺省回落 `chat` | 全部任务共用一个模型 |
| 3 | 阶段 2 只支持单图，且不做历史引用 | 提前做多图（会与阶段 3 的工具授权重叠） |
