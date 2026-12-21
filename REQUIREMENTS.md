# REQUIREMENTS.md — 需求索引与范围边界

> 需求索引层。单项需求的详细验收标准放 `docs/requirements/`（暂无独立文件，够复杂时再拆），本页只做**范围边界 + 索引**。
> 已实现的行为细节以代码与 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 为准；本页不替代它们。

## 1. 项目目标

给个人使用的 Windows 桌面工具：把散落的画师串、提示词词条、词典收进一个可检索的本地词库，从这里组装提示词、抽画师串，直接调用 NovelAI 出图，并把结果排成可导出的漫画卡 / 文字卡片。数据留在本机 `data/`，不依赖账号与云服务。

## 2. 范围

### 本项目包含

- 词库：分组、侧栏目录（用户可编辑）、词条（含权重语法）、组合词、词典（Danbooru）导入与联想、目标分组单控件。
- 法典：所长 NovelAI 个人法典（nai4.top 三套公开页面）的检索与复制；不内置数据，首次进入在线拉取并缓存到 `data/.cache/`，支持按书 / 统一分类 / 原章节 / 关键词筛选、一键复制、打开来源与手动更新。
- 提示词：分段编辑、分段预设、词条清单（去重 / 加权 / 定位）、右键翻译（浮窗对照，点「应用」写回英文行；中文标点失焦自动或右键规范化为英文）、画师串抽卡。
- 生图：NovelAI 文生图 / 图生图、采样参数、历史与版本线、回收站、加载参数、生图队列（点击生成入队、串行执行、暂停 / 继续 / 停止，见 REQ-020）。
- 产出：漫画卡（图片区 + 评论区 + 点赞 + 打码 + 导出）、文字卡片、图片工具（裁剪 + 自由缩放 + 文字图层 + 打码）。三个工具共用同一套图片编辑，见 REQ-014；图片编辑的**长期形态是「在画面上直接操作」的编辑器**，见 REQ-008，后续按该需求继续收敛，不再做只在侧栏改数值的阉割版。
- 画布：自由画布的模块窗口（可移动 / 缩放 / 记忆布局）、词库小窗（置顶独立窗口）。
- AI 创作助手：模型与对话基础设施、预设与任务模式、Prompt Compiler、修改提案与授权生图（`data/ai/` 独立存放）。

### 本项目不包含

- 多用户、账号体系、权限模型。
- 云同步、在线协作、把 `data/` 上传到任何服务。
- 词库内容的自动翻译回写（翻译只在提示词输入框内原地进行并只写回提示词，不自动改写词库条目）。
- 对外发布 API 或插件体系。

### 暂缓事项

- 文生图三栏工作台：`GenView#BENCH_ENABLED = false` 暂停，恢复时改回 `true`，不要另写一套三栏。
- AI 创作助手 P1（阶段 2，REQ-015）：2026-12-16 已按 `docs/AI-PHASE2-PLAN.md` 完成实施（`implemented`，待用户目检与回归）。
- AI 创作助手 P2（REQ-016）：2026-12-16 已按 `docs/P2-COMPILER-PLAN.md` 完成实施（`implemented`，待用户目检与回归）：`compile` 任务、Prompt 编译规则预设、Vibe Manga 分镜规则库预设、只读项目上下文注入、CompiledPrompt JSON 契约与结果卡片。
- AI 创作助手 P3（REQ-017）：2026-12-16 已按 `docs/P3-TOOLS-PROPOSAL-PLAN.md` 完成实施（`implemented`，待用户目检与回归）：`propose` 任务与 `sys_propose_v1` 预设、提案解析/词条差异/修订号、按 `segmentId` + `before` 写回且保留其它分段、冲突检测与回执、一次性票据授权生图复用 `gen:run`。
- AI 创作助手 P4 及以后（REQ-018）：尚未开工；总纲见 `docs/NOVELAI-AGENT-MANGA-PLAN.md`，差距速查见 `docs/VIBE-MANGA-AGENT-BRIEF.md`。P0 审查成果见 `docs/P0-ARCHITECTURE-REVIEW.md`（原则上通过），漫画数据结构见 `docs/decisions/ADR-0007-comic-project-data.md`（方案 B 原则批准，字段草案）。P4 开工前置为 NAI V5 API 实测（当前「待验证」）。
- macOS / Linux 发布形态：`[UNKNOWN]` 是否需要，当前只按 Windows 开发。

## 3. 需求管理规则

- 每项需求有稳定 ID：`REQ-NNN`，不复用编号。
- 每条至少含：标题与背景、用户价值、行为与边界条件、验收标准、优先级、状态、相关模块 / ADR、来源与批准记录。
- 状态：`proposed / approved / in_progress / implemented / verified / deferred / rejected`。
- **不得凭 AI 推断创建 `approved` 需求**；AI 提的建议一律 `proposed`。
- `implemented` 只表示代码里有实现；`verified` 需要用户验收记录，两者不混用。

## 4. 验收标准

写可观察的结果，不写实现方式：

- 合格：「在卡片评论区里直接改评论，不弹浮窗，导出图里不出现编辑控件。」
- 不合格：「用更好的方式处理评论编辑。」

重要功能优先用 Given / When / Then：

```text
Given：初始条件
When：用户或系统执行某动作
Then：可观察结果
And：必须保持的约束
```

## 5. 已登记需求（索引）

> 状态 `implemented` = 代码中可观察到实现（`[OBSERVED]`）；验收记录尚未逐条补齐，因此不标 `verified`。

