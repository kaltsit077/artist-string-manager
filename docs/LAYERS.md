# 分层规范（强制）

每一层只做自己的事，**禁止跨层写代码**。仓库现在只有一个实现：`app_react/`（Electron 主进程 + React 渲染层）。旧的 `app_electron/` 与它的 `scripts/check-layers.cjs` 已删除，本文下半部分的对照表只作历史参考；现在由 `npm run typecheck`、`npm run build` 和 `electron/preload.ts` 收窄的 IPC 白名单共同守住边界。

## 层级与职责

| 层 | 文件 | 可以做 | 禁止 |
| --- | --- | --- | --- | --- |
| 系统层 | `main.cjs` | 窗口、IPC、文件系统、路径校验、数据规范化/迁移、剪贴板、外链 | DOM、界面文案与布局、解析/翻译算法 |
| 纯逻辑层 | `prompt-parser.cjs`、`tag-dictionary.cjs`、`png-metadata.cjs`、`nai-api.cjs`、`translation-service.cjs` | 纯函数、文本/字节处理、结构转换；`nai-api`、`translation-service` 允许网络请求 | `electron`、`node:fs`、DOM、localStorage |
| 能力桥 | `preload.cjs` | 把 main 的 IPC 收窄成 `window.artistApp` | 业务逻辑、DOM |
| 渲染层 | `renderer.js` | UI 状态、DOM、事件，只调 `window.artistApp` | `require`、fs/path/网络、重复实现解析/翻译/权重算法 |
| 样式层 | `styles/*.css` | 全部视觉样式、CSS 变量 | 被 JS 覆盖视觉样式（JS 只允许 `style.setProperty` 写几何变量） |

## 真相源（Single Source of Truth）

| 内容 | 唯一来源 |
| --- | --- |
| 数据文件、路径、迁移、图片回收站 | `main.cjs` |
| 目录列表（运行时）`sections.json`、分组归属 `group.section` | `main.cjs`（`sections:*` IPC + `migrateGroupSections`） |
| 目录初始默认值、分类/段落/权重规则、翻译 | `prompt-parser.cjs`（`DEFAULT_SECTIONS` / `CATEGORY_TREE`） |
| 词典解析与检索 | `tag-dictionary.cjs` |
| NAI 模型/采样器/尺寸/请求载荷 | `nai-api.cjs` |
| 在线翻译请求/批量限制 | `translation-service.cjs` |
| 批量译名修正与备份撤回 | `main.cjs` 的 `notes:retranslate` / `notes:undo` |
| UI 状态（当前分组、组合、模块、批量选择） | `renderer.js` |
| 颜色、间距、分类色 | `styles/tokens.css` |
| 组合输出格式 | `renderer.js` 的 `getOutput()` / `comboPrompt()` |

新增同类逻辑时，先找上表对应位置扩展，**不要复制一份**。

## 新功能的落位顺序

1. 数据/文件/IPC：`main.cjs` + `preload.cjs`（只新增窄方法）
2. 解析/翻译/网络：新建纯模块，不依赖 electron/fs/DOM
3. 界面/交互：`renderer.js`，只调 `window.artistApp`
4. 样式：`styles/`，优先用 `tokens.css` 的变量
5. 新增 DOM id：先在 `index.html` 定义，或确认由 renderer 的模板创建；`check-layers` 会校验

## 提交前

```powershell
cd app_react
npm run typecheck    # 渲染层 + 主进程两套 tsconfig
npm run build
```

## React 版（`app_react/`）分层对应

| 层 | 旧版 | React 版 |
| --- | --- | --- |
| 渲染层 | `app_electron/renderer.js` | `src/components/**` + `src/App.tsx`（页签） |
| 纯领域逻辑 | 混在 `renderer.js` | `src/lib/domain.ts`（目录树 / 排序 / 格式 / 匹配 / 组合输出 / 块模型） |
| UI 状态 | `state` 全局对象 | `src/store/library.tsx`（Context + useReducer 式显式更新） |
| 主进程 | `app_electron/main.cjs` | `electron/main.ts`（981 行等价迁移） |
| 桥接 | `preload.cjs` / `quick-preload.cjs` | `electron/preload.ts`（主窗与词库小窗共用，小窗无独立 preload） |

约束不变：组件只调 `window.artistApp`；解析 / 翻译 / 权重 / 文件路径仍然只在主进程或 `electron/lib/*` 实现，渲染层不重复实现。

## React 版（`app_react/`）分层对应

| 层 | 旧版 | React 版 |
| --- | --- | --- |
| 渲染层 | `app_electron/renderer.js` | `src/components/**` + `src/App.tsx`（页签） |
| 纯领域逻辑 | 混在 `renderer.js` | `src/lib/domain.ts`（目录树 / 排序 / 格式 / 匹配 / 组合输出 / 块模型） |
| UI 状态 | `state` 全局对象 | `src/store/library.tsx`（Context + useReducer 式显式更新） |
| 主进程 | `app_electron/main.cjs` | `electron/main.ts`（981 行等价迁移） |
| 桥接 | `preload.cjs` / `quick-preload.cjs` | `electron/preload.ts`（主窗与词库小窗共用，小窗无独立 preload） |

约束不变：组件只调 `window.artistApp`；解析 / 翻译 / 权重 / 文件路径仍然只在主进程或 `electron/lib/*` 实现，渲染层不重复实现。
