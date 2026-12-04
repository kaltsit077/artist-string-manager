# 旧项目迁移审计报告（React + TS 重写前置）

> 本文是 `app_electron/` → `app_react/` 全应用重写开工前的**事实审计**，不包含任何产品代码改动。
> 所有事实于 2026-11-30 从本机真实代码与 `data/` 实测得出。重写决策见文末「既定决策」。

---

## 1. 执行摘要

| 项目 | 结论 |
| --- | --- |
| 审计对象 | `app_electron/`（Electron + 原生 HTML/JS，5893 行） |
| 目标 | `app_react/`（Electron + React + TypeScript + Vite） |
| 数据策略 | 新旧共用同一份 `data/`，格式严格兼容；旧版保留作回退 |
| IPC 契约 | **55 个通道，preload 调用与 main 注册完全一致，零遗漏**——必须原样保留 |
| 最大风险 | `main.cjs`（1004 行，含 `migrateSchema()`）TS 化时行为漂移，可能损坏 692 条词条与图片 |
| 首要动作 | 先建立行为基准与备份/回滚，再动代码；纯模块先转、main 最后转 |
| 首版功能 | 三个手动输入框（画师串/质量词/场景内容）+ 两种输出模式 + NAI 基础参数 |
| 去重审计 | 已完成，见 `docs/DEDUP_AUDIT.md`：代码重复 6 组（TS 迁移后处理）；数据重复极少（仅 1 条同名异属性 + 6 个孤立图片目录待确认），全程只读未删改 |

---

## 2. 模块清单与依赖图

### 2.1 代码规模（实测行数）

| 文件 | 行数 | 层 | 迁移顺序 |
| --- | ---: | --- | --- |
| `renderer.js` | 2885 | UI（183 个顶层函数） | 用 React 组件重写 |
| `main.cjs` | 1004 | 系统层（IPC/数据/迁移/窗口） | **最后**，风险最大 |
| `prompt-parser.cjs` | 1107 | 纯逻辑（分类/翻译规则） | 第一批 |
| `tag-dictionary.cjs` | 220 | 纯逻辑（词典解析/检索） | 第一批 |
| `nai-api.cjs` | 157 | 纯逻辑（NAI 请求/ZIP 解包） | 第一批 |
| `png-metadata.cjs` | 98 | 纯逻辑（PNG tEXt 读取） | 第一批 |
| `translation-service.cjs` | 20 | 纯逻辑（Google 翻译请求） | 第一批 |
| `quick-palette.js` | 247 | UI（独立置顶小窗） | 与 renderer 同期 |
| `preload.cjs` | 53 | 能力桥 | 契约保持，改 TS 类型 |
| `quick-preload.cjs` | 9 | 能力桥 | 同上 |
| `prune-locales.cjs` | 39 | 构建脚本 | 最后 |
| `index.html` | 54 | DOM 壳 | 由 React 挂载点替代 |
| **合计** | **5893** | | |

### 2.2 依赖图（实测 require 关系）

```
main.cjs  ──require──>  prompt-parser.cjs
          ├──require──>  tag-dictionary.cjs
          ├──require──>  png-metadata.cjs
          ├──require──>  nai-api.cjs
          └──require──>  translation-service.cjs

纯模块之间：无互相依赖（单向、干净）
renderer.js / quick-palette.js：只通过 window.artistApp / window.artistQuickApp 调 IPC，不直接接触 Node
preload.cjs / quick-preload.cjs：contextBridge 收窄 IPC
```

**迁移含义**：纯模块是叶子节点，可独立 TS 化并单独对照测试；`main.cjs` 是唯一的汇合点，必须最后转。

---

## 3. IPC 接口契约全表（55 个通道）

> 实测：`preload.cjs` 调用的通道集合 == `main.cjs` 注册的通道集合（55/55）。
> `window.artistApp` 的方法名与 payload 形状在重写中**不得改变**——这是新旧版本共用数据的接口保证。

