# AI_RULES.md — AI 协作入口规则

> 所有参与本项目的 AI、Agent 与人类协作者先读这一页，再按任务加载相关文档。
> 本文件是**入口与索引**，不重复承载仓库细则；项目规则的权威正文是 [`CONTRIBUTING.md`](CONTRIBUTING.md)。
> **动手前先过 [`AGENTS.md`](AGENTS.md) 顶部的「8 条红线」**（返工高频错误），其余规则按需读详版。
> 本文件与三级文档体系（入口 / 索引 / 详版）的关系见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)；规范来源见 [`DECISIONS.md`](DECISIONS.md) ADR-0006。

## 1. 项目身份

- 项目名称：画师串管理器（`artist-string-manager-react` v1.0.0）
- 一句话目标：本地优先的 Windows 桌面工具，管理画师串 / 提示词词库，并调用 NovelAI 出图、排版漫画卡。
- 目标用户：单人（仓库所有者）在自己的素材与词库上长期使用，不做多租户。
- 当前阶段：1.0.0 已发布形态；功能按用户需求迭代，不排期、不接外部需求。
- 主要技术栈：Electron 42（主进程 `app_react/electron/`）+ React 18 + TypeScript 5.7 + Vite 6；数据为 `data/` 下的 JSON 与图片文件。
- 代码主目录：`app_react/`（另有 `artist_manager/` 为 Python 存档，只读）。
- 启动与命令：见 [`docs/operations/PROJECT_COMMANDS.md`](docs/operations/PROJECT_COMMANDS.md)（只登记实际核验过的命令）。
- 需求来源：用户在当前对话中提出的要求；已确认的边界见 [`REQUIREMENTS.md`](REQUIREMENTS.md)。
- 负责人 / 最终决策者：仓库所有者（用户）。AI 不得代为批准需求或决策。

## 2. 规则优先级

冲突时按此顺序，高层覆盖低层：

1. 用户在当前任务中明确提出、且不违反平台与安全约束的要求。
2. 用户已批准的需求、范围边界与 [`docs/decisions/`](docs/decisions/) 中状态为 `accepted` 的 ADR。
3. 代码、配置与可复现运行行为所证明的实现事实。
4. [`CONTRIBUTING.md`](CONTRIBUTING.md)（仓库规则正文）与 [`AGENTS.md`](AGENTS.md)（强制摘要）。
5. [`DEVELOPMENT.md`](DEVELOPMENT.md)（通用流程）与本文件。
6. AI 的惯例、偏好与推测。

注意：代码现状说明「现在是什么」，不证明「应该是什么」。两者不一致时记为差异并报告，不得擅自把一方改成另一方。

## 3. 不可擅自做的事

AI **MUST NOT**：

- 扩大需求、增加未要求的功能，或改动未被点名的模式与默认值。
- 改变数据契约（`settings.json` 字段、`data/` 目录结构、preload IPC、页签语义）而不事先说明代价。
- 为「顺手优化」做无关重构、大规模格式化或依赖升级。
- 删除、覆盖或迁移用户数据（`data/`）；视觉核对只能用独立 `ARTIST_DATA_DIR` 副本。
- 猜测不存在的函数、配置、命令或 API；文档与代码冲突时以代码为准并指出文档过期。
- 把推测、计划或未执行的验证写成「已完成 / 已通过」。
- 隐瞒失败或只报告成功部分。
- 在同一件事上另建第二套实现（这是本仓库最高频的错误类型，判据见 `CONTRIBUTING.md`「先判定，再动手」）。

## 4. 任务开始协议

动代码前 **MUST**：

1. 读本文件 → [`PROJECT_STATE.md`](PROJECT_STATE.md)。
2. 按任务范围读相关章节：[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)（行为与实现契约）、[`docs/LAYERS.md`](docs/LAYERS.md)（分层）、[`docs/REPO-STRUCTURE.md`](docs/REPO-STRUCTURE.md)（落盘位置）、[`docs/FRONTEND-LAYOUT-RULES.md`](docs/FRONTEND-LAYOUT-RULES.md)（布局契约）、相关 ADR。
3. 在 `app_react/src` 里用类名 / 文案 / 模块 id **定位对象**，确认它挂在哪个模式、容器、浮层——截图只证明长什么样，不证明归属。
4. 按 `CONTRIBUTING.md`「先判定，再动手」讲清四件事：会不会分叉 → 有没有更小方案 → 会不会改契约 → 是否贴需求。
5. 需求含「搬到 / 改成 / 直接在这里」这类形态词时，先用一句话复述期望与验收标准，等确认再动手。
6. 标出非目标、受影响模块、风险与验证方式。

小任务可在内部完成上述检查，但交付报告仍要写影响与验证结果。

## 5. 修改协议

- 最小充分变更；保持既有分层与「单一实现」惯例。
- 改一处共享逻辑前，先扫一遍调用方与同源视图（`CONTRIBUTING.md`「一条链路要一次做完」）。
- 跨层改动遵守 `docs/LAYERS.md`：renderer 不出网、不碰 `node:fs`，文件系统操作留在主进程并校验路径。
- 需要改模块边界、公共接口、持久化模型或关键依赖时，先提 ADR 提案，批准后再改。
- 不提交临时调试代码、密钥、`data/`、图片与构建产物。

## 6. 完成协议

任务结束前 **MUST**：

1. 看 diff，确认没有无关改动（`git status` 会显示用户的未提交改动，不要顺手提交）。
2. **本地提交本次工作**：按「完成一项工作就提交一次」（`CONTRIBUTING.md`）只 `git add` 本次涉及路径并提交，提交信息用约定前缀；不 `git add -A`，不替用户提交别人的改动。推送不在这里做——由每天 11:00 的推送任务统一 `git push`。
3. 跑该跑的检查：助手默认只跑 `cd app_react && npm run typecheck && npm run build`，冒烟与目检交给用户（见 `CONTRIBUTING.md`「交付前校验」）。
4. 列出未执行的验证及原因。
5. 更新受影响的文档：行为与契约变了改 `docs/ARCHITECTURE.md`；新机制补 ADR；踩过的坑补 `lessons/`；状态变了改 `PROJECT_STATE.md`。
6. 需要跨会话延续时，在 [`handoffs/`](handoffs/) 写交接记录。
7. 只有证据支持时才写「已完成」「已通过」。

## 7. 证据标签

| 标签 | 含义 |
|---|---|
| `[CONFIRMED]` | 由当前代码、配置、用户明确确认或可复现结果证实 |
| `[APPROVED]` | 已由用户批准 |
| `[OBSERVED]` | 实际观察到，范围可能有限 |
| `[INFERRED]` | 由证据推断，尚未完全验证 |
| `[PROPOSED]` | 建议方案，未批准 |
| `[UNKNOWN]` | 目前未知 |
| `[DEPRECATED]` | 已废弃，不应继续采用 |

标签不要为了显得确定而删掉。

## 8. 完成报告格式

- **结果**：完成了什么。
- **变更范围**：改了哪些文件 / 模块，为什么。
- **验证**：跑了什么，结果如何；没跑的说明原因。
- **风险与未验证**：可能的影响。
- **文档同步**：更新了哪些文档。
- **后续事项**：需要用户决定或下一轮处理的内容。

只留能帮助审查和继续工作的信息，不写流水账。
