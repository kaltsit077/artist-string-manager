# DEVELOPMENT.md — 开发流程与工程约束

> 通用流程层。项目具体规则在 [`CONTRIBUTING.md`](CONTRIBUTING.md)，落位与分层在 [`docs/LAYERS.md`](docs/LAYERS.md)，命令在 [`docs/operations/PROJECT_COMMANDS.md`](docs/operations/PROJECT_COMMANDS.md)。三处冲突时：`CONTRIBUTING.md` > 本文件。

## 1. 工作原则

- **先理解，再修改**：需求、现状、影响范围确认清楚才动手。
- **小步变更**：一次变更一个明确目标，便于审查和回滚。
- **可验证**：每项改动都有对应的验证方式，或明确写出为什么没有。
- **可追溯**：需求（`REQUIREMENTS.md`）→ 决策（ADR）→ 实现（代码）→ 验证（命令/记录）之间能相互定位。
- **可交接**：重要工作不留在单次会话里，收尾写进 `PROJECT_STATE.md` 或 `handoffs/`。

## 2. 标准任务流程

### A. 任务定义

至少写清：目标、非目标、输入输出、验收标准、约束（兼容性 / 数据契约 / 窗口尺寸 / 平台）、风险模块。
需求不完整时先做只读调查并列出缺口，不要用实现细节替用户决定产品行为。

### B. 影响分析

- 直接改的模块与文件。
- 所有调用方、同源视图、共享状态的读取方。
- 公共接口：preload 方法、IPC channel、`settings.json` 字段、`data/` 目录、页签语义。
- 与既有实现是否重复（本仓库第一判据，见 `CONTRIBUTING.md`）。
- 兼容性、迁移与回滚：旧数据能否读回，旧布局读回时是否会被丢弃。

### C. 实施

- 最小变更，不顺手重构。
- 先找现成抽象再写新的：权重语法、拆词、分组选项、浮层层级、图片几何都有唯一实现。
- 错误处理保留上下文，不吞异常；日志不输出密钥与用户数据。
- 文件、连接、临时资源有明确生命周期。

### D. 验证

按风险选层级，并在交付说明里写清跑了哪几层：

1. 静态检查：`npm run typecheck`（渲染层 + 主进程两套 tsconfig）。
2. 构建：`npm run build`。
3. 仓库自带回归：`smoke:data`（数据读写）、`verify:canvas`（画布几何）、`verify:ai`（AI 模块）、`smoke:gui`（壳层）、`verify:full`（多层）。
4. 手工验证：视觉、交互、导出效果——**默认由用户执行**。

助手默认只跑第 1、2 层就停手交付；第 3 层是留给用户按需使用的回归工具，不替用户跑（理由见 `CONTRIBUTING.md`「交付前校验」）。未执行的验证必须标注，不得默认通过。

### E. 收尾

- 看 diff；移除临时调试输出与一次性脚本。
- 更新文档与 `PROJECT_STATE.md`；有跨会话需要则写 `handoffs/`。
- 无法解决的问题写成明确记录：复现条件 + 阻塞原因 + 下一步。

## 3. 质量基线

- 类型检查与构建是现行边界守卫（旧版 `npm run check` 已随 `app_electron/` 删除）。
- CI 见 `.github/workflows/checks.yml`：`typecheck` → `build` → `verify:canvas` → `smoke:data`。
- 格式与 lint 未配置独立工具，风格靠既有代码与 `CONTRIBUTING.md` 约定；不擅自引入新的格式化工具或改全仓格式。

## 4. 模块契约

模块之间要说清：职责与非职责、输入输出与默认值、可能的失败、副作用（文件 / 网络 / 状态）、生命周期、兼容性。
跨模块改动前检查所有调用点，不要只改一端。持久化契约写在 `docs/ARCHITECTURE.md`「Persistence contract」，preload 契约写在 [`docs/interfaces/preload-ipc.md`](docs/interfaces/preload-ipc.md)。

## 5. 依赖管理

- 新增依赖说明必要性、替代方案与维护风险；能用手写小函数解决的不引库。
- 不升级无关依赖；锁文件（`app_react/package-lock.json`）随有意的依赖变更一起提交。
- 不提交 `node_modules/`、构建产物、Electron 二进制。

## 6. 数据与迁移

- 改持久化结构前：确认旧数据读取路径、新旧兼容策略、备份与失败回退。
- 破坏性操作（删除、清空、覆盖）必须有用户明确授权；写盘统一走主进程 `backupFile()` 的备份惯例。
- 相关既有实现：`migrateSchema()` / `migrateGroupSections()` / `migrateLegacyData()`（幂等，见 `docs/ARCHITECTURE.md`）。

## 7. 安全基线

- 密钥只走本地配置，不进源码、文档、日志；`gen:settings` 不向渲染层返回 API Key。
- 渲染层不出网、不碰 `node:fs`；新增 IPC 必须在主进程校验路径并限制在 `data/` 内。
- 不关闭证书校验，不为方便放宽路径校验。
- 下载、反序列化、文件路径、命令执行、网络请求都要做风险检查。

## 8. 重构规则

先说明当前问题与预期收益、哪些行为必须不变、如何分步验证、回滚路径。不得把功能需求夹带进纯重构，也不得把大重构包装成小修复。

## 9. 自动化优先

同类错误重复出现时，优先转成测试、类型约束、`verify:*` 脚本或 CI 检查，而不是只写进文档。
无法自动化的（视觉节奏、审美取向、导出观感）才靠自然语言约定，并写进 `lessons/` 说明适用条件。
