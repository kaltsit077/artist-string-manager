# 仓库规则

本文件是人读的仓库约定；`AGENTS.md` 同步了其中必须强制执行的条款。两份文件冲突时以本文件为准，并应当场修正另一份。

## 分支与提交

- `main` 是唯一长期分支；改动直接在本地 `main` 上提交，确认校验通过后推送到 `origin/main`。首次发布前不建 Release、不做自动更新。
- 提交信息使用约定式前缀，更新说明由它自动生成：
  - `feat:` 新增能力 → 更新说明「新增」
  - `fix:` 修复问题 → 更新说明「修复」
  - `refactor:` / `perf:` / `docs:` / `style:` / `test:` / `build:` → 更新说明「改进」
  - `chore:` 与 merge 提交不进入更新说明
- 一条提交只做一件事；标题用中文直述结果，例如 `feat: 分块支持折叠`。
- `npm run changelog` 从 `git log <上一个 tag>..HEAD` 生成 `docs/CHANGELOG.md` 与 `app_react/src/lib/changelog.generated.ts`。渲染层只读生成文件，不直接读 git。

## 不能提交的内容

- `data/`、`**/images/`、任何用户词条/图片/本地 JSON。
- 密钥、令牌、`.env`、证书、私钥。
- `node_modules/`、`dist/`、`dist-electron/`、打包产物、191MB 的 exe。
- `.workbuddy/`、`_migration-tmp/`、`_migration-backup/`、`.dev-data/`。

以上由 `.gitignore` 兜底；提交前仍须用 `git status` 目检。

## 代码与视觉

- 维护中的实现是 `app_react/`，`app_electron/` 只保数据内核一致，`artist_manager/` 只作 Python 回退。
- 视觉沿用「朱砂档案」令牌；颜色、间距、圆角、阴影只从令牌取，不在组件里散写。浮层不放在 transform 容器内，需挂到 `document.body`。
- 允许改类名做样式降重，但必须同步更新冒烟选择器，并做改前改后截图对照。
- 视觉核对只能用独立 `ARTIST_DATA_DIR` 副本，禁止在真实 `data/` 上模拟输入。

## 交付前校验

```bash
cd app_react && npm run typecheck && npm run build && npm run verify:canvas && npm run smoke:data && npm run smoke:gui
cd app_electron && npm run check
```

改样式后必须跑 GUI 对齐守卫并目检渲染。布局契约见 `docs/FRONTEND-LAYOUT-RULES.md`，分层规范见 `docs/LAYERS.md`。
