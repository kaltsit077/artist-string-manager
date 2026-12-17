# Repository Guide

- **入口顺序**：[AI_RULES.md](AI_RULES.md) → [PROJECT_STATE.md](PROJECT_STATE.md) → 按任务读 [ARCHITECTURE.md](ARCHITECTURE.md)（索引）/ [REQUIREMENTS.md](REQUIREMENTS.md) / [DECISIONS.md](DECISIONS.md) / [LESSONS_LEARNED.md](LESSONS_LEARNED.md)。见 [AI_RULES.md](AI_RULES.md) 的规则优先级与任务协议。
- 仓库规则详版见 [CONTRIBUTING.md](CONTRIBUTING.md)；以下条款与它保持一致，冲突时以 CONTRIBUTING.md 为准。
- **任何需求先做「影响判定」，再动手**：先说清是否会造成两套机制（分叉）、有没有更小的方案、会不会改数据契约，然后才写代码；禁止写完再补解释。细则见 CONTRIBUTING.md「先判定，再动手」，新机制要写进 `docs/ARCHITECTURE.md` 并说明为什么不是复用既有模块。
- **需求里的模糊指代先认定对象，再动手**：模式（画布 / 工作台）、栏位、页签、浮层先用代码定位（类名 / 文案 / 模块 id）确认归属；截图只证明「长什么样」，不能反推「在哪个模式 / 容器 / 层级」。定位不到就问一句，禁止按猜测做大改，也禁止顺手改未提到的模式与默认值。细则见 CONTRIBUTING.md「先认定对象，再动手」。
- **先确认期望，再动手**：需求说的是结果，不是实现。凡出现「搬到 / 改成 / 直接在这里」这类形态描述，动手前先用一句话复述「你要的是 X，做好后你会看到 Y」并等确认；有多个合理解读、或实现会改变位置 / 形态 / 操作步数时必须问。禁止用「先做一版给你看」替代确认（新增浮层 / 组件 / 字段的成本一旦发生就收不回）。确认时讲场景，不报控件清单。2026-12-12 把「评论编辑做到卡片评论区」直接实现成浮窗，整轮返工。细则见 CONTRIBUTING.md「先确认期望，再动手」。
- **复用逻辑，不复用版式**（上一条的次生规则）：控件搬进新容器时，逻辑（回调 / 数据 / 对话框）共用一份，版式必须按容器重排（紧凑变体），不许原样搬运后拿「装不下」当理由把需求改成浮窗或弹窗。客观约束可以用来说服；这一版实现的副作用不行。细则见 CONTRIBUTING.md「复用逻辑，不复用版式」。
- **同一件事只留一个入口**：两个菜单项 / 按钮若只是「多做一次确认」的差别，合并成一个（例：`对照并回填` + `以此版继续` → `加载参数`，统一走 `GenView#continueFrom`）。
- **一条链路要一次做完**：一份数据的所有出口（历史页 / 生图「历史与素材」/ 回收站 / 版本线）要对齐同一组动作——单条有的批量也要有（历史页批量删除之后，回收站必须同时有批量恢复与批量永久删除）；视图只负责「选哪几条」和文案，判定共用一份实现（`lib/gen-history.ts#deleteHistoryImages`、`GenView#restoreRecords` / `deleteRecords` + 主进程 `gen:delete-many`）。细则见 CONTRIBUTING.md「一条链路要一次做完」。
- **预览里看得见的视觉层必须由 canvas 绘制**：图片区的成像只认 `paintScene`；CSS 伪元素 / `filter` 只在 DOM 上成立，导出拿不到（漫画卡底部渐隐曾写在 `.comic-image-wrap::before`，导出图因此丢过渡）。渐隐走 `paint.ts#fadeBottom` + `render.ts#FRAME_FADE_H`，预览与导出同一个值。
- **选词库目标分组只用 `components/library/GroupSelect.tsx`**（表单里写 `type: 'group'`，选项来自 `lib/domain.ts#groupTargets`）；禁止再写「目标目录 + 目标文件夹」两段下拉或另拼一份分组选项（导入确认表每行也算，列窄也用它）。明细见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「写入词库的目标分组」。
- **生图页词库入口只有两处**：坞里一个「词库」项 + 每段一个取词图标（存词在选择器页脚）。坞里这一项打开的是**词库小窗**（置顶浮窗，内部词库 / 词典页签），画布上不再有词库窗口；顶栏「小窗」按钮与词库页「打开小窗」按钮都已删除，不要加回来。小窗只有一套实现：`src/QuickApp.tsx` 复用 `LibraryModule`，与主窗共用 `preload.ts` / `groups:save`，禁止再写第二套词条列表或第二条写盘路径。旧布局里的 `dict` / `library` 窗口读回时丢弃。见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「生图页的词库入口」「词库小窗 = 词库本体」。
- **提示词翻译用右键浮窗，点「应用」才写回**：右键「翻译选中内容 / 翻译这一段」由 `InputContextMenu` 打开 `ui/TranslateCard.tsx` 浮层（上中文下英文，两行可改、失焦重翻另一侧，手改过的一侧不被覆盖；点「应用」才把英文行写回原文，中文不进 NAI 正文）；不要再改回输入框内原地双语行（`TranslateInline` 已按用户要求删除）。拆词与写回只走 `lib/translate.ts`，中文标点规范化只走 `lib/format.ts#normalizePromptPunctuation`（失焦自动 + 右键一键）。细节见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「提示词翻译」。
- **浮层层级只从 `styles/tokens.css` 的 `--z-*` 阶梯取**（panel 40 / drawer 50 / modal 60 / popover 70 / suggest 75 / viewer 80 / menu 90 / toast 100 / confirm 120），样式里不写数字；上下文菜单必须高于触发它的浮层与遮罩。
- 提交信息必须用 `feat: / fix: / refactor: / perf: / docs: / style: / test: / build:` 前缀，`chore:` 与 merge 不进入更新说明；`npm run changelog` 生成 `docs/CHANGELOG.md` 与渲染层导入文件。
- **完成一项工作就提交一次**（2026-12-13 用户定的规矩）：每完成一个需求 / 一个 bug / 一次文档落地，就在本地提交一次，不攒几天；提交粒度是「一项工作」不是「一次会话」。提交前 `git status` 看范围，**按路径 `git add`**，不要 `git add -A`（根目录临时脚本/截图/日志没被全量忽略）。推送由每天 11:00 的自动化统一 `git push`，本地提交在先、推送在后；没提交的改动永远不会被推。细则见 [CONTRIBUTING.md](CONTRIBUTING.md)「完成一项工作就提交一次」。
- 禁止提交 `data/`、图片、密钥、`node_modules/`、构建产物、`.workbuddy/` 与临时目录；提交前用 `git status` 目检。
- 视觉核对只能用独立 `ARTIST_DATA_DIR` 副本，禁止在真实 `data/` 上模拟输入。
- The maintained application is `app_react/`. The old native-JS application was removed; put all UI, desktop integration, and data access changes in `app_react/`.
- Keep the existing JSON keys and image directory layout compatible. Do not commit local JSON data, images, secrets, Electron binaries, or release output.
- `artist_manager/` is the Python fallback. Change it only for an explicitly requested Python fix or to document compatibility behavior.
- Keep Electron security boundaries: renderer code uses the narrow API in `electron/preload.ts`; filesystem access stays in `electron/main.ts` behind validated IPC handlers.
- Keep features separated by responsibility: Electron lifecycle and filesystem operations in `electron/main.ts`, exposed IPC methods in `electron/preload.ts`, interaction/state in `src/components/**` + `src/store/**`, and presentation in `src/styles/**`.
- Update `README.md` or `docs/ARCHITECTURE.md` when changing startup, storage, or module boundaries.
- 目录与数据落盘规范见 [docs/REPO-STRUCTURE.md](docs/REPO-STRUCTURE.md)：临时脚本进 `.scratch/`，一次性报告进 `docs/archive/`，安装包进 `release/`，旧版快照进 `_archive/`，数据备份进 `data/.backups/`；不要把这些目录当成可提交内容。
- 分层规范见 [docs/LAYERS.md](docs/LAYERS.md)：main=系统层、纯模块=domain、preload=桥、renderer=UI、styles=样式；禁止跨层写代码。`npm run typecheck` + `npm run build` 是现行的边界守卫（旧版的 `npm run check` 已随 `app_electron/` 删除）。
- **助手只做静态检查，冒烟与目检交给用户**（2026-12-13 用户明确要求）：每次改完只跑 `cd app_react && npm run typecheck && npm run build`，然后停手交付，写清「改了什么 / 预期你会看到什么 / 需要点哪里」。不要跑 `smoke:data`、`smoke:gui`、`verify:canvas`、`verify:ai`、`verify:full`，也不要再写一次性验证脚本或截屏探针（`.scratch/` 里的也算）——这些是仓库自带工具，留给用户按需使用；跑得再多也不能替代「先弄清用户要什么」。细则见 [CONTRIBUTING.md](CONTRIBUTING.md)「交付前校验」。
- 前端布局契约见 [docs/FRONTEND-LAYOUT-RULES.md](docs/FRONTEND-LAYOUT-RULES.md)：窄窗口里按钮不换行、行必须能折、控件占满可用宽度、浮层按实测夹回视口、新增窗口不重叠。改样式后把要看的窗口与预期形态写进交付说明，由用户目检。
- 页签语义见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「页签与显隐（keep-alive）」：切页签只改显隐、不卸载（首次访问才挂载），页签状态由组件自己持有；跨页一次性投递（prefill / droppedImage / DictIntent）必须按 `at` 去重、消费后回调清空，禁止依赖挂载时机重放。

- 「整串」的数据与操作规范见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「整串卡：正面 / 负面 / 可替换画师串」：一条串只由 `text`（正面）/ `negative`（负面）/ `variants`（画师串引用）三个字段组成，拼装一律走 `lib/domain.ts#cardParts`；绑定只写质量卡的 `variants`，禁止在画师串卡上存反向引用，也禁止为「整串」另建数据结构。

- 图片区（漫画卡图片框 / 文字卡片配图 / 图片工具取景窗）只能走一条渲染链路，见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)「图片区渲染：Scene（纯几何）+ paintScene（唯一绘制入口）」：几何只写 `components/comic/scene.ts`，绘制只写 `components/comic/paint.ts#paintScene`，预览（`CanvasStage`）与导出（`renderComicCard` / `renderImageDoc`）必须调同一个函数；禁止在组件里另写 `object-fit` 版排版、另一套坐标换算或第二份「量字宽」。打码只用 `components/comic/mosaic.ts`（照片 `pixelate`、白纸 `paperMosaic`），禁止再往组件里塞平铺图样或写死色板。
