# app_react — React + TypeScript 迁移版

> 这是仓库唯一的实现。旧的原生 JS 版 `app_electron/` 已于 2026-12-05 移除，数据仍用根目录 `../data/`，格式未变。
> 分组/目录/子文件夹的行为契约见 [`../docs/GROUPING.md`](../docs/GROUPING.md)；文件该放哪、`data/` 与图片目录怎么落盘见 [`../docs/REPO-STRUCTURE.md`](../docs/REPO-STRUCTURE.md)。

## 状态

- [x] Vite + React 18 + TypeScript 构建配置
- [x] 主进程独立 TS 编译（`tsconfig.electron.json` → `dist-electron/`）
- [x] 最小窗口 + 单实例锁
- [x] preload 桥接：主窗与小窗共用一份 `preload.ts`（小窗加载同一渲染入口 `?quick=1`）
- [x] 阶段 3：纯模块 TS 化（`electron/lib/` 5 个模块，117 项行为对照 + 基准复现全部通过）
- [x] 阶段 4：main.cjs 完整迁移（55 通道、数据内核对照 17/17、副本冒烟 14/14）
- [x] 阶段 5：生图页面（自定义分段输入、词库带入、分段/合并输出、NAI 参数、生成与历史、GUI 冒烟）
- [x] 阶段 6：追平旧版功能（5 页签：生图 / 词库 / 组合 / 导入 / 词典，GUI 冒烟 20/20）
- [x] 阶段 7：代码去重（文本 key / JSON 读取 / 复制动作 / 树摊平 / 组合分组 / CSS 规则合并，回归全绿，GUI 22/22）

## 阶段 3 产出

| 模块 | 源文件（旧） | 新文件 | 编译产物 |
| --- | --- | --- | --- |
| 提示词解析 | `app_electron/prompt-parser.cjs` | `electron/lib/prompt-parser.ts` | `dist-electron/lib/prompt-parser.js` |
| 词典 | `app_electron/tag-dictionary.cjs` | `electron/lib/tag-dictionary.ts` | `dist-electron/lib/tag-dictionary.js` |
| 生图 API | `app_electron/nai-api.cjs` | `electron/lib/nai-api.ts` | `dist-electron/lib/nai-api.js` |
| PNG 元数据 | `app_electron/png-metadata.cjs` | `electron/lib/png-metadata.ts` | `dist-electron/lib/png-metadata.js` |
| 翻译 | `app_electron/translation-service.cjs` | `electron/lib/translation-service.ts` | `dist-electron/lib/translation-service.js` |

迁移纪律：常量词典与函数体逐字保留，仅 `require`→`import`、`module.exports`→`export`、参数补类型（动态结构暂用 `any`，类型精化留到阶段 7 之后）。

```bash
npm run baseline   # 新旧纯模块逐字段对照（需先 npm run build）
npm run verify     # 日常验证：类型检查 + 词条身份/去重单测（不启动 GUI、不写 data）
npm run verify:full # 完整回归：build + 117 基线 + 契约 + 数据冒烟 + 生图/代理/自由画布
node scripts/e2e-dissolve.cjs  # 删除文件夹两条路径 + 撤回（临时库，不动 data）
```

对照脚本 `scripts/verify-baseline.cjs` 同时加载旧 `.cjs` 与新 `.js`，覆盖 117 组固定输入，并复现 `docs/baselines/module-baseline.json`。

## 阶段 4 产出

- `electron/main.ts`：`main.cjs` 981 行等价迁移（单文件、结构不变、注释保留），仅适配 `__dirname` 变化
- `electron/preload.ts`：主窗方法（迁移期另有 `quick-preload.ts`，已于 2026-12 小窗并入词库后删除）
- 新增 `ARTIST_DATA_DIR` 环境变量（**仅测试/便携用**；未设置时完全沿用项目根 `/data`）

```bash
npm run verify:ipc         # 55 通道契约比对
npm run compare:normalize  # migrateSchema/normalize 新旧源码对照（含真实样本，只读）
npm run smoke:data         # data 副本启动 + 关键 IPC 往返 + 真实 data 哈希守卫
npm run verify:full        # build + 以上全部（含阶段 3 对照）
```

验证基线（2026-11-30）：契约 55/55、数据内核 17/17、副本冒烟 14/14，真实 `data/` 哈希未变。

## 阶段 5 产出

