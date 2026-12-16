# P2 · Prompt Compiler 实施方案（中文意图 → 结构化 NAI V5 提示词）

> 状态：`implemented`（2026-12-16，代码已落地，`typecheck`+`build` 通过，待用户目检与 `verify:ai` 回归）。对应 `REQ-016`；依赖 `REQ-015`（P1 预设系统）。
> 依据：[总纲](NOVELAI-AGENT-MANGA-PLAN.md) P2、[P1 实施方案](AI-PHASE2-PLAN.md)、[P0 审查](P0-ARCHITECTURE-REVIEW.md)。
> 日期：2026-12-16。本阶段**不写回编辑器、不触发生图**（那是 P3/REQ-017 的事）。

## 1. 一句话结论

P2 在 P1 的预设容器上新增一个 `compile` 任务：用户用中文描述意图，主进程把「当前分段 / 参数 / 画师串候选 / 词库参考 / 最近生成」只读注入 system prompt，AI 按系统预设里的编译规则输出一个结构化 JSON（`CompiledPrompt`），渲染层解析成卡片供复制。**不建第二套拼装、不建第二套生图、不落新数据文件。**

## 2. 影响判定（先判定，再动手）

### 2.1 会不会造成两套机制

| 风险 | 结论 |
|---|---|
| System Prompt 拼装 | 不会：仍只走 `presets.ts#composeSystemPrompt`，只在 `vars` 上增加只读上下文槽位 |
| 提示词拼装 / 画师串拼接 | 不会：编译结果**不输出画师串与质量词**，最终出图仍由现有画师串分段与生图页拼装（铁律 5 的落点） |
| 生图 / 历史 / 写盘 | 不会：P2 完全不碰 `gen:run`、`history.json`、`promptSegments` 写回 |
| 上下文数据 | 不会：只**读** `data/generate/settings.json`、`artist_group_tags.json`、`generate/history.json`，不新落一份项目数据 |

### 2.2 有没有更小的方案

本方案已砍过：无工具调用（P3）、无写回（P3）、无漫画结构化版式库（P8/ADR）、无新 IPC 通道（上下文只在主进程 `runTurn` 里读，不暴露给渲染层）、多角色只做单图提示词拆条（`char_captions` 的形态，不改 `gen-extras`）。

### 2.3 会不会改数据契约（全部向后兼容）

| 契约 | 变化 | 兼容 |
|---|---|---|
| `AiTask` / `AI_TASKS` / `READY_TASKS` | 新增 `'compile'`（提示词编译），其余六项保留 | 旧会话 `task` 不受影响 |
| `AiRoutes` | 新增可选键 `compile`（空串回落 `chat`） | 旧 `providers.json` 缺键 → 归一化为空串 |
| `AiPresetOutput.format` | 新增 `'json'` | 旧预设的 `tags/blocks/prose` 原样 |
| `AiPreset` 系统预设 | 新增 `sys_compile_v1`（compile）、`sys_storyboard_v1`（chat，规则库） | 系统预设不进 `presets.json`，旧用户预设不受影响 |
| 会话文件 | 无新字段；`task` 取值多一个枚举 | 旧会话直读 |

**不新增 IPC 通道**：上下文读取在主进程 `runTurn` 内部完成；渲染层只吃原有 `ai:send` 流式文本。

## 3. 预设库设计（Preset Library）

「预设库」在仓库里分三层，本阶段只做前两层；第三层留到 P8/ADR：

| 层 | 载体 | 本阶段 |
|---|---|---|
| 规则文本（分镜铁律 / 编译规则 / 词典 / 指令模板） | 系统预设 `SYSTEM_PRESETS` 的 `sections`（只读、可克隆、带版本） | **落两份系统预设** |
| 现有素材（分段、画师串、词库、历史） | 现有 `data/` 文件，只读注入 | **只读注入** |
| 结构化版式库（页面比例、格位、尺寸、阅读顺序） | 未来 `ADR` 定义的数据契约 | 不做；只把版式作为文本规则存进预设 |

### 3.1 新增系统预设

| id | task | 名称 | 用途 |
|---|---|---|---|
| `sys_compile_v1` | `compile` | 提示词编译 · 单图 / 多角色 | 中文意图 → `CompiledPrompt` JSON（basePrompt / characterPrompts / undesiredContent / artistSuggestions / explanation） |
| `sys_storyboard_v1` | `chat` | 漫画分镜导演 · Vibe Manga 规则库 | 用户提供的《NAI5 自动化漫画版式与分镜规则库》全文拆进九区块；当前以对话形态可用，P4 的分镜规划复用同一份规则 |