| ID | 需求 | 状态 | 落实位置（证据） |
|---|---|---|---|
| REQ-001 | 生图页词库入口只有「坞里一项 + 每段取词图标」，坞里打开的是置顶词库小窗 | implemented | `src/QuickApp.tsx`、`electron/main.ts`（`query: {quick:'1'}`）、`docs/ARCHITECTURE.md`「词库小窗 = 词库本体」 |
| REQ-002 | 历史删图支持单张与批量，回收站对齐批量恢复 / 批量永久删除 | implemented | `lib/gen-history.ts#deleteHistoryImages`、`GenView#restoreRecords/deleteRecords`、`gen:delete-many` |
| REQ-003 | 分段预设只取段数与段名，现有文字按序灌入，绝不覆盖内容 | implemented | `lib/format.ts#fillPresetSegments`、`components/gen/PromptSegments.tsx` |
| REQ-004 | 选词库目标分组只有一个控件（表单里 `type:'group'`） | implemented | `components/library/GroupSelect.tsx`、`lib/domain.ts#groupTargets` |
| REQ-005 | 图片区预览与导出共用一条渲染链路，渐隐等装饰由 canvas 绘制 | implemented | `components/comic/scene.ts`、`paint.ts#paintScene`、`render.ts#FRAME_FADE_H` |
| REQ-006 | 提示词翻译用右键浮窗（上中文下英文，可改、失焦重翻另一侧），点「应用」才把英文行写回原文；失焦与右键可把中文标点规范化（见 REQ-011） | implemented | `ui/TranslateCard.tsx`、`ui/InputContextMenu.tsx`、`lib/translate.ts`、`lib/format.ts#normalizePromptPunctuation` |
| REQ-007 | 画布窗口按模块设最小尺寸，窄窗收缩次要信息，画布不自己滚动 | implemented | `CANVAS_MODULE_MIN`、`.cw-*` 的 `overflow: clip`、`PromptSegments#scrollBodyTo` |
| REQ-008 | 图片编辑走向「在画面上直接操作」：文字双击原位编辑、可复制图层、自由变换，逐步趋近 Compositor / PhotoCraft 的自由度 | in_progress | `components/comic/CanvasStage.tsx`、`paint.ts#hiddenTextId`、`TextLayers.tsx#onDuplicate`、`scene.ts#textFrames/hitTest`；方向详见 `docs/ARCHITECTURE.md`「图片编辑的长期方向」 |
| REQ-009 | 降低大图场景的内存抖动与主线程卡顿：参考图/base64 不重复过 IPC，画面绘制按帧合并，草稿画布复用 | implemented | `components/gen/GenView.tsx#doQuote`、`electron/main.ts`（流帧节流）、`components/comic/CanvasStage.tsx`、`mosaic.ts#paintStrokes`、`useComicShared.ts#saveComicPeople` |
| REQ-014 | 图片创作三工具（漫画动态卡片 / 图片工具 / 文字卡片）统一为同一套图片编辑：裁剪、文字、打码、自由缩放（画面倍率 + 画布视图 + 图层手柄） | implemented | `lib/image-edit.ts`、`components/comic/scene.ts`、`paint.ts#paintScene`、`CanvasStage.tsx`、`TextLayers.tsx#useTextLayers`、`PictureControls.tsx`、`StageView.tsx`、`usePictureEditor.ts`、`render.ts#textCardScene` |
| REQ-015 | AI 助手基础完善（P1）：系统预设与唯一拼装点 `composeSystemPrompt`、`chat/reverse/optimize` 三任务、单图视觉输入；不实现提示词编译、不自动写回 | implemented | `docs/AI-PHASE2-PLAN.md`、`electron/lib/ai/presets.ts`、`vision.ts`、`electron/ipc/ai.ts`（8 通道）、`src/components/ai/{TaskPanel,RefBar,PresetDialog}.tsx`；见 `docs/ARCHITECTURE.md`「AI 助手阶段 2」 |
| REQ-016 | Prompt Compiler（P2）：中文创作意图按 P1 预设规则编译为结构化 NAI V5 Prompt，独立需求、依赖 REQ-015 | implemented | `docs/P2-COMPILER-PLAN.md`；`electron/lib/ai/{types,providers,presets}.ts`、`electron/ipc/ai.ts`、`src/lib/compiled.ts`、`src/components/ai/{CompiledCard,MessageStream,TaskPanel,PresetDialog}.tsx`；见 `docs/ARCHITECTURE.md`「Prompt Compiler（P2）」 |
| REQ-017 | AI 工具调用与授权（P3）：只读/提案/写回/执行四级工具，写回按 `segmentId`+`expectedRevision`，生图走一次性票据复用 `gen:run`；归属阶段 3 | implemented | `docs/P3-TOOLS-PROPOSAL-PLAN.md`；`electron/lib/ai/{types,providers,presets,sessions,proposals,tools,approval}.ts`、`electron/ipc/ai.ts`、`electron/main.ts`（gen 桥接）、`src/lib/proposal.ts`、`src/store/ai.tsx`、`src/components/ai/{ProposalCard,MessageStream,TaskPanel,AiView,PresetDialog}.tsx`、`src/components/gen/GenView.tsx`（`gen:changed` 重载）；见 `docs/ARCHITECTURE.md`「AI 工具调用、提案与授权执行（P3）」 |
| REQ-018 | 漫画创作项目（P4/P5/P6）：独立漫画项目数据层，原生整页与独立分镜两种模式，保留 `ComicCardData` 作成品卡片；P4 开工前置 NAI V5 API 实测 | approved | `docs/decisions/ADR-0007-comic-project-data.md`（字段草案）；尚未开工 |
| REQ-019 | 所长 NovelAI 个人法典（顶部「法典」页签）：三套法典（1 常规 + 2 成人带标注）不内置、首次进入在线拉取并缓存 `data/.cache/prompt-codex-v1.json`；按书 / 统一分类 / 原章节 / 关键词筛选，一键复制提示词、打开来源、手动更新（失败保留旧快照） | implemented | 用户 2026-12-16 提出「接入 nai 法典」并拍板「顶部『法典』页签 + 不内置，首次进入在线拉取」；`electron/lib/prompt-codex.ts`、`electron/ipc/codex.ts`（`codex:load` / `codex:update`）、`electron/main.ts`（注册）、`electron/preload.ts`、`src/lib/codex.ts`、`src/components/codex/CodexView.tsx`、`src/styles/codex.css`、`src/App.tsx`、`src/main.tsx`；见 `docs/ARCHITECTURE.md`「所长 NovelAI 个人法典」 |
| REQ-020 | 生图队列：所有生成点击先入队（定格当时的提示词 / 参数 / 分段 / 参考图 / 接续点），串行执行一次只跑一个 `gen:run`；操作条主按钮在队列活跃时变「加入排队」，下方队列面板支持暂停/继续、清空排队、单个移出、收起、停止（保留已落盘张）；失败非致命继续、确定性错误清空剩余；通道加 `gen:cancel` / `gen:pause`（102 → 104） | implemented | 用户 2026-12-17 要求「加上参考项目的生图排队功能」并同意自定实现；`src/lib/gen-queue.ts`、`src/components/gen/GenView.tsx`、`src/styles/chrome.css`、`electron/main.ts`、`electron/lib/nai-api.ts`、`electron/preload.ts`、`src/lib/api.ts`、`scripts/verify-queue.cjs`；见 `docs/ARCHITECTURE.md`「生图队列」 |
| REQ-021 | 图片创作「直播模式」：三个工具右栏加「直播」页签，给画面套上可选的直播间外观（四角取景框、左上频道徽标、右上装饰字、左下用户输入弹幕流、右下红心与表情特效），预览与导出同一套，关掉即恢复；漫画卡开启时发布者让位给徽标、评论区由弹幕取代 | implemented | 用户 2026-12-17 提出「图片创作加一个直播模式」并给出渲染模板；`components/comic/scene.ts#liveLayout` / `parseLiveDanmaku`、`paint.ts#paintLive`、`LiveOverlay.tsx`、`render.ts`、三工具视图；见 `docs/ARCHITECTURE.md`「直播外观（图片创作可选覆层）」 |
| REQ-022 | 图片工具支持多图拼接（竖排 / 横排可切换、间距可调），每张可先裁剪一部分再拼：上传 / 生成历史 / 拖入均可追加，左栏列表排序、删除、单独裁剪与另一方向偏移，画布随拼接结果自动变大，导出与卡片投递都用拼好的整张 | implemented | 用户 2026-12-17 提出「图片工具页面也支持图片拼接，而且我可以每张图片裁剪一部分进行拼接」，确认「横竖都可切换」；`scene.ts#pictureRects`（`direction` + `offsetY`）、`render.ts#renderImageScene`、`ImageWorkbench.tsx`；见 `docs/ARCHITECTURE.md`「图片创作三工具统一」 |
| REQ-023 | 设置「通用」页提供「界面微调」：字号 4 项、间距 3 项、控件高 2 项、顶栏高度、圆角 2 项共 12 根滑杆，拖动即时生效，单项可还原、可全部恢复默认；只存本机（localStorage），不改 `settings.json` 与生图数据 | implemented | 用户 2026-12-21 选「界面微调」并要求先出清单；`src/lib/ui-tweaks.ts`、`src/main.tsx`、`components/ui/SettingsDialog.tsx`、`styles/ui.css`；`typecheck`+`build` 通过，待用户目检 |
| REQ-024 | 参考图模块化：氛围迁移（Vibe Transfer，V4/V4.5）与精准参考（Precise Reference，V4.5/V5 High）各成画布模块（`vibe` / `precise`，旧 `reference` 布局迁移到 `vibe`），共用 `ReferencePanel`：拖入/添加图片、从历史选、Vibe 文件导入导出、逐张滑杆（提取量/强度、保真度/类型/V5 优先相同服装）、V4.5 三档推荐尺寸、能力提示条一键修正、最多 16 张、本地参考库（IndexedDB 搜索/保存/取用/删除）；历史卡与看图窗右键可「设为氛围迁移参考 / 设为精准参考」；请求侧 Vibe 走 `reference_*_multiple`，精准参考走 `director_reference_*` 且参考图作为 multipart `director_ref_N` 上传（JSON 仅留 sha256 缓存键），生成前校验模型/档位 | implemented | 用户 2026-12-21 要求「参考项目 nai 的精准参考和氛围迁移做到模块里去」并授权直接补齐下一步；`src/lib/reference.ts`、`src/lib/reference-library.ts`、`components/gen/ReferencePanel.tsx`、`styles/reference.css`、`components/gen/GenParams.tsx`、`GenView.tsx`、`GenResult.tsx`、`ImagePreview.tsx`、`electron/lib/gen-extras.ts`、`electron/lib/nai-api.ts`、`electron/main.ts`、`lib/canvas-layout.ts`、`components/canvas/CanvasWorkbench.tsx`；见 `docs/ARCHITECTURE.md`「生成模块」 |

