# DECISIONS.md — 决策索引

> 本页只做索引。每条决策的正文在 `docs/decisions/`，使用 [`docs/templates/ADR_TEMPLATE.md`](docs/templates/ADR_TEMPLATE.md)。
> 状态：`proposed`（提案，未批准，不能当强制事实执行）/ `accepted`（已批准，当前规则）/ `rejected`（已否决，留档）/ `deprecated`（被新 ADR 取代）。

| ADR ID | 标题 | 状态 | 日期 | 影响范围 |
|---|---|---|---|---|
| ADR-0001 | 只保留 `app_react/`，删除原生 JS 版 `app_electron/` | accepted | 2026-12-05 | 全仓结构、构建、文档路径 |
| ADR-0002 | 文档体系采用 ACES：入口 / 索引 / 详版三层 | accepted | 2026-12-13 | 全仓文档、协作流程 |
| ADR-0003 | 根目录 `ARCHITECTURE.md` 只做索引，详版留在 `docs/ARCHITECTURE.md` | accepted | 2026-12-13 | 架构文档位置、链接 |
| ADR-0004 | 助手只做静态检查，冒烟与目检交用户 | accepted | 2026-12-13 | 交付流程、`verify:*` / `smoke:*` 归属 |
| ADR-0005 | 图片区与卡片只走一条渲染链路（Scene + paintScene） | accepted | 2026-12 | 漫画卡、图片工具、导出 |
| ADR-0006 | 词库小窗 = 词库本体（复用 `LibraryModule`，不另写列表） | accepted | 2026-12 | 词库、窗口、preload |

## 变更规则

- 已接受的决策要改，**新建**一条 ADR 引用并取代旧条，把旧条置为 `deprecated`，不直接改写历史。
- 提案未获用户批准前不得写进 `AGENTS.md` / `CONTRIBUTING.md` 当强制规则，也不得据此动代码。
- 影响模块边界、公共接口、持久化模型、关键依赖或安全边界时必须有 ADR；局部实现调整不需要。
