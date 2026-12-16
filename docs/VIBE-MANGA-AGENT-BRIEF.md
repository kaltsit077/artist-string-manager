# Vibe Manga × AI 助手：需求策划交付案

> 状态：`proposed`（**未批准，不改代码**）。编写：AI，2026-12-16。
> 来源：用户在 2026-12-16 给出的「Vibe Manga Making」工作流自述，以及随后两轮关于「工作流缺口能否并入未完成 Agent」的确认。
> 依据：`AI_RULES.md` → `PROJECT_STATE.md` → `REQUIREMENTS.md` → `docs/AI-ASSISTANT-PLAN.md` → `docs/AI-PHASE2-PLAN.md` → `docs/ARCHITECTURE.md`。行为现状以代码为准；本文件不替代任何已批准需求的验收标准。

## 1. 需求来源与一句话目标

用户的工作流核心是：**人只说人话（中文意图），不让人类写 danbooru 式 tag**。AI 负责把意图编译成 prompt、调用 NovelAI 出图、分镜排版与后期嵌字。

本交付案要回答的是：这套工作流当前缺的能力，哪些能并入本仓库**未完成的 AI 助手**（阶段 2 及以后），哪些只能作为预设数据，哪些必须独立立项，以及每块要动哪些文件、这些文件现在是什么样。

## 2. 需求背景：用户工作流（来源：用户自述，原文要点）

| 环节 | 内容 | 用户明确的判断 |
|---|---|---|
| 1 意图 | 人用中文说要画什么（体位、服装、剧情） | 不写 tag，写 tag 对人是折磨 |
| 2 编译 | 让 AI 把中文意图「编译」成整页 prompt | 工作流最核心的部分 |
| 3 工具环境 | DeepSeek Harness（桌面端）给模型手脚：写代码、调接口、查网页；token 在 DeepSeek 平台单独充值 | 开源、能力足够 |
| 4 出图后端 | ComfyUI 本地部署（免费、要挑工作流，推荐 Aaalice），或 NovelAI 订阅（即开即用，V5 原生漫画 + 自然语言是这套流程成立的基础） | 关键是把 NAI API key 交给模型，让它自己写调用程序并补齐环境 |
| 5 单图 | 一句话让模型出一张图，文件落盘 | 走到这里算入门 |
| 6 漫画 | 让模型查 NAI 漫画 prompt 的结构写法，直接出多格漫画 | 默认审美差：分镜、剧情、动作糊成一团 |
| 7 审美兜底 | 分镜规则（表情特写、中近景、简单动作、少于三人、格间动作差异大）+ 版式库（由强多模态模型编写） | 抽象层的经验指导，打包成自己的工作流库 |
| 8 嵌字 | NAI 自带气泡但画师串可能把字画糊，因此出无字图再嵌字：模型嵌 / Gemini 嵌 / Photoshop 手工嵌 | 三条路径 |
| 延后 | Gemini 免费使用、NAI 订阅防封、模型破限 | 明确另开话题 |

## 3. 项目现状（实证，不是推测）

### 3.1 已实现且与本需求相关的能力 `[CONFIRMED]`

| 能力 | 现状 | 证据 |
|---|---|---|
| 画师串 / 词库 / 词典 / 翻译 | 已实现：分组、抽卡（`drawArtistRecipes`）、分段预设（只取段数段名）、中英对照翻译浮层（点「应用」才写回） | `src/components/library/`、`lib/format.ts#fillPresetSegments`、`ui/TranslateCard.tsx`，REQ-001/003/004/006/011 |
| NovelAI 出图 | 已实现：官方流式 / 中转回退、多账号、Anlas 报价与实测扣费、vibe transfer / 精确参考 / 角色提示词 / 图生图、历史与版本线、回收站、加载参数 | `electron/lib/nai-api.ts`、`gen-extras.ts`、`lib/gen-history.ts`、`gen:run`，REQ-002/010/012/013 |
| 漫画卡产出 | 已实现：**单张图**的图片区（Scene + `paintScene` 一条链路）+ 文字图层 / 气泡 + 打码 + 评论区 + 导出 PNG；三个创作工具统一三栏工作台 | `components/comic/scene.ts`、`paint.ts#paintScene`、`CanvasStage.tsx`、`Workbench.tsx`，REQ-005/008/014 |
| 自由画布 / 词库小窗 | 已实现：模块窗口、置顶 `QuickApp.tsx` 复用 `LibraryModule` | REQ-001/007，ADR-0006 |

### 3.2 AI 助手现状 `[CONFIRMED]`

