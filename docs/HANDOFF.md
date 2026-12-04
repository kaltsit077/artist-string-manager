# 进度交接文档（2026-11-16，历史存档）

> 这份文档记录的是旧版 `app_electron/`（Electron + 原生 JS）的交接细节，该目录已于 2026-12-05 从仓库移除。仓库现在只保留 `app_react/`（Electron 主进程 `electron/` + React 渲染层 `src/`），下文出现的 `app_electron/*.cjs` 只作「等价实现在哪」的参考，不再是可执行文件路径，其中的 `npm run check` 也已不存在。日常开发看 [`../README.md`](../README.md)、[`AGENTS.md`](../AGENTS.md) 与 [`LAYERS.md`](LAYERS.md)。

> 用途：把当前会话的全部上下文压缩成一份可独立阅读的交接文档，供「新对话」直接接手，无需旧对话记录。
> 读完本文即可继续开发，不需要回看历史聊天。

---

## 0. 项目规则（新会话必读）

### 0.1 分层：禁止跨层写代码

| 层 | 文件 | 可以做 | 禁止 |
| --- | --- | --- | --- |
| 系统层 | `app_electron/main.cjs` | 窗口、IPC、文件系统、路径校验、数据迁移、外部请求 | DOM、界面文案/布局、解析与翻译算法 |
| 纯逻辑层 | `prompt-parser.cjs` / `tag-dictionary.cjs` / `png-metadata.cjs` / `nai-api.cjs` | 纯函数、文本/字节处理（`nai-api` 允许网络） | `electron`、`node:fs`、DOM、localStorage |
| 能力桥 | `preload.cjs` | 把 IPC 收窄成 `window.artistApp` | 业务逻辑、DOM |
| 渲染层 | `renderer.js` | UI 状态、DOM、事件，只调 `artistApp` | `require`、fs/网络、重复实现解析/翻译/权重 |
| 样式层 | `styles/*.css` | 全部视觉样式、CSS 变量 | 被 JS 覆盖视觉样式（只允许 `style.setProperty` 写几何变量） |

完整说明见 [`docs/LAYERS.md`](LAYERS.md)。`npm run check` 会跑 `scripts/check-layers.cjs`：校验 renderer 引用的 DOM id 都有来源（index.html 或自建模板）、无跨层 require、无内联视觉样式。

### 0.2 真相源（单一实现）

| 内容 | 唯一来源 |
| --- | --- |
| 数据文件、路径、迁移、回收站 | `main.cjs` |
| 分类/段落/权重规则、翻译 | `prompt-parser.cjs` |
| 词典解析与检索 | `tag-dictionary.cjs` |
| NAI 模型/采样器/尺寸/载荷 | `nai-api.cjs` |
| UI 状态（当前分组/组合/模块/选择） | `renderer.js` |
| 颜色、间距、分类色 | `styles/tokens.css` |
| 组合输出格式 | `renderer.js` 的 `getOutput()` / `comboPrompt()` |
| 入库 | `renderer.js` 的 `commitImport()` → `prompt:commit`（粘贴、Danbooru 加词都走这一条） |

新增同类逻辑：先扩展上游那一处，**不要复制一份**。

### 0.3 硬性规则

- 入库只能走 `commitImport()`；不要在别处直接往 `state.groups[...].tags` push 并落库。
- 批量选择集存的是 **tag 对象**；需要分组时用 `selectedEntries()` 反查，别假设 `{group, tag}` 结构。
- 批量移动/删除图片走 `images:move-many` / `images:trash-many`，不要逐条 await。
- 删除图片一律进 `data/.trash`，可撤回；不要 `rm` 用户图片。
- 分类只在**首次启动播种一次**（`data/.initialized`），用户删掉后不得用 `ensureCategory` 复活。
- 拖拽/移动分组的 key 用**末段**拼（`target/label`），并同步改名子分组，避免 `2D/2D/油画`。
- 新增 DOM id：先写进 `index.html` 或确认由 renderer 模板创建，否则 `npm run check` 会拦。
- `[hidden]` 用全局 `[hidden]{display:none!important}`，不要依赖各组件自己处理。
- 改完必须跑：`cd app_electron; npm run check; npm run smoke`。
- 打包前先结束应用：`Get-Process artist-string-manager | Stop-Process -Force`（用户已授权），再 `npm run pack:dir` + `node prune-locales.cjs`。`rcedit` 失败只影响 exe 版本元数据，不影响运行。

### 0.4 已知坑

- 在 init 里给不存在的 id 绑事件会抛错并**中断后续所有按钮绑定**（曾导致词典、批量、生图设置全失效）。新增/删除 DOM 后必须跑 `check-layers`。
- Danbooru API 必须用应用 UA（`artist-string-manager`）；浏览器 UA 会被 Cloudflare 判成爬虫返回 403。
- Danbooru 图片 CDN 不认 `file://` 的 Referer：图片必须由主进程带 Referer 拉取并缓存（`danbooru:image`），渲染层只用本地 `file://`。
- 本机 DSH 沙箱访问 Danbooru 会超时/`EAI_AGAIN`，无法在沙箱内做真实联网验证；错误信息会带 `UND_ERR_CONNECT_TIMEOUT` / `EAI_AGAIN` / 403。
- 分类目录是**展示层折叠**（画师/画面与风格/主体与场景/其他/自定义），组本身的父子关系看 `parent`；侧栏会把与目录同名的父分类直接展开成子分类。

### 0.5 当前状态一句话

词库模块（分组/整串解析/块视图/词典/批量/撤回/Danbooru 搜索与加词）+ 生图模块（NovelAI 出图、画廊）已可用；exe 为 21:44 构建，`resources/app` 内 main/preload/renderer/styles 已热同步到最新；所有改动**尚未 commit**。