### 3.2 《Vibe Manga Rulebook》与仓库的对齐（含三处口径修正）

- **铁律 1–3（单格 1 动作 1 情绪 / ≤2 人 / 景别交替）** → 进 `sys_storyboard_v1` 的 `depth` / `constraints`。
- **铁律 4 无字纯净** → 与总纲 P4「默认无字」一致；负面词放在负面约束字段（`undesiredContent` / 用户负面分段）表达，不覆盖用户已有负面分段。
- **铁律 5 画师串隔离** → 与仓库口径完全一致，落点是：编译预设**明确禁止**输出画师串、画师名与质量词；拼接由现有画师串分段在出图时完成，**不新写「后端拼接器」**。`sys_compile_v1` 的 `basePrompt` 只写场景光照，不写整体画质后缀。
- **版式库 A–E** → 以文本规则存进 `sys_storyboard_v1.sections.procedure`；**不**新建结构化版式数据（P8）。
- **「分别生成 3~4 次 API + Pillow 拼图」** → 那是总纲的 **P5 独立分镜（补充路线）**；总纲定 **P4 默认 NAI 原生整页**。两者不冲突，但规则库不能把逐格拼图写成默认路线；NAI V5 整页 / 版式相关 tag 是否生效仍以 P4 前的 API 实测为准（当前「待验证」）。
- **「指令模板」** → 不再是给用户复制粘贴的 prompt，而是直接成为系统预设本身（`sys_storyboard_v1`）。

## 4. 结构化契约（`CompiledPrompt`）

定义在 `electron/lib/ai/types.ts`（仅类型），解析在 `src/lib/compiled.ts`（纯函数，容错代码块）。

```ts
type CompiledPrompt = {
  basePrompt: string;                       // 全局：人数、场景、构图、景别、角度、光照
  characterPrompts: Array<{
    name: string;                           // 角色名（中文或常用写法）
    prompt: string;                         // 该角色：外貌、发型、服装、特征、动作、表情
    undesiredContent?: string;
    position?: { x: number; y: number };    // 0~1，对应 NAI char_captions 的 centers；可选
  }>;
  undesiredContent?: string;                // 建议负面（只展示，不写回用户负面分段）
  artistSuggestions?: Array<{ name: string; reason: string }>;  // 基于【可用画师串】推荐
  explanation?: string;                     // 中文解释关键取舍
};
```

