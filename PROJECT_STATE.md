# PROJECT_STATE.md — 当前项目状态

> 当前工作快照，不是完整历史。保持短小、准确、可执行。每次实质性交付后更新本章「最近重要变更」与「当前验证状态」。

- 最后更新：2026-12-13
- 更新者：AI（本次 ACES 落地任务）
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
| 类型检查与构建 | `cd app_react && npm run typecheck && npm run build` → 通过（45s，2320 模块，产物 `dist/` 617kB JS）`[CONFIRMED]` | 2026-12-13 |
| 提示词分段 / 词条清单 / 画师串抽卡 | 见 `docs/ARCHITECTURE.md` 对应章节；REQ-003 | 2026-12 |
| 生图历史、版本线、回收站（单张 + 批量） | `lib/gen-history.ts`、`gen:delete-many`；REQ-002 | 2026-12-12 |
| 漫画卡图片区 Scene + paintScene 单链路 | ADR-0005、REQ-005 | 2026-12 |
| 词库小窗（复用 `LibraryModule`） | ADR-0006、REQ-001 | 2026-12 |
| AI 创作助手阶段 1 | `electron/ipc/ai.ts` + `components/ai/`；`verify:ai` | 2026-12 |

> 「已完成」= 代码中有实现且本轮静态检查通过；**不含用户验收记录**，除注明者外不标 `verified`。

## 3. 正在进行

| 事项 | 当前进度 | 执行者 | 阻塞 |
|---|---|---|---|
| ACES 落地后的自检（按 `AI_RULES.md` §4 走一遍加载路径） | 文档已写完，待用户确认是否合意 | AI | 无 |

## 4. 下一步

1. 用户确认文档落地的形态（是否要拆 `docs/architecture/MOD-*` 独立模块文档）。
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

- 构建：**通过** — `cd app_react && npm run build`（2026-12-14，自由文本编辑框改动后重跑；2321 模块，产物 620kB JS，有 chunk 体积告警）
- 静态检查：**通过** — `cd app_react && npm run typecheck`（渲染层 + 主进程两套，同日重跑）
- 推送：**待推送** — 本地新增提交 `005e911`（`feat: 评论与文字图层改用可拖拽改大小的自由文本编辑框`），由 11:00 自动化统一推
- 测试：**未执行** — 本轮未跑 `smoke:data` / `verify:canvas` 等回归；按 ADR-0004 由用户按需执行
- 手工验证：**未执行** — 待用户开应用目检：① 点评论铅笔后编辑条变大、正文为多行框、右下角可拖；② 图上文字图层面板的文本框同样可拖大、多行编辑；③ 拖动后的尺寸下次打开还在
- 具体命令与环境：见 `docs/operations/PROJECT_COMMANDS.md`
