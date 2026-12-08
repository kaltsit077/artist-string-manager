# 阶段 4 迁移映射（main.cjs → main.ts）

> 只读梳理结果，2026-11-30。源：`app_electron/main.cjs`（981 行有效代码）。
> 目标：`app_react/electron/main.ts`，**单文件等价迁移**，不拆分、不重构；代码去重留到阶段 7。

## 1. 外部依赖映射

| 旧 `require` | 新 `import` |
| --- | --- |
| `./prompt-parser.cjs` | `./lib/prompt-parser` |
| `./tag-dictionary.cjs` | `./lib/tag-dictionary` |
| `./png-metadata.cjs` | `./lib/png-metadata` |
| `./nai-api.cjs` | `./lib/nai-api` |
| `./translation-service.cjs` | `./lib/translation-service` |

## 2. 数据内核函数（阶段 4 对照重点）

| 函数 | 作用 | 副作用 |
| --- | --- | --- |
| `safeName(s, max)` | 文件名安全化（md5 截断） | 纯 |
| `uniqueDir(parent, base)` | 目录去重 | 读 fs |
| `normalizeLabels(labels)` | 标签去重 | 纯 |
| `ensureCategory(key)` | 补齐内置分类 | 改 groups / migrated |
| `mergeGroups(target, source)` | 合并分组、词条去重 | 改 groups / migrated |
| `migrateSchema(seed)` | 全部旧结构迁移规则 | 改 groups / migrated |
| `normalize(seed)` | 字段补齐、排序/权重/目录/译名 | 改 groups / migrated |
| `normalizeSections(value)` | 目录合法化 | 纯（返回新数组） |
| `migrateGroupSections()` | 顶级分组补 section、清断链 | 改 groups / migrated |

> 对照方法见 `app_react/scripts/compare-normalize.cjs`：用 `Module._compile` 在内存中加载**旧 main.cjs 原源码**与**新 dist-electron/main.js**，各自注入测试钩子读取模块级 `groups`/`migrated`，喂同一批 groups 后比对；全程不触发 `app.whenReady`，不读写磁盘。

## 3. 55 个 IPC 通道（与 `docs/baselines/ipc-contract.json` 对齐）

| 分组 | 通道 |
| --- | --- |
| 数据与分组（6） | `data:snapshot` `groups:save` `sections:save` `quick:groups-save` `groups:delete` `store:root` |
| 图片（10） | `images:files` `images:import` `images:first` `images:set-preview` `images:clear` `images:move` `images:move-many` `images:trash` `images:trash-many` `trash:restore` |
| 系统/对话框/文件（11） | `dialog:import` `dialog:export` `dialog:open-folder` `dialog:open-link` `clipboard:write` `clipboard:read` `window:topmost` `window:quick-open` `window:quick-topmost` `png:read` `prompt:read-file` |
| 组合历史（2） | `history:load` `history:save` |
| 提示词（3） | `prompt:parse` `prompt:commit` `prompt:imports` |
| 词典/Danbooru（9） | `dict:status` `dict:lookup` `dict:search` `dict:download` `dict:urls` `dict:import` `danbooru:search` `danbooru:image` `danbooru:import` |
| 翻译/译名（6） | `prompt:translate` `translation:status` `translation:save` `translation:google` `notes:retranslate` `notes:undo` |
| 生图（8） | `gen:options` `gen:settings` `gen:save` `gen:test` `gen:history` `gen:open-folder` `gen:run` `gen:delete` |

## 4. 路径适配（`__dirname` 从 `app_electron/` 变为 `app_react/dist-electron/`）

| 用途 | 旧 | 新 |
| --- | --- | --- |
| 项目根 | `path.resolve(__dirname, '..')` | `path.resolve(__dirname, '..', '..')` |
| 数据根 | `项目根/data` | `项目根/data`（与旧版共用） |
| 渲染层页面 | `__dirname/index.html` | `path.join(__dirname, '..', 'dist', 'index.html')` |
| 主窗 preload | `__dirname/preload.cjs` | `__dirname/preload.js` |
| 小窗页面 | `__dirname/quick-palette.html` | `path.join(__dirname, '..', 'quick', 'quick-palette.html')` |
| 小窗 preload | `__dirname/quick-preload.cjs` | `__dirname/quick-preload.js` |

小窗静态资源（`quick-palette.html` / `quick-palette.js` / `styles/tokens.css` / `styles/quick-palette.css`）原样复制到 `app_react/quick/`，不改脚本（仍只走 `window.artistQuickApp`）。

## 5. 已知不一致（逐字保留，禁止"顺手修正"）

1. `genSettings` 初值与 `loadGenSettings` catch 分支为 `nai-diffusion-5-full`，而读文件时 `raw.model || 'nai-diffusion-4-5-full'`——既有行为，保持。
2. `images:clear` 对任意 `rel` 直接 `rm -rf`（仅校验前缀），旧行为，保持。
3. `groups:save` 不做 payload 大小校验（仅小窗通道校验 20MB），保持。
4. `prompt:commit` 的 `mode` 只做白名单归一，不参与写库分支，保持。

## 6. 验收

- 55/55 通道注册且签名一致（脚本比对）。
- `migrateSchema/normalize` 对合成用例 + 真实基线样本零差异。
- data 副本启动：窗口加载、`data:snapshot` 结构正确、写入原子；真实 data 哈希不变。
