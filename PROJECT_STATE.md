# PROJECT_STATE.md — 当前项目状态

> 当前工作快照，不是完整历史。保持短小、准确、可执行。每次实质性交付后更新本章「最近重要变更」与「当前验证状态」。

- 最后更新：2026-12-21
- 更新者：AI（氛围迁移 / 精准参考拆成画布模块 + 本地参考库 + 历史设为参考）
- 项目阶段：1.0.0 已发布形态，按用户需求迭代
- 当前版本 / 分支：`app_react/package.json` 1.0.0 / `main`（本地有大量未提交改动，见风险 R-001）

## 1. 当前目标

把 ACES 协作规范落地到仓库：让新会话能从文档恢复状态，而不是依赖聊天历史。落地方式见 ADR-0002（适配，不照搬）。
配套节奏已定：完成一项工作本地提交一次，每天 11:00 统一推送到 `origin/main`。

## 2. 已完成且已验证

| 项目 | 证据 / 验证 | 日期 |
|---|---|---|
| 提交与推送节奏建立 | 本地 3 条提交 + `git push origin main`（`9d7ef30..b56c6bd`）；本地与远程已对齐，工作区干净 `[CONFIRMED]` | 2026-12-13 |
| ACES 文档体系落地（入口 / 索引 / 详版三层） | 本页与 `AI_RULES.md`、`ARCHITECTURE.md`、`REQUIREMENTS.md`、`DECISIONS.md`、`LESSONS_LEARNED.md` 已写入并按仓库事实核对 | 2026-12-13 |
| 类型检查与构建 | `cd app_react && npm run typecheck && npm run build` → 通过（2026-12-15 重跑，2325 模块，产物 646kB JS，有既有的 chunk 体积告警 R-003）`[CONFIRMED]` | 2026-12-15 |
| 图片创作三工具统一 + 自由缩放 | `lib/image-edit.ts`、`scene.ts`、`paint.ts`、`CanvasStage.tsx`、`TextLayers.tsx`、`PictureControls.tsx`、`StageView.tsx`、`usePictureEditor.ts`、`render.ts#textCardScene`；REQ-014、`docs/ARCHITECTURE.md`「图片创作三工具统一」 | 2026-12-15 |
| 提示词分段 / 词条清单 / 画师串抽卡 | 见 `docs/ARCHITECTURE.md` 对应章节；REQ-003 | 2026-12 |
| 生图历史、版本线、回收站（单张 + 批量） | `lib/gen-history.ts`、`gen:delete-many`；REQ-002 | 2026-12-12 |
| 漫画卡图片区 Scene + paintScene 单链路 | ADR-0005、REQ-005 | 2026-12 |
| 词库小窗（复用 `LibraryModule`） | ADR-0006、REQ-001 | 2026-12 |
| AI 创作助手阶段 1 | `electron/ipc/ai.ts` + `components/ai/`；`verify:ai` | 2026-12 |
| P0 项目审查与技术验证（只读，未改代码与 `data/`） | `docs/P0-ARCHITECTURE-REVIEW.md`（三态清单 / V5 能力核对 / 编号统一 / 接口边界）+ `docs/decisions/ADR-0007-comic-project-data.md`（`proposed`）；四项 V5 API 能力待有 Key 环境实测 | 2026-12-16 |
| AI 创作助手 P3（REQ-017） | `docs/P3-TOOLS-PROPOSAL-PLAN.md`；`propose` 任务 + `sys_propose_v1`、提案解析/差异/修订号、`ai:proposal-apply` 按 `segmentId`+`before` 写回、一次性票据授权生图复用 `gen:run`；`typecheck`+`build` 通过，待用户目检与 `verify:ai`/`smoke:data` 回归 | 2026-12-16 |
| 图片工具多图合成（REQ-022） | `scene.ts`（`compose` 覆盖叠加 / 并排拼接、`PictureOverlay {x,y,w}`、`pictureRects` 覆盖分支、`panPicture` overlay 补丁）、`render.ts#renderImageScene`、`ImageWorkbench.tsx`（「导入图片」只选文件替换；点生成历史加图：空画布导入、已有底图默认作覆盖层，可裁剪一部分覆盖、拖动位置、大小滑杆；右栏「合成方式」可切并排拼接竖排 / 横排）；`typecheck`+`build` 通过，待用户目检 | 2026-12-17 |
| 直播外观（REQ-021） | `scene.ts#liveLayout` / `parseLiveDanmaku`、`paint.ts#paintLive`、`components/comic/LiveOverlay.tsx`（用户输入弹幕 + 频道 / 观看数 / 装饰 / 表情）、`render.ts`（`live` 透传；漫画卡直播开启时跳过发布者与评论区）、三工具右栏「直播」页签；按 2026-12-17 渲染模板重做（无底部进度条），`typecheck`+`build` 通过，待用户目检 | 2026-12-17 |
| 生图只走普通出图请求 | `electron/main.ts#gen:run` 统一 `nai.generateBuilt`（删除 `generateBuiltStream`、`stage: 'frame'` / `'retry'`）；`GenView` 去掉 `liveFrame` 逐帧预览、`progressLabel` 只留「生成中」+ 批量当前张；`ImagePreview` 等待横条改不确定进度（「正在生成 / 已提交，等待出图…」）；`verify-nai-stream.cjs` 静态断言同步；`typecheck`+`build` 通过，待用户实测 | 2026-12-17 |
| 生图队列（REQ-020） | `src/lib/gen-queue.ts`（任务快照 / 版本线接续 / 致命错误判定 / 进度口径）、`GenView` 队列泵与可折叠面板（加入排队、暂停/继续、清空排队、移出单个、停止、当前进度）、主进程 `gen:cancel` / `gen:pause`（102 → 104）与 `nai-api.ts` 外部 `AbortSignal`；`smoke-data.cjs` 通道断言 104；`verify-queue.cjs` + `verify:queue`；`typecheck`+`build` 通过，待用户目检与 `smoke:data` / `verify:queue` 回归 `[CONFIRMED]` | 2026-12-17 |
| 提示词翻译恢复右键浮窗 + 标点规范化（REQ-011 更新） | 恢复 `ui/TranslateCard.tsx`（右键位置浮层、上中文下英文、失焦重翻另一侧、点「应用」才写回）与 `.xlate-card` 样式；`ui/InputContextMenu.tsx` 重新持有翻译浮层并保留「规范化标点」；删除 `ui/TranslateInline.tsx` 与 `prompt-translate` 事件；`ui/TagSuggestTextarea.tsx` 恢复普通输入框（保留失焦自动规范化）；`lib/translate.ts` 保留 `parseTranslateRows` / `fillTranslations` / `rowsToPrompt`；`typecheck`+`build` 通过，待用户目检与 `verify:segments` 回归 `[CONFIRMED]` | 2026-12-17 |
| 所长 NovelAI 个人法典（顶部「法典」页签） | `electron/lib/prompt-codex.ts`、`electron/ipc/codex.ts`（`codex:load` / `codex:update`）、`src/lib/codex.ts`、`src/components/codex/CodexView.tsx`、`src/styles/codex.css`；三套法典不内置，首次进入在线拉取并缓存 `data/.cache/prompt-codex-v1.json`，筛选/复制/来源/手动更新；通道 100 → 102；`typecheck`+`build` 通过，待用户目检与 `smoke:data` 回归 `[CONFIRMED]` | 2026-12-16 |
| 生成历史/启动性能修复（共享摘要 store、懒加载、乐观更新） | `src/lib/gen-history-store.ts`、`lib/gen-thumb.ts`、`components/ui/GenThumb.tsx`、`lib/incremental.ts`、`lib/thumbs.ts`；主进程历史缓存/摘要/`gen:record`/单条 patch/`gen:history-remove-images`/`gen:convert-commit`/`images:first-many`/`data:stamp`；图片创作 `visited` 挂载与三工具共享一份历史；词库网格增量渲染与首图批量；通道 92 → 100；`docs/ARCHITECTURE.md`「生成历史与启动性能」；`typecheck`+`build` 通过，待用户目检与 `smoke:data` 回归 `[CONFIRMED]` | 2026-12-16 |