### 3.1 数据与分组（6）
| 通道 | 方向 | 说明 |
| --- | --- | --- |
| `data:snapshot` | main→UI | 返回 `{groups, rootDir, migrated, sections}` |
| `groups:save` | UI→main | 传完整 groups，`normalize()`+`save()`，返回 snapshot |
| `sections:save` | UI→main | 传目录数组 `[{key,label}]`，写 `sections.json`，返回 snapshot |
| `quick:groups-save` | 小窗→main | 校验 sender 必须是 quickPaletteWin，传 groups |
| `groups:delete` | UI→main | 删分组，图片进回收站 |
| `store:root` | UI→main | 返回数据根目录绝对路径 |

### 3.2 图片（10）
`images:files`、`images:import`、`images:first`、`images:set-preview`、`images:clear`、`images:move`、`images:move-many`、`images:trash`、`images:trash-many`、`trash:restore`
> 关键约束：所有路径都相对 `data/` 根，main 侧做 `startsWith(imageRoot())` 校验；`images:trash` 用 rename 到 `.trash/`，不是删除。

### 3.3 系统 / 对话框 / 文件（11）
`dialog:import`、`dialog:export`、`dialog:open-folder`、`dialog:open-link`、`clipboard:write`、`clipboard:read`、`window:topmost`、`window:quick-open`、`window:quick-topmost`、`png:read`、`prompt:read-file`

### 3.4 组合历史（2）
`history:load`、`history:save` → `artist_combo_history.json`

### 3.5 提示词（3）
`prompt:parse`（纯解析，不做 IO）、`prompt:commit`（唯一写入管线）、`prompt:imports`（导入历史）

### 3.6 词典 / Danbooru（9）
`dict:status`、`dict:lookup`、`dict:search`、`dict:download`、`dict:urls`、`dict:import`、`danbooru:search`、`danbooru:image`、`danbooru:import`

### 3.7 翻译与译名维护（6）
`prompt:translate`、`translation:status`、`translation:save`、`translation:google`、`notes:retranslate`、`notes:undo`
> `notes:retranslate` / `notes:undo` 是新增的备份撤回型 IPC，迁移时要保持备份文件命名规则 `artist_group_tags.json.notes-<stamp>.bak` 与"只还原 note"的语义。

### 3.8 生图（8）
`gen:options`、`gen:settings`、`gen:save`、`gen:test`、`gen:history`、`gen:open-folder`、`gen:run`、`gen:delete`
> `gen:settings` 只返回脱敏视图（`hasKey` + 尾号），API Key 不跨 IPC；`gen:run` 返回 `{record, total}`。

---

## 4. 数据结构与字段（实测于本机 `data/`）

### 4.1 文件清单

| 文件 | 结构 | 实测规模 |
| --- | --- | --- |
| `artist_group_tags.json` | `{ [groupName]: Group }` | 21 个分组 |
| `sections.json` | `[{key,label}]` | 4 个目录 |
| `artist_combo_history.json` | 数组 | 当前不存在（首次生成） |
| `prompt_imports.json` | 数组 | 108 条导入记录 |
| `translation-settings.json` | `{provider, apiKey}` | apiKey 用 safeStorage 加密的 base64 |
| `generate/settings.json` | `{apiKey, model, endpoint}` | 当前存在 |
| `generate/history.json` | 数组 | 当前不存在 |
| `dictionary.json` | `{schema, source, entries}` | 用户导入，不随包分发 |
| `.initialized` | 时间戳文本 | 分类只 seed 一次的标记 |

### 4.2 Group 对象字段并集（必须保持）
```
category, dir, label, layout, parent, prefix, section, sort_mode, suffix, tags
```
- 子分组：`key = 父/子`，带 `parent` + `label`；`dir` 独立保留（移动分组不搬图片）
- `section`：顶级分组的目录归属 key，指向 `sections.json` 的 `key`
- `category: true` 标记词库分类；`layout: 'cards' | 'compact'`

### 4.3 Tag 对象字段并集（必须保持）
```
text, weight, display_name, note, link, folder, preview_file, labels, uses, favorite
```
- `weight` 数值 `-10..10`；`labels` 字符串数组；`folder` 相对路径
- `uses` = 点击「＋组合」成功次数；`favorite` = 我的偏好

### 4.4 生图 record（从代码推断，需基准样本）
`gen:run` 写入 `generate/history.json`，URL 由 `genHistoryWithUrls()` 注入 `images[].url`（`file://`）。

---

## 5. 现有功能清单（迁移验收基准）

