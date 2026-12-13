# ADR-0001：只保留 `app_react/`，删除原生 JS 版 `app_electron/`

- 状态：`accepted`
- 日期：2026-12-05
- 提出者：用户（决定）/ AI（执行）
- 批准者：用户
- 相关需求：REQ-001…REQ-007（全部在新版内实现）
- 取代/被取代：无

## 背景与问题

仓库同时存在两套实现：`app_electron/`（Electron + 原生 JS + `renderer.js`）与 `app_react/`（Electron + React + TS）。同一份功能有两份代码，每条改动都要判断「改哪一边」，文档里大量路径指向已不再维护的一侧（`docs/HANDOFF.md`、`docs/ARCHITECTURE.md` 都有历史路径）。

## 决策驱动因素

- 约束：只由一个人维护，不可能双线同步。
- 质量属性：单一实现优于并行实现；重复实现会持续产生分叉。
- 兼容性：`data/` 的数据格式与图片目录布局保持不变。
- 成本：删除旧版等于放弃回退路径。

## 候选方案

### 方案 A：保留双实现，择机迁移
- 优点：随时能回退。
- 缺点：每次改动都要双份判断；文档与规则继续分裂。
- 风险：长期看两套都半新不旧。

### 方案 B：只保留 `app_react/`，旧版进本地归档
- 优点：单一实现；文档只需描述一套。
- 缺点：旧版运行时只在本地备份里，仓库不再可回退。
- 风险：迁移期功能缺口需要逐条补齐。

## 决策

采用方案 B。删除 `app_electron/`，旧源码留在本地 `_archive/migration-backup/`（不入库）。`artist_manager/` 作为 Python 存档只读保留。

## 后果

- 正面：所有 UI、桌面能力、数据访问改动集中在 `app_react/`；`npm run check`（旧层的分层校验）随旧版一起消失，改由 `npm run typecheck` + `npm run build` 作边界守卫。
- 负面：`docs/HANDOFF.md`、`docs/ARCHITECTURE.md` 中的 `app_electron/*.cjs` 路径降级为「历史描述 / 等价实现定位」，需要读者自行换算到 `app_react/` 的对应文件。
- 需同步：`AGENTS.md`、`README.md`、`docs/LAYERS.md`、`docs/REPO-STRUCTURE.md`。

## 验证与回顾

- 验证：`cd app_react && npm run typecheck && npm run build` 通过；应用能正常启动与读写 `data/`。
- 回顾触发：若将来需要复活原生版，不做增量恢复，按新需求重写。
