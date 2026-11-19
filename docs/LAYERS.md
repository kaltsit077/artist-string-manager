# 分层规范（强制）

每一层只做自己的事，**禁止跨层写代码**。`cd app_electron && npm run check` 会跑 `scripts/check-layers.cjs`，静态拦截越界引用和「JS 引用了不存在的 DOM id」。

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
| 分类/段落/权重规则、翻译 | `prompt-parser.cjs` |
| 词典解析与检索 | `tag-dictionary.cjs` |
| NAI 模型/采样器/尺寸/请求载荷 | `nai-api.cjs` |
| 在线翻译请求/批量限制 | `translation-service.cjs` |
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
cd app_electron
npm run check        # 语法 + 分层/DOM 校验
```