- **阶段 1 已完成**：能连、能聊、能停、能存。Provider / 模型 / 路由（`AiRoutes` 只有 `chat`）/ 会话 / 流式 / 上下文预算 / 用量记账，14 个 `ai:*` + `ai:event`，数据独立在 `data/ai/`，密钥走 `safeStorage`。见 `docs/ARCHITECTURE.md`「AI 创作助手（阶段 1）」。
- **发给模型的只有聊天记录**：`runTurn` 传的是 `toChatTurns(trimmed.kept)`，`systemText` 一直是空值（`docs/AI-PHASE2-PLAN.md` §1、§3）。
- **预设为空**：`data/ai/presets.json` 实际内容是 `{"version": 1, "presets": []}`；`types.ts#AiPresetsFile.presets` 类型是 `unknown[]`，没有任何通道读写它。
- **会话形态固定**：`types.ts:179` 的 `task` 硬编码为 `'chat'`（注释写「六种任务模式留给阶段 2」）；`revision` 注释写「阶段 3 预留」。
- **没有工具系统**：没有工具注册表、没有提案 / 授权票据、没有视觉输入、没有写回编辑器、没有触发生图。计划里的 `tools/`、`approval.ts`、`turn.ts` 工具循环尚未实现。
- **阶段 2 只有方案，未批准实施**：`docs/AI-PHASE2-PLAN.md`（预设系统 + 任务模式 + 单图视觉）；`REQUIREMENTS.md` §2 明确「阶段 2 及以后……未批准实施」。
- **阶段编号存在冲突**：`AI-ASSISTANT-PLAN.md` 说写回在阶段 3；`AI-PHASE2-PLAN.md` §2.2/§16 说写回、差异、授权生图在阶段 4；`types.ts:183` 注释写阶段 3 预留。本交付案对这块统一称「写回 / 提案阶段」，编号待拍板（见 §10）。

### 3.3 明确不在 Agent 路线内的现状 `[CONFIRMED]`

- 漫画卡数据结构是**一张图**（`ComicPicture={src,original?,crop?}`）+ 文字图层，没有多格 / 分镜条 / 整页版式结构；导出走 `render.ts`，没有拼版步骤。
- 气泡与对白只能手工在画布上摆，没有「脚本 → 气泡批量排版」。
- 抽卡是随机 / 按组合，没有「画风描述 → 画师串推荐」。
- 工作流库（规则、版式、画师串、脚本）目前只存在于对话里，没有文件或目录。

## 4. 差距清单（本需求要解决的）

| ID | 缺口 | 归属 | 处理方向 |
|---|---|---|---|
| GAP-1 | 人话 → prompt 没有固定编译契约，每次靠模型自由发挥、不可复现 | A | 写进 Agent 系统预设的 `sections`，不做新机制 |
| GAP-2 | AI 助手没有角色设定（system prompt 为空） | A | 阶段 2 的 `composeSystemPrompt` 唯一拼装点 |
| GAP-3 | AI 不能读当前分段 / 词库 / 画师串 / 历史 | B | L0 只读工具（阶段 3） |
| GAP-4 | AI 不能把提示词写回编辑器；写回三框会毁掉现有 N 段数据 | B | 按 `segmentId` patch + `expectedRevision`，提案确认后应用 |
| GAP-5 | AI 不能触发生图；若在 Agent 内另写 NAI 客户端会形成第二套生图机制 | B | L4 一次性票据 → 复用现有 `generate()` / `gen:run` |
| GAP-6 | 分镜规则没有成文，版式库不存在 | A（规则）/ C（版式） | 规则进预设；版式库单独立项 |
| GAP-7 | 多格拼版、脚本→气泡排版、跨格一致性缺失 | C | 漫画卡业务，改数据契约，先出 ADR |
| GAP-8 | 画师串没有语义推荐；出图后无质检选图回路 | B / C | 推荐可做 L0 读 + L2 提案；视觉质检受限于阶段 2 单图能力 |
| GAP-9 | 工作流库没有落盘与版本 | D | 文档 / 资料库事项，Agent 只读 |

## 5. 影响判定（按 `CONTRIBUTING.md`「先判定，再动手」）

- **会不会造成两套机制**：最大的两个分叉点是「写回」和「生图」。写回必须按段 id patch，不能按名字重建三个输入框（`AI-ASSISTANT-PLAN.md` §4.1/§5.1）；生图必须签票据复用 `gen:run`，不能在 Agent 内再写一份 NAI 客户端。规则文本只能进 `composeSystemPrompt`，不能在组件里各拼一份 system prompt（§5.8）。
- **有没有更小方案**：有。把编译契约与分镜规则先写成预设文本是零代码、零契约变更；L0 读工具只暴露已有数据，不建新库；画师串推荐先用现有数据的文本检索，不建向量库。
- **会不会改数据契约**：阶段 2 会改四处，全部向后兼容——`presets.json` 从空到有内容、`routes` 从 `{chat}` 扩展、会话加 `task/presetId/refs/instruction` 可选字段、消息 `parts` 出现 `image`。写回 / 提案阶段再加 `artifacts` 与 `expectedRevision`。多格漫画会改漫画卡数据契约——这是独立的 ADR，不挂在 Agent 下。
- **是否贴需求**：A/B 类直接解决「人话 → 提示词 → 图」的断点；C 类解决「一句话出漫画」但超出 Agent 路线；D 类不是产品功能。

