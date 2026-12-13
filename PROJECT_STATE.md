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
2. 按新约定把剩下的旧存量改动分批提交（未跟踪源码优先；每条一个工作单元，按路径 `git add`）。
3. 清理仓库根目录的一次性脚本 / 日志 / 截图目录（需用户授权，属删除操作）。
4. 为 REQ-001…REQ-007 补验收记录，状态从 `implemented` 升到 `verified` 需要用户实际验收。

## 5. 已知问题与风险

| ID | 问题 / 风险 | 影响 | 状态 | 处理建议 |
|---|---|---|---|---|
| R-001 | 138 项未提交改动，其中含**未跟踪的新源码**（`electron/ipc/`、`electron/lib/ai/`、`src/QuickApp.tsx`、`components/ai/`、`components/comic/*` 等） | 这些已完成功能只存在于工作区，误清理或换机会丢失 | open（已有对策） | 新约定「完成一项工作就提交一次」从 2026-12-13 起生效，能拦住新增存量；**旧存量仍需人工分批提交**，且它不会被 11:00 的推送带上 |
| R-002 | 根目录残留上百个一次性脚本 / 日志 / 截图目录（`smoke-*`、`probe-*`、`shot-*`、`*.cjs`、`*.png`） | 干扰 `git status` 判断，容易误提交 | open | 需用户授权后清理；`*.log` 已被忽略，`.cjs`/`.png` 未忽略 |
| R-003 | 构建产物体积告警：单 chunk 617 kB（> 500 kB） | 冷启动略慢 | open | 暂不处理；需要时用 `manualChunks` 拆分，属独立重构，需 ADR |
| R-004 | `docs/HANDOFF.md`（358 行）描述的是已删除的 `app_electron/`，虽已加提示但仍在 `docs/` 根 | 新会话可能按旧路径找文件 | open | 建议移入 `docs/archive/`（保持内容，只换位置） |
| R-005 | `docs/ARCHITECTURE.md` 有两处重复章节标题（「React 版（`app_react/`）对应关系」×2、「React 版分层对应」×2） | 定位章节时易混淆 | open | 合并时注意别丢内容 |
| R-006 | 无 lint / format 工具，无单元测试框架 | 风格与逻辑回归只靠 `typecheck` + `verify:*` | accepted 现状 | 不擅自引入；需要时单独立项 |

## 6. 未决问题

1. 根目录临时产物是否清理、清到什么程度？（涉及删除，需明确授权）
2. `artist_manager/`（Python 存档）是否长期保留？
3. 是否要把 `docs/HANDOFF.md` 移进 `docs/archive/`？
4. 模块详版是否需要拆成 `docs/architecture/MOD-*.md`？当前判断是「不拆」，除非某一章装不下。

## 7. 最近重要变更

- 2026-12-13：新增提交与推送节奏——**完成一项工作即本地提交一次**（`CONTRIBUTING.md`「完成一项工作就提交一次」、`AGENTS.md`、`AI_RULES.md` §6），推送统一交给每天 11:00 的自动化（只 `fetch` / `push`，不 `add` / `commit`）。
- 2026-12-13：ACES 文档体系落地（ADR-0002 适配方案）。新增 `AI_RULES.md`、`DEVELOPMENT.md`、`REQUIREMENTS.md`、`ARCHITECTURE.md`（索引）、`PROJECT_STATE.md`、`DECISIONS.md`、`LESSONS_LEARNED.md`、`docs/decisions/`（6 条 ADR）、`lessons/`（6 条经验）、`docs/operations/PROJECT_COMMANDS.md`、`docs/interfaces/preload-ipc.md`、`docs/templates/`；`AGENTS.md`、`CONTRIBUTING.md`、`README.md` 加入口指针。
- 2026-12-13：`fix: 设参考图后自动切到图生图并提示`、`fix: 长提示词分段改为框内滚动`（git log，未推送状态以 `git log origin/main..HEAD` 为准）。

## 8. 当前验证状态

- 构建：**通过** — `cd app_react && npm run build`（2026-12-13，有 chunk 体积告警）
- 静态检查：**通过** — `cd app_react && npm run typecheck`（渲染层 + 主进程两套）
- 测试：**未执行** — 本次只改文档，未跑 `smoke:data` / `verify:canvas` 等回归；按 ADR-0004 由用户按需执行
- 手工验证：**未执行** — 文档改动无界面行为变化，待用户目检文件内容
- 具体命令与环境：见 `docs/operations/PROJECT_COMMANDS.md`
