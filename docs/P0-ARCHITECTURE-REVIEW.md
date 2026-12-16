# P0 审查报告：架构现状、NAI V5 能力、编号统一与接口边界

> 状态：`proposed`（P0 成果，供拍板）。日期：2026-12-16。执行范围：只读代码审查，**未改任何代码与 `data/`**。
> 依据：[总纲](NOVELAI-AGENT-MANGA-PLAN.md) §5.2 七项验证项与 P0「必须形成」清单。
> 证据口径：行号指向本仓库当前 `main` 分支（`0049bc3`）。标 `实证` 的是代码可确认，标 `待实测` 的是本环境无法验证、需在有 Key 的环境联网确认。

---

## 1. 三态清单：已实现 / 计划中 / 不存在

| 能力 | 状态 | 证据 |
|---|---|---|
| NAI 生图（官方流式 + 中转回退、多账号、Anlas 报价与实际扣费） | 已实现 | `electron/main.ts:1058` `gen:run`、`main.ts:1081-1085` 余额前后差、`lib/nai-api.ts`、`lib/nai-stream.ts` |
| 渲染层唯一生图入口 `generate()` | 已实现 | `src/lib/api.ts`（经 `gen:run`） |
| 角色提示词（外部 caption，V5 22 / V4 6 上限，坐标占位） | 已实现 | `lib/gen-extras.ts:143-165`、`lib/nai-api.ts:87,91` |
| Vibe Transfer / 精确参考 / 图生图 | 已实现 | `lib/gen-extras.ts:167-179` `applyGenerateExtras` |
| 历史、版本线、回收站、`params.seeds`/`files` 归档 | 已实现 | `main.ts:695,904-916,1175`、`lib/gen-history.ts`、`lib/lineage.ts` |
| 漫画卡：图片区 + 文字图层 + 打码 + 评论 + 点赞 + PNG 导出 | 已实现 | `src/components/comic/render.ts:11-43`、`paint.ts#paintScene` |
| 漫画卡**多图纵向拼接** | 已实现 | `render.ts:15` `images: ComicPicture[]`；`ComicPicture` 含 `src/original/crop/offsetX` |
| AI 助手阶段 1（Provider / Model / Route / 会话 / 流式 / 停止 / 预算 / 用量 / safeStorage） | 已实现 | `electron/ipc/ai.ts:488-530`、`lib/ai/{types,context,turn,sessions,providers,store,secrets}.ts` |
| 系统 prompt 拼装点 `composeSystemPrompt` | **不存在** | 全仓无此函数；`context.ts:79` `toChatTurns` 已支持 `systemText` 入参，但 `ipc/ai.ts:357` 调用时未传，故恒为空 |
| 任务模式（`reverse`/`optimize`） | 不存在（仅占位） | `types.ts:179` `task: 'chat'`；`types.ts:97-99` `AiRoutes` 只有 `chat` |
| 系统预设 / 预设管理 | 不存在（仅空结构） | `types.ts:197-201` `presets: unknown[]`；`ipc/ai.ts:68-72` `emptyPresets()` |
| 图片输入通路 `ai:ref-add`/`ai:ref-remove`/`ai:image` | **不存在** | 阶段 1 仅 `types.ts:146` 有 `{type:'image',refId}` 占位；无 `vision.ts`、无对应 IPC |
| 工具注册表 / 提案 / 写回 / 授权票据 | 不存在（部分占位） | `types.ts:147` 有 `tool` part 占位、`types.ts:183-184` 有 `revision` 占位（恒 0） |
| AI 触发生图（票据 → `gen:run`） | 不存在 | 无相关 IPC；`ai:*` 仅 14 个通道 + `ai:event`，见 `ipc/ai.ts:488-530,307-312` |
| 漫画项目 / 页面 / 分镜 / 版式 / 剧本数据 | 不存在 | 全仓无对应结构；只有单卡 `ComicCardData` |
| 对白脚本 → 气泡自动排版 | 不存在 | 文字图层为手工 `ComicTextLayer`（`render.ts:7`） |

**结论**：阶段 1 与生图/漫画卡现状与总纲 §2 相符。三处需修正总纲措辞（见 §5）。

---