## 6. 范围：要改什么 / 不改什么

### 6.1 A 类：并入 Agent 阶段 2（预设与任务模式）

- 把「编译契约」和「分镜规则」写成系统预设文本（`SYSTEM_PRESETS` 的 `sections`），随包发布、只读、可克隆；用户预设写在 `data/ai/presets.json`。
- 任务模式先用方案里已定的 `chat` / `reverse` / `optimize` 三个；`diagnose` / `style` / `batch` 只留枚举与路由。
- 单图视觉按 `AI-PHASE2-PLAN.md` §8 的 `ai:ref-add` 通路，不用有绝对路径漏洞的 `image:base64`。
- **阶段 2 不写回**：优化结果只出文本，用户自己复制（方案 §2.2）。

### 6.2 B 类：并入写回 / 提案阶段（编号待拍板）

- L0：`tools/read.ts` 读当前分段、词库、词典、画师串、历史。
- L2：`tools/propose.ts` 产出结构化提案（`PromptPatch`），不写任何数据。
- L3：用户在 `ProposalCard` 确认后，渲染层按 `segmentId` patch 写回分段；带 `expectedRevision`，冲突返回 `conflict`；回执记入 `artifacts`。
- L4：生图 / 存词条 / 导出只签一次性票据（`argsHash` + 5 分钟过期），渲染层拿票据调现有路径并回执；模型不能自授权。
- 画师串推荐 = L0 读 + L2 提案，不新建匹配库。

### 6.3 C 类：独立立项（不塞进 Agent）

多格 / 分镜条数据结构与拼版、整页版式库、对白脚本转气泡批量排版、跨格角色一致性。`AI-ASSISTANT-PLAN.md` §5.12 明确把「漫画分镜工作流」列在阶段 1–6 外。这类要改 `ComicPicture` / `render.ts` 的契约，需先出 ADR，再单独立项。

### 6.4 D 类：不是产品需求

工作流库的目录与版本、Gemini 免费使用、NAI 防封、模型破限、Harness 充值。应用只提供能力，不做这些。

## 7. 逐项改动清单（现状 → 目标）

| 文件 / 模块 | 现状 | 目标 | 契约影响 | 阶段 |
|---|---|---|---|---|
| `data/ai/presets.json` | `{"version":1,"presets":[]}` | 仍兼容空数组；用户克隆预设后写入。系统预设**不进文件** | 版本仍为 1，`presets` 缺失当空数组 | A |
| `electron/lib/ai/types.ts` | `AiPresetsFile.presets: unknown[]`；`AiRoutes` 只有 `chat`；`AiSession.task: 'chat'`；`revision` 预留 | 补 `AiTask` / `AiPreset` / 九区块 sections / `output` / `refs`；`routes` 扩任务键；`task` 改枚举 | 新增字段全部可选，向后兼容 | A |
| `electron/lib/ai/presets.ts` | **不存在** | 新建：`SYSTEM_PRESETS`（含编译契约、分镜规则）+ `normalizePreset` + 版本 + `composeSystemPrompt` 唯一拼装点 | 新模块，不改现有数据 | A |
| `electron/lib/ai/vision.ts` | **不存在** | 新建：单图扩展名 / 大小 / 解码校验、长边 ≤1536 缩放、JPEG 编码、sha1 缓存 | 不改 `image:base64` | A |
| `electron/lib/ai/context.ts` | `toChatTurns` 已支持 system 前缀但没被传；`messageContent` 只取 text，图片 part 被丢 | 注入 `composeSystemPrompt` 的结果；`resolveImage(refId)` 解析引用，取不到时明说「引用图已不可用」 | 不删本地消息 | A |
| `electron/lib/ai/turn.ts` | `buildChatBody` 的 `content` 只能是字符串 | 扩成 text / image_url 数组 | 请求体形态变，旧纯文本请求不变 | A |
| `electron/lib/ai/providers.ts` | `normalizeRoute` 只回 `{chat}` | 改 `normalizeRoutes`，保留现有键，新键缺省回落 `chat` | 向后兼容 | A |
| `electron/ipc/ai.ts` | 14 个 `ai:*`；`bootstrap` 建空 presets；`ai:session-model` 只换模型 | 新增 `ai:presets` / `ai:preset-save` / `ai:ref-add` / `ai:session-patch`；后续加 `ai:diff` / 提案与票据通道 | IPC 增量，不改 `gen:*` | A → B |
| `src/components/ai/` | 只有 `AiView` / `Composer` / `MessageStream` / `ProviderDialog` | 新增 `TaskPanel` / `PresetDialog` / `RefBar`；写回阶段加 `ProposalCard` / `ApprovalBar` | 沿用朱砂档案令牌，不新增样式体系 | A → B |
| `src/store/ai.tsx` | 已有 `seq` 去重与 `pending` 缓冲合并（先合并再立刻清空） | 增 task / preset / refs 状态；写回提案沿用 `prefill + at` 一次性投递 | 不重放、不消费后残留 | A → B |
| `electron/lib/ai/tools/*`、`approval.ts` | **不存在** | 写回阶段新建只读工具、提案工具、一次性票据与工具循环 | 不改 `promptSegments` 结构 | B |
| `components/comic/*`、`render.ts` | 单图 + 手工文字层；`ComicPicture={src,original?,crop?}` | **本交付案不改**；多格与版式独立立项 | 契约变更需 ADR | C |