> REQ-015/016/017/018 由用户 2026-12-16 拍板登记（P 编号统一方案采纳、写回归阶段 3、P2 独立需求、ADR-0007 方案 B 原则批准）。`approved` 为用户明确批准；`in_progress` 表示已开工；`implemented` 只表示代码落地与静态检查通过，不等于用户验收（`verified`）。

### REQ-008 图片编辑的长期方向：在画面上直接操作

- **状态**：`in_progress`（本轮落地双击文字原位编辑 + 复制图层；完整编辑器是持续迭代的目标，非一次交付）。
- **来源与批准**：用户 2026-12-15 明确提出，并指定写入文档作为后续优化方向。
- **背景**：现有图上文字只能先在侧栏面板改好数值再看画布，是「阉割版」编辑。用户要的是像在真正的图像编辑器里那样，**直接对着画面上的内容操作**——双击文字就地改、随手复制图层，逐步逼近 Compositor / PhotoCraft 这类开源 PS 的工作流自由度。

**验收标准（可观察）**

```text
Given：画布上已有文字图层，且漫画卡 / 图片工具都能进入文字编辑
When：双击画面上的某段文字
Then：在该文字原位置浮出一个输入框，字形/字号/颜色/描边/粗体/竖排跟随该图层
And：输入即时反映到画面；Esc 或点空白处收起，画布恢复完整文字
And：导图 / 导出 PNG 里不出现输入框，成品与画布所见一致

Given：画布上有一段文字被选中
When：执行「复制文字图层」
Then：画面上多出一个同款文字图层（新 id），可独立拖动、改字、改样式
And：原图层不受影响；复制结果进同一条渲染链路，导出一致
```

**边界与约束（优化时必须保持）**

- **一条渲染链路不破**：预览与导出始终共用 `paintScene`，原位编辑框只是覆盖在 canvas 上的临时 DOM，不进导出、不做第二套排版/坐标换算。编辑时画布用 `hiddenTextId` 隐藏该段字避免重影，气泡与选中框照常画。
- **编辑仍归 React**：文字数据、`editingId`、复制/写回回调由宿主持有，`CanvasStage` 只负责命中、定位与把编辑结果交回，不在 canvas 里造输入框逻辑。
- **不引入现成开源 PS 作为组件**：已核实 Compositor（Swift / macOS 原生 / MIT）、ArtCraft-PhotoCraft（Rust 原生 + WASM / early alpha / MIT-Apache）都是**独立完整应用**，语言栈不同、不是可 import 的编辑模块； 本应用是 Electron + React，硬嵌等于推翻 `paintScene` 一条链路。它们只作为**工作流目标**参考，不嵌入、不照搬其代码。
- **反阉割**：新增编辑能力优先做「在画面上直接操作」；若只能先在侧栏改数值才能看到效果，视为阉割实现，需先与用户确认，不得默认交付。
- **分阶段推进**：已落地「双击文字原位编辑 + 复制图层 + 自由变换（四角缩放 / 旋转，见 REQ-014）」；多图层选中、编组、滤镜等更接近完整 PS 的能力，按用户后续确认逐步加入，不一次堆齐、不擅自扩张范围。

### REQ-014 图片创作三工具统一：同一套图片编辑 + 自由缩放

- **状态**：`implemented`（静态检查通过；待用户目检）。
- **来源与批准**：用户 2026-12-15 指出图片创作、文字编辑、图片缩放在三个工具里各做各的，要求重做并补上「自由缩放」，且要合规的架构体系。经确认：「自由缩放」包含①画面任意倍率缩放、②画布视图缩放、③图层手柄自由变换；统一范围为漫画动态卡片、图片工具、文字卡片三处一起统一。
- **背景**：原来三处三套——卡片内联 1~2.5× 档位（重置回 1.2×）、图片工具只在「文字」页签可调、文字卡片完全没有缩放 / 文字层 / 打码；裁剪并存两种模型（卡片弹窗烘焙成新图；图片工具内嵌裁剪舞台、确认后强制切页签）；文字上限不同（120/10 与 600/16），图片工具裁剪模式还用 DOM 覆盖层（`TextLayerOverlay`）另画一套。

**验收标准（可观察）**

```text
Given：三个工具（漫画动态卡片 / 图片工具 / 文字卡片）里都有图片
When：调侧栏「缩放」滑杆（0.2×–8×）、工具条 − / +，或在画布上滚动滚轮
Then：画面倍率连续变化（不再锁 1~2.5 / 0.1 档），预览与导出用同一倍率
And：选中图片后拖画框四角把手同样连续缩放；拖图片移动位置（只点一下不会碰歪图）

Given：三处工具的预览画布
When：Ctrl/⌘ + 滚轮、点工具条「− / 百分比 / + / 适应」，或按住中键拖动
Then：只改画布视图的查看比例与平移，不改画面倍率；导出尺寸与内容不变

Given：画面上有文字图层并选中它
When：拖四角把手 / 拖上方圆点 / 拖文字本身 / 双击文字
Then：分别是等比缩放字号（被拖把手的对角固定）、绕锚点旋转、移动位置、原位编辑
And：三处工具行为一致，文字上限一致（字号 8~600、描边 0~16），新增文字出厂设置一致

Given：双击一段较长的单行文字进入原位编辑（文字长度超过原默认 20 列）
When：查看编辑框与画布选中框
Then：编辑框宽高按同一份 `measureTextRect` 量出（含描边留白与内边距），能显示完整文字，与画布选中框同长同高；只有画布的一圈选中框（textarea 不再叠自己的虚线框）

Given：打开图片创作里的任一工具（漫画动态卡片 / 图片工具 / 文字卡片）
When：查看工作区
Then：三个工具都是同一套三栏工作台：左栏「素材」（上传入口、工具的素材列表、生成历史单列可滚动长列表），中栏「画布」（顶部画面缩放 + 视图缩放工具条、棋盘格画板），右栏「属性与导出」（页签切换「画面 / 文字 / 打码 / 直播」，两个卡片另有「内容」页签；底部固定导出尺寸与导出按钮）
And：生成历史不再占右侧竖栏而是常驻左栏；导出按钮始终固定在右栏底部，不随页签或面板滚动
And：右栏面板里的字段与提示按栏宽排版、可折行，文字不被挤成竖排、按钮不溢出
And：≤980px 折成单列「画布 → 素材 → 属性与导出」、整页滚动

Given：在任一工具里裁剪
When：在弹窗里确认裁剪
Then：画布 / 图框变为框内画面，原图留住，「撤销裁剪」可回整张
And：图片工具里已有的文字 / 打码按新画幅重映射位置并等比缩放字号、描边与笔宽
```

