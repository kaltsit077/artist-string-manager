# 阶段 7：代码去重执行报告

> 执行时间：2026-11-30。范围：`app_react/`（React + TS 版）。
> 旧版 `app_electron/` 保持只读，作为行为回退基线，不参与去重。
> 前置条件：阶段 3–6 已完成，117/117 模块对照、55/55 IPC 契约、17/17 数据内核、14/14 副本冒烟、20 项 GUI 冒烟全绿。

---

## 1. 结论

| 项 | 去重前 | 去重后 | 说明 |
| --- | --- | --- | --- |
| 文本规范化实现（单进程内） | 2 份（parser / dictionary） | **1 份** | 新增 `electron/lib/text-key.ts`，两边各自保留原导出名 |
| JSON 数组读取 try/catch | 3 处逐字重复 | **1 个 `readJsonArray()`** | `history:load` / `readGenHistory` / `readImports` |
| 渲染层「复制到剪贴板」 | 7 处各自处理空值与报错 | **1 个 `copyText()`** | 集中在 `store/library.tsx` |
| 目录树摊平 | 2 份（组件内 + 无） | **1 个 `flattenGroupRows()`** | 移入 `lib/domain.ts` |
| 组合按分类分组 | 2 份（组件内 + domain） | **1 个 `comboGroups()`** | ComboView 改为复用 |
| 整组复制 | 2 份（顶栏 / 右键菜单） | **1 个 `copyGroupBy()`** | — |
| 词典结果 → 词条 | 2 份（DictPanel 死代码 + DictView 内联） | **1 个 `dictResultsToTags()`** | 同时删除未使用的 `buildGroupFromDict` |
| CSS 规则 / 完全相同声明组 | 313 / 21 | **283 / 2** | 产物 CSS 25.63KB → 24.4KB |
| 死代码 | `buildGroupFromDict`、`emptyPost` | 已删除 | 均无引用 |

---

## 2. 逐项处理

### C1 文本规范化 key（高优先级）

原实现三处逐字相同：`renderer.js:normKey`、`prompt-parser.cjs:normalizeTextKey`、`tag-dictionary.cjs:normalizeKey`。

- 新增 `electron/lib/text-key.ts`：唯一实现 `normalizeTextKey()` + 别名 `normalizeKey`。
- `prompt-parser.ts` / `tag-dictionary.ts` 删除本地实现，改为 `import` 后继续按原名导出，导出面与调用点零改动。
- 渲染层 `src/lib/domain.ts:normKey` 保留：渲染层与主进程是两个独立构建产物（Vite ESM / tsc CommonJS），强行共享会让 `rootDir` 与产物路径变化，风险大于收益。**结论：每个进程内唯一，跨进程各一份，属于构建边界而非重复代码。**

### C2 输入框右键菜单

React 版只有一个 `components/ui/InputContextMenu.tsx`（主窗）。小窗 `quick/quick-palette.js` 仍是原生实现，未重写为 React——这是上一阶段记录的有意保留差异，将在阶段 8 回归后单独评估。

### C3 权重 clamp（同名不同义）

- `src/lib/domain.ts:cleanWeight`：非法输入回退 **1**（UI 写入口径）。
- `electron/main.ts:cleanWeight`：非法输入回退 **1**，与 UI 一致。
- 旧 `renderer.js:weight(NaN)` 返回 `NaN` 的历史行为**不再保留**：React 版所有权重输入都走 `cleanWeight`，避免把 `NaN` 写进 JSON。
- 结论：**显式统一为「非法值 → 1」并在 UI 与主进程两侧各保留一份**（跨进程边界，理由同 C1）。

### C4 分组筛选

`topLevelGroups` / `unsectionedGroups` / `categoryOptions` / `folderRows` 已全部集中在 `domain.ts`，各自条件不同、按谓词区分，不再有组件内重写。新增 `flattenGroupRows` 供下拉框使用。

### C5 分组名显示

`groupLabel(groups, name)` 唯一实现；小窗仍用自己的 `displayGroup`（原生脚本，见 C2）。

### C6 分组 CRUD

React 版只有一套 store action（`createGroup` / `renameGroup` / `deleteGroup` / `moveGroup`）。删除分组会连带子键、图片进回收站、组合引用同步、支持撤回，均由 `store/library.tsx` 统一处理；小窗仍是简化实现（独立进程内 UI），列为阶段 8 的观察项。

### CSS 合并

- 合并为选择器列表的规则：等宽省略号（picker-text/tag-card-text/combo-text）、图片铺满、muted 小字、danger 色、两端对齐、标题字号、小间距 flex、列布局、hover 背景、树标签省略号等。
- 保留两处「同声明不同语义」：`flex: 1`（`.grow` / `.key-row input` / `.section-row .section-label`）与等宽字体（`.be-name` / `.review-text`），避免过度抽象。

---

## 3. 验证

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | PASS |
| `npm run build` | PASS |
| 纯模块行为对照 | **117/117 PASS**，基准复现逐字段一致 |
| IPC 契约 | **55/55 PASS** |
| 数据内核（migrateSchema/normalize） | **17/17 PASS** |
| 数据副本冒烟 | **14/14 PASS** |
| GUI 真机冒烟 | **22/22 PASS**（新增 2 项布局守卫） |
| 真实 `data/` 核心 JSON 哈希 | 与阶段 1 基线一致 |
| 去重前后截图 | 布局尺寸一致（侧栏 248px、卡片区 1238px、生图三栏 607/501/330），PNG 逐字节相同 |

新增的布局守卫（防 CSS 合并把整页 flex 打散）：
- 词库：侧栏 200–320px、卡片区 > 窗口 60%、工具栏贴顶；
- 生图：三栏均 > 260px、操作区高度 < 80px、按钮高度 < 60px。

---

## 4. 过程记录与遗留

- 批量合并 CSS 时，第一版脚本用「合并选择器后删除原规则」的字符串替换，因被删规则是合并选择器的**后缀**而误删相邻规则，导致 17 条规则串行。已改为**结构化解析 + 行首锚点**修复，并补了布局断言；最终产物与去重前截图逐字节一致。
- 发现一处历史不一致（**未修改**，留待阶段 8 决策）：`loadGenSettings()` 在配置文件存在但 `model` 为空时回退 `nai-diffusion-4-5-full`，文件缺失时回退 `nai-diffusion-5-full`。
- 小窗（`quick/`）与主窗仍有各自的输入菜单/分组简化逻辑，属原生脚本与 React 的边界，阶段 8 统一评估是否值得重写。

> 阶段 7 完成。下一步：阶段 8 回归（全量 + 新旧对照），随后阶段 9 数据去重（先报告、再确认、后执行）。