| 模块 | 功能 | 验收方式 |
| --- | --- | --- |
| 词库 | 分组树（可自定义目录/归属/拖动/改名/删除/撤回） | 新旧打开同一 data，侧栏结构一致 |
| 词库 | 词条 CRUD、收藏、使用次数、图片管理、缩略图预览 | 对照测试 |
| 导入 | 粘贴整串/画师串/质量词三种模式、块视图、翻译补全 | 用同一段提示词跑新旧，比对 commit 结果 |
| 词典 | 52k Danbooru 词典检索、批量修正译名+撤回 | 用真实 dictionary.json 比对搜索结果 |
| 搜索 | 统一搜索（词/组合/留档）、完整路径、跳转 | 同一关键词比对命中集 |
| 组合 | 组合面板、拖动排序、分段/扁平输出、记录组合 | 同一组合比对输出字符串 |
| 生图 | 文生图、参数、历史、连接测试 | 比对 `buildPayload()` 输出 JSON |
| 小窗 | 提示词小窗（置顶、浏览、复制） | 手工对照 |
| 迁移 | `migrateSchema()` 的全部改名/合并/归档规则 | **用 data 副本跑，比对输出 JSON 完全一致** |

---

## 6. 迁移风险登记册

| # | 风险 | 等级 | 缓解措施 |
| --- | --- | --- | --- |
| R1 | TS 化时"顺手优化"业务逻辑，导致行为漂移 | 高 | **第一阶段只做等价迁移**，禁止改分类/排序/字段/默认值/迁移规则 |
| R2 | 新旧共用 data，新版自动保存/迁移后旧版读不了 | **最高** | 启动前+迁移前自动备份；data 结构版本号；迁移失败中止；原子写入 |
| R3 | 三输入框的词库联动分类边界不清 | 中 | 不锁死分类：画师框默认画师组、质量词框默认画质/画风/光照、场景框默认角色/服装/动作/背景，全部允许切换 |
| R4 | 输出模式细节未定义 | 中 | 第一版保守：空框跳过、权重原样、分段保留换行、合并统一逗号、不去重、不自动分类、不改权重 |
| R5 | smoke 不足以证明重写成功 | 高 | 四层测试 + 新旧行为对照测试（见 §7） |
| R6 | `main.cjs` 的 `migrateSchema()` 损坏真实数据 | **最高** | 最后转；在 data 副本上跑；逐条比对；保留旧版回退 |
| R7 | 55 个 IPC 通道某个签名漂移 | 中 | 通道集合与 payload 形状列为契约测试，禁止改名 |
| R8 | API Key / Token 泄露 | 中 | `gen:settings` 脱敏契约保持；密钥仍走 safeStorage / `translation-settings.json`，不进仓库 |

---

## 7. 行为基准与测试策略（开工前必须先建立）

### 7.1 四个必备基准
1. **数据基准**：把当前 `data/` 完整复制一份到 `data/.audit-baseline/`（不入 git），作为"黄金样本"。
2. **输出基准**：记录 `prompt-parser` 对一组固定提示词的 `parsePrompt()` 结果；记录 `nai-api.buildPayload()` 对一组固定参数的 JSON 输出。
3. **文件基准**：记录 `dictionary.json` 上一组查询词的 `search()` 结果；记录 `png-metadata.extract()` 对一个样本 PNG 的结果。
4. **IPC 基准**：记录 55 个通道的调用/返回样例（尤其 `data:snapshot`、`groups:save`、`gen:run`）。

### 7.2 四层测试
| 层级 | 检查内容 |
| --- | --- |
| 单元 | parser / dictionary / nai-api / png-metadata 纯函数，与基准结果逐字段比对 |
| 数据 | 新旧版本读写同一份 data 副本，产出 JSON 字节级一致 |
| 集成 | IPC、文件操作、原子写入、备份回滚 |
| UI | 三输入框、词库选择面板、两种输出模式、NAI 参数 |

### 7.3 数据安全硬要求（写入实现清单）
- 启动前自动备份 `data/`；迁移前再次备份
- 数据结构版本号（如 `schemaVersion`），不兼容时明确报错并中止
- 所有 JSON 写入走"临时文件 → rename"的原子写入（现有 `writeJsonFile()` 已实现，迁移时保留）
- 迁移失败自动中止，不写半截数据