**边界与约束（改之前必须保持）**

- **缩放分三件事**：画面缩放写 `Scene.scale`（进数据、进导出）；画布视图缩放只活在 `StageView`（不进 `Scene`、不进导出）；图层旋转写 `SceneText.rotate`。边界常量与变换纯函数只在 `lib/image-edit.ts` 与 `scene.ts`。
- **一条渲染 / 交互链路**：三处文字、图片、打码、缩放的预览与导出都走 `paintScene` + `CanvasStage` + `useTextLayers` + `usePictureEditor`。旧的 `TextLayerOverlay` / `textLayerStyle` / `layerInCrop` / `pointInCrop` / `textBoxes` / 内嵌裁剪页签已删除，不得再写回第二套。
- **数据契约**：`SceneText` 仅新增可选字段 `rotate`（缺省 0）；全部仍是内存态，产物仍是本地下载 PNG，不新增 IPC、不写 `data/`。
- **模块边界**：`scene.ts` 保持纯函数（不碰 DOM / React），`verify:segments` 仍会转译并断言 `pictureRects` / `cardScene`。详版见 `docs/ARCHITECTURE.md`「图片创作三工具统一（同一套图片编辑 + 自由缩放）」。

### REQ-021 图片创作「直播模式」：可选的直播外观覆层

- **状态**：`implemented`（按用户 2026-12-17 渲染模板重做；静态检查通过，待用户目检）。
- **来源与批准**：用户 2026-12-17 贴出带直播外观的截图要求「图片创作加一个直播模式」，随后给出 HTML/CSS 渲染模板并明确：弹幕由用户自己输入、弹幕替换评论区、图片上是表情与红心特效、不要底部「正在生成预览」进度条（那是生图过程中的截图）。不接真实直播、不联网、不调 AI。
- **范围**：三个工具（漫画动态卡片 / 图片工具 / 文字卡片）统一，右栏「直播」页签，不是图片工具独享。

**验收标准（可观察）**

```text
Given：在任一图片创作工具里右栏切到「直播」页签并点「开启直播模式」
When：查看中栏画布
Then：画面最上层出现直播间外观：四角白色取景框、左上徽标（青绿竖条 + 红点 + 频道名 RIVE + 观看数 ● 1.2w）、右上装饰字 RICC // LIVE、左下弹幕流（标签 / 昵称 / 正文）、右下红心按钮与向上飘散的红心与表情
And：画面上没有底部状态条与进度条；左栏素材、中栏工具条、右栏底部导出区与画布交互（拖动 / 缩放 / 文字 / 打码）不受影响

Given：直播外观已开启
When：在「弹幕」里按「[舰长] 昵称：内容」或「昵称：内容」或纯内容一行一条输入，改频道名 / 观看数 / 右上角装饰 / 飘散表情
Then：预览即时更新；越靠后越新，从最新往回取、放不下就停（最多 8 条），旧弹幕自动变淡，超宽截断加省略号；关掉开关后画面恢复原样

Given：漫画动态卡片开启直播外观
When：查看卡片图片区与下方、或导出 PNG
Then：左上发布者头像与名字不显示（让位给徽标）；评论区与「查看全部评论 / 添加评论」不显示、导出卡片高度收掉评论区；标题、正文、点赞行照旧；关闭后发布者与评论区回来

Given：图片工具开启直播外观后点「导出 PNG」或卡片点「导出 PNG」
When：查看导出预览与下载文件
Then：导出图带同一套直播外观（与预览同一个 paintScene / liveLayout）；图片工具的「用作漫画主图 / 用作文字卡片配图」仍只传干净画面，不带直播外观
```

**边界与约束**

- 数据只在内存：`Scene.live?: LiveOverlay | null`（`ComicCardData` / `TextCardImageData` 同名字段），不落盘、不改 IPC 与历史数据；`LiveOverlay = { enabled, channel, viewers, deco, danmaku, emoji }`。
- 几何只在 `scene.ts#liveLayout`（`k = 短边 / 420` 等比，模板 px 值按 420 宽写；三种画布 568×660 / 556×372 / 原图像素同一套规则）+ `parseLiveDanmaku`；绘制只在 `paint.ts#paintLive`，在 `paintScene` 内打码之后、预览选中把手之前；状态与面板只在 `LiveOverlay.tsx`（`useLiveOverlay` + `LiveOverlayPanel`）。
- 弹幕与表情全部用户自己输入，本地数据，不联网、不调 AI；不做动画 / 视频导出，不改导出尺寸与倍率；底部「正在生成预览 / 第 N/M 步」进度条已删，不要加回。
- 详版见 `docs/ARCHITECTURE.md`「直播外观（图片创作可选覆层）」。

### REQ-022 图片工具多图合成（覆盖叠加 / 并排拼接可切换、每张可先裁剪）

- **状态**：`implemented`（静态检查通过；待用户目检）。
- **来源与批准**：用户 2026-12-17 提出「图片工具页面也支持图片拼接，而且我可以每张图片裁剪一部分进行拼接」，经确认拼接方向「横竖都可切换」；裁剪沿用漫画卡同一套「弹窗裁剪 + 原图保留可撤销」。同日追加要求「图片默认不拼接，点击添加图片后才拼接，添加图片和导入图片区分一下」，随后澄清「添加图片不该再打开文件夹，只是我再点其他图片增加到画布上而已，我可以把一张图片截取一部分，覆盖到另一张图片上」，经确认：导入图片 = 选文件替换当前画面；点左栏「生成历史」里的其他图片直接加到画布上（默认覆盖叠加）；覆盖叠加与并排拼接两种都保留，可切换。

**验收标准（可观察）**