> 「已完成」= 代码中有实现且本轮静态检查通过；**不含用户验收记录**，除注明者外不标 `verified`。P0 是文档交付（审查），非代码实现。

## 3. 正在进行

| 事项 | 当前进度 | 执行者 | 阻塞 |
|---|---|---|---|
| 生图队列（REQ-020，用户 2026-12-17 要求「加上刚才那个项目的生图排队功能」→ 同意自定实现） | 已实现：`gen-queue.ts` 纯逻辑 + `GenView` 串行队列（主按钮变「加入排队」、面板显示当前/等待/进度、暂停/继续、清空排队、单个移出、停止保留已落盘张、致命错误清队、忙锁重试、后续任务接续版本线）+ 主进程 `gen:cancel` / `gen:pause`；`typecheck`+`build` 通过，待用户目检与 `smoke:data` / `verify:queue` 回归 | AI | 无 |
| 提示词翻译恢复右键浮窗 + 标点规范化（用户 2026-12-17 反馈「嵌入的不好用，还有 bug，换回浮窗」） | 已实现：右键翻译 → 右键位置弹出 `TranslateCard` 浮层（一行一个词条、上中文下英文、两行可改、失焦重翻另一侧、点「应用」才把英文行写回原文，Esc / 点空白关闭）；标点规范化（失焦自动 + 右键一键 + 回填）保留；`TranslateInline` 已删。`typecheck`+`build` 通过，待用户目检与 `verify:segments` 回归 | AI | 无 |
| 法典页（REQ-019，用户 2026-12-16 要求「接入 nai 法典」→ 拍板顶部「法典」页签、不内置首次在线拉取） | 已实现：纯模块解析 + `codex:load/update` 首次拉取/缓存/手动更新 + 顶部页签筛选复制页 `CodexView`；`typecheck`+`build` 通过，待用户目检首次拉取与 `smoke:data` 回归 | AI | 无 |
| P3 实施（REQ-017） | 2026-12-16 已按 `docs/P3-TOOLS-PROPOSAL-PLAN.md` 完成代码：`propose` 任务与 `sys_propose_v1` 预设、工具清单注入、提案解析/diff/修订号（`proposals.ts`）、写回与冲突检测（`ai:proposal-apply/reject`）、一次性票据授权生图（`approval.ts` + `ai:action-*` 复用 `gen:run`）、提案卡与 `gen:changed` 重载；`typecheck`+`build` 通过，待用户目检与 `verify:ai`/`smoke:data` 回归 | AI | 无 |
| P1/P2 实施（REQ-015/016） | 代码已完成、`typecheck`+`build` 通过；状态同前，待用户目检与 `verify:ai`/`smoke:data` 回归 | AI | 无（V5 API 实测不阻塞，仅为 P4 前置） |
| 生成历史/启动性能修复（用户 2026-12-16 反馈「每次点击/启动很卡」→ 拍板「全修，懒加载，乐观更新」） | 已按审查结论全部落地：主进程历史缓存 + 摘要 + 按需全文 + 单条写回；渲染层共享 store + 乐观更新；列表增量渲染 + 缩略图；图片创作懒挂载；词库批量首图与 `data:stamp` 聚焦校验。`typecheck`+`build` 通过，待用户目检与 `smoke:data` 回归 | AI | 无 |

## 4. 下一步

1. 用户目检 P1/P2/P3、生成历史性能改造、法典页、内联翻译与生图队列，并跑 `verify:ai`、`smoke:data`、`verify:segments`、`verify:queue` 回归；P4 需 V5 API 实测后单独立项确认。
2. 用户确认文档落地的形态（是否要拆 `docs/architecture/MOD-*` 独立模块文档）。
2. 为 REQ-001…REQ-007 补验收记录，状态从 `implemented` 升到 `verified` 需要用户实际验收。
3. 清理仓库根目录的一次性脚本 / 日志 / 截图目录（需用户授权，属删除操作）。
4. 为 REQ-001…REQ-007 补验收记录，状态从 `implemented` 升到 `verified` 需要用户实际验收。

## 5. 已知问题与风险