**明确不改**：`gen:run` 链路、`history.json`、`image:base64`、NAI Token 存放方式、`paintScene` 一条渲染链路、分段预设「只取段数段名」的规则、三个工具的三栏布局。

## 8. 验收标准（可观察）

```text
Given：AI 助手已配置可用模型，data/ai/presets.json 仍是空数组
When：打开 AI 页并查看任务 / 预设
Then：能看到「创作对话 / 图片反推 / 提示词优化」三个可用任务与四个只读系统预设
And：其中「编译契约」预设包含主体 / 人数 / 动作 / 表情 / 服装 / 构图景别 / 场景光照 / 画幅 / 画师串 / 负面这些输出槽位
And：分镜规则作为另一份预设文本，用户可克隆后修改，系统预设不可编辑

Given：当前生图页已有 N 个分段（含停用段和注释行）
When：AI 给出提示词提案并用户在提案卡上点应用
Then：只按 segmentId 修改对应分段，停用段、注释行、其它段原样保留
And：写回带 revision 基线；基线过期时提示冲突而不是覆盖用户改动
And：未点应用前，提示词正文一个字都不变

Given：用户要求「直接按这套参数出一张图」
When：AI 发起生图动作
Then：走一次性票据 + 现有 gen:run 落盘，历史里出现新记录
And：应用内没有第二份 NAI 客户端、没有第二条写盘路径

Given：切到图片反推并拖入一张图
When：发送请求
Then：走 ai:ref-add 登记 + ai:send 传 refId，请求体为多模态数组，长边 ≤1536
And：模型 vision:false 时加图按钮不可用并说明原因
And：不提供任何「给 id 就吐 base64」的入口
```

## 9. 非目标与风险

- **非目标**：多格漫画拼版、版式库、脚本嵌字、画师串语义推荐库、工作流库落盘、外部账号 / 充值 / 破限话题。
- **风险 1**：阶段编号冲突（§3.2），若按错误编号排期会返工 → 先拍板。
- **风险 2**：预设编辑器容易长成第二套 prompt 拼装 → 三道锁：结构化只改字段、高级模式存 `override` 全文、`composeSystemPrompt` 唯一入口。
- **风险 3**：`image:base64` 绝对路径漏洞仍在（被 img2img 共用），本方案只做「新通道更窄」，如实标注旧洞仍在。
- **风险 4**：阶段 2 的单图视觉能力不足以做多格质检；质检只能做单图层面提示，不能承诺自动选图。
- **验证方式**：助手只跑 `cd app_react && npm run typecheck && npm run build`；冒烟、verify 与目检由用户按需执行。

## 10. 待拍板事项

1. **阶段编号**：写回 / 提案 / 授权生图是阶段 3 还是阶段 4？（两份方案文档不一致，`types.ts` 注释也不一致）
2. **编译契约与分镜规则**：确认作为系统预设文本随包发布，还是先作为独立工作流库文档（不入应用）？
3. **阶段 2 是否解冻**：`REQUIREMENTS.md` 现在标「未批准实施」；本交付案只是策划，需明确批准后才动代码。
4. **多格 / 版式 / 嵌字**：确认单独立项（先 ADR），还是暂时只做「出无字图 + 现有手工文字层」。
5. **工作流库位置**：放仓库 `docs/` 还是独立目录（属 D 类，不影响 Agent 代码）。

## 11. 交付方式

- 本文件是策划案，状态 `proposed`；不写代码、不改已批准需求、不提交 `data/`。
- 批准后按工作单元实施，每项一提交（`docs:` / `feat:`），按路径 `git add`，不 `-A`；推送由每日 11:00 自动化完成。
- 实施前需按 `AI_RULES.md` §4 再走一次「先判定，再动手」，并同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`、`PROJECT_STATE.md`。