---

## 8. 既定决策与阶段计划

### 8.1 既定决策（grill-me 已确认）
1. Electron + React + TypeScript + Vite；全应用一次性重写
2. 新项目 `app_react/`，旧版 `app_electron/` 完整保留作回退
3. 新旧共用 `data/`，但必须具备备份和迁移保护
4. 主进程与纯模块**全部 TS 化**（不是只重写 UI）
5. 纯模块先转、main 最后转；每转一个做行为对照
6. 生图首版：三个手动输入框（画师串/质量词/场景内容），手动输入 + 每个框"从词库选"按钮（默认分类但不锁死）；输出两种模式：分段 / 合并一行，顺序固定；NAI 基础参数保留

### 8.2 新增硬性约束（采纳评估意见 + 去重要求）
7. 迁移期间**不允许擅自修改原有业务逻辑**（等价迁移优先）
8. 每个模块迁移完成后**立即进行行为对照测试**
9. 任何数据结构修改都必须有备份和回滚机制
10. 三输入框**不执行自动分类、自动去重、自动修改权重**
11. 新版必须逐项通过旧版功能验收，才能正式替代旧版

**代码去重约束（TS 迁移之后才可执行）**
12. 代码去重必须在「TS 等价迁移 + 行为对照测试」**之后**进行；迁移阶段禁止顺手去重
13. 公共模块统一到 `app_react/src/shared/`（工具函数、文件读写、数据读写、API 请求、错误处理、类型定义）
14. **不过度抽象**：只为真实重复（≥2 处相同逻辑）建模块；语义不同但形似的代码（如 `weight` vs `cleanWeight`）先显式定义行为再决定是否统一

**数据去重约束（最后执行，全程可回滚）**
15. 数据去重**先报告、后执行**：依据 `docs/DEDUP_AUDIT.md`，任何删除/合并须有用户逐项确认
16. 区分完全重复 / 同名异属性 / 跨分类重复三类，合并规则必须显式写明
17. 删除前检查 `parent`/`section`/`folder`/组合历史等关联引用，防止悬空
18. 执行前自动备份到 `data/.dedup-backups/<timestamp>/`，提供完整回滚；写入走原子操作

### 8.3 阶段计划（含去重阶段，顺序不可颠倒）
| 阶段 | 内容 | 完成标准 |
| --- | --- | --- |
| 1 | 建立迁移基准：备份旧项目与 data、整理模块接口、记录行为、建立样本；**代码/数据去重审计**（见 `DEDUP_AUDIT.md`） | 四份基准齐备可复现；两份审计报告完成 |
| 2 | 搭建 React + TS + Vite：`app_react/`、主进程编译配置、IPC 桥接、应用窗口 | 空壳应用可启动 |
| 3 | 纯模块 TS 化（parser→dictionary→nai-api→png-metadata→translation-service） | 每模块单元对照通过 |
| 4 | main.cjs TS 化：IPC/文件/数据迁移/回收站/窗口 | 真实 data 副本读写一致，55 通道对齐 |
| 5 | 第一个 React 功能：三输入框 + 词库选择 + 两种输出 + NAI 参数 + 生成 | UI 测试通过 |
| 6 | 逐步追平旧版功能，最后才考虑参考项目高级功能 | §5 功能清单逐项验收 |
| **7** | **代码去重**：抽取 C1–C6 公共模块（见 `DEDUP_AUDIT.md §2`） | 每次抽取后单元 + 行为对照通过 |
| **8** | **回归测试**：全量重跑四层测试 + 新旧行为对照 | 无功能退化 |
| **9** | **数据去重**：先报告 → 用户确认 D1 与孤立目录 → 备份 → 执行 → 完整性验证（见 `DEDUP_AUDIT.md §3/§4`） | 无数据丢失、无新增断链、可完整回滚 |

> 每个阶段都应有可运行、可测试的版本；不要求全部完成才能运行。
> 去重严格在阶段 7–9，不得提前到迁移阶段。

---

## 9. 参考项目框架调研（附）