| 文件 | 作用 |
| --- | --- |
| `src/App.tsx` | 页面编排、IPC 调用、状态与生成流程 |
| `src/components/gen/PromptSegments.tsx` | 提示词输入：默认一整框；从光标处拆块、改名、拖动手柄排序、并入相邻段、逐段启停、整段存入词库、存/取分段预设，随内容自增高，拼接顺序 = 界面顺序 |
| `src/components/ui/TagSuggestTextarea.tsx` | 打字时按当前词条片段跨全库联想，↑↓ 选择、Enter/Tab 带入、Esc 关闭 |
| `src/components/library/LibraryPicker.tsx` | 词库抽屉：默认分类可切换、组内多选、权重原样 |
| `src/components/gen/GenParams.tsx` | 参数表单：按模块输出（账户/模型/风格/提示词/参考/分辨率/种子/高级采样/批量/参考图），画布每个窗口复用同一套控件 |
| `src/components/gen/AccountPanel.tsx` | 多账户增删改切（官方 Token / 第三方中转 Token）+ 中转独立接口地址与可选图片接口地址 + 代理方式（跟随系统/直连/HTTP/SOCKS5/自定义）+ 测试连接与 Anlas 刷新 |
| `src/components/gen/GenResult.tsx` | 生成结果网格与最近历史：多图记录右键可「删除这张图片」（单图只留「移入回收站」，两者是同一件事） |
| `src/components/history/HistoryView.tsx` | 历史生图页：分页缩略图 + 元数据弹层；卡片右上角可删这一张图（单图记录整条进回收站） |
| `src/lib/gen-history.ts` | 删一张图的唯一实现：同时摘 `files` / `params.seeds` / 界面的 `images`，多图把文件挪进 `.trash`，单图整条置 `trashed` |
| `src/lib/format.ts` | 输出拼接纯函数（分段顺序即拼接顺序、空段跳过、不去重、不改权重；兼容旧三框数据） |
| `src/types.d.ts` | `window.artistApp` 类型声明 |

输出规则：新用户先看到一个完整输入框，需要单独调整画师串时才拆成多块；**分段顺序就是发送顺序**；**分段**模式按段换行，**合并**模式把段内换行与段间统一成逗号。块名与结构可存成预设（`settings.json#promptSegmentPresets`）随时切回，打字时直接在框内从词库联想带入词条。每段头部有「启用」勾选：停用的段不拼进提示词、不计入词条数，正文保留，勾回即恢复（存在 `promptSegments[].enabled`）。段头的书签按钮可把整段存入词库：画师分组按词条拆开（自动去掉 `artist:` 前缀，分组自己补），其他分组整段存成一条，同名重复跳过。不管拆成几段，最终都拼成一条提示词发给 NAI。

GUI 真机冒烟（data 副本 + Electron 42.11.18）：

```bash
npm run smoke:gui    # 自动找可用 Electron 二进制、清理 ELECTRON_RUN_AS_NODE/NODE_OPTIONS
# 等价手工命令（需先 build）：
ARTIST_DATA_DIR=.scratch/gui-xxx \
  ../app_electron/node_modules/electron/dist/electron.exe scripts/gui-smoke.cjs
```

结果：preload 62 个方法、自由画布窗口、分段输入、图片预览/生成按钮全部渲染。

## 体验升级（2026-11-30）