| ID | 问题 / 风险 | 影响 | 状态 | 处理建议 |
|---|---|---|---|---|
| R-001 | ~~未提交改动可能丢失~~ | — | **closed** | 2026-12-13 已按工作单元分成 3 条提交（`docs: 落地 ACES…`、`feat: 补齐词库小窗…`、`docs: 同步架构…`）并推送到 `origin/main`；此后按「完成一项工作就提交一次」执行 |
| R-002 | `.scratch/` 内堆积上百个历史探针脚本、日志与截图目录（**不在仓库根，已由 `.gitignore` 忽略**） | 占本地磁盘；不影响提交与推送 | open（低） | 可随时整目录删除；根目录本身是干净的（14 个文件，含 README / AGENTS / 规则与启动脚本） |
| R-003 | 构建产物体积告警：单 chunk 617 kB（> 500 kB） | 冷启动略慢 | open | 暂不处理；需要时用 `manualChunks` 拆分，属独立重构，需 ADR |
| R-004 | `docs/HANDOFF.md`（358 行）描述的是已删除的 `app_electron/`，虽已加提示但仍在 `docs/` 根 | 新会话可能按旧路径找文件 | open | 建议移入 `docs/archive/`（保持内容，只换位置） |
| R-005 | `docs/ARCHITECTURE.md` 有两处重复章节标题（「React 版（`app_react/`）对应关系」×2、「React 版分层对应」×2） | 定位章节时易混淆 | open | 合并时注意别丢内容 |
| R-006 | 无 lint / format 工具，无单元测试框架 | 风格与逻辑回归只靠 `typecheck` + `verify:*` | accepted 现状 | 不擅自引入；需要时单独立项 |
| R-007 | 2026-12-13 之前写下的抽卡记录里 `fields`（抽卡前的画师串）与 `prompt`（抽出来的权重）不一致 | 这些旧图的「加载参数」回填的是抽卡前那串；差异条已由 `promptOnly` 兜住，能看到整串变化，但分段级仍显示「不变」 | open（历史数据不可回溯） | 只能靠新记录不再产生（`withArtistSpan` 写回分段）；旧记录按需手动「应用」一次再存 |

## 6. 未决问题

1. 根目录临时产物是否清理、清到什么程度？（涉及删除，需明确授权）
2. `artist_manager/`（Python 存档）是否长期保留？
3. 是否要把 `docs/HANDOFF.md` 移进 `docs/archive/`？
4. 模块详版是否需要拆成 `docs/architecture/MOD-*.md`？当前判断是「不拆」，除非某一章装不下。

## 7. 最近重要变更

