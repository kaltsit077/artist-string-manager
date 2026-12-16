# P0 审查报告：架构现状、NAI V5 能力、编号统一与接口边界

> 状态：**P0 成果原则上通过**（用户 2026-12-16 拍板）；编号统一方案已采纳。日期：2026-12-16。执行范围：只读代码审查，P0 本身**未改任何代码与 `data/`**。
> 依据：[总纲](NOVELAI-AGENT-MANGA-PLAN.md) §5.2 七项验证项与 P0「必须形成」清单。
> 证据口径：行号指向本仓库当前 `main` 分支（`0049bc3`）。标 `实证` 的是代码可确认，标 `待实测` 的是本环境无法验证、需在有 Key 的环境联网确认。
> 拍板结论：① 采纳 REQ 编号统一方案，P 编号为唯一规划编号，写回归属阶段 3；② P2 Prompt Compiler 独立正式需求，与 P1 保持依赖；③ NAI V5 API 实测标记「待验证」，不阻塞 P1/P2/P3，但**是 P4 开工前置**，未实测能力不得当已确认；④ ADR-0007 原则批准方案 B，字段仍为草案；⑤ 三处事实修正同步到总纲及相关文档（本轮已同步）。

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

## 3. 阶段编号统一方案（已采纳）

三套编号并存：总纲 P0–P8、AI 助手阶段 1/2/3、正式需求 `REQ-NNN`。

**口径（用户已确认采纳）**：

1. **总纲 P 编号 = 唯一规划编号**，用于路线图与讨论，不再出现「阶段 3/4」指代写回阶段。
2. **正式需求用 `REQ-NNN`**，按仓库规则登记，一项工作一个 ID：
   - `REQ-015` ← P1（预设系统 + 任务模式 + 多模态输入），对应 `AI-PHASE2-PLAN.md`，状态 `proposed`。
   - `REQ-016` ← P2（Prompt Compiler），独立新需求，`proposed`。
   - `REQ-017` ← P3（工具 / 提案 / 写回 / 授权票据），`proposed`。
   - `REQ-018` ← P4/P5/P6（漫画项目与编辑），`proposed`，以 [ADR-0007](decisions/ADR-0007-comic-project-data.md) 获批为前提。
   - 编号仅为建议，登记时以 `REQUIREMENTS.md` 实际最大号为准，不复用。
3. **写回阶段归属**：用户裁定按 **阶段 3** 收口——与 `types.ts:183-184` 注释及 `AI-ASSISTANT-PLAN.md` 一致；`AI-PHASE2-PLAN.md §16` 的「阶段 4」为早期措辞，后续同步为阶段 3。
4. **P1 与 P2 的关系**：用户裁定 **P2 Prompt Compiler 独立为正式需求，不并入 P1**。P1 建规则容器、存规则文本；P2 才执行编译，依赖 P1 完成，不得合并实现。

**已拍板**：REQ 编号方案采纳、写回归属阶段 3、P2 独立需求（详见 §5「拍板记录」）。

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

## 5. 三处事实修正（用户已确认，本轮已同步到总纲）

1. **P1「沿用 `ai:ref-add`」**与事实不符：`ai:ref-add` 在阶段 1 不存在，是阶段 2 **新建** IPC。总纲 P1 已改为「新建 `ai:ref-add`/`ai:ref-remove`，禁止复用 `image:base64`」。依据：`AI-PHASE2-PLAN.md §8/§11`、本仓无 `vision.ts`。注：`ai:image` 在方案 §8.1 已被吸收掉（渲染层拿不到「给 id 吐 base64」入口），故按方案只建 `ref-add`/`ref-remove`。
2. **「漫画卡只有单图」**已过时：`render.ts:15` 已是 `images: ComicPicture[]` 多图纵向拼接。总纲 §2.3 已改为「多图拼接的单卡」，「没有项目/页面/分镜」的结论仍成立。
3. **`toChatTurns` 需改造**与事实有偏差：该函数已支持 `systemText`（`context.ts:79`），阶段 1 只是调用时没传。阶段 2 是**调用点传参 + 新增 `resolveImage` 入参**，不是重写；总纲 P1 已同步。

## 5b. 拍板记录（2026-12-16）

- REQ 编号：`REQ-015`=P1、`REQ-016`=P2、`REQ-017`=P3、`REQ-018`=漫画项目；已登记进 `REQUIREMENTS.md`。
- 写回归属 **阶段 3**；P2 Prompt Compiler **独立正式需求**，与 P1 依赖。
- NAI V5 API 实测=「待验证」，**不阻塞 P1/P2/P3**，是 **P4 开工前置**；未实测能力不得当已确认事实。
- ADR-0007 方案 B 原则批准（独立数据层 + 保留 `ComicCardData`），字段为草案非最终契约，实施前需细化关系。

---

## 6. P0 验收对照

- 清楚区分已实现 / 计划 / 不存在：见 §1 三态清单。
- 明确哪些 V5 能力可通过当前 API 调用：见 §2——4 项代码可确认、5 项待实测。
- 不存在第二套 NAI 客户端设计：见 §2 结论与 §4 边界。
- 漫画数据结构方案能同时容纳原生整页与独立分镜：见 [ADR-0007](decisions/ADR-0007-comic-project-data.md)（状态 `proposed`）。
- 仓库代码与 `data/` 保持原样：P0 审查轮只读未写入（拍板后的文档同步与 P1 实施是后续阶段，不计入 P0）。

P0 未做真实 API 实测（无 Key、助手不代跑联网冒烟），这是唯一未完成项，已转成 §2 的四个待实测问题，**作为 P4 开工前置条件**交付给用户；按用户拍板，该项不阻塞 P1/P2/P3。