- **主题**：固定浅色青绿（白底 + `#0d9488` accent），分类色调亮适配浅底；不留暗色切换。
- **预览图三交互**（`TagCard`）：悬停 300ms 浮出 380px 大图；左键弹缩略图条（`images:list`，点选写 `preview_file` + 「从磁盘导入」）；右键 `shell.showItemInFolder` 定位文件。首选字段修正为 `preview_file`（此前误用 `display_name`）。
- **画师预览图搜索**（补回旧版 `tagMenu` 的 danbooru 入口）：词条右键按分组类型二选一 —— 画师分组「搜索该画师的作品」→ 切到词典页，Danbooru 面板自动搜（`artist:` 前缀剥掉、空格转 `_`）并在详情页给「设为「<词条>」预览图」（走 `danbooru:import` 后 `reload` + 缩略图缓存失效）；非画师「在 Danbooru 标签词典中查找」→ 左栏词典预填并检索释义。意图由 `App.tsx` 的 `DictIntent`（含 `at` 时间戳）单次消费，切回页签不会重跑。
- **Danbooru 网络通道**：`danbooru:search` 只走 Electron `net.fetch`（继承系统代理），不再回退 Node fetch；保留原 `artist-string-manager` UA（浏览器 UA 会被 Cloudflare Challenge 拦成 403）。实测本机 `net.fetch` 约 1.4s 返回 200，Node 直连超时。
- **生图页：只有自由画布**（经典三栏已移除）。顶部常驻操作条放「文生图 / 图生图 / 增强」+ 恢复图片参数 + 复制提示词 + 分段/合并切换 + 生成；下方是画布：账户/模型/风格/提示词/参考与高级/分辨率/种子/高级采样/批量与费用/参考图/收藏图片/图片预览/历史/词库/词典共 15 个模块，可拖动、八向缩放、折叠/最小化/最大化/关闭、对齐吸附、网格落位、画布平移缩放、模块坞点选或拖放、四种布局预设。「图片预览」替换旧「输出预览」，按生成图原始宽高比自动调整窗口并完整显示；旧布局会自动迁移。布局存 `generate/settings.json#canvasLayout`，规则在纯函数 `lib/canvas-layout.ts`，由 `npm run verify:canvas` 守卫。词库选择器改为无遮罩右侧栏，左侧仍可操作，词条行带预览图。原「可折叠模块工作台」连同 `lib/workbench.ts`、`verify-workbench` 一并删除，布局只由画布负责。
- **账户与代理**（对照参考项目账户条）：左栏顶部「生成账户」下拉 + 「＋账户管理」，支持多账户增删改切、当前账户 Key 脱敏展示、Anlas 余额/到期、测试连接刷新订阅信息；账户分「官方 Token / 第三方中转 Token」两类，中转账户各自保存 API 根地址与可选的图片接口地址（生图走图片地址，订阅/余额仍走 API 地址；未填图片地址即沿用 API 地址），地址可点「从后台链接提取」从剪贴板取站点域名，保存时自动补 `https://` 并去掉尾部斜杠；代理支持自动跟随系统/VPN、直连、手动 HTTP/SOCKS5、自定义地址，用独立 Electron session 设置，不影响 Danbooru 等其它请求。生图请求从 Node fetch 改走注入的 Electron `net.fetch` 链路（国内网络必需），连接失败提示带代理排查建议；`npm run verify:proxy` 守卫注入行为。
  - 回填修正：强度/噪声/步数的 0 值用 `numericBackfill` 回填（旧 `||` 会把合法的 0 当作未填而保留旧值）；回填尺寸后同步推算分辨率档与比例键（按长边匹配标称尺寸，1216×832 归 1.5MP）；新记录的逐段负向词已随 fields 回填，不再被整串 negative 覆盖。看图窗里右键历史图可「加载这张图的提示词与参数」（复用确认回填，菜单 portal 到 body；生成中的流帧不弹）。
  - 图生图固定工作台：切到「图生图」页签时不用自由画布，改为固定三栏（左：参考图大图 +「已挂载/未挂载」朱砂状态 + 文件名/尺寸 + 换一张/历史/移除 + 强度噪声；中：提示词；右：看图窗），参考图挂上后左栏直接显示这张照片，一眼可确认。三栏复用 `GenParams`/`ImagePreview` 现有表单与状态，未另写一套；窄窗（<1240px）改上下叠。
  - 文生图固定工作台：文生图默认是固定三栏（左：提示词；中：生成参数，按「模型与采样 / 分辨率与种子 / 批量与风格」分组；右：看图窗）。工具条「工作台 / 画布」切换视图，原自由画布保留为画布模式，切换只改视图、不丢编辑内容；视图偏好存 `settings.json#textView`，重启读回。两工作台共用同一套表单与状态。
  - 流式出图：`gen:run` 优先走 `/ai/generate-image-stream`，由 `electron/lib/nai-stream.ts`（零依赖、长度前缀 + 最小 msgpack 解码器）增量解帧，中间帧以 `gen:progress` 的 `stage:'frame'` 推给看图窗逐帧替换，落盘后切回文件 URL；中转站/老服务不支持该接口时自动回退原 `/ai/generate-image` ZIP 路径。看图窗内置两阶段进度：准备阶段（首帧未到）居中卡片显示「正在准备生成 · 正在读取余额并核对本次报价，尚未开始采样。」+ 不确定进度条；采样阶段底部横条显示「正在生成预览 · 第 N/M 步 · 百分比」+ 确定进度条。`npm run verify:nai-stream` 守卫解帧与事件通道契约。
  - Effort 档位（`electron/lib/nai-api.ts#applyEffort`，独立纯函数不动 `buildPayload`）：仅 V5 Full 显示，Medium 固定 14 步 / k_euler_ancestral / 清空负向词并锁定控件，High 自由；历史记录存 effort 与用户原始参数。
  - 参考图：`buildPayload` 带 image 时切 `action: img2img` + strength/noise（默认 0.6/0.2）。氛围迁移（Vibe，V4/V4.5）与精准参考（Precise，V4.5/V5 High）是画布里的两个独立模块（`vibe` / `precise`，UI 共用 `src/components/gen/ReferencePanel.tsx`），规则与 `.naiv4vibe` 编解码在 `src/lib/reference.ts`，本地参考库（IndexedDB）在 `src/lib/reference-library.ts`。请求侧由 `electron/lib/gen-extras.ts#applyGenerateExtras` 在 `buildPayload` 之后追加 `reference_*_multiple` / `director_reference_*`；带精准参考时 `electron/lib/nai-api.ts#buildMultipartBody` 把请求改为 multipart，参考图作为 `director_ref_N` 二进制部件上传（JSON 里只留 `director_reference_images_cached` 的 sha256 缓存键），不传时旧 payload 逐字节不变。`gen:run` 生成前调 `validateGenerateExtras` 拦不支持的模型/档位，并用 `preparePreciseReferences`（Electron `nativeImage` + `pngjs`）把精准参考图等比缩放进目标参考画布（V4.5 三档；V5 64px 网格 ≤1MP）、居中白底补边并压平透明像素；氛围迁移与精准参考按官方口径互斥，同时存在时会直接拦下。
  - 批量生成：`gen:run` 内部按张循环（每张可设间隔、种子递增或随机、命名前缀、生成到分组），一次返回全部记录；费用来自 `gen:quote` 的本地公式估算，不代表实际扣费。
  - 通用读图回填：`png:read`（NAI + A1111 双格式）选择 PNG → 元数据面板 → 一键回填。