- 2026-12-21：**氛围迁移 / 精准参考拆成独立画布模块（REQ-024）**。`CanvasModuleId` 去掉 `reference`，新增 `vibe`（氛围迁移）与 `precise`（精准参考），`normalizeCanvas` 把旧布局的 `reference` 迁到 `vibe` 并去重；两模块共用 `components/gen/ReferencePanel.tsx`（拖入/添加图片、从历史选、Vibe `.naiv4vibe`/`.naiv4vibebundle` 导入导出、逐张滑杆与类型/优先相同服装/V4.5 推荐尺寸、能力提示条一键切模型或 High、本地参考库 IndexedDB 搜索/保存/取用/删除、上限 16 张），样式 `styles/reference.css`，规则与编解码唯一来源 `src/lib/reference.ts`。请求侧对齐参考项目：氛围迁移统一 `reference_image_multiple` 等 multiple 字段；精准参考写 `director_reference_descriptions/strength_values/secondary_strength_values/information_extracted/images_cached`（sha256 + `director_ref_N`）与 `normalize_reference_strength_multiple`，参考图本体由 `nai-api.ts#buildMultipartBody` 以 multipart 二进制部件上传；`gen:run` 先用 `validateGenerateExtras` 拦不支持的模型/档位。历史卡与看图窗右键加「设为氛围迁移参考 / 设为精准参考」（`GenView#useRefAsKind`），`GenResult` / `ImagePreview` 透传。`ReferenceLibrary.tsx` 删除。`typecheck`+`build` 通过，待用户目检。
- 2026-12-21：**分段名 / 角色名加可搜索下拉预设；分段落序改到顶部标签条左右拖**。① 新 `components/ui/NameSuggest.tsx`：输入框 + 过滤下拉（浮层复用 `.ss-pop`，按名字过滤、↑↓/Enter/Esc/点击外面）。分段名候选项 = `settings.json#segmentNamePresets`（显式存下的名称预设，下拉里可「存为分段名预设」/ `×` 删除；`format.normalizeNamePresets` + 主进程 `normalizeSegmentNamePresets` 同口径规范化）+ 当前正/负面段名 + 已存分段预设里的段名 + `SEGMENT_TEMPLATES`；角色名候选项 = `charPromptPresets`，点选把名称 / 正面 / 负面整份带入该行（原 `CharPresetBar` 保留）。② 段头移除 `RowDragHandle`，`.pseg-navigation` 标签按住左右拖排序：`useRowDrag` 新增 `threshold` + `axis`（移动超过 5px 才算拖，单纯点击仍回到该段；拖完短时间屏蔽 click）。`typecheck`+`build` 通过，待用户目检。
- 2026-12-21：**分段工具行加入并入上一段 / 并入下一段，清理与拖动重复的上下移**。`PromptSegments` 段头删除按钮旁新增两个 `.pseg-tool` 图标按钮（`ArrowUpToLine` / `ArrowDownToLine`，首段禁上并、末段禁下并），删除按钮的 `×` 文本换成 lucide `X`；移除 ↑ / ↓ 上移下移按钮，排序统一走拖动手柄。合并逻辑 `lib/format.ts#mergeSegment(segments, id, direction, field)` 取代无调用方的 `removeSegment`（已从 0ddfb5a 删除语义改为清空本段后成死代码）：复用 `mergeSegmentText` 保序拼接，保留目标段 id / 段名 / 分组，任一侧停用则停用、任一侧锁定则锁定；正面与负面共用同一份 `makeSegmentOps.merge`，带「已并入上一/下一段」toast（停用段保持停用会注明）。同步 `GenParams` 回调属性、`verify-segments.cjs` / `gui-smoke.cjs` 断言、`README` 与架构入口表。`typecheck` + `build` 通过（2355 模块），待用户目检。
- 2026-12-21：**右键复制全局兜底 + 提示词撤回/重做**。① 原来只有 `input/textarea` 有右键菜单，法典 `<pre>`、差异词条、说明文字等普通文字没有复制入口：在 `InputContextMenu` 冒泡阶段加统一兜底（组件自身菜单已 `preventDefault` 的不接管）——有选区就复制选区（`selectionchange` 记录选区副本，防止右键折叠），无选区就复制右键所在块级文字并可「全选这段」；控件/画布/图片不参与。② 受控 `TagSuggestTextarea` 的右键加权/翻译/规范化、失焦规范化、差异条追加会重置浏览器原生撤销栈：新增 `lib/prompt-undo.ts` 登记表 + 输入框内值快照（连续打字 600ms 合并一步，整段改动单独成步），输入框内 Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y 走自管撤回/重做，右键菜单加「撤销 / 重做」。`typecheck`+`build` 通过，待用户目检。
- 2026-12-21：**图片创作「生成历史」加日期筛选**。用户反馈找旧图要滚太久；复用生图历史的 `ui/SearchSelect` 日期下拉与 `YYYY-MM-DD` 口径（`comic/history.ts#historyDayOf`，`ComicHistoryImage` 增加 `day`）。筛选放在三工具共用历史区（`ComicCardView`），标题旁显示「筛选后 / 全部」张数；`HistoryList` 增加 `emptyText` 与 `resetKey`（切日期回到首批 60 项）。`typecheck`+`build` 通过，待用户目检。
- 2026-12-21：**新增「界面微调」面板（REQ-023，第一批：设计令牌）**。设置 → 通用 → 界面微调，12 根滑杆：字号 4 项、间距 3 项、控件高 2 项、顶栏高度、圆角 2 项；`src/lib/ui-tweaks.ts` 唯一定义与校验（范围/步长/默认值），拖动即写 `:root` 同名变量并即时生效，单项还原 + 全部恢复默认；持久化走 `localStorage['artist-ui-tweaks']`（与主题同套，不进 `settings.json`），主窗与词库小窗启动都应用并监听 `storage` 同步。未包含布局尺寸（窗口大小、栏宽、渐隐高度等）留第二批。`typecheck`+`build` 通过，待用户目检。
- 2026-12-21：**修「从历史回填不回去」+ V5 免费额度按参考项目公式估算**。
  ① 回填分段：`lib/format.ts#backfillSegments` 改为「加载几段就还原几段」——待回填段多于当前段时追加槽位（保留 `89abe0a` 行为），少于当前段时多出来的未锁定尾部段直接收掉（旧实现保留尾部旧段，真实数据里把 4 段编辑器加载 2 段记录后仍混着第 3、4 段旧词）；锁定段原位保留并先按段名吃掉同名待回填段；结尾 `uniqueSegmentIds` 防撞 id。`GenView.backfillPromptsOnly` 的负面词改用同一套回填（新记录 `negative` 含空串都还原成单条未锁定负面段，收掉多余旧负面段；老记录无该字段不动）。`verify-segments.cjs` 补/改对应断言。
  ② 额度估算对齐参考项目 `novelai-image-desktop/src/anlas.ts`：`estimateOpusImages` = `floor(17.3 × usage.percent × 26 / 当前参数单张付费价)`；基准 26 = V5 Full·1MP·23 步·High 付费价；Medium 按 14 步（模型 `...-medium` 口径）；>1MP 或 >28 步归零；非 V5 不显示 V5 额度徽章；`usage.percent` 不再叠加 `purchasedPercent`。Opus 免费判定去掉「仅单张」限制，V5 需 usage 未透支且 percent>0；氛围迁移仅 V4+ 非 V5 计费，精准参考按模型能力（Medium / 不支持模型不计）；补齐 smea 系数。实测 41%·1MP·14 步 = 1024 张，与对照软件一致；`verify-quota.cjs` 补断言。
  待用户目检：从历史右键「加载参数 / 只加载提示词」应整份还原为该记录的段数与内容（锁定段除外）；底部额度徽章张数与对照软件同龄。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`。
- 2026-12-17：**直播外观按渲染模板重做（REQ-021）**。用户给出 HTML/CSS 模板并要求：弹幕自己输入、弹幕替换评论区、图片上是表情与红心特效、不要底部「正在生成预览」进度条（那是生图截图）。`LiveOverlay` 字段改为 `{ enabled, channel, viewers, deco, danmaku, emoji }`（默认 `RIVE` / `1.2w` / `RICC // LIVE` / 4 条模板示例弹幕 / `✨`）；`scene.ts#parseLiveDanmaku` 解析「[舰长] 昵称：内容」/「昵称：内容」/ 纯内容，一行一条；`liveLayout` 按 `k = 短边 / 420` 等比排四角取景框、左上徽标（青绿竖条 + 红点 + 频道名 + 观看数胶囊）、右上装饰字、左下弹幕流（最多 8 条、越旧越淡、超宽省略）、右下红心按钮与 5 颗红心 / 表情粒子（模板 44×110 落位与旋转）；`paintLive` 重写（上下暗角渐变、`roundedPath` 前补 `beginPath`）；删掉旧短评池 / 底部状态条 / 进度条；漫画卡开启时评论区在预览 DOM 与导出布局里都收掉（弹幕取代评论区）；同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-021）、本页。
- 2026-12-17：**生图去掉流式与回退，只走普通出图请求**。用户反馈「流一直断，要不就不要兜底，只用稳定能出的方案」：`electron/main.ts#gen:run` 不再调用 `generateBuiltStream`，官方与中转账户统一 `nai.generateBuilt`（`POST /ai/generate-image`，一次返回整包 ZIP）；删除 `electron/lib/nai-api.ts#generateBuiltStream`、`stage: 'frame'` / `stage: 'retry'` 与渲染层 `liveFrame` 逐帧预览、`progressLabel` 的步数/收尾/重画文案。`gen:progress` 只推 `start` 与 `image`；看图窗等待期间显示不确定进度横条（「正在生成 / 已提交，等待出图…」），生图条只显示「生成中」+ 批量当前张。`scripts/verify-nai-stream.cjs` 的静态断言同步改为「只走普通出图、不含流式与 retry」。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-009 验收）、本页。
- 2026-12-17：**图片工具多图拼接（REQ-022）**。用户要求「图片工具页面也支持图片拼接，而且我可以每张图片裁剪一部分进行拼接」，确认「横竖都可切换」。图片工具文档升级为 `ComicPicture[]`：上传框多选 / 生成历史 / 拖入画布都追加；左栏「已选图片」列表复用漫画卡版式（拖动 / 上下移排序、单张裁剪弹窗 + 原图保留、删除、左右（竖排）/ 上下（横排）偏移滑杆）；右栏「画面」页签多图时给拼接方向与间距（0–24 px），单张时保留位置滑杆。画布尺寸随拼接结果自动算出（竖排统一宽 / 横排统一高 + 间距）；几何仍走 `scene.ts#pictureRects`（新增 `Scene.direction`、`ScenePicture.offsetY`，竖排缺省，卡片不受影响）与 `panPicture`；导出新增 `render.ts#renderImageScene`，预览与导出同一个 `paintScene`；`usePictureEditor` 单图 hook 已删，只留共享纯函数。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-022）、本页。
- 2026-12-17：**图片创作直播模式（REQ-021）**。用户贴图要求「图片创作加一个直播模式」，确认「导出模板 + 内置短评轮播」、漫画卡发布者让位。三个工具（漫画卡 / 图片工具 / 文字卡）右栏新增「直播」页签：`useLiveOverlay` + `LiveOverlayPanel`（开关、频道名默认 `RIVE`、评论条数 2–8 默认 6、换一批、状态文案「正在生成预览」、当前步 / 总步数默认 1/24）；`Scene.live` 仅在内存；`scene.ts#liveLayout` 按画布短边等比算四角取景框、红点 + 频道名、右侧短评气泡（从最新往回取、放不下就停、最多两行）、底部状态条与贴底进度线；`paint.ts#paintLive` 在 `paintScene` 最上层绘制，预览与导出同一套；漫画卡开启时预览 `.comic-publisher` 与导出发布者都跳过。样式细节待用户提供渲染模板后对齐。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-021）、本页。
- 2026-12-17：**生图队列（REQ-020）**。按用户要求加入参考项目 novelai-image-desktop 的「生成排队」功能并自定实现：所有「生成」点击先在渲染层定格成队列任务（提示词 / 负面 / 参数 / 分段 / 参考图 / 接续点），`GenView#pumpQueue` 串行调现有 `gen:run`，队列活跃时主按钮变「加入排队」、下方出现可折叠「生图队列」面板（当前任务与进度、等待列表、暂停/继续、清空排队、收起、停止、单个移出）；`lib/gen-queue.ts` 放纯规则（任务快照与文案、`inheritLineage` 把后续任务接到刚生成的版本、致命错误判定、进度统计）；遇 AI 授权生图 / 抽卡占用主进程锁（「上一张还在生成」）每 500ms 重试最多 60 秒；401/403/未配 Key/空提示词清空剩余排队；主进程加 `gen:cancel` / `gen:pause`（通道 102 → 104），`genControl` 控制当前运行，`nai-api.ts` 兼容外部 `AbortSignal`，取消时已落盘张仍写成一条记录（返回 `cancelled:true`、跳过余额刷新）、一张都没有则抛「已停止生成」；`smoke-data.cjs` 通道断言 104 并补 `gen:pause` / `gen:cancel` 无活动生成安全返回；`scripts/verify-queue.cjs` 覆盖纯逻辑并挂 `verify:queue` / `verify:full`。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-020）、本页。
- 2026-12-16：**修「每次点击/启动很卡」：生成历史共享摘要 store + 按需全文 + 乐观更新 + 懒加载**。
  审查实测 `data/generate/history.json` 13.81MB / 1375 条，每次窗口聚焦或生成/删除可触发 5~6 次全量 `gen:history`，每次写操作整表回写 13.8MB；图片创作三工具启动即常驻并各自订阅历史事件，生图历史网格全量渲染原图。
  ① 主进程：`readGenHistory` 按 mtime+size 缓存；`gen:history` 只回摘要（去 `fields/charCaptions/negative`，保留 prompt/params/图片地址/版本线字段，约 3.9MB），`gen:record(id)` 按需全文；新增 `gen:history-stamp`、`data:stamp`、`gen:history-patch`、`gen:history-patch-many`、`gen:history-remove-images`（文件移回收站 + `files/seeds` 同下标摘除一次写盘）、`gen:convert-commit`、`images:first-many`（与 `images:first` 共用 `firstImageOf`）；`gen:run` 返回 `summary`。
  ② 渲染层：新增 `lib/gen-history-store.ts`（`useSyncExternalStore` 共享摘要、版本戳校验节流、`loadGenRecord` 全文缓存、乐观写入失败回退并重拉校准）；生图页/历史页/图片创作/选择器/看图窗接入；`deleteHistoryImages`、`attachArchive` 改为 store 调用；看图窗对照差异与归档弹层按需拉全文。
  ③ 懒加载：`GenThumb`（420px 缓存）替换各网格/历史栏/选择器/版本线/分支总览的原图；`useIncremental`（IntersectionObserver + 48/60 一批）接入生图历史、回收站、图片创作历史、历史选择器、词库网格；图片创作改为 `visited` 首访挂载且只在 `active` 时校验/展开/渲染历史；词库首图按 microtask 合并 `images:first-many`；窗口聚焦 `lib.reloadIfChanged()` 先比 `data:stamp`。
  ④ 通道 92 → 100（此前 P3 文档记 90 少算 2 个，已校正 `smoke-data` 断言与架构文档）；`smoke-data` 新增摘要/全文/patch/remove-images 断言。同步 `docs/ARCHITECTURE.md`、本页。