`https://github.com/2786886095/novelai-image-desktop`（Langbai NovelAI Studio）：
- **桌面端**：Electron + React + TypeScript + Vite（`vite.config.ts`、`tsconfig.json`、`tsconfig.electron.json`）
- **移动端**：Flutter
- 主进程也用 TS（有独立 `tsconfig.electron.json`），这与我们"全部转 TS"的决策一致
- 功能广度远超当前项目（漫画生成器、角色参考预设库、灵感胶囊、酒馆对话、MCP 工具等），属于长期演进目标，不在首版范围

---

## 10. 开工前检查清单

- [x] 完整备份 `app_electron/` 与 `data/`（含隐藏文件）→ `_migration-backup/20261130-134112/`，2496/2496 文件、234/234 数据文件（115,825,703 字节）一致；跳过可再生成的 851M `data/cache`
- [x] 建立 `data/.audit-baseline/` 黄金样本 → 6 个核心文件 + `SHA256SUMS.txt`，已验证 git 忽略
- [x] 记录 4 类行为基准（parser / buildPayload / dict.search / png-metadata）→ `docs/baselines/module-baseline.json` + 采集脚本 `scripts/capture-baseline.cjs` + 对照说明 `docs/baselines/README.md`
- [x] 记录 55 通道契约样例 → `docs/baselines/ipc-contract.json` + 采集脚本 `scripts/capture-ipc-contract.cjs`；实测 53 主窗方法 + 5 小窗方法覆盖 55/55 通道，零遗漏零多余
- [x] 确认 `writeJsonFile()` 原子写入（tmp → rename）在 TS 迁移中原样保留
- [x] 确认 `migrateSchema()` 有独立对照测试 → 阶段 4 完成：新旧源码 17/17 一致（含真实 21 分组样本，只读内存执行）
- [x] 确认本机 Electron 旧进程已退出（2026-11-30 13:43 实测无 electron.exe）
- [x] 已阅读 `docs/DEDUP_AUDIT.md`，确认代码去重在阶段 7、数据去重在阶段 9 执行
- [ ] 确认 D1（`subsurface_scattering` 跨分类同名）与 6 个孤立图片目录的处置意见（**可推迟到阶段 9**，不阻塞开工）

> 阶段 1 基准建立已完成（除 `migrateSchema()` 对照测试属阶段 4、D1 处置可推迟）。

---

## 11. 阶段执行记录

### 阶段 2（完成）
- `app_react/` 骨架：Vite 6 + React 18 + TS 5.7；主进程独立 `tsconfig.electron.json`（CommonJS → `dist-electron/`）
- 最小窗口 + 单实例锁 + `store:root`，与旧版共用 `../data`
- `npm run typecheck`、`npm run build` 通过，空壳可启动

### 阶段 3（完成，2026-11-30）
- 5 个纯模块等价迁移到 `app_react/electron/lib/*.ts`：`prompt-parser`、`tag-dictionary`、`nai-api`、`png-metadata`、`translation-service`
- 迁移纪律：常量词典与函数体逐字保留；仅 `require`→`import`、`module.exports`→`export`、参数补类型（动态结构显式 `any`，类型精化留到阶段 7 之后），未做任何业务逻辑"优化"
- 编译产物 `dist-electron/lib/*.js`（CommonJS），阶段 4 的 `main.ts` 可直接引用，无需新增 tsconfig
- 行为对照脚本 `app_react/scripts/verify-baseline.cjs`：**117/117 项实时逐字段一致**（parser 54 / nai 14 / dict 37 / png 6 / translation 6）；`module-baseline.json` 基准复现**逐字段 PASS**
- `npm run typecheck`、`npm run build` 通过
- 留档：`docs/baselines/react-module-baseline.json`
- 覆盖要点：parser 含 groups/dict 注入、常量与正则；nai 含 ZIP store/deflate 解析与参数 clamp；dict 含 CSV/JSON 解析、GB18030 回退、序列化；png 含无提示词抛错；translation 含 HTTP 错误与条数不符