输出协议：AI 只输出一个 JSON 对象（可以在 ```` ```json ```` 代码块里）；解析失败时界面原样显示文本，不报错、不丢内容。字段裁剪上限在 `compiled.ts` 里统一钳制（字符数、角色数 ≤22、建议 ≤8）。

## 5. 上下文读取（只在 `task === 'compile'` 时注入）

| 注入槽位（`composeSystemPrompt.vars`） | 来源（只读） | 上限 |
|---|---|---|
| `segments` | `data/generate/settings.json` → `promptSegments` + `negativeSegments`（含停用段，标「已停用」） | 40 段 |
| `params` | 同文件 `model`、`steps` | 2 项 |
| `artists` | `data/artist_group_tags.json` → `画师串` 组（`display_name` + `text` 截断预览） | 40 条 × 110 字 |
| `tagGroups` | 同文件 `构图与镜头` / `动作与姿势` / `表情` / `画风` / `光影` 五组的 `text` | 每组 24 个 tag |
| `history` | `data/generate/history.json` 最近 5 条的 `model` + `prompt` 摘要 | 5 条 × 160 字；按 mtime 缓存，避免每轮解析 14MB |
| `refs` | 会话内引用图片清单（P1 已有） | 不变 |

所有读取 `try/catch` 兜底，文件缺失或损坏时该槽位为空，不影响发送。

## 6. 逐文件改动清单

| 文件 | 现状 | 目标 |
|---|---|---|
| `electron/lib/ai/types.ts` | 六任务、三格式 | 加 `compile` 任务、`compile` 路由、`json` 格式、`CompiledPrompt` 类型 |
| `electron/lib/ai/providers.ts` | `normalizeRoutes` 六键 | 加 `compile` 键 |
| `electron/lib/ai/presets.ts` | 4 个系统预设 | 加 `sys_compile_v1`、`sys_storyboard_v1`；`defaultOutput` 支持 compile；`normalizeOutput` 支持 json；`composeSystemPrompt` 支持 artists / tagGroups / history 槽位 |
| `electron/ipc/ai.ts` | P1 通道 21 个；`vars` 只有 refs | 修 `readProviders` 丢路由与 `deleteModel` 重置路由的 bug；`runTurn` 在 compile 任务注入只读上下文；`session-patch` 切任务时复位不匹配的 `presetId` |
| `src/lib/compiled.ts` | 不存在 | 新建：`parseCompiledPrompt(text)` 容错解析 + 字段裁剪 |
| `src/components/ai/CompiledCard.tsx` | 不存在 | 新建：编译结果卡片（基础/角色/负面/画师串推荐/解释，各带复制） |
| `src/components/ai/MessageStream.tsx` | 纯文本显示 | compile 任务的助手消息解析成卡片；解析失败回落原文 |
| `src/components/ai/TaskPanel.tsx` | 三任务可选 + 反推路由 | 加「提示词编译」任务 + 「编译模型（全局路由）」 |
| `src/components/ai/PresetDialog.tsx` | 任务/格式枚举 | 加 `compile` 任务标签与选项、`json` 格式选项 |
| `src/styles/ai.css` | P1 样式 | 加编译卡片样式 |
| `scripts/verify-ai.cjs` | P1 单测 | 加 compiler 解析 / 预设 / 上下文槽位 / 任务归一化断言 |
| `docs/ARCHITECTURE.md` | 阶段 2 章节 | 追加 P2 段与文件位置 |

明确不改：`gen:run`、`generate()`、`gen-extras.ts`、`history.json` 写法、`promptSegments` 写法、`composeSystemPrompt` 之外的任何 system prompt 拼装、`image:base64`。

## 7. 分步任务

| 步骤 | 内容 | 文件 |
|---|---|---|
| S3.1 | 类型契约：任务/路由/格式/CompiledPrompt | `types.ts`、`providers.ts` |
| S3.2 | 预设库：两份系统预设 + 上下文槽位 | `presets.ts` |
| S3.3 | 主进程：只读上下文注入 + 路由/预设复位修复 | `ipc/ai.ts` |
| S3.4 | 解析与展示：`parseCompiledPrompt` + 卡片 + 流式消息接入 | `src/lib/compiled.ts`、`CompiledCard.tsx`、`MessageStream.tsx` |
| S3.5 | 界面：任务切换、编译路由、预设编辑器枚举 | `TaskPanel.tsx`、`PresetDialog.tsx`、`ai.css` |
| S3.6 | 收口：verify 断言、架构文档、状态文档 | `verify-ai.cjs`、`ARCHITECTURE.md`、`REQUIREMENTS.md`、`PROJECT_STATE.md` |

## 8. 验证与完成判定（DoD）

- `npm run typecheck`、`npm run build` 通过。
- `verify:ai` 新增断言：`parseCompiledPrompt` 解析代码块 / 裸 JSON / 非法文本返回 null / 角色数裁剪；`SYSTEM_PRESETS` 含 `sys_compile_v1`（task=compile, format=json）与 `sys_storyboard_v1`；`normalizeTask('compile') === 'compile'`；`composeSystemPrompt` 注入 artists/tagGroups/history 且保留分段原文。
- 界面目检（留给用户）：切到「提示词编译」→ 发送中文描述 → 得到结构化卡片；模型返回非 JSON 时原样显示；别名路由回落 chat；旧会话/旧预设照常可用。
- 回归：P1 的 chat / reverse / optimize 行为与 token 预算不因 compile 上下文注入而变化（非 compile 任务不读项目上下文）。

## 9. 非目标与风险

- 不做写回 / 差异预览 / 撤销（P3）；不触发生图（P3）；不做漫画项目与结构化版式（P4/P5/P8）。
- JSON 输出依赖模型遵循指令；解析失败只回落原文，不重试、不自动修补。
- 上下文注入会让 compile 请求的 system 变长；每组都有硬上限，且 history 走 mtime 缓存。
- `position` 只是 0~1 相对坐标，尚未验证 NAI 原生 `centers` 的实际排布效果（与 P0 的 V5 待实测项一致）。