---

## 1. 项目是什么

- **仓库**：`C:\Users\24484\Desktop\新建文件夹`（Windows，Git 仓库，HEAD = `37537f7`，当前有未提交改动）。
- **维护中的实现**：`app_electron/`（Electron + 原生 JS/CSS，无前端框架）。
- **旧 Python 版**：`artist_manager/`，仅作回退参考，不要改。
- **应用名**：画师串管理器 / NAI5 提示词整理器。
- **核心用途**：管理画师串与提示词词条（分类、图片、权重、链接），把一整段 NAI5 提示词粘贴进来后**自动拆分、自动分类、自带离线中英翻译**，不能自动归类的交给用户手动归类，完整原文留档；再在右侧组合并复制。

## 2. 用户的核心诉求（原始需求）

1. 左侧分组改为**折叠态**（默认折叠，可展开）。
2. 粘贴一整段完整画师串/提示词（示例含 `-2::artist collaboration::`、`1.3::artist:betannobeet::`、`质量词: year 2024`、`shu (arknights)`、自然语言长句等），自动处理与归类。
3. 能自动归类就自动归类；**不能自动归类的必须交给用户手动选择**，不允许丢弃。
4. **自带翻译**（离线优先）。
5. 后续：参考 [LBEILC/NovelAIPromptStudio](https://github.com/LBEILC/NovelAIPromptStudio) 的「效果」，但**尚未开始实现对标改造**（见第 8 节）。

## 3. 当前已完成的功能（代码已落地）

### 3.1 解析与分类（`app_electron/prompt-parser.cjs`，约 45KB）

- `splitTopLevelWithMeta()`：按顶层 `, \n \r`、全角 `，、﹐﹑`、句号 `。`、`; ；` 拆分；括号/`::权重::` 块内部不拆；空行产生 `paraBreak` 用于结束行内分类头。
- `parseToken()`：支持
  - 正负小数权重：`-2::xxx::`、`1.3::xxx::`（范围 -10~10 保留）；
  - `<画师>` 尖括号段落标记；
  - 行内分类头：`质量词:`、`画风:` 等（`sectionScope: 'line'`，空行重置）；
  - `artist:` 前缀识别（`isArtistPrefix`）。
- `keywordCategory()`：先查用户现有词库（`buildLibraryMap`），再按中英文关键词规则打分，再识别 `角色 (作品)`（如 `shu (arknights)`）；`画师` 父类不会误吞。
- `RULES`：覆盖画质/画风/材质/光影/色彩/背景/服装/表情/动作/构图/人物与角色，含大量中文词。
- 翻译：`EXACT_DICT`（约 400 条精确中英对照）、`SERIES_DICT`、`CHAR_DICT`、`WORD_DICT`、`ZH_TO_EN`；`translateTag()` 做精确查表 → `角色 (作品)` 模式 → 短语组合翻译；`translateToEn()` 做中文→英文提示词建议。
- `parsePrompt(input, groups)` 返回 `{ entries, stats }`，每条含 `text/weight/section/suggested/alt/zh/enSuggestion/isArtistPrefix`。
- 导出：`CATEGORY_TREE, CATEGORY_KEYS, MERGE_STRING, parsePrompt, splitTopLevel, parseToken, classify, keywordCategory, normalizeSection, translateTag, translateToEn, normalizeTextKey`。

### 3.2 主进程（`app_electron/main.cjs`，约 19KB）

- 数据：`%APPDATA%\artist-string-manager\data`（打包态）；开发态 `app_electron/.dev-data/`。
- `writeJsonFile()`：原子写（唯一临时名）+ 直接覆盖兜底，避免 EPERM 卡死。
- `load()/save()`：读取失败会备份 `.bak` 并回退空库；`normalize()` 自动补全缺失翻译、权重限幅 -10~10。
- 单实例锁 `app.requestSingleInstanceLock()`。
- 36 个 IPC：`data:snapshot`、`groups:save/delete`、`images:*`、`dialog:*`、`clipboard:write/read`、`window:topmost`、`store:root`、`history:load/save`、`dict:status/search/import`、`prompt:parse`（带 groups + 词典上下文）、`prompt:translate`、`prompt:commit`（`saveRaw` / `importEntries` 独立控制、跳过重复、artist 前缀归一、整串留档带分类统计）、`prompt:imports`、`png:read`、`gen:options/settings/save/test/run/history/delete/open-folder`、`images:trash`、`trash:restore`。

### 3.3 预加载（`app_electron/preload.cjs`）

- `window.artistApp` 窄 API：`snapshot/save/deleteGroup/pickImages/importImages/firstImage/clearImages/moveImages/importLegacy/exportData/openFolder/openLink/copy/readClipboard/topmost/root/loadHistory/saveHistory/promptParse/promptCommit/translate/listImports/filePath/dictStatus/dictSearch/dictImport/pngRead/genOptions/genSettings/genSave/genTest/genRun/genHistory/genDelete/genOpenFolder/trashImages/trashRestore`。

### 3.4 渲染层（`app_electron/renderer.js` 约 50KB + `index.html` + `styles/`）

- 顶栏：品牌 + 「词库 / 生图」模块 Tab + 窗口置顶；下面 `.workspace` 三栏（侧栏 / 主区 / 组合），左右栏仍可拖宽。\n- 左侧：`整串与导入时间线` 固定最上方；下方 5 个折叠目录（画师 / 画面与风格 / 主体与场景 / 其他 / 自定义分组），**默认全部折叠**，展开状态存 `localStorage`（key `artist-string-manager.sidebar.v1`）；父分类（画师）聚合子分类词条。
- 顶部**已去掉 1-2-3-4 操作流程条**，所有入口收进工具栏。
- 工具栏：主按钮跟着**当前分组**变（整合串→`粘贴整串`、画师→`粘贴画师串`、其他分类→`粘贴质量词`，`Ctrl+Shift+V`）；`导入`（`Ctrl+I`，可切三种样式、可从 PNG 读取）、`词典`（右侧抽屉，缺词典时自动下载）、排序、`⋯` 菜单（粘贴整串 / 新增记录 / 批量添加 / 批量选择）、组合面板开关。批量操作条只在批量模式浮出，不占常驻空间。
- 模块：侧栏顶部「词库 / 生图」切换（`applyModule()`，`state.module` 存 localStorage）；生图模块隐藏分组列表与右侧组合面板，主区切到 `#generate-view`。
- 布局：`.app-shell` 五列网格（`--side-w` / 6px 分隔条 / 主栏 / 6px 分隔条 / `--combo-w`）；两条分隔条可拖动改宽（左 170–360，右 280–760），右侧组合面板**默认收起**、加条目时自动展开，宽度与状态存在 `localStorage`（key `artist-string-manager.layout.v2`），见 `setupResizers()` / `applyLayout()`。
- 粘贴样式由 `pasteModeFor()` 决定：`merge`（整串解析+归档）/ `artist`（整段当画师名，去 `artist:` 前缀、钉到画师子分组）/ `tag`（整段当词条，钉到当前分组，不再自动分类）。导入弹窗里「解析并确认入库」与「保存原文到『整合串』留档」是两个独立勾选，可只解析、只留档或都做；`prompt:commit` 用 `saveRaw` / `importEntries` 控制。
- 导入确认弹窗：逐条显示原文 + 可编辑中文翻译 + 分类下拉；`只看待归类` 过滤、勾选批量归类、`选中待归类`、冲突改用关键词、待确认→其他、中文词条改用英文建议、跳过库中已存在、确认入库；画师/质量词模式下分类列锁定为单一目标，只留权重/翻译/跳过重复。
- 词条芯片同时显示英文原词 + 中文释义；卡片（画师/整合串）保留图片、权重、说明；**没有图片的卡片显示分类色首字占位**（`thumb thumb-empty`），不再出现碎图图标。
- 组合输出按来源分组：`getOutput()` 先写一行 `<分组>` 再列该组词条；「应用到生图」用 `comboPrompt()` 去掉标记后送进生图页。
- 批量：工具栏「批量」进入多选，底部操作条支持移动到其他分组 / 批量删除；顶栏 `↶ 撤回` 有 10 步撤回栈，删除分组与词条图片先进 `.trash` 回收站。
- 词条颜色按**所在分组**着色（`catClass()` + `styles/tokens.css` 的 `--cat-*`），芯片、卡片标题、右侧组合行都生效。
- 「词典」是**右侧抽屉**（`openDictDrawer()` + `renderDictPanel()`，全页和块视图内共用同一个面板）：输入中文或英文 → `dict:search` 出结果（tag / 中文 / 分类 / ＋加入 / ⧉复制），底部可「导入词典文件…」「复制下载地址」。
- 右侧组合面板的条目可拖动排序（`state.comboDragFrom` + `draggable` 行）。
- 词条菜单有「生成/复制中文翻译」。

### 3.5 整串块视图（新）

- `openBlockEditor()` 取代了原来的只读「查看整串」：把整串原文重新走 `prompt:parse`，按 `suggested` 分类分块，块内是带权重输入框、中文释义、删除按钮的词条 chip。
- 拖拽：词条可在块内/跨块拖动（落点在块体=追加，落在词条上=插到它前后，按鼠标上下半区判断）；块标题可拖动换块顺序；`beMoveTag()` / `beMoveBlock()` 里统一处理索引修正。
- `beText()` 按块顺序重新拼提示词（权重≠1 用 `w::tag::`，分隔符可改），所以**块视图输出就是可复制的最终提示词**，不会把中文混进去。
- `Ctrl+E` 或「文本模式」在块/文本之间切换；文本改完切回块模式会用 `prompt:parse` 重新解析。
- 块标题右侧：`−10% / +10%`（`scaleBlock()` 整块 clamp 调权重）、`＋`（`openBlockDrawer()` 在块视图内右侧滑出词典抽屉，点结果直接加进这一块）、`×`（整块移出输出）。
- 底部动作：复制、覆盖保存（写回该整串记录并标注「块视图编辑」）、另存新整串、重新解析入库。

### 3.6 词典（`app_electron/tag-dictionary.cjs`，新）

- 纯模块：解析 → 规范化 `Map<tag, {zh, cat}>` → 落盘 `dictionary.json`；提供 `createApi()`（`get/zh/category/toEn/search`）。
- 支持三种输入：参考项目的 `dso-dictionary.json`（`entries[tag]=[中文, 分类码]` + `categories`）、DanbooruSearchOnline `tags_enhanced.csv`（表头 `tag`+`cn_name`，可选分类列，UTF-8/GB18030 自动识别）、手写 JSON 映射。
- 分类码映射：`ArtistEra→画师/2D`、`Identity/Body→人物与角色`、`Clothing→服装`、`Action→动作与姿势`、`Environment→背景`、`Composition→构图与镜头`、`StyleQuality→画质`、`Subject/Unsorted→其他`。只作建议，最终仍由确认界面决定。
- `keywordCategory` 里词典排在**关键词规则之后**：规则命中优先，词典只补规则没覆盖的 tag（避免把 `impasto` 之类误归画质）。
- 检索：O(n) 子串扫描（英文 tag + 中文译文），排序 完全相等 → 中文相等 → 前缀 → 整词 → 子串，同档短词优先；5.2 万条也是几毫秒，不需要索引。
- 主进程启动时先 `loadDictionary()` 再 `load()`，所以 `normalize()` 能给旧词条补中文；`dict:import` 之后还会全库再补一遍（`annotateLibraryFromDictionary()`，画师与整合串跳过）。
- 词典数据**不进仓库/发布包**，只存在 `%APPDATA%\artist-string-manager\data\dictionary.json`。

### 3.7 PNG 元数据导入（新）

- `app_electron/png-metadata.cjs` 纯模块：按 PNG chunk 读 `tEXt`/`zTXt`/`iTXt`，支持 NovelAI（`Comment` 里 JSON，V4 读 `v4_prompt.caption.base_caption` + `char_captions`）、WebUI（`parameters` 文本，按 `Negative prompt:` / `Steps:` 切）、裸 `prompt`/`Description` 兜底。
- `png:read` IPC 返回 `{prompt, negative, source, meta, fileName}`；导入弹窗里的「从图片读取…」填进文本框。**负面提示词不导入**（避免混进正面）。
- 验证：用构造的最小 PNG（手工拼 chunk）测了 NAI / WebUI / 裸文本 / 非 PNG / 无提示词五条路径。

### 3.8 生图模块（新）

- 独立模块：`gen:*` IPC + `data/generate/`（`settings.json` / `history.json` / `images/`），不碰词库 JSON。
- `app_electron/nai-api.cjs`：构造 NAI 请求（V5/V4.5/V4 用 `params_version:3` + `v4_prompt`/`v4_negative_prompt`，V3 用平铺 body）；模型列表含 `nai-diffusion-5-full` / `5-curated` / `4-5-*` / `4-*` / `3`；边长为 64 倍数、步数 1–50、张数 1–4 都 clamp；`/ai/generate-image` 返回 ZIP，用自写的中央目录解析 + `inflateRawSync` 解包。
- 主进程：`gen:settings` 只回 `hasKey` + 尾号，**API Key 不过 IPC**；`gen:run` 落盘 `generate/images/<时间戳>_<n>.png`，history 保留 200 条；`gen:delete` 同时删文件。
- 渲染层：侧栏「词库 / 生图」切换（`state.module` 存 localStorage），生图页有提示词、负面、模型/尺寸/采样/步数/CFG/种子/张数、带入组合、画廊与预览（复制提示词 / 同参数再生成 / 删除）；生图模块下右侧组合面板自动隐藏。
- 验证：载荷（V4/V3 字段、clamp、未知模型回落）、ZIP（deflate 两条）、gen IPC（无 Key 拒绝、保存只回尾号、生成落盘、历史、删除）全部通过；渲染层打桩（模块切换、连接状态、画廊、生成后刷新、切回词库）全部通过。

### 3.9 样式结构（新）

- 主色：`--accent:#8b7cf6`（紫），`--accentHover` / `--accentSoft` / `--cat-merge` / `--link` 同步，全部在 `styles/tokens.css`。
- 样式全部在 `app_electron/styles/`：`tokens.css`（颜色/分类色/布局变量）、`app.css`（基础控件、卡片、弹窗、抽屉、块视图、模块面板）、`layout.css`（顶栏 + 三栏工作区 + 动态几何规则）、`index.css`（`@import` 入口，`index.html` 只链这一个）。
- **渲染层不再写视觉样式**：JS 只设置 CSS 变量（`--top/--row-h/--cols/--spacer-h/--x/--y/--side-w/--combo-w`）和状态类（`combo-collapsed` / `module-generate` / `drag-over`）。新增 UI 一律写进样式文件，不再用 `style.xxx =`。
- 旧 `style.css` 已删除。

### 3.10 分层与自检（新）

- [`docs/LAYERS.md`](LAYERS.md) 定义五层职责与真相源；`scripts/check-layers.cjs` 静态校验 DOM id 是否有来源、renderer 是否 `require`/写内联样式、main 是否碰 DOM、纯模块是否依赖 electron/fs。
- `scripts/smoke-renderer.cjs`（`npm run smoke`）用 DOM 桩跑真实 `renderer.js`，覆盖启动、组合、批量、词典、块视图、生图切换。
- `npm run check` = 语法检查 + 分层校验。

### 3.11 打包（关键）

- `app_electron/package.json`：`pack:dir` = electron-packager 到 `../release-js-prompt`，`--ignore=node_modules`，随后 `node prune-locales.cjs`。
- `app_electron/prune-locales.cjs`：保留 `en-US.pak`/`zh-CN.pak`，并**重置发布目录 ACL 与完整性级别为 Medium**（见第 5 节，必须保留）。
- 产物：`release-js-prompt\artist-string-manager-win32-x64\artist-string-manager.exe`（约 224MB，2026-11-16 21:44 完整重打包（之后 main/renderer 热同步到 21:56），已含生图模块与全部界面改动）。
- **打包前先杀进程**：用户已授权每次打包直接 `Stop-Process artist-string-manager`，否则 `rmdir release` 会 `EBUSY`。
- **打包注意**：本会话里 `electron-packager` 的 `rcedit`（写 exe 版本资源）会失败并返回 1，但应用资源已经复制完成；`prune-locales.cjs` 已单独补跑（locales 只剩 `en-US`/`zh-CN`，约省 46MB）。版本资源没写进去不影响运行；下次在沙箱外跑 `npm run pack:dir` 可一次跑完。
- 启动器：根目录 `启动画师串管理器JS版.bat` → 指向该 exe。

## 4. 如何运行 / 构建 / 验证

```powershell
cd app_electron
npm run check          # 语法检查（main/preload/renderer/parser/prune）
npm run pack:dir       # 打包到 ../release-js-prompt（需要 electron-packager 派生子进程）
```

- 开发态：`npm start`（数据用 `.dev-data/`）。
- **本环境无法真正启动 Electron**：DSH 沙箱禁止命名管道，Electron 起不来（连最小 hello-world 都无心跳）。因此**不要用「在这里启动 GUI」来验证**。
- 可用的验证方式（已实践有效）：用 Node 打桩 `require('electron')`，`require('./main.cjs')` 后直接调 IPC handler：
  - `data:snapshot` 能拿到真实数据（16 组、70 个画师）；
  - `groups:save` 能保存；
  - `prompt:parse` 用用户示例返回 42 条、0 条未识别；
  - `prompt:translate` 返回 `{zh, en}`。
  - 打桩脚本模板见第 7 节。

## 5. 血泪教训 / 必须保留的坑（最重要）

### 5.1 双击 exe 无反应 / 保存 EPERM 的真正根因

- 工作区在沙箱下被打上 **`Mandatory Label\Low Mandatory Level`**，打包出的 exe 继承了该**低完整性标签**。
- 双击时 Windows 先弹「已阻止」，允许后进程仍以 Low Integrity 运行：
  - Chromium 沙箱无法初始化 → 静默退出；
  - 即使 `--no-sandbox` 打开窗口，Low Integrity 进程受 `No-Write-Up` 限制，**不能写 `%APPDATA%`（Medium）** → 保存报 `EPERM ... artist_group_tags.json.tmp`。
- **修复**：`prune-locales.cjs` 在打包末尾执行
  `icacls <release> /reset /T /C /Q` + `icacls <release> /setintegritylevel Medium:(OI)(CI) /T /C /Q`。
- **验证**：`icacls release-js-prompt\artist-string-manager-win32-x64\artist-string-manager.exe` 必须显示 `Mandatory Label\Medium Mandatory Level`。
- 如果以后换机器/换目录重新打包，**必须确认这一步生效**，否则会重现「双击无反应 + 保存 EPERM」。

### 5.2 不要再用补丁脚本

- 曾经的 `--no-sandbox` 快捷方式、`诊断启动.bat`、`修复数据权限.bat`、`release-js-prompt-v2` 都是错误方向的补丁，**已全部删除**。不要再加回来。

### 5.3 其他

- 不要提交 `release-js-prompt/`、`app_electron/.dev-data/`、`app_electron/.electron-cache/`、`node_modules/`。
- 不要动 `artist_manager/`（Python 回退）。
- 渲染层禁止直接 `require('node:...')`；文件操作一律走 `preload.cjs` + `main.cjs` 的 IPC。
- 数据 JSON key 与 `images/<分组>/<条目>/` 目录结构必须保持兼容。

## 6. 当前状态与未验证项

- 代码：`npm run check` 通过；打包成功；发布目录完整性级别已为 Medium。
- **2026-11-16 本轮**：粘贴入口按分组分样式（整串 / 画师 / 质量词）+ 「粘贴≠保存」（解析/留档独立勾选）已实现。验证方式：`main.cjs` 打桩调 IPC（画师保权重、`artist:` 剥离、只留档/只入库/都做、重复跳过、画师输出格式 `0.7::artist：名字::` 全部通过）；`renderer.js` 用最小 DOM 桩在 `vm` 里跑真实脚本（按钮文案随分组切换、默认勾选、只留档分支、都不勾被拒、画师路径不报错）。
- **2026-11-16 本轮（词典）**：`tag-dictionary.cjs` + 主进程导入/检索 + 解析/翻译接入 + 渲染层词典面板与分类着色已完成。验证：模块单测（dso JSON/CSV 解析、下划线空格等价、分类码映射、中→英反查、前缀优先、序列化往返、空词典报错）与 `main.cjs` 打桩（导入 8 条、落盘、旧词条补译 1 条、IPC 检索、解析带译文与分类、入库自动带译文）全部通过；渲染层 `vm` 打桩（芯片 `cat-light` 着色、面板状态、中文检索出 `dict-row`、复制与加入分组）全部通过。
- **2026-11-16 本轮（界面 + 块视图）**：去掉向导式流程条、布局改成可拖宽可收起、组合行可拖排序、整串块视图（分块/拖拽/权重/文本模式/覆盖或另存）已实现，无图卡片改首字占位。验证：`vm` 打桩跑真实 `renderer.js` —— 布局变量写入、组合面板收起/展开、块视图 5 块 38 条、输出保权重与分隔符、词条拖到另一块后输出变化且总数不变、文本/块双向切换、覆盖保存写回记录，全部通过。
- **2026-11-16 本轮（抽屉 + 块级权重 + PNG）**：词典改为右侧抽屉（全页 + 块视图内各一个，共用 `renderDictPanel`），工具栏「新增/批量」合并成菜单、收起组合改图标；块标题加 `−10% / +10%` 与 `＋` 加词；新增 `png-metadata.cjs` 与 `png:read`，导入弹窗可「从图片读取…」。验证：抽屉检索并加入分组、块内抽屉检索并加入块、整块 ×0.9 权重变 `0.63`、新增菜单可开；PNG 五条路径（NAI / WebUI / 裸文本 / 非 PNG / 无提示词）全过。
- **2026-11-16 本轮（生图模块）**：`nai-api.cjs` + `gen:*` IPC + 独立数据目录 + 生图页/画廊/预览已完成，侧栏加了模块切换。验证见 3.8。
- **2026-11-17 本轮（词典下载 + 侧栏层级 + 粘贴匹配 + 加入确认 + 翻译）**：① `dict:download` 改成 4 个下载源（jsDelivr → ghproxy → gitmirror → GitHub raw）依次尝试，每个源先 Chromium `net.fetch`（走系统代理）再 Node `fetch`，错误带 host 和底层原因；一次会话只自动尝试一次，`dict:urls` 供「复制地址」；② 侧栏删掉「自定义分组」，改成按 `parent` 递归显示，`画师` 下新建的 `3d` 一定挂在画师里，自建顶级分类单独成行，`新建分类` 菜单默认「新建子分类（当前分组下）」，`categoryOptions()` 也包含自建子分类，目录标题（画师/其他）本身可接收拖放；③ 粘贴（按钮 / Ctrl+Shift+V）改为打开「粘贴匹配」弹窗：上面是权重+名称+中文的词条块，下面是库内精确匹配的卡片（有图显示预览图），可全选/取消、按粘贴权重加入组合、复制匹配或转去入库确认；④ Danbooru 单个 `＋` / 整组加入 / 按分类加入全部都先弹确认，每行显示并可改目标分组、可取消勾选，库中已存在的默认不勾；⑤ 翻译补了服装/发饰/五官等拆词，`dictZh()` 让大词典参与逐词翻译，`annotateLibraryFromDictionary()` 会在启动/导入后覆盖旧的「连衣裙ruff」这类半中半英说明；⑥ 侧栏加**右键菜单**（分组上：新建子分组/同级分组、重命名、移动到分组、删除；空白处：新建顶级分组），重命名会级联子分组 key，`formDialog` 的「取消」加 `formnovalidate`，点击取消不再触发空值校验。验证：`npm run check` + `npm run smoke`（新增侧栏/匹配/确认/右键/取消断言）通过；词典下载用打桩 fetch 验证了镜像回退、落盘和旧翻译覆盖；发布目录 `resources/app` 已热同步，仍需用户重启 exe 验证实际观感。
- **2026-11-18 本轮（段落标记 + 入库排除 + 匹配页重排）**：① 段落标记支持半角/全角/书名号三种 `<画风>` / ＜画风与基础风格＞ / 〈光影〉，权重块里的标记（`1::＜画风＞ nsfw::`）也会在权重解析后再剥一层；只含标记的 token 计入 `stats.markers`，不再变成 tag；启动时 `normalize()` 会把旧版误入库的 10 条 `＜画风＞` 之类标记 tag 清掉（会留 `.before` 备份）。② 确认入库不再列「库中已存在」的行，改为按默认目标分组过滤掉，并在工具栏显示「已自动排除库中已存在 N 条」；移除「跳过库中已存在」勾选（提交固定 `skipDuplicates: true`），目标改到已有分组时行内提示「会跳过」；全部被排除时仍可只留档。③ 粘贴匹配改成图 2 那种分块布局：解析结果按分类分块，库内匹配按来源分组显示卡片，新增全选/全不选，库内没有的条目收进可展开的 `<details>`；卡片用 `data-i` 映射回原 matches 下标，加入组合仍按粘贴顺序和粘贴权重。验证：`npm run check` + `npm run smoke`（新增段落标记/全角标记/排除已存在/排除数量断言）通过。
- **2026-11-17 本轮（粘贴入口合并）**：工具栏只保留一个「粘贴…」主按钮（快捷键 `Ctrl+Shift+V`）：读剪贴板 → 匹配弹窗；剪贴板为空时同一按钮打开手动输入面板。删除工具栏「导入」按钮和 `⋯` 里重复的「粘贴并匹配…」；手动输入 / 从图片读取改到 `⋯ → 手动输入 / 从图片…`（`Ctrl+I`）。`openPasteMatch` 只做预览与加入组合，真正入库仍然只走 `openPromptImport` → `prompt:commit` 这一条。
- **2026-11-16 本轮（批量移动 + 预览图）**：`#select-move` 原来直接 `onclick = moveSelected`，点击时第一个参数是 `MouseEvent`，被当成目标分组，导致目标分组弹窗打不开、`state.groups[target]` 为 `undefined` 并抛错——已改成 `() => moveSelected()`，且 `moveSelected` 只接受真实存在的分组 key；`smoke` 新增「按钮会打开目标分组弹窗 / 取消不报错」两条断言（直接调用函数测不出这个 bug）。Danbooru 搜索抽屉加宽到 `min(820px,94vw)`（`db-wide`），缩略图改用 sample 图（`large_file_url`，`danbooru:search` 新增 `thumb` 字段）并固定 300px 高、`auto-fill` 网格，详情大图放宽到 60vh，解决 150px 预览放大后模糊的问题。
- **2026-11-16 本轮（批量移动修复）**：选择集里存的是 tag 对象，但 `moveSelected`/`deleteSelected` 按 `{group, tag}` 去读 `item.tag.folder`，导致 `Cannot read properties of undefined (reading 'folder')`；新增 `selectedEntries()` 从词库反查所属分组，批量移动/删除恢复；`smoke` 新增「批量移动不报错 / 生效」两条断言。
- **2026-11-16 本轮（批量操作性能）**：批量移动原来是逐条 `images:move`（71 条 = 71 次 IPC），现改为一次 `images:move-many`；批量删除同理 `images:trash-many`；操作完成后**先本地重绘 + toast**，再用 `persist({ render:false })` 后台落盘，避免「toast 已弹出、列表还没跟上」；移动按钮处理期间显示「移动中…」并禁用。
- **2026-11-16 本轮（逐级移动）**：移动词条改为**逐级级联**：第一个下拉只列顶层分类（画师/画面与风格/主体与场景/其他/自定义），选了才出现下一级，有几层出几个；olderTree() 递归构建，确定按钮在选中具体分组后才可用。
- **2026-11-16 本轮（分类可编辑）**：分类树改为**首次启动播种一次**（`data/.initialized` 标记），删除后不再被 `ensureCategory` 复活；删除父分类级联子分类并可撤回；拖拽分组 key 改为末段命名，修掉 `2D/2D/油画` 的重复拼接，并迁移折叠重复段、把旧 `2D/油画` 并回 `画师/油画`；移动词条改成「大分类 → 小分类」两级选择；新建分类弹窗打开即聚焦输入框。
- **2026-11-16 本轮（Danbooru 预览图）**：详情页新增「设为「画师名」预览图」——`danbooru:import` 在主进程校验分组/词条后，把缓存大图复制进该词条的 `images/<分组>/<画师>/`，文件名带画师名和时间戳，渲染层更新 `tag.folder` 并落库；按钮只在从词条菜单打开搜索时出现（否则不知道目标画师）。
- **2026-11-16 本轮（入库复用）**：新增 `commitImport()` 作为唯一入库入口，整串粘贴确认与 Danbooru 单个/整组/「按分类加入全部」都走同一个 `prompt:commit`（去重、artist 归一、中文补全只有一份实现）；`prompt:commit` 只在 `raw` 非空时写 `prompt_imports.json`，Danbooru 加词不再污染导入时间线。
- **2026-11-16 本轮（Danbooru 分类 + 翻译）**：详情页 tag 不再只进「当前分组」——`resolveDanbooruTargets` 先按 Danbooru 段落（画师/作品/角色）再走本地 `prompt:parse` 分类（如 `1girl → 人物与角色`、`black_gloves → 服装`），支持单个/整组/「按分类加入全部」；`dict:lookup` 批量取词库中文，详情页每个 tag 直接显示中文。
- **2026-11-16 本轮（Danbooru 网络）**：`Danbooru 返回 403` 是上一轮把 UA 换成浏览器 UA 导致的（Danbooru 会拦浏览器 UA），已恢复 `artist-string-manager`；`fetch failed` 属传输层，改成 Node fetch 优先、Electron `net.fetch`（Chromium 网络栈，继承系统代理）兜底，错误里带底层 `cause`（如 `UND_ERR_CONNECT_TIMEOUT` / `EAI_AGAIN`），搜索超时降到 12s。本机 DSH 环境访问 Danbooru 会超时/`EAI_AGAIN`，无法在这里做真实联网验证。
- **2026-11-16 本轮（Danbooru 详情）**：修图裂——CDN 不认 `file://` 的 referer，改为 `danbooru:image` 在主进程带 Referer/UA 下载并缓存到 `data/cache/danbooru`，渲染层用本地 file URL；搜索抽屉点卡片进详情（大图、提示词、画师/作品/角色/通用标签分组），标签可单个/整组加入当前分组，支持复制提示词与一键应用到生图。
- **2026-11-16 本轮（层级 + 下载 + 拖拽）**：修 `[hidden]` 被 `display:flex` 覆盖导致批量条常驻；工具栏收成「粘贴 / 导入 / 词典 / 排序 / ⋯」，批量/新增/粘贴整串进 ⋯ 菜单，批量条只在批量模式浮出；分组支持拖拽改父级/移到顶级（可撤回）；清理「自己当自己父级」的坏数据（画师下直接是 2D）；词典首次打开自动下载（无需导入）；新增 Danbooru 右侧抽屉搜索（词条菜单进入）。
- **2026-11-16 本轮（可用性 + 分层）**：修词典「点了没反应」——`renderDictPanel` 在全局抽屉（无标题关闭按钮）时仍给 `null.onclick` 赋值，已加 guard；批量模式补复选框、整卡点击、全选；侧栏分组改紫色系提高对比；生图 Key 保存后明确 toast（并验证落盘与不回传明文）；数据迁移会合并 `X/X`、`X（导入 N）`、旧分类名并去重（合并前留 `.before` 备份）；新增 `docs/LAYERS.md` 分层规范 + `scripts/check-layers.cjs`（DOM id/跨层引用）+ `scripts/smoke-renderer.cjs`（`npm run smoke`）。
- **2026-11-16 本轮（主色 + 组合 + 批量 + 撤回）**：主色改紫 `#8b7cf6`；组合按分组加 `<画师>` 标注并可一键应用到生图（去掉标记）；批量选择/移动/删除 + 10 步撤回；删除分组/词条图片进 `.trash`，撤回可恢复；修掉「词典点了没反应」——根因是上一版 `index.html` 删了 `#topmost-2` 但 renderer 还给它绑事件，init 抛 TypeError 导致后续按钮（含词典）全部没绑上；已删除该引用，并加了全局 error/unhandledrejection toast。
- **2026-11-16 本轮（结构改版）**：改为产品式顶栏 Tab + 三栏工作区；样式拆到 styles/，JS 里不再有视觉内联样式；模块切换从侧栏移到顶栏；窗口置顶收进顶栏。验证：`vm` 打桩（默认收起、加组合展开、CSS 变量几何、块视图、抽屉、模块切换）全过。
- **2026-11-16 本轮（细节修正）**：侧栏「整串与导入时间线」不再被 flex 撑高（`.sidebar .group-item` 改 `flex:0 0 auto`，行内仍 `flex:1`）；右侧组合默认收起、加组合自动展开（layout key 升到 `v2`，旧宽度偏好会重置）；模型补 V5；工具栏只留一个主色按钮，标题字号与工具栏/侧栏间距收紧。
- **未验证**：用户在真实桌面双击 exe/启动器是否正常打开、UI 实际视觉效果、真实 5.2 万条词典的导入耗时与观感。需要用户确认或截图。
- **未提交**：所有改动仍在工作区，尚未 commit。

## 7. 打桩验证脚本模板（可直接复用）

```js
const Module = require('module');
const path = require('path');
const fs = require('fs');
const os = require('os');
const orig = Module._load;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'asm-'));
const real = path.join(process.env.APPDATA || '', 'artist-string-manager', 'data');
if (fs.existsSync(real)) fs.cpSync(real, path.join(tmp, 'data'), { recursive: true });
const handlers = new Map();
const stub = {
  app: { getPath: () => tmp, isPackaged: true, setPath() {}, whenReady: () => Promise.resolve(), on() {}, quit() {}, requestSingleInstanceLock: () => true },
  BrowserWindow: class { constructor() { this.webContents = { on() {} }; } loadFile() {} },
  ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
  dialog: { showErrorBox() {}, showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) },
  shell: { openPath() {}, openExternal() {} },
  clipboard: { writeText() {}, readText: () => '' }
};
Module._load = function (request) { if (request === 'electron') return stub; return orig.apply(this, arguments); };
(async () => {
  require('./main.cjs');
  await new Promise(r => setTimeout(r, 500));
  const snap = await handlers.get('data:snapshot')();
  console.log(Object.keys(snap.groups).length);
  const parsed = await handlers.get('prompt:parse')(null, '-2::artist collaboration::, shu (arknights), masterpiece');
  console.log(parsed.entries.map(e => [e.text, e.suggested, e.zh]));
  process.exit(0);
})();
```

## 8. 对标 NovelAIPromptStudio：调研结果与路线

参考项目已抓源码核对（v2.0.8，GPL-3.0-only，Electron 43 + React 19 + Vite + `electron-builder`）：

| 能力 | 它怎么做 | 我们的现状 |
| --- | --- | --- |
| 词典 | `electron/data/dso-dictionary.json`（2.2MB）：`{tag: [中文主译名, 分类码 0–9]}`，52,475 条；由 DanbooruSearchOnline 的 `tags_enhanced.csv`（52,476 行）+ `tag_groups.json`（93 组，只在构建期用来推分类）生成，构建脚本写死上游 commit 与 SHA-256 | 内置约 400 条 `EXACT_DICT` + 词组组合翻译 |
| 分类着色 | 10 个分类 → CSS 变量，Tag 的英文**文字颜色**按分类变（`[data-tc="identity"]{--c:...}.tag .en{color:var(--c)}`），块标题有分类图例，悬停高亮同类 | 无 |
| 中文补全 | 输入 120ms 防抖 → IPC `dictionary.suggest`：对 52k 条做 O(n) 子串扫描（英文 tag 与中文译文都匹配），排序「完全相等 → 前缀 → 整词 → 其它」，取前 6；Tab 采用、含中文时默认选中第一条 | 导入确认里逐条下拉选分类 |
| 权重 | `1.2::tag ::`（闭合 `::` 前带空格），卡片只有小号数字；文本模式用 `.tx-hl .up/.down/.neg` 叠色表示权重档 | 卡片权重 pill，输出 `0.8::tag::` |
| 其他 | 词典页（批量改分类 / AI 重译）、Tag 缓存优先级、在线 Danbooru 兜底补画师/角色、从 PNG 读 NAI 元数据、图片库 | 无 |

关键发现：**词典自带分类**（`Identity / Body / Clothing / Action / Environment / Composition / StyleQuality / ArtistEra / Subject / Unsorted`），可以直接替换现在靠关键词打分猜分类的 `RULES`——「大词典」除了翻译，还能把自动分类从「猜」升级成「查表」。

### 已定顺序（2026-11-16 用户确认）

1. **大词典 + 着色 + 中文补全**——已落地（见 3.6）；下一步可做：词典页批量改分类、按分类图例、标签悬停高亮同类。
2. **块视图**——已落地（见 3.5），并补了块内词典抽屉与块级 `−10% / +10%`。下一步可做：多角色分节、块整体另存为分组。
3. **从 PNG 读 NAI 元数据**——已落地（见 3.7）。
4. **NAI 接口 / 生图 / 图片库**——已落地第一版（见 3.8）：连接设置、出图、画廊、删除。下一步：seed 锁定、提示词预设、img2img / vibe / inpaint，都留在 `gen:*` 与 `data/generate/` 里。

### 技术栈：不换 Tauri（已决定）

用户让评估是否换 Tauri，结论是**不换**：渲染层是原生 HTML/JS + 虚拟化列表，主进程还托着 5.2 万条词典，换 Tauri 要重做 IPC、重验 WebView2 下的 CSS，还要新搭 Rust/MSI 打包链；而 Windows 的完整性/ACL 坑这套已经解决。只有装包体积会小，对本地个人工具不值得。详见 `docs/ARCHITECTURE.md` 的「Why Electron (not Tauri)」。

### 许可状态

仓库已加 `LICENSE`（GPL-3.0-only），`app_electron/package.json` 也标了 `"license": "GPL-3.0-only"`。词典数据仍走「用户自行下载 + 导入」，仓库与发布包都不含 GPL 数据；以后若要内置，GPL 许可已经兼容，只需把数据一起打进 `extraResources` 并附上游 LICENSE。发布 exe 前记得把 `LICENSE` 一并放进发布目录。

## 9. 下一个会话建议开场

> 「继续 `画师串管理器` 项目。先读 `docs/HANDOFF.md` 第 0 节（分层 / 真相源 / 硬性规则）和 `docs/LAYERS.md`，再跑 `cd app_electron; npm run check; npm run smoke` 确认基线；然后按第 3 节现状继续。」

## 10. 一句话状态

词库模块（折叠分组、整串解析、自动分类、人工兜底、翻译、批量归类、整串留档、按分组样式的粘贴、粘贴≠保存、块视图、词典抽屉、PNG 元数据导入）已全部实现并通过语法检查与打桩验证；页面无流程条、左右栏可拖可收、词典为右侧抽屉；打包产物已修复 Windows 完整性级别问题；仓库为 GPL-3.0。**下一个模块是独立的 NAI 生图模块。**







































