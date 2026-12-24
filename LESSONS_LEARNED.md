# LESSONS_LEARNED.md — 已验证经验索引

> 只收录「能让未来执行者避免具体错误」的经验，按 [`docs/templates/LESSON_TEMPLATE.md`](docs/templates/LESSON_TEMPLATE.md) 写在 `lessons/`。
> 判据（怎么做）在 [`CONTRIBUTING.md`](CONTRIBUTING.md)，本库（为什么、出过什么事）在这里；两边互相引用，不互相复制。

| Lesson ID | 标题 | 状态 | 适用范围 | 明细 |
|---|---|---|---|---|
| LES-0001 | 用截图反推归属，把需求做在了错的模式上 | accepted | 全部 UI 改动 | [lessons/LES-0001.md](lessons/LES-0001.md) |
| LES-0002 | 没确认期望就动手，返工的不是细节是目标 | accepted | 含「搬到 / 改成 / 直接在这里」的需求 | [lessons/LES-0002.md](lessons/LES-0002.md) |
| LES-0003 | 只做一个出口，交出半条链路 | accepted | 同一份数据有多个视图时 | [lessons/LES-0003.md](lessons/LES-0003.md) |
| LES-0004 | 可见视觉层写在 CSS 里，导出后消失 | accepted | 漫画卡、文字卡片、图片工具 | [lessons/LES-0004.md](lessons/LES-0004.md) |
| LES-0005 | 批量删图按张串行，整条记录被误判清空 | accepted | `lib/gen-history.ts`、回收站 | [lessons/LES-0005.md](lessons/LES-0005.md) |
| LES-0006 | 注册期读 `rootDir` 拿到空串，逻辑静默失效 | accepted | 主进程 IPC 注册、启动自检 | [lessons/LES-0006.md](lessons/LES-0006.md) |
| LES-0007 | 档位显示代替真实像素、余额差冒充本次扣费 | accepted | 生图工具条显示、计费预估、历史实测扣费 | [lessons/LES-0007.md](lessons/LES-0007.md) |

## 收录门槛

每条至少写清：触发条件、失败表现、根因（未证实就标未知）、正确做法、验证方式、适用范围、能否自动化。
状态：`proposed`（未经复现/验证）/ `accepted`（已复现并已修正）/ `deprecated`（与当前代码或工具版本不再匹配）。

## 维护规则

- 相同根因合并成一条，避免堆积故事。
- 经验不能覆盖用户批准的需求或 ADR；冲突时以需求与 ADR 为准，并修正经验条目。
- 每次引用前检查适用条件是否仍成立（文件路径、函数名、版本）。
- 能变成测试 / 类型约束 / `verify:*` 脚本 / CI 规则的，优先自动化，正文注明「已自动化」与位置。