- 2026-12-17：**提示词翻译恢复右键浮窗（REQ-011 更新）**。用户反馈输入框内嵌的双语行不好用且有 bug，要求换回浮窗。恢复 `ui/TranslateCard.tsx`（`--z-popover` 浮层、贴右键位置并夹回视口、一行一个词条上中文下英文、失焦只重翻没被手改过的另一侧、点「应用」先 `blur` 并等重翻落地再写回）与 `.xlate-card` 样式；`ui/InputContextMenu.tsx` 重新持有浮层状态与定死的写回范围，保留「规范化标点（中文 → 英文）」；`ui/TagSuggestTextarea.tsx` 恢复普通输入框（保留失焦自动规范化），删除 `ui/TranslateInline.tsx` 与 `prompt-translate` 事件；`lib/translate.ts` 保留 `parseTranslateRows` / `fillTranslations` / `rowsToPrompt`（`rowsToPrompt` 仍保留 `artist:` 前缀、权重与换行、并做标点规范化）。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-006/011）、`CONTRIBUTING.md`、`AGENTS.md`。
- 2026-12-17：**提示词翻译改为输入框内原地双语行 + 中文标点规范化（REQ-011 更新）**。按用户要求去掉翻译弹窗：右键「翻译选中内容 / 翻译这一段」由 `InputContextMenu` 在输入框上派发 `prompt-translate`，`TagSuggestTextarea` 原地换成 `ui/TranslateInline.tsx`——一行一个词条、上中文下英文，英文行即提示词正文：译文到手自动写回、改英文行每字同步、删行立即从提示词删掉该词条；手改过的一侧不被自动重翻覆盖，改了中文行失焦重翻英文并写回；「完成」/Esc 先 `blur` 聚焦格子并等所有在飞重翻落地再退出；有选区时只翻与选区相交的行。拆词 / 写回只在 `lib/translate.ts`（`parseTranslateRows` 复用 `format.ts#mapPromptTags`，保留 `artist:` 前缀 / 权重 / 分隔符位置；`rowsToPrompt` 写回英文行、换行保留、其余归一 `, `）。新增 `lib/format.ts#normalizePromptPunctuation`（中文/全角标点 1:1 字符替换、长度不变）：提示词输入框失焦自动转换、右键菜单「规范化标点（中文 → 英文）」一键转换（已规范时置灰）、加权前与 `GenView` 历史/画师回填时同样规范化。删除 `ui/TranslateCard.tsx` 与旧 `.xlate-*` 浮层样式。加权语法按用户决定「当前合规则不改」保持现状（`1.2::词::` 为官方 V4+ 数值写法，`{}`/`[]` 仍不折算）。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-006/011）、`CONTRIBUTING.md`、`AGENTS.md`、`scripts/verify-segments.cjs`。
- 2026-12-16：**所长 NovelAI 个人法典接入为顶部「法典」页签（REQ-019）**。按用户要求参考 novelai-image-desktop 的法典功能，并按其拍板「不内置数据，首次进入在线拉取」：`electron/lib/prompt-codex.ts`（纯模块：三套书单、统一分类、`parseCodexHtml`、去重、`isCodexSnapshot` 校验），`electron/ipc/codex.ts`（`codex:load` / `codex:update`：无有效缓存时经 `net.fetch` 拉三页、解析后原子写入 `rootDir/.cache/prompt-codex-v1.json`，失败保留旧缓存；并发 in-flight 去重；单页 90 秒超时），`src/lib/codex.ts` 再导出同一份纯实现，`src/components/codex/CodexView.tsx` + `src/styles/codex.css`（书/统一分类/原章节/关键词筛选、法典说明折叠、60 条/批增量渲染、复制提示词、打开来源、手动更新、首次加载与失败重试），`App.tsx` 加「法典」页签（首次访问才挂载）、`main.tsx` 引入样式；通道 100 → 102，`smoke-data.cjs` 用 fetch 桩覆盖解析/写缓存/缓存命中/失败保留旧缓存；实测三页解析 14541 条、快照 7.97MB。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`。
- 2026-12-16：**P3：工具调用、修改提案与授权执行（REQ-017）**。新增 `propose` 任务与系统预设 `sys_propose_v1`，propose 任务只读注入当前分段/参数/画师串/词库/历史与工具清单（`tools.ts#AI_TOOLS`，不启用原生 function-calling）；`proposals.ts` 作为唯一纯实现负责提案解析、词条级 diff、修订号（双 FNV-1a）、写回计划与生图参数白名单，渲染层 `src/lib/proposal.ts` 直接再导出；`ai:proposal-apply` 按 `baseRevision`（发送时记在助手消息上）+ 逐段 `before` 双重校验后只改目标段目标字段，经 `main.ts#aiGenApply` 写回同一个 `genSettings` 并广播 `gen:changed`（`GenView` 取消分段防抖并重读设置/历史），冲突写 `conflict` 回执不改数据；`ai:action-issue/claim/result` 用内存一次性票据（`argsHash`、5 分钟过期、领取一次、回执比对实际参数 hash）让渲染层调用现有 `gen:run` 生成并写回 `session.actions` 回执；`ProposalCard` 展示逐段 diff/参数改动/画师串建议/授权条；通道 85 → 90。同步 `docs/P3-TOOLS-PROPOSAL-PLAN.md`、`docs/ARCHITECTURE.md`、`REQUIREMENTS.md`、`scripts/verify-ai.cjs`、`scripts/smoke-data.cjs`。
- 2026-12-15：**修「已选图片」列表在左栏里被压成 0 高看不见**。`9e07161` 给 `.comic-bench-assets` 改成 `overflow: hidden` 弹性列后，「已选图片」区块写的是 `flex: 0 1 auto`，而历史列表的 flex 基准是上千项的总高度：收缩按比例分摊，历史几乎不吃亏，已选图片区块被压到不足 1px，用户只看到上传框（已选 2 张）和生成历史。改成 `flex: 0 0 auto`（不参与收缩，最多 45% 高、超出自己滚），上传框下面恢复「已选图片」竖排列表：第 1 张、第 2 张，可拖动/上移下移排序、裁剪、单独删除，拼接多图时每张有左右位移。
- 2026-12-15：**中转账户不再先试流式**。用户截图显示生图条常驻「生成中 流式中断，重画中」+「处理中…」：活跃账户是 relay（中转站），`gen:run` 以前不分账户都先请求 `/ai/generate-image-stream`，中转不实现该接口必然失败再回退普通请求。`main.ts` 现在 `naiSettings().accountKind === 'relay'` 直接走 `nai.generateBuilt`，只有官方账户才尝试流式；官方接口中途断流仍推 `stage: 'retry'` 显示「流式中断，重画中」。同步 `docs/ARCHITECTURE.md`。
- 2026-12-15：**生成历史改回单列长列表、左栏内部滚动**（用户要「一长串、能滚动的」）。`HistoryGrid.tsx` 换成 `components/comic/HistoryList.tsx`：三工具左栏共用，去掉两列网格与「显示更多」分页，全部按顺序单列排出、每项 `4:3` 缩略图 + 下方名称（不再压图）。左栏 `.comic-bench-assets` 改为 `overflow: hidden` 的纵向弹性列：上传框固定、漫画卡「已选图片」最多占 45% 且自己滚、生成历史区块 `.is-history` `flex: 1` 撑满剩余高度、`.comic-history-list` `flex: 1; min-height: 0; overflow-y: auto` 自己滚（标题与用途说明固定）；≤980px 单列时解除内部高度约束、历史列表限高 340px 自己滚。同步 `docs/ARCHITECTURE.md`。
- 2026-12-15：**修左栏生成历史缩略图看不清**。原来 3:4 竖瓦片 + `cover` 把 1024×1024 生成图压成细条、底部渐变标签再挡一层，1330 多张一次全渲染还拖慢左栏。新增 `components/comic/HistoryGrid.tsx`：三个工具共用同一份网格——正方形 `1:1` 瓦片（`object-fit: cover`，横竖图只裁一点）、去掉图上的标签（名称只留 `title`）、一次先铺 24 张 +「显示更多（还有 N 张）」按批展开；漫画卡保留 `draggable` 拖到头像、三处保留右键菜单。`comic.css` 同步：左栏宽度 272 / 244 / 216（原 256 / 232 / 208），缩略图样式改用 `.comic-history-tile` / `.comic-history-more`，不再命中基础 `.comic-history-list button`。同步 `docs/ARCHITECTURE.md`。
- 2026-12-15：**图片创作整页重排为三栏工作台（左素材 · 中画布 · 右属性与导出）**。前两版是「左侧设置栏 + 中间外框内嵌文字/打码双栏 + 右侧历史竖栏」，五列把画布压成豆腐块，字段散落。`Workbench.tsx#ComicWorkbench` 重写为 `assets / toolbar + children / tabs + footer` 四个插槽：① 左栏 `.comic-bench-assets`：上传入口、漫画卡「已选图片」列表（拖拽排序 / 裁剪 / 上下移 / 删除 / 左右位移）、生成历史两列缩略图（原右侧 `.comic-history-rail` 撤掉；点击用途用 `historyTarget` 标明，选完头像自动回到主图）；② 中栏 `.comic-bench-main`：顶部工具条（`ScaleStepper` + `StageZoomControls`）+ 棋盘格画板 `.comic-bench-pasteboard`；③ 右栏 `.comic-bench-inspector`：页签（三个工具都有「画面 / 文字 / 打码」，两个卡片另有「内容」）+ 滚动面板 + 底部固定导出区（导出尺寸 + 导出 PNG；图片工具另有「用作漫画主图 / 用作文字卡片配图」）。三个工具（漫画动态卡片 / 图片工具 / 文字卡片）全部换装，原各工具左侧 `.comic-editor` 撤掉；图片工具空态改为虚线描边占位画框；删除 `.comic-workbench*` / `.comic-preview-wrap` / `.comic-history-rail` 旧样式。≤1360 / ≤1120 两侧栏逐级收窄，≤980 折成单列（画布 → 素材 → 属性与导出）。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-014 验收）、本页。
- 2026-12-15：**图片创作三工具统一为带外框的停靠工作台（Word / PS 式）**。新增 `components/comic/Workbench.tsx#ComicWorkbench`：漫画动态卡片、图片工具、文字卡片三处共用同一套 `.comic-workbench` 外壳——一整圈边框里左「文字图层」停靠栏、中「工具条 + 画板」、右「涂抹打码」停靠栏；`TextLayerPanel` / `BrushMarksPanel` 从三处左侧设置栏移进停靠栏，历史栏仍在右侧栏位（窄窗回到底部）。删除旧 `.image-tool-workspace / .image-tool-dock / .image-tool-column` 留白悬浮版式；画板底色取 `var(--surface-2)`（深色主题不再出现浅灰底），图片工具的 `.image-stage` 加 1px 外圈描边 + 投影像纸页；停靠栏内文字选项提示另起一行、不再被挤成竖排。≤1100px 折成「画板在上 + 两面板并排」，≤680px 单列。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-014 验收）。
- 2026-12-15：**翻译浮层「应用」改为写回你改好的最新文本，词条之间加逗号**。① `lib/translate.ts#rowsToPrompt` 的拼接从 `\n` 改成 `, `（新增 `PROMPT_TAG_SEPARATOR`，复制英文同一分隔符）；② `TranslateCard` 用 `rowsRef` 同步镜像 + `touchedRef`/`seqRef`/`pendingRef`：手改过的一侧不被自动重翻覆盖，同一格只认最后一次重翻，点「应用」时先让聚焦格子失焦并等所有在飞的重翻落地，再按最新对照表写英文行；③ `InputContextMenu` 触发翻译时定死写回范围：有选区是选区，没选区是整框 `0..长度`（原来没选区时会按光标位置插入而不是整框替换）。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-006 / REQ-011）、`CONTRIBUTING.md`；浮层底部提示改为可换行（`.xlate-foot`）。
- 2026-12-15：**修原位文字编辑框与文字长度不匹配 + 图片工具文字 / 打码挪到画布两侧留白**。① `CanvasStage.tsx` 的原位编辑 textarea 原来没给宽高，按浏览器默认 `cols=20`（约 11 个汉字宽）裁掉长句（`white-space:pre; overflow:hidden`），与画布选中框（按真实文本量）长度对不上——现在用同一份 `measureTextRect` 算编辑框（锚点 + 描边留白 + 对应 padding），宽高与选中框逐像素一致；`fontSize` 也走 `clampFontSize`；`.scene-text-editor` 自己的虚线 outline 去掉，只留画布的一圈选中框。② 图片工具版式：`TextLayerPanel` 从左栏挪到画布左侧留白的 `.image-tool-dock.is-text`，`BrushMarksPanel` 挪到右侧留白的 `.image-tool-dock.is-marks`，画布列居中并略向左偏（≥1440px 工作区 `padding-right:120px`）；≤1220px 折成「画布一行 + 两块面板并排在下」，≤680px 单列。同步 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-014 验收）。
- 2026-12-15：**图片创作三工具统一为同一套图片编辑，并补齐自由缩放**（REQ-014）。三处（漫画动态卡片 / 图片工具 / 文字卡片）共用：① `lib/image-edit.ts` 的画面缩放边界 0.2×–8×（连续）、位置 0~100、画布视图缩放 0.25×–4×、`remapPercent`；② `scene.ts` 的 `SceneText.rotate`、`TextFrame`、`textFrames / hitTest / textLocalToWorld / toTextLocal / textHandles / textRotateGrip / imageHandles / panPicture / normalizeDegrees / newTextLayer / duplicateTextLayer`（删除 `textBoxes`，`pictureRects` 不再钳 1×）；③ `paint.ts#paintScene` 在文字局部坐标系里画气泡 / 字 / 选中框与把手（返回 `{ frames, rects }`，删除 `textLayerStyle`）；④ `CanvasStage.tsx` 重写：拖动 / 四角等比缩放（对角固定）/ 旋转 / 原位编辑 / 图片四角缩放 / 滚轮缩放 / Ctrl+滚轮视图缩放 / 中键平移；⑤ `TextLayers.tsx` 改为 `useTextLayers` + `TextLayerPanel`（统一上限字号 8~600、描边 0~16、加旋转滑杆，删除 `TextLayerOverlay`）；⑥ 新增 `PictureControls.tsx`（ScaleSlider / PositionSliders / ScaleStepper）、`StageView.tsx`（useStageView / StageZoomControls）；⑦ `usePictureEditor.ts` 统一裁剪（`applyCrop` / `undoCrop` / `isCropped`）；⑧ 图片工具去掉「裁剪 / 文字」页签与内嵌裁剪，裁剪改走 `ImageCropDialog`，确认后烘焙成新画面并重映射文字 / 打码；⑨ 文字卡片配图接入 `CanvasStage` + `textCardScene`，导出 `renderTextCard` 改走 `paintScene`，补上裁剪 / 缩放 / 位置 / 文字层 / 打码；⑩ 删除 `comic.css` 中旧 DOM 文字层、内嵌工具切换、图外标记等失效样式。文档：`docs/ARCHITECTURE.md`、`REQUIREMENTS.md`（REQ-014）、本页。
- 2026-12-13：工具条「模型」按钮的当前值从「V5 Full · 高」（档位）改成「V5 Full · 16 步」（本次采样步数）。档位仍在下拉面板的「生成档位」里选；Medium 档位由服务端固定 14 步，触发器显示 14 而不是保存的步数。
- 2026-12-13：修生成进度的两处误报。只生成一张时显示「第 2/2 张」是 `done + 1` 越过总数（现在夹到总数，单张不显示张数）；从 19/20 跳到「1/16 步」是 final 帧没有 `step_ix` 被兜成 0（`nai-stream.ts` 记 `-1`，`main.ts` 统一按最后一步推）。最后一步到落盘之间显示「收尾中」；流式中断回退普通请求时新增 `stage: 'retry'`，界面显示「流式中断，重画中」。文案只在 `GenView#progressLabel` 一处。
- 2026-12-13：回填差异的落点拆开——**单击词条 = 只把这一条加进提示词**（`GenView#addDiffTag`，段块里的词条回同名段，整串行落最后一个可写段，同词不重复加）；**全量覆盖只在图片右键「加载参数」**（`continueFrom`）。差异条上原来的「单击应用」和整块 click 一并去掉，避免点词条时把整段覆盖掉。
- 2026-12-13：修「两张图有差异，回填差异却全显示不变」。根因是抽卡记录里 `fields`（抽卡前的画师串）和 `prompt`（抽出来的权重）不一致，差异条只比 `fields`，整串提示词那一行又被「有分段就不显示」挡住。三处：`lib/diff.ts` 增加 `promptOnly` 兜底并让看图窗列出「提示词」行；`GenView#runArtistDrawGeneration` 用 `withArtistSpan` 把候选画师串写回落盘分段（与右键「应用」共用一份定位）；`ArtistDraw` 的「固定提示词」默认跟随编辑器，避免锚点找不到、画师串被追到末尾。旧记录的数据不可回溯，记为 R-007。
- 2026-12-13：本地改动全部提交并推送到 `origin/main`（`9d7ef30..b56c6bd`）。远程当时已有一条被重建过的同名提交（内容与本地 `cf17d3c` 一致、SHA 不同），以 rebase 对齐，未改写远程历史。
- 2026-12-13：新增提交与推送节奏——**完成一项工作即本地提交一次**（`CONTRIBUTING.md`「完成一项工作就提交一次」、`AGENTS.md`、`AI_RULES.md` §6），推送统一交给每天 11:00 的自动化（只 `fetch` / `push`，不 `add` / `commit`）。
- 2026-12-13：ACES 文档体系落地（ADR-0002 适配方案）。新增 `AI_RULES.md`、`DEVELOPMENT.md`、`REQUIREMENTS.md`、`ARCHITECTURE.md`（索引）、`PROJECT_STATE.md`、`DECISIONS.md`、`LESSONS_LEARNED.md`、`docs/decisions/`（6 条 ADR）、`lessons/`（6 条经验）、`docs/operations/PROJECT_COMMANDS.md`、`docs/interfaces/preload-ipc.md`、`docs/templates/`；`AGENTS.md`、`CONTRIBUTING.md`、`README.md` 加入口指针。
- 2026-12-13：`feat: 补齐词库小窗、AI 助手与漫画卡图片区`（含此前 4 条未推提交：看图窗合并、图片创作子工具、分段框内滚动、参考图自动切图生图）——已全部推送。
- 2026-12-14：`feat: 评论与文字图层改用可拖拽改大小的自由文本编辑框`（`005e911`）。新增 `ui/FreeTextarea.tsx`：多行纯文本 + 右下角拖拽改宽高，尺寸存 localStorage 只作用于编辑器本身，不改数据/导出契约。接入两处：评论就地编辑条（`CommentEditor.tsx`，正文从单行 input 换成多行框、编辑条撑满）、文字图层面板（`TextLayers.tsx`，每个图层的文本框可拖大）。评论与图上文字仍是两套独立业务组件，未合并。