### 阶段 4（完成，2026-11-30）
- `electron/main.ts`：`main.cjs` 981 行单文件等价迁移，保留全部注释与逻辑；仅 import、路径常量（`__dirname` → `app_react/dist-electron`）、参数类型
- `electron/preload.ts`（53）+ `electron/quick-preload.ts`（5）= 58 方法；与 `docs/baselines/ipc-contract.json` 逐项一致，**55/55 通道，零遗漏零多余**
- 小窗资源 `quick-palette.html/js` + `styles/*` 复制到 `quick/`，脚本未改（仍走 `window.artistQuickApp` 的 5 个方法）
- 新增 `ARTIST_DATA_DIR`（默认不生效）用于副本测试/便携；未设置时与旧版路径行为完全一致
- `migrateSchema / normalize / migrateGroupSections` 对照 **17/17**（16 条合成用例 + 真实 21 分组黄金样本）：用 `Module._compile` 加载**旧源码**与**新编译产物**，electron stub 使 `whenReady` 永不 resolve，全程不写盘
- 数据副本冒烟 **14/14**：55 通道注册、`store:root` / `data:snapshot` / `prompt:parse` / `prompt:translate` / `groups:save` / `sections:save` 等往返、无 `.tmp` 残留、真实 `data/` 三个核心 JSON 哈希不变
- 静态检查：`node --check` 全部产物通过；`dist/index.html`、`quick/quick-palette.html` 就位
- 脚本：`verify-ipc-contract.cjs`、`compare-normalize.cjs`、`smoke-data.cjs`；`npm run verify` 串联全跑
- 未做：GUI 真机启动与界面联调（属阶段 5/6；当前渲染层仍是阶段 2 空壳）

### 阶段 5（完成，2026-11-30）
- React 三输入框页面：画师串 / 质量词 / 场景内容，各自「从词库选」（默认分类可切换、组内多选、权重原样带入）
- 输出两种模式：分段（保留换行）/ 合并（段内换行与段间统一逗号）；顺序固定 画师 → 质量 → 场景，空框跳过、**不去重、不改权重**
- NAI 参数：模型 / 尺寸 / 采样器 / 步数 / CFG / 种子 / 数量 / 负向词；API Key 保存（`genSave` 脱敏视图）与连接测试
- 生成与历史：`genRun` 结果展示、最近 12 条历史、删除、打开图片目录
- 文件：`src/App.tsx`、`components/{PromptField,LibraryPicker,GenParams,GenResult}.tsx`、`lib/format.ts`、`types.d.ts`、`styles.css`
- 验证：`npm run typecheck` + `npm run build` 通过；**GUI 真机冒烟 5/5**（data 副本 + 真实 Electron 42.11.18）：preload 54 方法、三输入框、输出预览/参数/生成按钮渲染
- 首版简化：词库选择器仅当前分组多选（跨组留阶段 6）；尚未接旧版完整词库管理 / 组合面板 / 导入 / 词典页面

### 阶段 6（完成，2026-11-30）
- 页面结构：`App.tsx` 五页签（生图 / 词库 / 组合 / 导入 / 词典），`store/library.tsx` 统一词库状态（内存先改 → `groups:save` 落盘 → 取 snapshot 回填）
- 词库：目录树（`group.section` + `group.parent` 数据驱动、拖拽归目录/改父子）、分组增删改/改名连带子键、词条卡片与紧凑双视图、排序/收藏/使用次数、跨组统一搜索（含组合记录）、跨组多选 + 批量移动/复制/删除、图片缩略与清理、批量修正译名 + 单组撤回、整串块视图覆盖/另存
- 组合：当前组合按分类分组、上下调序、分隔符、带分类与纯提示词两种复制、发送到生图、组合记录存取、块视图（块间拖词条、整块 ×0.9/×1.1、词典加词、文本/块互转）
- 导入：三模式（整串/画师/质量词）、PNG/TXT/JSON 拖放与选择、剪贴板、解析确认表（可改目标分组/权重/中文）、匹配项加入组合、最近导入回填
- 词典：检索 + 用结果建组 + 临时组合复制 + 下载/导入/镜像地址 + Google 翻译设置；Danbooru 在线图库按分类整组加入、设为词条预览图
- 关键修复：输入框右键菜单（撤销/剪切/复制/粘贴/全选）在 React 版重建，粘贴走 `clipboard:read`，受控组件用原生 setter + input 事件回写，回归了阶段 0 的原问题
- 纯逻辑抽到 `src/lib/domain.ts`（目录树/排序/格式/匹配/组合输出/块模型），无 DOM 依赖，为阶段 7 代码去重提供唯一实现
- 验证：`npm run typecheck`、`npm run build` 通过；**GUI 真机冒烟 20/20 PASS**（data 副本 + Electron 42.11.18）：五页签、目录树 4 目录 / 20 行 / 11 卡片、右键菜单与粘贴写回、选择器 optgroup、导入解析 + 入库写盘、新建分组写盘并在树上可见、统一搜索、词条右键菜单、词典已载入
- 回归：阶段 3 对照 117/117、阶段 4 契约 55/55 + 数据内核 17/17 + 副本冒烟 14/14 全部仍 PASS；真实 `data/` 三个核心 JSON 哈希与阶段 1 基线一致
- 保留差异：小窗仍是复制过来的原生 `quick/`（5 个方法，行为一致，未重写为 React）；组合列表调序用按钮而非拖拽；Danbooru 详情页做了轻量化（不展示大图元数据表）