- **生图历史表结构**：`generate/history.json` 一行一版，`parentId` 自引用成树，`number / branchId / branchNumber` 记录版本与分支；作品 = 根版本（不单独建表），分支名暂由 `branchNumber` 派生。一次点击 = 一个版本，批量 N 张落在同一条记录的 `files` + `params.seeds` 里。规则在纯函数 `electron/lib/lineage.ts`，`npm run verify:lineage` 20 项守卫；读历史时自动迁移并留 `.before-<时间>.bak`。
- **新增 IPC（已登记进契约脚本的 EXTENSIONS）**：`images:list`、`images:show-in-folder`、`gen:save-history`、`image:base64`、`gen:quote`、`gen:export-zip`、`gen:convert-index`；**签名修订**：`png:read` 转发可选路径参数。
- 验证：`npm run verify:full` 全绿（117 基线 / 17 对照 / 14 数据 / Effort 7 / img2img 6）；`scripts/gui-smoke.cjs` 全 PASS。

## 视觉与交互对齐（2026-11-30 第二批）

对照旧版真实界面（`docs/screenshots/legacy/*.png`，由 `scripts/shot-legacy.cjs` 经 CDP 采集）逐项收口。配色保留浅色青绿，只重做排版、密度与控件体系。

- **设计令牌**（`src/styles.css` 顶部）：底面三层（`--bg` / `--surface` / `--surface-2|3`）、文字三级（`--text` / `--text-2` / `--muted|--faint`）、主色五档（含 `--accent-soft` / `--accent-line`）、圆角 `--r-sm|md|lg|xl`、阴影 `--sh-1|2|3`、控件高度 `--h-sm|md|lg`。旧变量名（`--panel`/`--radius`）保留别名，页面样式不用改写。
- **按钮体系**：`primary / ghost / danger` 统一 34px 高、9px 圆角、显式 hover/active/disabled；`small` 28px；`mini` 26px；`icon-button` 30px。删掉「hover 一律描青边」的旧规则，改成浅底 + 淡边，主次不再打架。
- **组合改成抽屉**（`components/combo/ComboDrawer.tsx`）：取消「组合」页签，任何页面 `Alt+C` 或顶栏「组合 N」呼出；右侧滑出、左缘可拖宽（320–760，宽度存 localStorage）、`Esc` 收起；宽屏挤压主区（`--combo-w`），窄屏降级为覆盖式。抽屉内保留当前组合分组/调序/移除、分隔符、输出框、复制（带分类/纯提示词）、应用到生图、存入记录、块视图、已记录组合折叠区，并补回旧版「整组加入」。
- **导入不再繁琐**：打开导入弹窗自动读一次剪贴板（输入区非空则不覆盖）；工具栏首位「粘贴并匹配」+ 全局 `Ctrl+Shift+V`；新增 `PasteMatchPanel` —— 解析结果按分类分块（权重/词条/中文 chip）、库内匹配按分组卡片（带缩略图、可点选取消）、未匹配折叠、底部「复制匹配 / 去入库确认 / 加入组合」。从面板转「去入库确认」不再二次解析。目标分组用可搜索下拉（`components/ui/SearchSelect.tsx`，输入即过滤、回车取第一条），分组多时不用滚。
- **跨分组去重（新增行为）**：粘贴到 A 分组、而库里 B 分组已有同名词条时，确认表「库内」列标出「已在「B」」并给一个「去重跳过 / 移入本组」开关，默认不移动 = 直接按重复跳过，不在 A 再写一份；勾「移入本组」才把 B 那条（含图片目录）搬过来，并把其它分组里的同名副本一并清掉。工具栏可批量「重复项全移入本组 / 保持原处」。落点在 `prompt:commit` 的 `dedupeAcross` / `entries[].move`，返回值多一个 `moved` 计数。
- **密度与细节**：词库卡片 padding 11/12、缩略图 74×60、加 `--sh-1` 与 hover 抬升；侧栏行高 7px；导入弹窗模式卡/文本框/复选条分层；词典页按钮不再被 flex 压成两行、空态居中；生图栏宽 356px、参数间距放宽、分屏/合并改分段控件。
- **缩略图不闪**（`src/lib/thumbs.ts`）：新增已解析结果缓存，切页签重挂载时首帧就能拿到图，不再「闪一下再出现」。
- 截图链路：`scripts/shot-new.cjs`（CDP，替代在本机报图形错误的 `capturePage`）、`scripts/shot-legacy.cjs`（旧版基准图）、`scripts/screenshot.cjs`（归档图）。
- 验证：`npm run verify:full` 全绿；`scripts/gui-smoke.cjs` 46 项全 PASS（新增组合抽屉呼出/Alt+C 切换/页签数 4、导入页自动读剪贴板、粘贴匹配面板分块与按钮）。

## 导入收进一个弹窗（2026-12-02 第六批）

导入原本占一个独立页签（输入 → 确认 → 历史三块），和旧版「点一下弹出来填完就关」的期待不一致。现在收进一个弹窗：

