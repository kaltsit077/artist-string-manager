# 任务交接：ACES 协作规范落地

- 日期：2026-12-13
- 交接者：AI（本次会话）
- 接手者：下一次会话 / 用户本人
- 关联任务：无 REQ（工程规范），决策见 ADR-0002 / ADR-0003
- 当前分支/版本：`main`，工作区含大量未提交改动（含未跟踪源码）

## 1. 任务目标

把《ACES 通用 AI 协作工程规范》（用户提供 `ACES通用AI协作工程规范.zip`）落地到本仓库，使新会话能靠文档恢复状态，不依赖聊天历史。

验收标准：新会话按 `AI_RULES.md` §4 的顺序，能在不通读仓库的情况下定位到「该改哪个文件、该看哪一章」，且不出现第二套描述同一件事的正文。

## 2. 已完成

- 新增入口与索引：`AI_RULES.md`、`PROJECT_STATE.md`、`REQUIREMENTS.md`、`ARCHITECTURE.md`（索引层）、`DECISIONS.md`、`LESSONS_LEARNED.md`、`DEVELOPMENT.md`。
- 决策记录：`docs/decisions/` 6 条 ADR（`README.md` 为目录约定）。
- 经验条目：`lessons/` 6 条（LES-0001…0006）+ 目录说明。
- 操作与接口：`docs/operations/PROJECT_COMMANDS.md`、`docs/interfaces/preload-ipc.md`。
- 模板：`docs/templates/` 7 个（ADR / BUG_REVIEW / HANDOFF / LESSON / INTERFACE / MODULE / PROJECT_INIT），来自规范原文，未改内容。
- 交接目录：`handoffs/README.md` + 本文件。
- 既有文件的最小改动：`AGENTS.md`（加入口顺序一行）、`CONTRIBUTING.md`（加「文档分派」表 + ADR-0004 指针）、`README.md`（替换「检查」「交接」两节，新增「工程协作文档」一节）。

**没有做的**：没有移动 `docs/ARCHITECTURE.md`，没有删除任何文件，没有改动 `.gitignore`，没有建 `docs/architecture/` 与 `docs/requirements/` 目录（理由见 ADR-0002 决策表）。

## 3. 变更范围

| 文件/模块 | 变更 | 原因 |
|---|---|---|
| `AI_RULES.md` 等 7 个根文档 | 新增 | ACES 入口 / 状态 / 需求 / 架构索引 / 决策 / 经验 / 流程 |
| `docs/decisions/ADR-0001…0006` | 新增 | 把已批准但只存在于对话与 `CONTRIBUTING.md` 里的决策固化成条目 |
| `lessons/LES-0001…0006` | 新增 | 把 `CONTRIBUTING.md` 里的复盘抽成带根因与验证方式的条目 |
| `docs/operations/PROJECT_COMMANDS.md` | 新增 | 只登记核验过的命令，替代散落在 README 的片段 |
| `docs/interfaces/preload-ipc.md` | 新增 | IPC 契约此前只有 `docs/baselines/ipc-contract.json`，缺文字契约 |
| `docs/templates/*` | 新增 | 规范原文模板 |
| `AGENTS.md` / `CONTRIBUTING.md` / `README.md` | 局部编辑 | 加指针，避免三处各讲一套 |

## 4. 验证结果

| 检查 | 命令/方式 | 结果 | 备注 |
|---|---|---|---|
| 类型检查 | `cd app_react && npm run typecheck` | 通过 | 渲染层 + 主进程两套 tsconfig |
| 构建 | `cd app_react && npm run build` | 通过 | 2320 模块，14.6s；有 chunk >500kB 告警（本次未处理） |
| 回归 | `smoke:*` / `verify:*` | 未执行 | 本次只改 Markdown，按 ADR-0004 交用户按需跑 |
| 链接有效性 | 人工核对新增文档中的相对路径 | 通过 | 指向 `docs/ARCHITECTURE.md` 的章节名已逐条比对 |
| 推送 | `git push origin main` | 通过 | `9d7ef30..b56c6bd`；远程曾有被重建的同名提交，用 rebase 对齐，未改写远程历史 |

## 5. 当前事实与未知

- 已确认：`docs/ARCHITECTURE.md` 的章节标题与根 `ARCHITECTURE.md` 索引表「详版」列一致（本次逐条核对）。
- 已确认：构建与类型检查通过（2026-12-13）。
- 尚未确认：用户是否认可「模块详版不拆 `docs/architecture/MOD-*`」的判断。
- 不要假定：`PROJECT_STATE.md` 里 `implemented` 的需求等于用户验收过——只表示代码有实现。

## 6. 未解决问题与风险

> 已更新（同日稍后）：本地改动已全部提交并推送（`9d7ef30..b56c6bd`），工作区干净。下面前两条已关闭，仅留作记录；当前真实风险以 [`../PROJECT_STATE.md`](../PROJECT_STATE.md) §5 为准。

1. ~~工作区 138 项未提交改动~~ → 已分 3 条提交推送，含 AI 模块、词库小窗、漫画卡图片区。
2. ~~根目录大量一次性脚本 / 日志 / 截图~~ → 更正：这些在 `.scratch/`（已被忽略），仓库根目录本身干净。
3. `docs/HANDOFF.md` 仍指向已删除的 `app_electron/`，建议移入 `docs/archive/`。
4. `docs/ARCHITECTURE.md` 有两处重复章节标题。

## 7. 下一步建议

1. 用户过一遍 `AI_RULES.md` 与 `PROJECT_STATE.md`，确认口径与预期一致（尤其 §5 风险表）。
2. 分批提交：先 `feat:` 提交已完成功能，再 `docs:` 提交本次规范落地，避免一次性大提交。
3. 若要清理根目录产物，先列出清单再删（涉及用户文件，需明确授权）。

## 8. 相关资料

- 规范原文：`E:\Downlord\ACES通用AI协作工程规范.zip`（解压副本在 `.scratch/aces-spec/`，可随时删）
- 决策：`docs/decisions/ADR-0002-adopt-aces.md`、`ADR-0003-architecture-index-only.md`
- 规则：`CONTRIBUTING.md`、`AGENTS.md`
- 详版架构：`docs/ARCHITECTURE.md`