## 8. 当前验证状态

- 构建：**通过** — `cd app_react && npm run build`（2026-12-21，2353 模块，产物 755.82kB JS / 198.27kB CSS，有既有的 chunk 体积告警 R-003）
- 静态检查：**通过** — `cd app_react && npm run typecheck`（渲染层 + 主进程两套，2026-12-21 重跑）
- 推送：**本地提交** — 已完成提交：图片创作三工具统一（`57981a1`）、原位编辑框与图片工具留白（`4c9214f`）、角色提示词联想 / 分辨率按钮 / 整串卡搜索（`8138990`、`b522922`、`8a7eac8`）、翻译应用（`bcd742d`）、工作台外壳（`fadec59`）及本轮三栏重排；由 11:00 自动化统一推
- 测试：**未执行** — 本轮未跑 `smoke:data` / `verify:queue` / `verify:segments` 等回归；按 ADR-0004 由用户按需执行（生图队列纯逻辑可跑 `node app_react/scripts/verify-queue.cjs` 看一下）
- 手工验证：**未执行** — 待用户开应用目检：① 三个工具都是「左素材 / 中画布 / 右属性与导出」三栏，画布明显变宽；② 顶部工具条的缩放 −/+、重置、视图缩放正常，右栏页签在画面 / 文字 / 打码（卡片还有内容）间切换；③ 导出按钮固定在右下角，切页签或滚动面板不动；④ 生成历史在左栏是单列可滚动长列表（上传与已选图片固定，历史自己滚），点击载入 / 追加正常；⑤ 拖窄窗口到 ≤980px 折成单列不横向溢出
- 具体命令与环境：见 `docs/operations/PROJECT_COMMANDS.md`