- **一个弹窗两屏**：`components/imports/ImportDialog.tsx` 用通用 `Modal` 承载「填写 → 确认入库」，不再有独立页签；历史回填由「整合串」里的留档条目承担（旧版也是这么做的）。
- **默认归到当前分组**：`domain.ts#defaultTargetFor` 改回旧版语义 —— 当前分组可写且类别对得上就用当前分组，否则退回同类第一个可写分组（此前画师模式永远跳到第一个「画师」分组，无视当前选中）。`targetOptionsFor` 同步按模式收敛：画师只列画师分组，质量词只列非画师分组。
- **父文件夹按整串处理**：`pasteModeFor` 遇到有子分组的文件夹返回 `merge`，不再默认成「质量词」而落一个不可写的目标。
- **入口**：词库工具栏「导入提示词」直接开弹窗；全局 `Ctrl+I` 手动输入、`Ctrl+Shift+V` 读剪贴板打开（输入框内不抢系统粘贴）。打开时自动读一次剪贴板，模式跟随当前分组。
- **粘贴匹配仍在**：弹窗底部「粘贴并匹配」呼出 `PasteMatchPanel`（分类分块 / 库内匹配 / 加入组合 / 去入库确认），确认后回到同一个弹窗的确认屏，不再二次解析。
- **确认屏保留上一轮的能力**：逐条改目标分组 / 权重 / 中文，跨组重复默认去重跳过、可勾「移入本组」；底部直接「确认入库 N 条」。

验证：`npm run verify` 18 项逻辑（新增默认分组优先级与模式收敛 5 项）、`npm run smoke:gui` 107 项全 PASS（弹窗打开即读剪贴板、粘贴匹配、分组下拉可搜索、全链路入库）。

## 分组行为收敛（2026-12-01 第五批，策略 B）

按「目录只管顶级分类、文件夹可嵌套、词条只在文件夹」收敛规则，并修掉了真正让内容「跑进子文件夹」的根因：

- **根因**：`electron/main.ts#migrateSchema` 里有一段「父分类自己挂着词条就并进第一个子分类」，它在每次 `groups:save` 之后执行。新建子文件夹会立刻触发保存，父级词条当场被搬进第一个子文件夹、父级变空（库里 `画师/2D` 0 条、`画师/2D/氛围感` 105 条就是这么来的）。该段已删除。
- **新建子文件夹不切走**：只有顶级分组才抢选中，子级留在原地并提示「原有词条仍留在父级」。
- **计数双值**：文件夹行显示 `本级 / 含子`（如 `3 / 6`），含子部分弱化；目录行保持聚合。
- **删除二选一**：子文件夹右键「删除文件夹…」弹应用内三选 —— 只删文件夹（内容并入父级、同名合并、图片归位）/ 连内容一起删（进回收站）/ 取消。顶级文件夹没有上级可回，只保留后者。
- **父级禁止写入**：拖拽补上与批量 / 粘贴 / 词典一致的拦截。
- **选择器不停在空组**：`LibraryPicker` 默认分组是空壳时，先退到它下面第一个有词条的子文件夹。
- **图片与撤回**：解散按 `moveImagesMany` 把用到的目录搬到父级并回写 `folder`；撤回先恢复分组并落盘（主进程只在 `groups:save` 时更新内存），再把图片搬回、按实际路径回写 `folder`。

契约见 [`../docs/GROUPING.md`](../docs/GROUPING.md)。验证：`npm run verify` 13 项逻辑、`node scripts/e2e-dissolve.cjs` 19 项真机端到端、`npm run smoke:gui` 104 项全 PASS。

## 确认框统一（2026-12-01 第四批）

原生 `window.confirm` 在 Electron 里是「包名当标题 + 系统灰框」的对话框，和界面完全两套语言。改成应用内确认框，全站只有这一种：

- `src/components/ui/Confirm.tsx`：`confirmAction({ title, message, confirmText, cancelText, danger })` 返回 `Promise<boolean>`，`<ConfirmHost/>` 挂在 `App` 根部统一渲染。Esc 取消、点遮罩取消；危险操作默认聚焦「取消」，回车不会手滑删掉；新的确认到达时未回答的旧确认按取消收尾，调用方不会永久挂住。
- 样式（`styles.css#.confirm-*`）：`surface` 底 + `accent-line` 边框 + 14px 圆角 + 柔和投影，标题行用 7px 圆点（危险时转红）+ 13px 标题，正文 13px/1.7 支持换行，底部右对齐「取消 / 危险主按钮」，与 toast 用同一套色板和圆角语言。
- 已替换 7 处：删除记录（单条 / 批量）、批量修正译名、清理重复词条、删除分组（词库 / 生图各一处）、子分组拖入目录的提级确认。文件选择、崩溃提示仍用系统对话框（那是系统能力，不属于界面文案）。
- 小窗（提示词小窗）同样处理：`quick/quick-palette.js#askConfirm` 复用 `#quick-dialog`，删除分组 / 删除词条不再弹系统框，危险按钮默认聚焦「取消」。**该页面已于 2026-12 删除**（小窗改为渲染词库本体），确认框统一走 `ui/Confirm.tsx`。

## 词条去重与删除精确化（2026-12-01 第三批）

旧实现里 `removeEntries` 用 `tags.filter(t => t.text !== entry.tag.text)` 删除，同组只要存在同名词条（旧数据、反复粘贴、跨组搬移都会留下副本），删一条就会把该组所有同名一起删掉，而且只清了被点那条的图片目录，其余副本的图片变成孤儿。改成按下标定位：