```text
Given：图片工具页（空或已有一张）
When：点「导入图片」选文件，或把图片拖入画布
Then：当前画面只显示这一张（不拼接）；即使一次选了多张也只取第一张；已有合成会被整体替换

Given：已有底图
When：点左栏「生成历史」里的另一张缩略图
Then：不再弹文件夹，也不替换底图：新图作为覆盖层叠在底图上（居中、半幅宽，多个覆盖层依次略错开），左栏「已选图片」出现「底图」与「覆盖层 N」
And：空画布时点生成历史 = 导入为当前画面

Given：覆盖叠加的多图画面
When：对覆盖层点裁剪，在弹窗里框选一部分并确认；或拖左栏「大小」滑杆；或在画布上拖覆盖层
Then：覆盖层只显示框内部分盖在底图上（带「已裁剪」标记），高度按新比例自动算；大小 / 位置随之变化；底图不受影响，画布尺寸始终等于底图像素
And：「撤销裁剪」恢复原图；删除到只剩一张时恢复单图、不显示合成方式

Given：多图画面，右栏「画面」页签
When：把「合成方式」切到「并排拼接（竖排 / 横排）」
Then：画布变为按顺序拼好后的整张（竖排：统一宽度自上而下；横排：统一高度自左向右），可调「拼接方向」「拼接间距 0–24 px」与每张的偏移；切回「覆盖叠加」恢复图层式合成

Given：合成后的画布
When：调缩放 / 位置、加文字 / 打码 / 开直播外观，或点「导出 PNG」
Then：文字 / 打码 / 直播外观作用于整张合成结果；导出图 = 合成后的画面（倍率 1× / 2× / 4×），预览与导出同一套 paintScene
And：「用作漫画主图 / 用作文字卡片配图」传合成后的干净画面（含裁剪、覆盖 / 拼接与缩放），不带文字 / 打码 / 直播外观
```

**边界与约束**

- 几何仍只在 `scene.ts#pictureRects` / `panPicture`：新增 `Scene.compose`（`'overlay' | 'stitch'`，缺省 `stitch`，卡片不受影响）、`ScenePicture.overlay`（`{ x, y, w }` 中心与宽度百分比）与 `ImagePanPatch.overlayX / overlayY`；画布尺寸由 `ImageWorkbench` 按合成方式算出（覆盖叠加 = 底图像素），不新增数据结构。
- 导入 / 添加只在 `ImageWorkbench` 内分成 `importImages`（替换单张、重置合成方式为覆盖叠加）与 `addPicture`（追加：覆盖叠加时作为覆盖层，拼接时接在末尾）；不再有打开文件夹的「添加图片」按钮。
- 导出走 `render.ts#renderImageScene`（同一个 `paintScene`）；`usePictureEditor` 只留共享纯函数 `applyCrop / undoCrop / isCropped`，单图 hook 已删；裁剪覆盖层时保留原 `uid / overlay / offset`。
- 详版见 `docs/ARCHITECTURE.md`「图片创作三工具统一」。

### REQ-009 内存与交互流畅度

- **状态**：`implemented`（本轮针对任务管理器里 Electron 近 2GB、界面拖动画面发黏的问题做定向优化）。
- **背景**：图片相关状态大量使用 data URL；原实现把整份 `params`（含全部参考图 base64）送进报价 IPC、每帧流式预览都推整张 base64、CanvasStage 每次渲染复制长字符串并整块重画、打码每笔新建两张 canvas、人物库每次改动同步写 localStorage。这些操作本身不泄漏，但会制造巨额短命对象，表现为内存曲线飙高与卡顿。

**验收标准（可观察）**

```text
Given：生图页挂了多张参考图，并且正在拖动参数滑杆
When：报价随之刷新
Then：报价 IPC 负载只含参考图“张数”与算价字段，不含任何 base64 图片内容
And：连续改参数只触发一次报价（防抖 180ms）

Given：正在生成（只走普通出图请求，不推逐帧预览）
When：查看看图窗与生图条
Then：看图窗等待期间显示不确定进度横条（「正在生成 / 已提交，等待出图…」），批量时已落盘的张逐张进入预览；生图条只显示「生成中」与当前张，不再出现「流式中断，重画中」

Given：漫画卡或图片工具正在拖动文字/涂抹
When：同一帧内发生多次状态更新
Then：canvas 只绘制一次；命中框仍对应最后一次绘制
And：src 依赖用短签名比较，不再每次渲染 join 几 MB 的 data URL

Given：画面上有多笔涂抹
When：重绘
Then：整批笔迹共用两张草稿 canvas，不再逐笔 createElement
```

**边界与约束**

- 不改变预览 / 导出共用的 `paintScene` 链路，节流和防抖只发生在事件入口，绘制结果仍是同一份场景。
- 不改数据契约：人物库仍写 localStorage，只是合并 400ms 内的连续写入并在 `pagehide` 兜底落盘；跨窗口事件仍带完整快照。
- 不对历史图片做无损降级：历史网格仍走主进程缩略图缓存，编辑用图仍保留原图内容。

### REQ-010 参数回填可按「种子 / 提示词」单独取用

- **状态**：`implemented`。
- **背景**：原右键菜单只有整份「加载参数」，想换一个种子就得连提示词、尺寸、采样参数一起被覆盖。

**验收标准（可观察）**

```text
Given：历史卡或看图窗里右键某张图，菜单「加载参数」下方有「只加载种子」「只加载提示词」
When：点「只加载种子」
Then：当前 seed 变成这张图实际用于生成的种子，seedMode 为固定；提示词、尺寸、其它参数与接续线不变

When：点「只加载提示词」
Then：正面分段、负面词与角色提示词快照按该图回填（锁定段保持原样）；seed、尺寸、其它参数与接续线不变

And：两个局部动作都不改变下一次生成的接续点，也不切换看图窗当前图
```

**边界与约束**

- 与全量「加载参数」共用同一套分段/负面词回填与种子读取逻辑，只是入口筛选不同，避免出现第二套解释。
- 两个入口在历史卡右键与看图窗右键同时可见；不新增第三处菜单。
- **回填把提示词还原成历史那一版**：段数以「能放下待回填段」为准——待回填段多于当前段时按顺序追加槽位（加载 8 段就得到 8 段），少于当前段时多出来的未锁定尾部段直接收掉（不留当前旧内容，否则加载 2 段记录后提示词里还混着旧的第 3、4 段，看起来像回填没生效）；锁定段原位保留，并先按段名吃掉同名回填段。负面词同一套：新记录的 `negative`（含空串）还原成单条未锁定负面段，当前多出的未锁定负面段收掉；老记录没有 `negative` 字段时不动。`lib/format.ts#backfillSegments` 是唯一实现，`verify-segments.cjs` 有对应断言。

### REQ-012 角色预设跨重启持久化

- **状态**：`implemented`。
- **背景**：角色预设当初只做了渲染层（存/删/插入 + 预设条），漏了主进程——`saveCharPreset` 写 `charPromptPresets`，但 `gen:save` 不认这个字段、`gen:settings` 不返回它。结果预设只在当前会话可见（state 更新），一重启就丢；预设条 `CharPresetBar` 在无数据时整行不渲染，看起来像功能被删。

**验收标准（可观察）**

```text
Given：角色提示词抽屉里保存了一个角色预设
When：完全重启应用，再次打开角色抽屉
Then：预设条仍显示在原位置（「N 个角色」行下方、「创建角色」同区），下拉里能选到刚存的角色
And：选中后「插入」能把这份快照作为新角色（新 id）加到列表末尾
And：改插入后的角色文字，不影响预设本身

Given：删掉一个预设
When：重启应用
Then：该预设不再出现
```

**边界与约束**

- 只在主进程 `gen:save` 受理 `charPromptPresets`、`gen:settings` 返回该字段，并新增 `normalizeCharPresets`（上限 100，与渲染层 `saveCharPreset` 的 `slice(0, 100)` 对齐；字段规则复用 `normalizeCharCaptions`，但不受运行时 22 角色上限约束）。
- 这是兼容增量：老 `settings.json` 没有该键时读回为空数组，预设条按既有逻辑隐藏，不报错。
- 预设数据写在 `settings.json`，与角色快照同形；不从历史记录或别处另存第二份，避免两套来源。

