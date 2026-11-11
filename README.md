# 画师串管理器 / NAI5 提示词整理器

Windows 桌面应用，用于管理画师提示词、参考图片，并组合和复制提示词；支持把一整段 NAI5 提示词导入、自动分类并留档。

## 当前版本

JavaScript / Electron 实现位于 [`app_electron/`](app_electron/)。旧 Python 版本保留在 [`artist_manager/`](artist_manager/) 作为迁移期间的回退实现，不再作为新功能的主要开发目标。

## 提示词导入

中间工具栏的「导入提示词」支持粘贴完整 NAI5 提示词：

- 按顶层逗号/换行拆分，括号、花括号、方括号与 `0.8::xxx::` 权重块内部的逗号不拆开。
- 权重按数值保留（不再统一改写成 `1.0`），`<画师>` 这类段落标记决定其后词条的分类。
- 关键词规则命中的直接归类，没命中的逐条要求人工选择分类，不允许丢弃。
- 每次导入都会把完整原文留档到「整合串」，并写入 `prompt_imports.json`。

分类：`画师/2D`、`画师/油画`、画质、画风、肌肤与材质、光影、色彩、背景、人物与角色、动作与姿势、服装、表情、构图与镜头、其他、整合串。画师与整合串用图片卡片，其余分类用紧凑词条排列。

## 本地开发

需要 Node.js 22 或更新版本。

```powershell
cd app_electron
npm ci
npm start
```

首次安装 Electron 时需要下载 Electron 桌面运行时。构建 Windows 运行目录：

```powershell
npm run pack:dir
```

打包输出到 `../release-js-prompt/artist-string-manager-win32-x64`，项目根目录的 `启动画师串管理器JS版.bat` 指向该目录的 `artist-string-manager.exe`。

## 数据

应用沿用 `artist_group_tags.json`、`artist_combo_history.json`、`prompt_imports.json` 和 `images/<分组>/<条目>/` 格式，数据文件与图片属于本地用户数据，不提交到仓库。

- 运行时的数据目录是 `%APPDATA%\artist-string-manager\data`，与打包目录分离，重新打包不会覆盖词库和图片。
- 首次启动若该目录没有词库，会按「打包目录 → artist_manager/ → app_electron/data」的顺序寻找旧数据并复制过去，原目录保持不动。
- 开发态（`npm start`）使用 `app_electron/.dev-data/`，避免测试污染真实库。

## 目录结构

```text
app_electron/       Electron 主进程、预加载脚本和界面
artist_manager/     旧 Python 版回退源码
docs/               架构和维护说明
.cursor/rules/      仓库级编码约定
.github/workflows/  自动化检查
```

## 检查

```powershell
cd app_electron
npm run check
```