- **身份 = 下标**：`Entry` 新增可选 `index`（词条在 `group.tags` 里的位置），`entryKey` 拼进下标，同名词条在网格里能分别选中、分别右键。定位统一走 `lib/domain.ts#tagIndexOf`：下标仍然指向同名词条就用下标，下标失效（数据被外部改过）才退回同名第一条。
- **删除只删一条**：`removeTagsByIdentity` 按下标挑出要删的条目，其余同名副本原样保留；图片只清被删那条自己的 `folder`。确认框会写明「同组还有 N 条同名记录，只会删掉选中的这一条」。
- **组内去重（新增入口）**：分组右键「清理重复词条（N 条同名副本）…」（无重复时置灰）。`dedupeTags` 按规范化文本（trim / 小写 / `_`→空格）归组，每组保留信息最全的一条（有图片 > 有预览 > 有说明 > 有展示名），把其余副本的 `note`/`uses`/`favorite`/`labels`/`folder` 合并进去；被丢弃副本的图片目录**不删**，只在提示里报数量，避免误删素材。操作可撤回。
- **同步修正的写操作**：编辑词条、设首选预览、导入图片、清图、收藏、使用次数、块视图覆盖保存、拖拽移动，全部改成按下标定位，不再 `find(tag => tag.text === ...)` 误伤同名的另一条。
- **验证简化**：`npm run verify` 现在是轻量路径 —— 8 项词条身份/去重单测（直接 transpile `src/lib/domain.ts` 跑真实源码）+ 双 tsconfig 类型检查，不启动 Electron、不写 `data`、不联网，几秒出结论；完整回归（build + 117 基线 + 契约 + 数据冒烟 + 生图/代理/画布）移交给 `npm run verify:full`，需要时再跑。

## 阶段 6 产出

页面结构：`src/App.tsx` 三个页签（导入为弹窗）+ 全局组合抽屉，数据状态由 `src/store/library.tsx` 统一管理（先改内存 → `groups:save` 落盘）。

| 页面 | 主要文件 | 能力 |
| --- | --- | --- |
| 词库 | `components/library/*` | 目录树（可自定义目录、拖拽归目录/改父子，子分组拖进目录会提示先提为顶级并归入；分组右键含新建子分类/同级分组、移到顶级，树空白处右键新建顶级分组或在当前分组下新建子分组）、分组增删改、词条卡片（只显示名称，提示词/说明留右键与编辑器）/紧凑双视图、排序/收藏/使用次数、跨组搜索、跨组多选、批量移动/复制/删除、图片缩略与清理、批量修正译名 + 撤回、整串块视图 |
| 组合 | `components/combo/ComboDrawer.tsx` | 右侧抽屉（顶栏按钮 / `Alt+C` 呼出、可拖宽、Esc 收起）；当前组合按分类分组、调序/移除、整组加入、分隔符、带分类/纯提示词两种复制、应用到生图、组合记录存取、块视图（块间拖词条、整块 ×0.9/×1.1、词典加词） |
| 导入 | `components/imports/ImportDialog.tsx`、`PasteMatchPanel.tsx`、`ui/SearchSelect.tsx` | 弹窗两屏（填写 / 确认）、默认归到当前分组、`Ctrl+I` 与 `Ctrl+Shift+V` 打开、打开即读剪贴板、处理方式按当前分组自动决定（不再有整串/画师/质量词模式按钮）、记录形式「记为串 / 记为词组 / 两者都记」+ 各自存放位置（整串不再强制进「整合串」）+「另存为组合记录」、PNG/TXT/JSON 拖放与选择、解析确认表（可改目标分组/权重/中文）、跨分组重复的「去重跳过 / 移入本组」、目标分组可搜索、匹配项加入组合 |
| 词典 | `components/dict/DictPanel.tsx`、`components/dict/DictView.tsx` | 词典检索、用搜索结果建组、临时组合复制、下载/导入/镜像地址、Google 翻译设置、Danbooru 在线图库按分类整组加入、设为词条预览图（分组与词条都是可搜索下拉）；从词库右键带词进入（画师→搜作品并可直接回设预览图，其他→查词典释义） |
| 生图 | `components/gen/GenView.tsx`、`GenParams.tsx`、`GenStage.tsx`、`GenResult.tsx`、`PromptSegments.tsx`、`components/canvas/CanvasWorkbench.tsx`、`lib/canvas-layout.ts` | 自由画布（唯一布局，经典三栏已删）：15 个模块窗口可拖动/缩放/折叠/最小化/关闭，模块坞增删，对齐与网格，平移缩放，四种预设；顶部常驻操作条（三模式 + 恢复图片参数 + 复制提示词 + 生成）。提示词输入默认**一个完整文本框**，可从光标处拆分、改名（输入框下拉可选已有段名 / 名称预设 / 模板名，并可存删名称预设）、按住顶部标签左右拖排序、按段并入上一段 / 下一段，块名与文字可存成预设（`settings.json#promptSegmentPresets`），打字时在当前词条位置跨全库联想并带入；拼接顺序 = 界面顺序，最终合并成一条发给 NAI；支持旧三框数据回填与分段持久化（`settings.json#promptSegments`）。三模式 + 风格预设/参考图/批量/费用 + 历史与素材两列卡片（日期/分组筛选、新建/重命名/删除分组、悬浮改分组、右键复制图片/收藏/加载参数）+ ZIP 导出 + 从组合页接收提示词 |

