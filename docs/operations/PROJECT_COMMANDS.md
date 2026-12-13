# 项目操作手册

> 只登记**实际核验过**的命令。未核验的标 `[UNVERIFIED]`，别照着跑。
> 执行目录若非仓库根，已在命令前写明。

## 环境要求

- 操作系统：Windows 10/11 x64 `[CONFIRMED]`（CI 用 `windows-latest`，任务栏/窗口行为按 Windows 调过）
- 运行时：Node.js 22 `[CONFIRMED]`（`.github/workflows/checks.yml` 指定 22）
- Electron：`^42.0.0`（devDependency，安装时下载运行时）`[CONFIRMED]`
- 其它：`artist_manager/` 需要 Python，仅作存档，日常开发不需要

## 安装与初始化

```bash
cd app_react
npm ci --ignore-scripts      # CI 用法：不跑 postinstall 下载 Electron
```

首次运行会读取仓库根的 `data/`；若为空则按 `migrateSchema()` 建默认分组。`data/` 不入库。

## 本地运行

```bash
cd app_react
npm run dev        # 仅 Vite 渲染层（不含主进程窗口）
npm start          # 构建并启动完整桌面应用（scripts/start.cjs）
npm run start:fast # 跳过构建，直接用上次产物启动
```

## 构建

```bash
cd app_react
npm run build      # tsc -p tsconfig.electron.json && vite build
```

产物：`app_react/dist/`（渲染层）、`app_react/dist-electron/`（主进程）。均不入库。

## 静态检查

```bash
cd app_react
npm run typecheck  # 渲染层 tsconfig + 主进程 tsconfig.electron，两套都查
```

这是助手每次交付前必跑的两条之一（另一条是 `build`），见 ADR-0004。

## 测试 / 回归

仓库自带回归脚本，**由用户按需运行**，助手不代跑：

| 命令 | 覆盖范围 |
|---|---|
| `npm run smoke:data` | 数据读写、历史、删除、分组迁移 |
| `npm run smoke:gui` | 壳层与窗口（需要 Electron 运行时） |
| `npm run verify:canvas` | 画布几何、模块窗口尺寸 |
| `npm run verify:ai` | AI 模块 IPC、事件流、落盘 |
| `npm run verify:quick` | 词库小窗 |
| `npm run verify:i2i` / `verify:effort` / `verify:quota` / `verify:segments` / `verify:lineage` / `verify:proxy` / `verify:nai-stream` | 对应单模块 |
| `npm run verify:full` | 构建 + 上面大部分脚本串联 |

CI（`.github/workflows/checks.yml`）跑的是：`npm ci` → `typecheck` → `build` → `verify:canvas` → `smoke:data`。
没有单元测试框架；改动靠 `verify:*` 与手工目检兜。

## 打包与发布

`[UNVERIFIED]` 仓库内没有完整的打包脚本配置（Electron 打包器未在 `package.json` 脚本中登记）。发布产物放 `release/`（已被 `.gitignore` 忽略），不提交。
需要正式打包时先确认方式，再补进本节。

## 版本说明生成

```bash
cd app_react
npm run changelog   # 由 git log <上一 tag>..HEAD 生成 docs/CHANGELOG.md 与 src/lib/changelog.generated.ts
```

## 常见问题

| 症状 | 原因 | 处理方式 | 验证状态 |
|---|---|---|---|
| 启动后数据为空 | `data/` 不在预期位置，或包外启动找不到项目布局 | 用 `npm start` 从仓库根启动；确认 `data/artist_group_tags.json` 存在 | `[OBSERVED]` |
| `rootDir` 相关逻辑没生效 | 在 `whenReady` 之前读了 `rootDir` | 见 `lessons/LES-0006.md` | `[CONFIRMED]` |
| 某条 CSS 规则完全不生效 | 选择器少了点号（如 `comic-publisher{...}`）导致整条失效 | 检查选择器写法 | `[CONFIRMED]` |
| 类型检查报 `electron` 模块找不到 | 只跑了渲染层 tsconfig | 用 `npm run typecheck`（两套一起） | `[CONFIRMED]` |
