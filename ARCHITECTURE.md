# ARCHITECTURE.md — 架构总览（索引层）

> **权威详版是 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)**（560 行，逐条记录行为与实现契约）。本页只做三件事：给 AI 一个加载地图、给模块一个索引表、把架构约束指到唯一出处。
> 两处冲突时以 `docs/ARCHITECTURE.md` 与代码为准，本页视为过期并当场修正。为什么不在根目录另存一份详版：见 ADR-0006。

## 1. 架构状态

- 当前架构状态：Electron 主进程 + React 渲染层，本地 JSON 持久化；无服务端、无云同步 `[CONFIRMED]`
- 最近核对代码日期：2026-12-13（本次落地时核对 `app_react/src`、`app_react/electron`、`app_react/package.json`）`[CONFIRMED]`
- 架构决策者：用户；AI 只提 ADR 提案

## 2. 系统概览

```text
[React 渲染层 src/**]
      |  window.artistApp / window.artistQuickApp（窄接口）
      v
[preload.ts 桥]  —— 只做转发与收窄，无业务逻辑
      |
      v
[主进程 electron/main.ts + electron/ipc/**]
      |  路径校验、备份、窗口与系统能力
      v
[data/  JSON + 图片]        [外部：NovelAI API / Danbooru 词典 / AI 服务]
```

- 渲染层不出网、不碰 `node:fs`；所有文件与网络操作在主进程。`[CONFIRMED]` 见 `docs/LAYERS.md`
- 两个窗口（主窗 + 词库小窗）共用同一套 `preload.ts` 与 `groups:save`，写盘后由主进程广播 `library:changed` 让另一端静默重读。`[CONFIRMED]`

## 3. 模块索引

| 模块 ID | 名称 | 职责 | 代码入口 | 详版 |
|---|---|---|---|---|
| MOD-001 | 主进程壳层 | 窗口、菜单、生命周期、`data/` 路径与迁移、备份 | `electron/main.ts` | `docs/ARCHITECTURE.md`「Runtime」「Persistence contract」 |
| MOD-002 | IPC 与桥 | 收窄对外方法、校验参数、事件推送 | `electron/preload.ts`、`electron/ipc/**` | [`docs/interfaces/preload-ipc.md`](docs/interfaces/preload-ipc.md) |
| MOD-003 | 提示词解析（纯模块） | 分类、权重语法、拆词、组合输出 | `electron/lib/prompt-parser.ts` | 「Prompt import」「Combination output」 |
| MOD-004 | 词典 | 词典导入、规范化、检索与联想来源 | `electron/lib/tag-dictionary.ts`、`components/dict/` | 「Dictionary」「提示词联想的来源」 |
| MOD-005 | 生图 | NovelAI 请求、流式、参数、历史与版本线 | `electron/lib/nai-api.ts`、`nai-stream.ts`、`components/gen/` | 「Generation module (NovelAI)」「历史与版本线」 |
| MOD-006 | 词库 | 分组 / 目录 / 词条 / 组合词 / 目标分组选择 | `components/library/`、`store/library.tsx`、`lib/domain.ts` | 「写入词库的目标分组」 |
| MOD-007 | 图片区与卡片 | Scene 几何 + paintScene 绘制、漫画卡 / 文字卡片、导出 | `components/comic/`（`scene.ts` / `paint.ts` / `render.ts` / `CanvasStage.tsx`） | 「图片区渲染：Scene（纯几何）+ paintScene（唯一绘制入口）」 |
| MOD-008 | 图片工具 | 非破坏性裁剪矩形 + 文字图层 | `lib/image-edit.ts`、`components/comic/` | 「图片工具（裁剪 + 文字，一份文档）」 |
| MOD-009 | 自由画布 | 模块窗口的布局、拖动、缩放、记忆 | `components/canvas/`、`lib/canvas-layout.ts` | 「自由画布不自己动」 |
| MOD-010 | AI 创作助手 | 会话、模型、密钥、事件流（网络与落盘全在主进程） | `electron/ipc/ai.ts`、`electron/lib/ai/`、`store/ai.tsx`、`components/ai/` | 「AI 创作助手（阶段 1）」 |
| MOD-011 | 样式系统 | 品牌令牌、层级阶梯、各模块样式 | `src/styles/**`（`tokens.css` 为唯一令牌源） | 「Styles」「浮层层级：一张阶梯」 |

模块的职责 / 非职责 / 不变量若要单独成文，用 [`docs/templates/MODULE_TEMPLATE.md`](docs/templates/MODULE_TEMPLATE.md) 在 `docs/architecture/` 下新建 `MOD-NNN-*.md`，并在上表补链接。**只有当某个模块的契约已经装不进详版章节时才拆**，避免同一份职责描述写两遍。

## 4. 架构约束

- **分层**：main（系统层）→ 纯模块（domain）→ preload（桥）→ renderer（UI）→ styles（样式），禁止跨层。细则 [`docs/LAYERS.md`](docs/LAYERS.md)。
- **依赖方向**：`electron/lib` 除 ipc 外不 import `electron` / `node:fs`（注入 `fetcher` / `safeStorage` 以便单测）；渲染层只依赖 `window.artistApp`。
- **单一实现**：权重语法、拆词、分组选项、图片几何、浮层层级、历史删除判定各自只有一份实现；新增同类逻辑先扩展既有那处。
- **状态管理**：渲染层用 React state + 两个 store（`store/library.tsx`、`store/ai.tsx`）；页签是 keep-alive，切页只改显隐不卸载。
- **数据所有权**：`data/` 的读写只在主进程；渲染层拿到的是快照与窄接口返回值。
- **错误处理**：IPC 抛出的错误带可读原因；不吞异常，不用空数据覆盖坏文件（先备份）。
- **扩展点**：新增画布模块加 `CanvasModuleId`；新增 IPC 走 `preload.ts` + 主进程校验。

## 5. 关键数据流

核心链路（触发 → 处理 → 落盘 → 可观察结果）在详版里成章，本页只给入口：

1. **粘贴入库** → 「Prompt import」「Paste entries」「Paste matching」
2. **生图** → 「Generation module (NovelAI)」→ `data/generate/history.json` + `generate/images/`
3. **生成 → 归档** → 「生成 → 归档：一次动作完成拆分、建卡、关联与预览」
4. **删除 → 回收站** → 「历史：删除图片（单张 + 批量）」+ 「Undo and trash」
5. **词库写入** → 「Single write path」+「写入词库的目标分组」
6. **导出** → `render.ts` 的 canvas 绘制，与预览共用 `paintScene`

## 6. 架构变更

改模块边界、依赖方向、关键技术选型、持久化模型或公共接口时，先写 ADR 提案放 `docs/decisions/`，在 [`DECISIONS.md`](DECISIONS.md) 登记，批准后再动代码。局部实现调整不需要 ADR。