纯逻辑集中在 `src/lib/domain.ts`（目录树、排序、格式、匹配、组合输出、块模型），无 DOM 依赖，便于后续单测与阶段 7 去重。输入框右键菜单（撤销/剪切/复制/粘贴/全选）由 `components/ui/InputContextMenu.tsx` 提供，粘贴走主进程剪贴板，不依赖 `execCommand`。

```bash
npm run smoke:gui   # 真机 GUI 冒烟（脚本会自动备份并还原 data 下的核心 JSON）
# 若 app_react 没下载 Electron 二进制，改用旧版的同版本二进制：
# ../app_electron/node_modules/electron/dist/electron.exe scripts/gui-smoke.cjs
# 截图（CDP，不依赖 capturePage）：
# node scripts/shot-new.cjs <data副本>      # 新版各页 + 抽屉 + 粘贴匹配 + 目录树右键 + 分组搜索
# node scripts/shot-legacy.cjs             # 旧版基准图
```

`scripts/run-smoke.cjs` 会在跑冒烟前把 `data/artist_group_tags.json`、`sections.json`、`prompt_imports.json`、`generate/settings.json` 备份到 `.scratch/`，跑完原样还原——冒烟里的导入、账户、画布布局操作不会残留到真实数据。历史遗留的冒烟数据可用 `node scripts/clean-smoke-residue.cjs` 清一次。

结果（2026-12-01）：GUI 冒烟全 PASS —— 四页签、组合抽屉、导入自动读剪贴板、粘贴匹配、目录树空白右键（新建顶级/当前分组下新建子分组）、分组下拉可搜索、跨组重复默认去重与「移入本组」、生图画布/账户/Effort/img2img、预览图三交互、新建分组写盘。

## 开发

```bash
cd app_react
npm install
npm run typecheck   # 渲染层 + 主进程类型检查
npm run build       # 编译主进程 + 打包渲染层
npm start           # 启动（源码比产物新时自动重建）
```

启动器 `scripts/start.cjs` 处理三件容易踩的事：`app_react` 没下载 Electron 二进制时回退到 `app_electron/node_modules` 的同版本二进制；清掉会让 Electron 退化成 Node（exit 7）的 `ELECTRON_RUN_AS_NODE` / `NODE_OPTIONS`；按源码 mtime 判断 `dist/`、`dist-electron/` 是否过期，过期才重建。

| 命令 | 作用 |
| --- | --- |
| `npm start` | 需要时构建，然后启动 |
| `npm run start:fast` | 跳过构建直接启动（确定产物是新的） |
| `npm run start:check` | 只校验二进制与运行环境（`electron --version`），不开窗口 |
| `node scripts/start.cjs --dry-run` | 打印解析结果：用哪个二进制、是否需要构建、数据目录 |
| `node scripts/start.cjs --rebuild` | 强制重建后启动 |
| `node scripts/start.cjs --data <dir>` | 指定数据目录（等价 `ARTIST_DATA_DIR`，相对路径按 app_react 解析） |

项目根目录的 `启动新版.bat` 是双击入口，等价于 `cd app_react && npm start`。

开发模式（Vite HMR）：终端 A 跑 `npm run dev`，终端 B 跑 `VITE_DEV_URL=http://localhost:5173 node_modules/.bin/electron .`（需先 `tsc -p tsconfig.electron.json`）。

## 数据契约

- 数据目录：`../data/`（与旧版完全相同，不复制、不改格式）
- IPC 契约：`docs/baselines/ipc-contract.json`（55 通道，方法名/参数顺序不可改；该文件与生成脚本已随旧版退休，只作留档）
- 行为基准：`docs/baselines/module-baseline.json` + `react-module-baseline.json`（迁移前后快照，只作留档，`npm run baseline` 已随旧版移除）
- 迁移计划：`../docs/archive/MIGRATION_AUDIT.md`
- 去重审计：`../docs/archive/DEDUP_AUDIT.md`
- 去重执行报告：`../docs/archive/PHASE7_DEDUP_REPORT.md`

## 1.0.0 · 对标补齐（2026-12-04）

- **提示词分块**：默认一整框，可从光标拆块、改名、存预设；每块头部可独立收起，块头与按钮保留，另有「全部收起 / 全部展开」。收起状态只在本会话内有效。每块可单独停用（不参与拼接但保留正文），也可整段存入词库。
- **主题**：「朱砂档案」浅色压深一档；设置里可切「跟随系统 / 浅色 / 深色」，偏好存本机 localStorage。样式表拆为 `styles/tokens|chrome|gen|picker|library|ui|combo|dict|gen-extra|version|refinements|identity|canvas.css`，按域管理、删除死规则与重复定义。
- **设置与关于**：顶栏齿轮打开，含主题切换、版本号（读 `package.json`）和由 `scripts/generate-changelog.cjs` 从 git log 生成的更新说明。版本定为 `1.0.0` 首发。
- **版本线 / 分支总览 / 两版对比**：历史栏新增「版本线」「分支总览」「对比」。每版写相对上一版的差异摘要（现算，不另写变更日志）；分支总览每条分支一行、按 `parentId` 连线，可缩放点选；对比支持并排与叠图分界线。数据仍是一行一版的 `generate/history.json`。
- **历史筛选与回收站**：按日期/分组/模型/Tag 提示词/收藏筛选；删除先移入回收站（记录带 `trashed` 标记、图片仍在磁盘），可恢复或永久删除。
- **仓库规则**：见根目录 `CONTRIBUTING.md` / `AGENTS.md`。提交信息用约定式前缀，`npm run changelog` 生成 `docs/CHANGELOG.md` 与渲染层导入文件。