### REQ-013 订阅余额正确显示 + 每次生成实测扣费

- **状态**：`implemented`。
- **背景**：官方账户连上后账户条一直显示「Anlas —」，报价里的余额 / 剩余张数 / 耗费也全是「尚未同步」。根因是 NovelAI `/user/subscription` 响应**没有顶层 `anlas`**，余额实际在 `trainingStepsLeft.fixedTrainingStepsLeft + purchasedTrainingSteps`；代码两处都读 `sub.anlas`，永远为 null。`tier` 官方给数字档位（3=Opus），被当字符串读，Opus 免费判定也永远不成立。

**验收标准（可观察）**

```text
Given：官方账户已连上，点「测试连接」或完成一次生成
When：查看账户条
Then：显示 Anlas 余额（从 trainingStepsLeft 两项相加）与到期日，不再是「Anlas —」

Given：账户余额已同步
When：看费用预览
Then：显示订阅余额、按当前参数的预估耗费、生成后约剩、还够生成几张
And：文案标明这是「估算」，不代表实际扣费

Given：完成一次生成（含批量）
When：看历史卡片左下角或看图窗底栏
Then：显示「−N Anlas」实测扣费（生成前后余额差），title 里给出前后值
And：批量时记的是整批扣费，不是每张平均

Given：任一侧余额没取到（中转站不提供 /user/subscription）
When：生成完成
Then：cost.anlas 记 null，界面不显示实测扣费，但生成与预览照常
```

**边界与约束**

- 余额解析只认一个实现：`electron/lib/gen-extras.ts#parseSubscription`，`gen:test` 与 `gen:run` 共用主进程 `refreshSubscription`，不再各写一份字段读取。
- 兼容中转站：响应若直接给 `anlas` 则作兜底；tier 数字 3 与字符串 opus 都识别。时间戳转成 `YYYY-MM-DD`，纯文本日期原样保留。
- 实测扣费写进历史记录 `record.cost = { anlas, before, after }`（`normalizeHistory` 用展开保留新字段，老记录没有该字段就不显示）。与报价的预估分开存、分开标注，不混为一谈。
- `settings.subscription` 的字段结构不变（anlas/tier/expiresAt/active），本次只修正来源，向后兼容。
- 生成前后各拉一次订阅，均为真实 HTTP 请求；不引入第二套余额来源，也不从预估公式反推实际扣费。
- V5 免费额度张数按参考项目 `novelai-image-desktop/src/anlas.ts#estimateOpusImages` 同式估算：`floor(17.3 × 剩余百分比 × 基准价 26 / 当前参数单张付费价)`，基准价 = V5 Full · 1MP · 23 步 · High 的付费价；Medium 按 14 步计；>1MP 或 >28 步归零；非 V5 不显示该徽章。Opus 免费判定只看 `active`、Opus 档位、`action='generate'`、≤1MP、≤28 步（V5 另要求 usage 未透支且 percent>0），不再限制单张。

### REQ-011 提示词翻译：右键浮窗对照，点「应用」写回

- **状态**：`implemented`。
- **背景**：原浮层（`TranslateCard`）是弹窗且要另点「应用」才写回；2026-12-17 曾按用户要求改为输入框内原地双语行（`TranslateInline`），因用户反馈「嵌入的不好用，还有 bug」，同日按用户要求恢复右键浮窗，保留中文标点规范化。

**验收标准（可观察）**

```text
Given：在提示词框右键选中一段（或不选=整框），点「翻译选中内容 / 翻译这一段」
When：在右键位置弹出翻译对照浮层（Esc / 点空白关闭，超出视口自动夹回）
Then：一条词条一行，上中文、下英文，两行都可直接改；原文是哪侧，另一侧就是翻译结果

When：点「应用」
Then：浮层里的英文行（含手改，未译出时用原词条兜底）用 `, ` 连接，覆盖触发时的选区或整框（中文不进 NAI 正文）
And：权重与 `artist:` 前缀原样保留；原选区 / 整框里的换行保留，其余分隔统一为 `, `；关闭浮层
When：未点「应用」直接关闭（Esc / 点空白）
Then：提示词正文不变

When：直接改中文行后失焦（该词条的英文行没被手改过）
Then：只用这一行重翻英文，写回该词条的英文行，其它行不动
When：直接改英文行后失焦（该词条的中文行没被手改过）
Then：只用这一行重翻中文，写回该词条的中文行，其它行不动
When：另一侧已经被手改过，再改这一侧后失焦
Then：只保留两侧手改的字，不自动重翻覆盖任何一侧
When：点「应用」时还有格子处于焦点 / 重翻在飞
Then：先让聚焦格子失焦并等所有在飞重翻落地，再按最新对照表写回

And：可复制全部中文 / 全部英文（英文用 `, ` 连接）

Given：提示词正文含中文标点（，。、；：（）【】“”等）
When：输入框失焦
Then：1:1 字符替换为英文半角标点（长度不变）
And：右键菜单「规范化标点（中文 → 英文）」可随时把选区或整框一键转换（已规范时置灰）
And：从历史加载参数 / 词库与组合应用到生图时同样先规范化
```

**边界与约束**

- 拆词、写回共用 `lib/format.ts` 的 `mapPromptTags` / `formatTagWeight`，翻译层不另写一套切词或权重语法；词条分隔符只认 `lib/translate.ts#PROMPT_TAG_SEPARATOR`（`, `）。
- 中译英 / 英译中共用 `fillTranslations` / `retranslateLine`：Google 目标语言按方向切 `zh-CN` / `en`；离线词典优先，缺的才走 Google；没配 Key 时中译英用本地 en 词典兜底。
- 翻译只作用于提示词输入框（`TagSuggestTextarea`：生图分段与角色提示词），只读 / 停用框不弹浮层；浮层由 `InputContextMenu` 持有，写回范围在触发时定死（选区或整框 `0..长度`），走同一套受控 `replaceRange`。
- 编辑中的行失焦才重翻，避免每敲一个字都发请求；手改过的格子不被自动重翻覆盖；同一格只认最后一次重翻，晚到旧结果丢弃。
- 标点规范化只在 `lib/format.ts#normalizePromptPunctuation` 一处实现；1:1 字符替换保证失焦自动转换不改变光标 / 选区偏移。

### REQ-020 生图队列：点击生成入队，串行执行，可暂停 / 停止

- **状态**：`implemented`。
- **来源与批准**：用户 2026-12-17 要求「加上刚刚那个项目（novelai-image-desktop）里的生图排队功能」，并同意「你自己做也行」（按其队列思路自定实现）。
- **背景**：原本生成中点主按钮会被 `genBusy` 拒绝（「上一张还在生成，稍等一下」），既不能连点排队，也不能停止在飞生成。

**验收标准（可观察）**