## 2. NAI V5 API 能力核对（对应总纲 §5.2 七项）

| # | 验证项 | 本轮结论 |
|---|---|---|
| ① | 当前端点能否调用 V5 | **待实测**。代码已支持 `nai-diffusion-5-` 模型 id 与 V5 参数分支（`nai-api.ts:75-94`、`gen-extras.ts:154`），但无 Key 环境无法确认账号与端点实际可达。 |
| ② | `centers` 能否由 UI 控制并配合 `use_coords` 生效 | **代码已具备下发形态，效果待实测**。`gen-extras.ts:160` 固定写 `centers:[{x:0.5,y:0.5}]`，`nai-api.ts:87,91` 为 `use_coords:false`；UI 目前不暴露坐标。要做的不是新建坐标系统，而是决定「是否把 `centers` 暴露到角色抽屉 + 何时切 `use_coords:true`」。 |
| ③ | `use_order` 对多格页面的作用 | **待实测**。当前固定 `use_order:true`（`nai-api.ts:91`），无多格页面可观察其效果。 |
| ④ | 现有角色抽屉是否够用 | **代码已确认够用于单图**：`GenView.tsx:365-478` + `CharacterPrompts.tsx` 已支持增删改、启停、`charCaptions` 回写，V5 上限 22 已校验。漫画多角色的额外需求（每格角色、位置）尚未定义，届时在此结构上扩展，不另起第二套。 |
| ⑤ | 文字参数是否需要特殊处理 | **待实测**。当前 payload 无文字相关字段（§`nai-api.ts` 参数表）。「原生文字模式」是否在 API 可用，必须实测后决定；P4 默认无字策略不受影响。 |
| ⑥ | 返回结果元数据能否满足归档 | **代码已确认基本满足**：一次生成 = 一版，`files`/`params.seeds` 一一对应（`main.ts:1071-1087,1175`），PNG 元数据与历史关联已有（`lib/png-metadata.ts`、`lib/lineage.ts`）。整页漫画若要按格归档，格边界元数据 API 是否返回仍**待实测**。 |
| ⑦ | 哪些网页端功能 API 不可用 | **待实测**。官方宣称的整页布局/角色位置/22 角色同框/文字绘制，均不能从网页端推断 API 已支持；本环境不出网验证。 |

**P0 可确认结论**：不存在第二套 NAI 客户端设计——`gen:run` 是唯一生图入口，所有扩展通过 `applyGenerateExtras` 挂在既有 payload 上（`gen-extras.ts:167-179`）。P2/P4 编译结果必须汇入这条链路，不得自建请求。

**留给实测的四个问题**（需在有 Key、联网环境按总纲 §5.2 逐项操作，本助手不代跑）：①③④⑤⑦，重点是 V5 可达性、`use_coords`/`use_order` 实际效果、文字参数、整页返回的元数据。

---

## 3. 阶段编号统一方案（推荐，待拍板）

三套编号并存：总纲 P0–P8、AI 助手阶段 1/2/3、正式需求 `REQ-NNN`。

**推荐口径**：

1. **总纲 P 编号 = 唯一规划编号**，用于路线图与讨论，不再出现「阶段 3/4」指代写回阶段。
2. **正式需求用 `REQ-NNN`**，按仓库规则登记，一项工作一个 ID：
   - `REQ-015` ← P1（预设系统 + 任务模式 + 多模态输入），对应 `AI-PHASE2-PLAN.md`，状态 `proposed`。
   - `REQ-016` ← P2（Prompt Compiler），独立新需求，`proposed`。
   - `REQ-017` ← P3（工具 / 提案 / 写回 / 授权票据），`proposed`。
   - `REQ-018` ← P4/P5/P6（漫画项目与编辑），`proposed`，以 [ADR-0007](decisions/ADR-0007-comic-project-data.md) 获批为前提。
   - 编号仅为建议，登记时以 `REQUIREMENTS.md` 实际最大号为准，不复用。
3. **写回阶段归属争议（3 还是 4）**：推荐按 **阶段 3** 收口——代码证据更硬：`types.ts:183-184` 注释明确「阶段 3 预留」，且 `AI-ASSISTANT-PLAN.md` 同样写阶段 3；`AI-PHASE2-PLAN.md §16` 的「阶段 4」是早期计划措辞。若用户裁定为阶段 4，只改编号表述，技术内容不变。
4. **P1 与 P2 的关系**：P1 建规则容器、存规则文本；P2 才执行编译。两者不得合并实现，避免 Compiler 在预设系统未落地时先行。