### 阶段 7（完成，2026-11-30）
- 主进程：新增 `electron/lib/text-key.ts`，`prompt-parser` / `tag-dictionary` 的文本 key 收敛为一份（各自保留原导出名）；新增 `readJsonArray()`，`history:load` / `readGenHistory` / `readImports` 三处重复 try/catch 合并
- 渲染层：复制动作收敛到 store `copyText()`（原 7 处）；`flattenGroupRows` / `comboGroups` / `dictResultsToTags` 统一到 `lib/domain.ts`；整组复制合并为 `copyGroupBy()`；删除死代码 `buildGroupFromDict`、`emptyPost`
- CSS：313 条规则 / 21 组完全相同声明 → 283 条 / 2 组（保留 `flex:1` 与等宽字体两处语义差异），产物 CSS 25.63KB → 24.4KB
- 明确边界：跨进程（渲染层 ESM / 主进程 CJS）各自保留一份文本 key 与权重 clamp，理由是共享会改变 `rootDir` 与产物路径，风险大于收益；小窗原生脚本继续独立
- 验证：117/117、55/55、17/17、14/14 全绿；GUI 冒烟扩到 **22/22**（新增词库/生图布局尺寸守卫）；真实 `data/` 哈希不变；去重前后五个页签截图逐字节一致
- 报告：`docs/PHASE7_DEDUP_REPORT.md`
- 遗留发现（未改）：`loadGenSettings()` 在「文件存在但 model 为空」时回退 4-5-full、文件缺失时回退 5-full，属历史不一致，留阶段 8 决策

> 阶段 7 完成。下一步阶段 8（全量回归 + 新旧对照），随后阶段 9（数据去重）。
### 体验升级（2026-11-30，阶段 8 中段插入的需求批次）
- 主题：固定浅色青绿（`styles.css` 变量层整体换肤，分类色调亮）。
- 预览图：悬停大图 / 左键缩略图条更换（写 `preview_file`，并修正 React 版此前误用 `display_name` 的首选字段）/ 右键 `showItemInFolder` 定位文件。
- 画师预览图搜索（补回旧版 `tagMenu` 的 danbooru 入口）：词条右键按 `isArtistGroup` 二选一 —— 画师「搜索该画师的作品」（剥 `artist:` 前缀、空格转 `_`，切到词典页自动搜，详情页「设为「<词条>」预览图」走 `danbooru:import` + `reload` + 缩略图缓存失效）/ 非画师「在 Danbooru 标签词典中查找」（左栏词典预填检索）。意图用 `DictIntent`（含 `at` 时间戳）单次消费，切回页签不重跑。
- 生图：Effort 档位（`applyEffort` 纯函数，语义对齐参考实现；不动 `buildPayload`，117 项等价零漂移）、历史分组（`gen:save-history`，组清单存 generate/settings.json）、回填、种子快捷、大图预览翻页、通用读图回填（NAI/A1111）、基础 img2img（image/strength/noise，无图路径逐字节一致）。
- 新增 IPC 4 通道（EXTENSIONS 登记）+ `png:read` 签名修订（旧版不转发路径参数，属缺陷修复，契约脚本 SIGNATURE_OVERRIDES 处理）。
- 验证：verify 全绿（117/59修订/17/14 + effort 7 + i2i 6），GUI 冒烟 42/42（新增画师/非画师右键入口 4 项）；真实 `data/` 仅 `uses` 字段有使用痕迹（用户操作），其余哈希不变。
- 顺带修：`npm run smoke:gui` 原来直接调 `electron`（本机 `node_modules/electron` 无 dist、且 shell 带 `ELECTRON_RUN_AS_NODE=1` 会退化成 Node 去下载二进制），改为 `scripts/run-smoke.cjs` 自动定位二进制并清理环境变量。

