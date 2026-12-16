# Vibe Manga × AI 助手：差距与文件改动速查

> 状态：速查索引（总纲 `proposed`）；**P0 原则上通过，P1/P2/P3 代码已落地（`implemented`，待目检与回归）**（2026-12-16）。
> 本文是**速查索引**，不是策划正文。完整策划（目标、P0–P8 阶段、MVP、数据原则、验收、流程）见 [NOVELAI-AGENT-MANGA-PLAN.md](NOVELAI-AGENT-MANGA-PLAN.md)。
> P1 实施以 [AI-PHASE2-PLAN.md](AI-PHASE2-PLAN.md) 为准；P0 审查见 [P0-ARCHITECTURE-REVIEW.md](P0-ARCHITECTURE-REVIEW.md)。不得据本索引扩大需求范围。

## 1. 用户工作流（来源：用户 2026-12-16 自述）

人只说中文意图，不写 danbooru tag；AI 负责编译 prompt、调用 NovelAI 出图、分镜排版与后期嵌字。

| 环节 | 内容 |
|---|---|
| 意图 | 说角色、动作、服装、剧情 |
| 编译 | AI 把中文意图翻成整页 prompt（工作流核心） |
| 工具环境 | DeepSeek Harness 给模型手脚，token 在 DeepSeek 平台充值 |
| 出图后端 | ComfyUI 本地，或 NovelAI 订阅（V5 原生漫画 + 自然语言是基础） |
| 单图 | 一句话出图落盘 |
| 漫画 | NAI 原生整页；默认审美差，靠分镜规则与版式库兜 |
| 嵌字 | 默认无字图 + 后期嵌字（AI / Gemini / Photoshop） |
| 沉淀 | 规则、版式、画师串、脚本打包成工作流库 |

## 2. 现状三条硬事实 `[CONFIRMED]`

- AI 助手：阶段 1 完成（能连、能聊、能停、能存）；`systemText` 一直空，无预设、无工具、无视觉、无写回、无生图触发。`data/ai/presets.json` 是 `{"version":1,"presets":[]}`。
- 生图与漫画：NAI 链路、历史、分段、词库都已实现；漫画卡是**多图拼接的单卡** `ComicCardData.images: ComicPicture[]`（`ComicPicture={src,original?,crop?,offsetX?}`），没有项目/分镜/版式数据。
- 角色位置并非全无：`gen-extras.ts:159` 已写 `centers:[{x:0.5,y:0.5}]`，`nai-api.ts:91` 有 `use_coords:false/use_order:true`，V5 上限 22 已实现。`CompiledPrompt.position` 应在其上扩展，不另起坐标系统。

## 3. 差距归属（详见总纲 §3）

| 阶段 | 缺口 | 处理 |
|---|---|---|
| P1 | 无 System Prompt、无编译契约、无分镜规则 | 系统预设 + `composeSystemPrompt` 唯一拼装点 |
| P2 | 中文意图不能编译成结构化 Prompt、无画师串语义推荐 | 结构化 `CompiledPrompt` + 现有数据文本检索 |
| P3 | 不能读上下文、不能写回、不能触发生图 | L0 读 / L2 提案 / 按 `segmentId` patch / L4 票据复用 `gen:run` |
| P4–P6 | 无多格项目、无分镜、无脚本转气泡 | 独立业务扩展，先 ADR |
| P7–P8 | 无视觉反馈闭环、无工作流库 | 辅助分析 + 资产读写，未经确认不改用户资产 |

## 4. 逐文件改动速查（P1/P3）

| 文件 | 现状 → 目标 |
|---|---|
| `data/ai/presets.json` | 空结构 → 兼容空数组，系统预设不进文件 |
| `electron/lib/ai/types.ts` | `presets:unknown[]`、`task:'chat'`、`AiRoutes` 仅 `chat` → 扩可选字段 |
| `electron/lib/ai/presets.ts` | 无 → `SYSTEM_PRESETS` + `composeSystemPrompt` |
| `electron/lib/ai/vision.ts` | 无 → 单图校验、缩放编码、sha1 缓存 |
| `electron/lib/ai/context.ts` | system 已支持但未传、图片 part 被丢 → 注入 system + `resolveImage` |
| `electron/lib/ai/turn.ts` | content 只能字符串 → text/image_url 数组 |
| `electron/lib/ai/providers.ts` | `normalizeRoute` → `normalizeRoutes` |
| `electron/ipc/ai.ts` | 14 个 `ai:*` → 加预设、引用、提案、票据通道 |
| `src/components/ai/` | 4 个组件 → 加 `TaskPanel`/`PresetDialog`/`RefBar`/提案卡 |
| `src/store/ai.tsx` | seq 去重 + pending 缓冲 → 加 task/preset/refs 状态 |
| `electron/lib/ai/tools/*`、`approval.ts` | 无 → P3 新建 |

**不改**：`gen:run`、`history.json`、`image:base64`、NAI Token 存放、`paintScene` 链路、分段预设规则、三工具三栏布局。

## 5. 验收要点（原文见总纲）

- 系统预设含编译契约的输出槽位；用户可克隆不可改原件；阶段 P1 不允许 AI 自动改生图页。
- 写回按 `segmentId` + `expectedRevision`，保留停用段与注释行，未确认前正文一字不变。
- 生图走一次性票据 + 现有 `gen:run`，无第二套 NAI 客户端与写盘路径。
- 视觉走 P1 **新建**的 `ai:ref-add`/`ai:ref-remove`（阶段 1 没有、`ai:image` 按方案 §8.1 吸收掉），不开放任意路径读图、不复用有绝对路径分支的 `image:base64`；`vision:false` 时禁止加图。
- 漫画整页**默认无字**；原始整页图不可被拆分图覆盖。

## 6. 拍板状态（2026-12-16）

已拍板：① 写回 / 提案 / 授权生图归属**阶段 3**；② P2 Prompt Compiler **独立正式需求**、不并入 P1；③ P1 已解冻开工（REQ-015）；④ ADR-0007 方案 B 原则批准（字段草案）；⑤ NAI V5 API 实测「待验证」，不阻塞 P1/P2/P3，为 P4 开工前置。 P1/P2/P3 均已于 2026-12-16 完成代码（`implemented`，待用户目检与回归）。

仍待定（不阻塞 P1）：编译契约/分镜规则是否随包发布；漫画扩展立项顺序（P4→P6→P5）与 V5 实测；工作流库放 `docs/` 还是独立目录。