**待用户拍板**：① 是否采纳上述 REQ 编号与阶段 3 收口；② P2 作为独立 REQ 还是原阶段 2 子任务。拍板前一律用 P 编号。

---

## 4. 后续阶段接口边界（谁改什么、复用什么、禁止什么）

| 阶段 | 新增/修改的边界 | 必须复用 | 禁止 |
|---|---|---|---|
| P1 | `presets.ts`、`vision.ts`（新建）；`types.ts` 扩 task/routes/presets；`ipc/ai.ts` 加 `ai:ref-add/remove/image`；`context.ts#toChatTurns` 注入 `resolveImage`；`composeSystemPrompt` 唯一拼装点 | `toChatTurns` 已有 `systemText` 入参；`ai:send` 入参加 `refIds` | 复用 `image:base64`（放行任意路径，破坏安全边界）；各 UI 组件各自拼 system prompt |
| P2 | 编译结果结构 `CompiledPrompt`；项目上下文读取工具（只读）；画师串文本检索 | `gen-extras.ts` 的 `charCaptions` 结构、分段数据 `lib/format.ts`、`gen:run` 参数格式 | 第二套角色提示结构；编译后另起生图请求 |
| P3 | 工具注册表、提案卡、按 `segmentId`+`expectedRevision` 写回、一次性授权票据 | `generate()` / `gen:run`；现有分段系统（保留停用段、注释行）；`types.ts` 的 `revision`/`tool` 占位 | 重建三个输入框整体覆盖；主进程内另写 NAI 客户端；无确认自动写回/生图 |
| P4/P5/P6 | 漫画项目/页面/分镜数据、原生整页与逐格两种生成、后期排版 | `gen:run`、历史与图片归档、`paintScene` 单条渲染链路、现有文字图层 | 把整页图伪装成独立 Panel；覆盖原始整页图；第二套图片写盘 |

**跨阶段硬约束**：AI 层只提出内容与请求；写入、校验、生图、保存、导出全部留在应用层（对应总纲 §8.3）。

---

## 5. 需同步修正的总纲措辞（本轮不擅改，交用户确认）

1. **P1「沿用 `ai:ref-add`」**（总纲 §P1 第 161 行）与事实不符：`ai:ref-add` 在阶段 1 不存在，是阶段 2 **新建** IPC。应改为「新建 `ai:ref-add`/`ai:ref-remove`/`ai:image`，禁止复用 `image:base64`」。依据：`AI-PHASE2-PLAN.md §8/§11`、本仓无 `vision.ts`。
2. **「漫画卡只有单图」**（brief / 总纲 §2.3 语义）已过时：`render.ts:15` 已是 `images: ComicPicture[]` 多图纵向拼接。结论「没有项目/页面/分镜」仍成立，但「单图」表述应改为「多图拼接的单卡」。
3. **`toChatTurns` 需改造**（阶段 2 方案 §8.2）与事实有偏差：该函数已支持 `systemText` 与 `resolveImage` 所需的扩展点形态（`context.ts:79`），阶段 1 只是调用时没传。阶段 2 主要是**调用点传参 + 新增 `resolveImage` 入参**，不是重写。

---

## 6. P0 验收对照

- 清楚区分已实现 / 计划 / 不存在：见 §1 三态清单。
- 明确哪些 V5 能力可通过当前 API 调用：见 §2——4 项代码可确认、5 项待实测。
- 不存在第二套 NAI 客户端设计：见 §2 结论与 §4 边界。
- 漫画数据结构方案能同时容纳原生整页与独立分镜：见 [ADR-0007](decisions/ADR-0007-comic-project-data.md)（状态 `proposed`）。
- 仓库代码与 `data/` 保持原样：本轮只读，未写入。

P0 未做真实 API 实测（无 Key、助手不代跑联网冒烟），这是唯一未完成项，已转成 §2 的四个待实测问题，作为 P4 开工前置交付给用户。