## 看图窗口合并（2026-12-06）

- 原「收藏图片」（`GenStage`）与「图片预览」（`ImagePreview`）合并为唯一的「图片预览」窗口：顶部收藏星标与翻页、原图比例自适应、设为参考图、适应图片、放大预览都在同一处；三类布局预设各只放一个看图窗。
- **窗口只在「适应图片」里重排**：换图、翻页、点历史图挂关联都不再挪动看图窗（以前每次 onLoad 都按图片居中到视口，用户摆好的位置会被顶走一大截）。「加载参数」会把「当前」切到加载的那张图，新图生成完成时回到最新一张。
- 已保存布局里的 `gallery` / `output` 会在 `normalizeCanvas()` 自动迁移到 `preview`；两个旧窗并存时保留 `preview` 的窗口框。模块坞从 10 项减为 9 项。
- 自适应改用画布实测尺寸（`.cw-canvas`），按窗口标题栏 + 页眉 + 页脚预留高度，避免底部按钮被画布裁掉。`npm run verify:canvas` 与 GUI 冒烟都覆盖「只有一个看图窗」和「页脚未被裁切」。
- **关联对照与确认回填**：点历史卡片、本次生成缩略图、版本线、分支总览或右键「加载参数」，都只把该图挂到画布看图窗的右侧，左图保持当前预览页，并把看图窗叫到最前；生成成功后也只更新看图窗左图，不再弹独立大图。差异条逐词高亮正面/负面提示词增删，列出实际变化的参数与种子（种子单独标注），点「确认回填」才覆盖当前分段与参数。关联只是本次会话状态，点右图上的 X 解除；窄窗改上下叠，放大时两图并排。纯差异逻辑在 `src/lib/diff.ts`，由 `npm run verify` 守卫。

## 选中文字入词库（2026-12-08）

- 在提示词框里选中一段文字后右键，菜单多出「将选中内容添加到词库」；原提示词不变，不必把整个分段导入。弹层选目标分组与入库方式：「作为一条词库内容」完整保留选中文字（含 `1.3::tag::` 权重写法），「按逗号拆成多条」走正常入库拆分、每个 tag 单独入词库且权重跟随对应词条。同名内容自动跳过。
- 右键菜单项由 `src/components/ui/InputContextMenu.tsx` 暴露注册接口，生图页注册处理器；只有带 `data-prompt-selection` 的输入框且有选区时才出现该菜单项。GUI 冒烟覆盖菜单项、弹层两种方式与原提示词不变。

## 看图窗与画布交互（2026-12-08）

- 撤掉了独立大图查看器：生成完成更新看图窗左图，点历史图片更新右侧关联图，两者都会把看图窗还原/置顶，不再另开弹窗。
- 看图窗的「放大」仍用原 `viewer-panel`，但标题栏现在是拖动把手，位置可移动且始终留一角在屏幕内；Esc 关闭。
- 画布窗口的外框（非控件区）也能拖动，标题栏被其它窗口遮住时可以直接抓边框；输入框、图片、链接与缩放把手保持原交互。
- 模块坞与画布工具条都可折叠/恢复，折起后把宽度还给画布，状态只保留在当前会话。GUI 冒烟覆盖两种折叠、窗口外框拖动与放大窗口拖动。
- GUI 冒烟在脚本顶部把主进程 `clipboard.readText/writeText` 换成内存桩，所有剪贴板断言都不再读写系统剪贴板，测试期间用户复制的内容不会被覆盖。

## 画师串抽卡（2026-12-09）

- 在提示词框选中一段画师串后右键，菜单出现「画师串抽卡」；选中文字会带进画布里的同名窗口。模块坞也常驻这个入口，没有窗口时右键会自动新建并置顶。
- 抽卡规则参考 `2786886095/novelai-image-desktop` 的 `V5ArtistWeightRepair` draw 模式：每个有效 Tag 在最低/最高权重间独立随机；默认连已有手写权重也重抽，只有勾选「保留手写权重」才让带权重的 Tag 保持不变。候选组数 1–100，对照 Seed 支持全批固定或每张随机。纯逻辑在 `src/lib/artist-draw.ts`。
- 候选串行逐张生成，支持停止、失败重试、收藏与「应用」回填到生图画师段；模块里的模型/尺寸/步数/CFG/采样器只用于本批，不自动写回生成页。
- 生成时把候选串拼进最终 `prompt`（本项目的 `stylePrompt` 不进主进程 API 载荷），每张完成后刷新历史。验证按范围做了 typecheck / build / `verify` / `verify:canvas` 与隔离数据目检，不默认跑 GUI 冒烟。