```text
Given：提示词非空、已保存 API Key
When：点「生成」
Then：立即开始生成；操作条主按钮变为「加入排队」，下方出现「生图队列」面板（当前任务与进度、等待列表、暂停/继续、清空排队、收起、停止）

When：正在生成时改了提示词 / 参数 / 张数，再点「加入排队」多次
Then：每次点击都定格当时的提示词、负面、参数、分段、参考图与接续点，排到队尾
And：当前任务出图后按入队顺序逐个执行（一次只跑一个 gen:run）
And：后续任务接在前面刚生成的版本后面（排队 = 连点生成，同一作品线）

When：点「暂停」
Then：当前这张（含批量编号）照常完成，后续任务不再开始；多张批量在两张之间暂停，暂停时间不计入间隔
When：点「继续」
Then：从暂停处接着出队 / 接着下一张
When：点「清空排队」
Then：等待中的任务全部移除，当前任务继续并照常收尾
When：点某个等待任务右侧 ×
Then：只移出该任务，其它任务与进度不变
When：点「停止」
Then：等待中的任务清空且当前生成被中止；已落盘的张仍写入历史（提示「已停止生成，已保留 N 张」），一张都没有则提示「已停止生成」
And：停止后立即可以开始新的生成

When：某个任务失败（网络错误等非确定性原因）
Then：提示失败原因，队列继续下一个任务；失败数计入面板统计
When：失败是确定性原因（返回 401/403、未配置 API Key、空提示词）
Then：清空剩余排队并提示已清空数量，避免重复失败
When：AI 授权生图 / 抽卡短暂占用主进程生成锁
Then：队列等待锁释放后自动重试，不记为失败
```

**边界与约束**

- 队列只在内存里：不写 `settings.json` / `data/`，关闭窗口即清空；队列规则集中在 `lib/gen-queue.ts`（纯逻辑），调度在 `GenView#pumpQueue`，不另建 NAI 客户端、不新写一套历史或写盘。
- 一次点击仍是一条版本记录（`batchCount` 张同属一条），队列任务不改这一语义。
- 主进程只加 `gen:cancel` / `gen:pause` 两个通道（102 → 104），复用现有 `gen:run`；暂停只在「张与张之间」生效，不打断正在采样的一帧。
- 非流式请求若底层网络栈不响应中止信号，主进程会在响应返回后丢弃、不落盘（该次扣费可能已发生）。

### REQ-023 界面微调面板（第一批：设计令牌）

- 入口：设置弹窗 →「通用」→「界面微调」。清单定义唯一来源 `src/lib/ui-tweaks.ts#UI_TWEAKS`（默认值须与 `styles/tokens.css` 一致）。
- 范围（第一批只做全局令牌）：`--fs-base/sm/xs/lg`、`--gap-3/4/5`、`--h-sm/md`、`--topbar-h`、`--r-sm/lg`，共 12 项；布局尺寸（窗口大小、栏宽、渐隐高度等）留待第二批。
- 生效方式：改 `:root` 同名 CSS 变量；值等于默认值时移除内联变量回到 `tokens.css`。主窗与词库小窗启动时都应用。
- 持久化：与主题同一套，写 `localStorage['artist-ui-tweaks']`，只在本机；不进 `settings.json`，不触碰主进程数据契约。
- 边界：不暴露品牌色、`--z-*` 浮层层级、响应式断点与模块最小尺寸下限。

### REQ-024 参考图模块化：氛围迁移 / 精准参考

- 模块：自由画布有 `vibe`（氛围迁移）与 `precise`（精准参考）两个独立模块，替代原来一个 `reference` 模块内的开关；旧布局里的 `reference` 自动迁移为 `vibe`（与已有 `vibe` 去重）。两者共用 `components/gen/ReferencePanel.tsx`，规则与 Vibe 文件编解码唯一来源 `src/lib/reference.ts`。
- 氛围迁移（Vibe Transfer）：V4 / V4.5 可用，V5 不支持；参考条目字段 `infoExtracted` 0–1、`strength` 0–1；支持多张（最多 16 张）、拖入图片、导入 `.naiv4vibe` / `.naiv4vibebundle`、导出当前参考、保留文件内按模型的编码（当前模型无匹配编码且无原图时警告）。
- 精准参考（Precise Reference）：V4.5 与 V5（Full / Curated）的 High 档可用；V5 Inpainting 与 Medium 档不支持（对齐官方 2026-11-24「Precise Reference for NovelAI Diffusion V5」与参考项目口径）；每张有参考类型（V4.5：角色 / 风格 / 角色和风格；V5 另有服装 Outfit，角色与角色和风格可勾「优先相同服装」，其中角色和风格默认开启）、参考强度（V4.5 0–1，V5 0–5）、保真度（仅 V4.5 0–1）；两种模型都显示按比例匹配的参考画布与预计留白（V4.5 三档 1024×1536 / 1472×1472 / 1536×1024；V5 走 64px 网格、面积 ≤1MP）。
- 上传前处理：`gen:run` 在发请求前用 `nativeImage` + `pngjs` 把每张精准参考图等比缩放进目标参考画布、居中白底补边并压平透明像素（V5 走 64px 网格，V4.5 走三档），同一批只处理一次；图片无法解码或尺寸无效时直接报错，不扣费也不发无效参考。
- 互斥：官方文档写明 Vibe Transfer 与 Precise Reference 目前不能同时使用；同一请求同时存在氛围迁移与精准参考时，主进程 `validateGenerateExtras` 直接拦截，两个模块顶部提示条也点明冲突并提供「清空另一组」。
- 能力提示条：当前模型 / 档位不满足时在模块顶部说明并给一键修正（切到 V4.5 / 切回 High）；生成前主进程 `validateGenerateExtras` 再拦截一次，避免扣费后被静默忽略。
- 本地参考库：IndexedDB（`artist-reference-library`），按 `vibe` / `precise` 分类，支持搜索、导入到库、把当前参考按预设名保存、取用（追加到当前列表）与删除；仅保存在本机渲染层，不进 `settings.json` 与 `data/`。
- 历史与看图窗：历史卡右键与看图窗右键提供「设为氛围迁移参考 / 设为精准参考」，读取原图后追加进对应模块；参考模块工具条提供「从历史选」。
- 请求口径：Vibe 写 `reference_image_multiple` / `reference_information_extracted_multiple` / `reference_strength_multiple`；精准参考写 `director_reference_descriptions`（基础 caption 折叠到 V4.5 三类）/ `director_reference_strength_values` / `director_reference_secondary_strength_values`（V5 为 0，其余 `1 − 保真度`）/ `director_reference_information_extracted`（全 1）/ `director_reference_images_cached`（sha256 + `director_ref_N`）+ `normalize_reference_strength_multiple: true`，参考图本体以 multipart 二进制部件 `director_ref_N` 随请求上传。
- 费用：沿用既有口径——氛围迁移 2 Anlas/张（编码，一次性）+ 超过 4 张的 2 Anlas × 张数 × 出图张数；精准参考 5 Anlas × 参考张数 × 出图张数；Medium / 不支持的模型不计入。
- 边界：参考图随生成请求一起发送，不默认写进 `history.json`（历史只记 `vibe` / `precise` 是否使用过的标记）；「加载参数」不会自动带回当时的参考图。

## 6. 已确认的产品约束（不属于新需求，改之前必须先问）

- 文生图工作台暂停用，不新增三栏实现。
- 词库入口只有两处，不加回顶栏「小窗」按钮与页内「打开小窗」按钮。
- 不引入节点连线这类未被要求的可视化机制。
- 视觉沿用「朱砂档案」令牌，不套通用模板。
- 助手不替用户跑冒烟 / 截图，只跑 `typecheck` + `build`（见 `CONTRIBUTING.md`「交付前校验」）。

## 7. 需求变更

变更必须说明：改了什么与为什么、对已有验收标准的影响、对架构 / 接口 / 数据 / 测试的影响、是否需要 ADR、由谁批准。
不得通过改实现或改措辞悄悄改变已确认的需求。