### 视觉与交互对齐（2026-11-30 第二批）
- 基准：用 `scripts/shot-legacy.cjs`（CDP + `--remote-debugging-port`，不改旧版代码）采集旧版真实界面 `docs/screenshots/legacy/*.png`，对照后确认差异集中在「组合栏消失」「导入繁琐」「密度与按钮不统一」。
- 决策：配色保留浅色青绿，不回到旧版深色炭黑；只对齐排版/密度/控件体系（用户确认）。
- 控件体系：`styles.css` 顶部建立完整令牌（底面三层、文字三级、主色五档、圆角/阴影/控件高度梯度），`primary/ghost/danger/small/mini/icon-button` 统一尺寸与状态；删除「hover 一律描青边」规则。
- 组合：`ComboView`（独立页签）→ `ComboDrawer`（全局右侧抽屉，`Alt+C`、可拖宽 320–760、Esc 收起、宽屏挤压/窄屏覆盖），补回旧版「整组加入」；页签由 5 个减为 4 个。
- 导入：进入自动读剪贴板（非空不覆盖）+ 工具栏「粘贴并匹配」+ 全局 `Ctrl+Shift+V`；新增 `PasteMatchPanel`（分类分块 chip、库内匹配卡片带缩略图可取消、未匹配折叠、复制匹配/去入库确认/加入组合），对应旧版 `openPasteMatch` 的一次性路径。
- 缩略图：`lib/thumbs.ts` 增加已解析结果缓存，消除切页签时的首帧空图闪烁与重复请求。
- 截图链路：`scripts/shot-new.cjs` 用 CDP 替代在本机报 `UnknownVizError` 的 `win.capturePage()`；`scripts/screenshot.cjs` 同步改为 CDP 并新增抽屉/粘贴匹配两张。
- 验证：`npm run verify` 全绿（117/55/17/14 + effort 7 + i2i 6）；GUI 冒烟 46 项全 PASS，新增「组合抽屉呼出」「页签数 4」「Alt+C 切换」「进入导入页自动读剪贴板」「粘贴匹配面板分块与按钮」。测完后把系统剪贴板还原，避免污染用户内容。
- 过程中修掉的测试缺陷：悬停大图断言分两次求值定位元素，缩略图异步加载间隙里元素会短暂消失导致偶发失败 → 改为同一次求值内「找图 + 派发」并延长等待。

### 文本显示收敛（2026-12-01）
- 目标：文本只承载信息，不做讲解；卡面回到旧版「一卡一名」。
- 卡片（`TagCard`）：纵向「缩略图 + 说明 + 提示词 + 已用 N 次」改为**横向索引条**（38px 缩略图 + 名称 + 右侧操作），卡面只显示名称（`display_name || text`）；权重仅 ≠1 时以角标出现，收藏仅已收藏时显示小星；卡内三个常显按钮改为「＋」常显 + 「⋯」（同右键菜单），其余操作走右键。
- 紧凑视图：去掉中文说明与「×N」，只留名称。
- 文案：导入页模式卡 3 段说明 → 单行短标签（整串/画师/质量词 + 6 字提示，`min-height 92px → 40px`）；删除导入页标题下的散文段与确认页长句；生图输出占位与底部说明缩短；词典状态由「已载入 N 条 · 文件名 · 时间」改为「N 条 · 日期」，两个空态改「输入关键词 / 无匹配」；组合抽屉空态、分隔符提示、复制按钮、输出占位一并缩短。
- 验证：`npm run verify` 全绿（117/55/14 + 7 + 6）；GUI 冒烟 46 项全 PASS，新增「卡片只显示名称（无提示词/说明/使用次数）」守卫，词典状态断言改为 `N 条` 形态；新增 `docs/screenshots/library-compact.png`。
