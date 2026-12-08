# Repository Guide

- 仓库规则详版见 [CONTRIBUTING.md](CONTRIBUTING.md)；以下条款与它保持一致，冲突时以 CONTRIBUTING.md 为准。
- 提交信息必须用 `feat: / fix: / refactor: / perf: / docs: / style: / test: / build:` 前缀，`chore:` 与 merge 不进入更新说明；`npm run changelog` 生成 `docs/CHANGELOG.md` 与渲染层导入文件。
- 禁止提交 `data/`、图片、密钥、`node_modules/`、构建产物、`.workbuddy/` 与临时目录；提交前用 `git status` 目检。
- 视觉核对只能用独立 `ARTIST_DATA_DIR` 副本，禁止在真实 `data/` 上模拟输入。
- The maintained application is `app_react/`. The old native-JS application was removed; put all UI, desktop integration, and data access changes in `app_react/`.
- Keep the existing JSON keys and image directory layout compatible. Do not commit local JSON data, images, secrets, Electron binaries, or release output.
- `artist_manager/` is the Python fallback. Change it only for an explicitly requested Python fix or to document compatibility behavior.
- Keep Electron security boundaries: renderer code uses the narrow API in `electron/preload.ts`; filesystem access stays in `electron/main.ts` behind validated IPC handlers.
- Keep features separated by responsibility: Electron lifecycle and filesystem operations in `electron/main.ts`, exposed IPC methods in `electron/preload.ts`, interaction/state in `src/components/**` + `src/store/**`, and presentation in `src/styles/**`.
- Update `README.md` or `docs/ARCHITECTURE.md` when changing startup, storage, or module boundaries.
- 目录与数据落盘规范见 [docs/REPO-STRUCTURE.md](docs/REPO-STRUCTURE.md)：临时脚本进 `.scratch/`，一次性报告进 `docs/archive/`，安装包进 `release/`，旧版快照进 `_archive/`，数据备份进 `data/.backups/`；不要把这些目录当成可提交内容。
- 分层规范见 [docs/LAYERS.md](docs/LAYERS.md)：main=系统层、纯模块=domain、preload=桥、renderer=UI、styles=样式；禁止跨层写代码。`npm run typecheck` + `npm run build` 是现行的边界守卫（旧版的 `npm run check` 已随 `app_electron/` 删除）。
- Before handoff, run `cd app_react && npm run typecheck && npm run build && npm run verify:canvas && npm run smoke:data && npm run smoke:gui`（或 `npm run verify:full`）。仓库目前没有打包脚本，`npm run pack:dir` 已随旧版删除；改打包链路需要先补一个 `app_react` 侧的脚本。
- 前端布局契约见 [docs/FRONTEND-LAYOUT-RULES.md](docs/FRONTEND-LAYOUT-RULES.md)：窄窗口里按钮不换行、行必须能折、控件占满可用宽度、浮层按实测夹回视口、新增窗口不重叠。改样式后必须跑 GUI 对齐守卫并目检渲染。

