# 接口：preload → 主进程 IPC 契约

- 接口 ID：IF-001
- 状态：`accepted`
- 版本：schemaVersion 1（基线见 `docs/baselines/ipc-contract.json`，捕获于 2026-11-30）
- 提供方：`app_react/electron/preload.ts` + `electron/main.ts` 与 `electron/ipc/**`
- 使用方：`app_react/src/**` 渲染层（含 `QuickApp` 小窗）
- 兼容性要求：**方法名、channel 名、参数顺序不得变更**；只允许新增方法或新增可选参数

## 用途与边界

渲染层唯一的能力出口。渲染层不接触 `node:fs`、不出网、不读环境变量——所有文件、网络、系统能力都经这里转给主进程。
桥本身**不做业务**：只转发与收窄，拒绝对外暴露 `ipcRenderer` 原始对象。

两个全局世界：

| 世界 | 挂载对象 | 用途 |
|---|---|---|
| 主窗 | `window.artistApp` | 主库窗口全部能力 |
| 小窗 | `window.artistQuickApp` | 词库小窗（与主窗共用同一套 `groups:save`） |

两个窗口都从同一个 `preload.ts` 装载，按窗口参数决定挂着哪些方法。

## 请求 / 输入

- channel 命名：`<领域>:<动作>`，领域用小写短词（`data` / `groups` / `sections` / `dict` / `gen` / `images` / `trash` / `window` / `ai` / `library` …）。
- 参数：原样转发为 handler 参数，顺序由基线固定。新增参数只能追加在末尾并给默认值。
- 路径参数一律是相对 `data/` 或绝对路径，**由主进程校验后**才可用于文件操作；不在 `data/` 内的写入要被拒绝。
- 事件：`ai:event` 是主进程 → 渲染层的单向推送，按 `sessionId + seq` 去重消费。

当前方法数：`invoke` 约 66 个（`ai:*` 14 个、`dict:*` / `gen:*` / `images:*` / `trash:*` / `dialog:*` 等）。

## 响应 / 输出

- 成功：直接返回数据（快照对象、数组、布尔、写入后的记录）。
- 列表类（历史、词典搜索）返回分页结构，由渲染层控制页大小。
- 不返回密钥：`gen:settings` 永不把 API Key 回传给渲染层。

## 错误语义

- handler 抛错 → `invoke` 的 Promise reject，`message` 为可读中文原因，渲染层据此提示。
- 路径越界、参数缺失、文件损坏 → reject，**不得静默返回空数据**（防止用空数据覆盖坏文件）。
- 写盘前先备份（`backupFile()` 惯例），备份失败则不写。

## 副作用

文件与目录：`data/**`、`data/generate/images/**`、`data/.trash/**`、`data/.backups/**`、`data/ai/**`。
窗口：新建/置顶/关闭（`window:*`）。
网络：仅主进程发起（NovelAI、词典下载、AI 服务）。

## 生命周期与超时

- IPC 注册在应用启动阶段完成；依赖 `rootDir` 的初始化必须挂 `app.whenReady()` 之后（见 `lessons/LES-0006.md`）。
- 长任务（生图流、词典下载、AI 会话）通过事件推送进度，不阻塞 `invoke` 返回值的语义。
- 窗口关闭时未完成的流要显式取消（`ai:cancel`）。

## 安全与权限

- 渲染层不持密钥；API Key 只在主进程内存与本地配置中。
- 所有用户选择的路径经 `dialog:*` 返回后再校验根目录，防止路径穿越。
- `contextIsolation` 开启，桥通过 `contextBridge.exposeInMainWorld` 暴露。

## 兼容性与迁移

- 改动前对比 `docs/baselines/ipc-contract.json`：方法名 / channel / 参数顺序任一变化都算破坏兼容，需在交付说明里写明并同步更新基线。
- 删除方法前先确认渲染层无调用点（`grep` 全量）。

## 契约测试

- `npm run smoke:data`（数据类通道）
- `npm run verify:ai`（`ai:*` 全部通道）
- `npm run verify:quick`（小窗使用的通道）
- 基线文件由脚本捕获，改动后重新生成并提交。

## 相关需求与 ADR

REQ-001（词库小窗共用同一套写盘路径）、ADR-0006。分层约束见 `docs/LAYERS.md`。