- 2026-12-17 **REQ-021 按渲染模板重做**（用户给出模板并明确：弹幕自己输入、弹幕替换评论区、图片上是表情与红心特效、不要底部「正在生成预览」进度条）。对已有验收标准：直播外观的组成从「右侧短评气泡 + 底部状态条 / 进度条」改为「四角取景框 + 左上徽标 + 右上装饰字 + 左下用户弹幕流 + 右下红心 / 表情特效」，漫画卡评论区在直播开启时由弹幕取代；其余条款不变。架构 / 接口 / 数据：仍无新 IPC / 持久化，`LiveOverlay` 字段改为 `{ enabled, channel, viewers, deco, danmaku, emoji }`；无新依赖、无需新 ADR。批准人：用户（2026-12-17 对话）。
- 2026-12-17 新增 **REQ-022**（图片工具多图拼接）：用户提出「图片工具页面也支持图片拼接，而且我可以每张图片裁剪一部分进行拼接」，确认「横竖都可切换」。对已有验收标准：REQ-014 的「图片工具」从单图扩展为可拼接多图，其余条款不变；REQ-005 单渲染链路不变。架构 / 接口 / 数据：无新 IPC、无新持久化字段；`Scene` 加可选 `direction`、`ScenePicture` / `ComicPicture` 加可选 `offsetY`；新增 `render.ts#renderImageScene`，删除 `usePictureEditor` 单图 hook；无新依赖、无需新 ADR。批准人：用户（2026-12-17 对话）。
- 2026-12-17 新增 **REQ-021**（图片创作直播模式）：用户提出「图片创作加一个直播模式」并确认「导出模板 + 内置短评轮播」、漫画卡发布者让位。对已有验收标准：无已有条款被改写；REQ-005 单渲染链路不变（直播外观同样只走 `paintScene`）。架构 / 接口 / 数据：无新 IPC、无新持久化字段，仅 `Scene` / 卡片数据增加可选 `live`；新增 `components/comic/LiveOverlay.tsx`；无新依赖、无需新 ADR。批准人：用户（2026-12-17 对话）。
- 2026-12-17 新增 **REQ-020**（生图队列）：用户要求加入参考项目 novelai-image-desktop 的排队功能并同意自定实现。对已有验收标准：无已有条款被改写；REQ-013 扣费口径不变（取消时该次实测扣费记 `null`，已落盘张照常入历史）。架构 / 接口 / 数据：新增 `gen:cancel` / `gen:pause` 两个 IPC（102 → 104），无新持久化字段、无新 ADR；新增纯模块 `lib/gen-queue.ts` 与 `scripts/verify-queue.cjs`（`verify:queue`，并挂入 `verify:full`）。批准人：用户（2026-12-17 对话）。
- 2026-12-17 **REQ-011 恢复右键浮窗**（用户反馈「翻译换回浮窗吧，嵌入的不好用，还有 bug」）。对已有验收标准：原「输入框内双语行、翻译 / 改英文 / 删行立即写回」改回「右键位置浮层对照 + 点『应用』才写回」；中文标点规范化（失焦自动 + 右键一键 + 回填规范化）保留不变。架构 / 接口 / 数据：无新 IPC、无新持久化字段；恢复 `ui/TranslateCard.tsx` 与 `.xlate-card` 样式，删除 `ui/TranslateInline.tsx` 与 `prompt-translate` 事件，`lib/translate.ts` 的 `parseTranslateRows` / `fillTranslations` / `rowsToPrompt` 继续复用；无新 ADR。批准人：用户（2026-12-17 对话）。
- 2026-12-17 **REQ-011 改为输入框内原地双语行并新增标点规范化**（用户要求：删词条同步删原文、不要弹窗、输入框内一行一个上下翻译；中文标点自动转换 / 一键规范化）。对已有验收标准：原「浮层 + 点应用才写回」改为「输入框内双语行、英文行即正文、翻译 / 改英文 / 删行立即写回」；重复项不再去重而是各自成行。架构 / 接口 / 数据：无新 IPC、无新持久化字段；删除 `ui/TranslateCard.tsx` 与旧 `.xlate-*` 浮层样式，新增 `ui/TranslateInline.tsx` 与 `lib/format.ts#normalizePromptPunctuation`；无新 ADR。加权语法按用户「当前合规则不改」保持现状（`{}` / `[]` 仍不折算权重）。批准人：用户。
- 2026-12-15 新增 **REQ-014**（图片创作三工具统一 + 自由缩放），用户提出并确认范围（画面倍率 / 画布视图 / 图层手柄三种缩放都要；漫画卡片、图片工具、文字卡片三处一起统一）。对已有验收标准：REQ-008 的「自由变换」从后续计划提前落地，其余不变；REQ-005 单渲染链路不变（`textCardScene` 也并入同一条 `paintScene`）。架构 / 接口 / 数据：无新 IPC、无新持久化字段，仅 `SceneText` 增加可选 `rotate`；无新依赖、无需新 ADR（沿用 ADR-0005）。批准人：用户。
- 2026-12-21 新增 **REQ-024**（参考图模块化）：用户要求把参考项目 novelai-image-desktop 的精准参考与氛围迁移做进模块里，并授权直接补齐下一步。对已有验收标准：无已有条款被改写；REQ-013 的参考图计费口径不变。架构 / 接口 / 数据：画布模块 `reference` 拆为 `vibe` + `precise`（`CanvasModuleId`、`normalizeCanvas` 迁移旧布局）；新增 `src/lib/reference.ts`、`components/gen/ReferencePanel.tsx`、`styles/reference.css`，重写 `src/lib/reference-library.ts`，删除 `ReferenceLibrary.tsx`；精准参考带图时 `nai-api.ts#buildMultipartBody` 改走 multipart；`gen:run` 调 `validateGenerateExtras`；无新 IPC、无新持久化字段、无新依赖、无需新 ADR。批准人：用户（2026-12-21 对话）。
- 2026-12-22 补充 **REQ-024**（V5 精准参考最新口径）：用户提醒「动手前先搜索最新情报，NAI 已支持 V5 精准参考」。已对照官方 Journal 2026-11-24「Precise Reference for NovelAI Diffusion V5」与 docs.novelai.net：V5 Full / Curated 均支持精准参考（新增服装 Outfit、优先相同服装、仅强度滑杆 0–5、无 Fidelity；V5 Inpainting 不支持，Medium 不支持；Vibe Transfer 与 Precise Reference 互斥）。对已有验收标准：无已有条款被推翻；补充「V4.5/V5 都显示参考画布」「上传前主进程缩放白底补边」「氛围迁移与精准参考同时存在时拦截」三条。架构 / 接口 / 数据：`src/lib/reference.ts#recommendPreciseSize` 增加 V5 画布；`electron/lib/gen-extras.ts` 新增 `v5ReferenceSize` / `preciseReferenceTarget` 并导出 `isV5Model`；`electron/main.ts#preparePreciseReferences` 用 `nativeImage` + `pngjs` 缩放、居中白边、压平透明并复用整批；`validateGenerateExtras` 增加互斥校验；`ReferencePanel` 顶部冲突提示条（`GenParams` 传 `otherCount`）；新增运行时依赖 `pngjs` 与开发依赖 `@types/pngjs`（与参考项目同款）；无新 IPC、无新持久化字段、无需新 ADR。批准人：用户（2026-12-22 对话）。
