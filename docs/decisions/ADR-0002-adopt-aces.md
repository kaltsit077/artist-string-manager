# ADR-0002：文档体系采用 ACES（入口 / 索引 / 详版三层）

- 状态：`accepted`
- 日期：2026-12-13
- 提出者：用户（提供《ACES 通用 AI 协作工程规范》并要求落地）
- 批准者：用户
- 相关需求：无（工程规范，非产品功能）
- 取代/被取代：无

## 背景与问题

仓库已有 `AGENTS.md`（强制摘要）、`CONTRIBUTING.md`（规则正文）与 `docs/` 下十余份专题文档，但缺少三样东西：

1. 一个**统一的 AI 入口**：新会话不知道先读什么、按什么顺序加载。
2. **项目状态快照**：哪些已验证、哪些在做、下一步是什么，只存在于对话记忆里。
3. **决策与经验的可追溯记录**：`CONTRIBUTING.md` 里有大量「因为 2026-12-12 出过这个错，所以定这条规则」，但每次复用规则都要重读整段故事，也没有稳定 ID 可引用。

## 决策驱动因素

- 约束：单人维护，文档不能变成第二份工作量；不能出现两套描述同一件事的正文。
- 质量属性：新会话可恢复状态；规则可被引用；证据与推测分离（`[CONFIRMED]` / `[OBSERVED]` / `[PROPOSED]` 等标签）。
- 兼容性：既有 `AGENTS.md`、`CONTRIBUTING.md`、`docs/*.md` 全部保留，不改路径（多处交叉链接）。
- 成本：需要写一批新文件，且必须填真实内容，不能留 `TBD`。

## 候选方案

### 方案 A：原样复制 ACES 全部文件（含 `TBD` 模板）
- 优点：与规范字面对齐，省思考。
- 缺点：20 个空文件；根 `ARCHITECTURE.md` 与 `docs/ARCHITECTURE.md` 直接重复；AI 会在两处各写一版。
- 风险：制造第二套文档体系，正是 `CONTRIBUTING.md` 第一条要禁止的事。

### 方案 B：适配落地（新增入口与索引，详版留在原处）
- 优点：满足 ACES 的「入口规则 / 需求边界 / 项目状态 / 验证记录」四项不可省，又不复制正文。
- 缺点：需要先读现有文档再把事实填进新文件，前期成本高。
- 风险：若后续不维护 `PROJECT_STATE.md`，会退化成过期快照——用「收尾必须更新」的规则兜住。

## 决策

采用方案 B，按以下映射落地：

| ACES 文件 | 本仓库落地方式 |
|---|---|
| `AI_RULES.md` | 新建，入口与规则优先级；正文规则指向 `CONTRIBUTING.md` |
| `DEVELOPMENT.md` | 新建，通用流程；命令指向 `docs/operations/PROJECT_COMMANDS.md` |
| `REQUIREMENTS.md` | 新建，范围边界 + 需求索引 |
| `ARCHITECTURE.md` | 新建，但只做索引（见 ADR-0003） |
| `PROJECT_STATE.md` | 新建，当前快照 |
| `DECISIONS.md` + `docs/decisions/` | 新建，登记已批准决策 |
| `LESSONS_LEARNED.md` + `lessons/` | 新建，把 `CONTRIBUTING.md` 里的复盘抽成条目 |
| `docs/operations/` | 新建 `PROJECT_COMMANDS.md`，只登记核验过的命令 |
| `docs/interfaces/` | 新建 `preload-ipc.md`，记录 preload / IPC 契约 |
| `docs/templates/` | 原样复制通用模板（无项目事实，不会过期） |
| `handoffs/` | 新建，与旧的 `docs/HANDOFF.md` 并存（后者为旧版存档） |
| `docs/architecture/`、`docs/requirements/` | **暂不建目录**：模块与需求详版暂由 `docs/ARCHITECTURE.md`、`REQUIREMENTS.md` 承载，装不下时再拆 |

## 后果

- 正面：新会话有固定入口顺序；规则、决策、经验都有稳定 ID 可引用。
- 负面：多出十余个文件要维护；`CONTRIBUTING.md` 与 `lessons/` 存在「同一件事两处说」的风险。
- 控制手段：`CONTRIBUTING.md` 保留**判据**（怎么做），`lessons/` 保留**事故与根因**（为什么），两边互相引用而不互相复制。
- 需同步：`AGENTS.md` 加一行入口指向；`README.md` 加「工程协作文档」小节。

## 验证与回顾

- 验证：新会话按 `AI_RULES.md` 第 4 节的顺序能否在不通读仓库的情况下定位到要改的文件（本次落地后即按此路径自测）。
- 回顾触发：`PROJECT_STATE.md` 连续两次交付未更新，或 `lessons/` 与 `CONTRIBUTING.md` 出现同一根因的重复描述时，重新审视合并策略。
