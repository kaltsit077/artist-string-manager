# ADR-0006：词库小窗 = 词库本体（复用 `LibraryModule`）

- 状态：`accepted`
- 日期：2026-12
- 提出者：AI（提案）/ 用户（要求「坞里点词库要能开成独立小窗」）
- 批准者：用户
- 相关需求：REQ-001
- 取代/被取代：取代此前画布上的 `library` 模块窗口与 `quick-palette` 独立页面（后者已删除）

## 背景与问题

画布上原本有一个词库模块窗口，另有一个独立的 `quick-palette`（`quick/quick-palette.html` + `quick-preload.ts` + 自己的 CSS）。两者都在展示词条，但列表实现、写盘路径、联想规则各一套：

- 改一处显示逻辑要改两处，且两处会逐渐不一致。
- 两条写盘路径（`groups:save` 与 quick 自己的通道），并发写同一份 JSON 有丢失风险。
- 词库窗口挤在画布布局里，用户想要的是「置顶、独立、能边出图边查」。

## 决策驱动因素

- 约束：单一实现原则；`data/` 写入只在主进程。
- 质量属性：小窗与主窗看到的词库必须实时一致。
- 成本：复用比重写便宜得多。

## 候选方案

### 方案 A：给 `quick-palette` 补功能，做成完整词库
- 优点：小窗独立，结构简单。
- 缺点：第二套列表 / 第二套 preload / 第二条写盘路径，全部要长期同步。
- 风险：两份数据视图漂移，用户看到「主窗删了词条、小窗还在」。

### 方案 B：小窗加载同一个渲染入口，只是窗口参数不同
- 优点：一套列表、一套 preload、一条写盘路径。
- 缺点：`src/main.tsx` 要按启动参数分流。
- 风险：两个窗口同时写同一份数据——需要广播与静默重读。

## 决策

采用方案 B：

- 主进程用 `loadFile(dist/index.html, { query: { quick: '1' } })` 开小窗（dev 用 `${VITE_DEV_URL}?quick=1`）。
- `src/main.tsx` 读参数分流到 `src/QuickApp.tsx`（`LibraryProvider` + `LibraryModule` + 置顶栏），共用 `preload.ts` 与 `groups:save`。
- 写盘后由主进程 `broadcastLibrary(event.sender)` 推 `library:changed`，`store/library.tsx` 订阅后**静默重读**（写方自己不收）。
- 置顶按 `event.sender` 的窗口处理（`window:topmost`），不另开 `window:quick-topmost`。

同时删除：画布上的 `library` 模块（`CanvasModuleId` 已删该项）、顶栏「小窗」按钮、词库页「打开小窗」按钮。旧布局读回时把 `dict` / `library` 当未知模块丢弃。

## 后果

- 正面：词库只有一份实现；小窗与主窗实时一致；不再有第二条写盘路径。
- 负面：`main.tsx` 多一个分流点；两个窗口的置顶行为需要按 sender 区分。
- 需同步：`docs/ARCHITECTURE.md`「生图页的词库入口」「词库小窗 = 词库本体」、`AGENTS.md`。

## 验证与回顾

- 验证：`npm run verify:quick`（词库小窗回归）；一窗改词条，另一窗应自动刷新。
- 回顾触发：若将来需要「小窗只显示某一段的候选词」，在 `LibraryModule` 上加参数，不要再开第二套列表。
