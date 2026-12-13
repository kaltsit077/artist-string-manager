# 版本线：把「一张图的重绘史」做成一条线

> 学习对象：[LBEILC/NovelAIPromptStudio](https://github.com/LBEILC/NovelAIPromptStudio)（GPL-3.0）
> 本文只做拆解与融入设计，不含实现。目标应用：`app_react`（当前在用的新版）。

## 0. 结论先行

NAS（下称）真正值钱的不是界面，是三条约束：

1. **图是节点，生成/修图是边。** 每一版只有 `parentId` 一个指针，分支靠 `branchId` 区分，编号靠 `number` 递增。整棵树没有第二种真相。
2. **文本是唯一真源，块是解析出来的视图。** 所有 Tag 编辑最后都写成一段字符串再重新解析，不维护对象树，所以「块视图 / 原文」永远一致。
3. **差异是算出来的，不是记下来的。** 任意两版都能当场比，版本行只显示摘要；没有"变更日志"需要维护，也就不会和实际内容脱节。

我们已经有了一半地基：分段是字符串、记录里有 `fields`（分段快照）和 `params`、生图页已经是自由画布。缺的只有一件事——**记录之间没有 `parentId`**。现在 `data/generate/history.json` 是一个平铺数组，每张图各活各的，所以「改了什么」「从哪来」都无从谈起。

---

## 1. 源码拆解

### 1.1 表结构（`electron/versions.js`）

```sql
work_versions(id, work_id, parent_id, number, branch_id, branch_number,
              snapshot_json, source, created_at)
work_branch_names(branch_id, name)
work_sequences(work_id, version, branch)      -- 每个作品的计数器
version_images(image_id, version_id, project_id, seed, created_at)
deleted_versions(...) / branch_undo(token, payload)  -- 软删除 + 撤销令牌
```

要点：

- `work_versions` 是节点表，`parent_id` 是唯一的拓扑信息；`work_sequences` 只负责发号，避免每次 `MAX()`。
- 一版可以挂多张图（`version_images`）。随机池一次出 20 张 = **一版 20 图**，不是一个版本 20 条记录。
- 删除是软删除 + 撤销 token，`subtree()` 支持删整支；原图（`number=0` 或根）不可删。

### 1.2 编号与分支：`append()` 的真实规则

```js
const children = versions.filter(v => v.parentId === parent.id);
const number = last + 1;                       // 作品内全局递增，不分分支
const branchNumber = children.length
  ? workSeq.branch + 1                         // 分叉：开新分支号
  : parent.branchNumber;                       // 顺着走：继承
const branchId = children.length ? id : parent.branchId;
```

翻译成人话：

| 情况 | 结果 |
|---|---|
| 从「线的末端」继续 | 编号 +1，`branchId` / `branchNumber` 原样继承 → 线继续长 |
| 从「中间某一版」继续 | 编号 +1，`branchId` = 新版本自己，`branchNumber` = 全局下一个 → 分叉 |
| 分支上的版本继续 | 同上，分支内继续长 |

还有一个特例 `firstRepaint`：直接对「导入的原图」重绘时，把原图的 `number` 从 1 改成 0，新图当第 1 版——这样"第 1 版"永远指第一次修改后的图，原图退成第 0 版。这个特例我们可以不抄（我们的根就是生成的图，没有导入原图）。

### 1.3 `ImageOperation`：修图的输入也进历史

```ts
interface ImageOperation {
  kind: 'upscale' | 'enhance' | 'img2img' | 'inpaint' | 'outpaint' | 'director' | 'variations';
  rect?: Rect;            // 重绘框
  maskId?: string;        // 蒙版图
  strength?: number; noise?: number;
  edges?: {left?, right?, top?, bottom?};   // 扩图四边
  scale?: 1 | 1.5 | 2 | 'max';
  prompt?: Pick<ImageProject, 'metadata' | 'tags' | 'prompt_structure' | 'params'>;  // 这次重绘用的提示词
}
```

关键在最后一行：**局部重绘会把"当时用的提示词"整份存进这一版**，而不是覆盖主草稿。所以右键才有「使用此次重绘的提示词」——能把草稿恢复成那一次的状态，还能撤销。这是"重绘史"能变成"线"的第二个必要条件：不只记图，还要记下产生这张图的那份输入。

### 1.4 差异：`versionDiff(before, after)`

```ts
{ items: [{kind:'add'|'rem'|'w', en, pre, label, from?, to?}],
  paras: [{label, old, now}],
  size: {from:[w,h], to:[w,h]} | null,
  params: string[] }   // "步数 28→29"
```

三个实现细节值得抄：

- **按 scope 配对，再按"同名词条第几次出现"配对。** 同一节里 `artist:a` 可以出现两次且权重不同，按名字合并会算错。
- **只影响显示的改动不参与比较。** 块类型、块名、译文这类只在本地生效的注解，比较时让"之后"借用"之前"的，避免把"改了个块名"报成改动词条。
- **段落用词级 LCS。** 旧文删词加删除线、新文加词加下划线；diff 结果只是一份可渲染的数组，不落盘。

### 1.5 Tag 块：解析视图 + 字符串真源

```ts
interface PromptBlock {
  type: 'tags' | 'paragraph' | 'random';
  range: {start, end};   // 在 section 原文里的半开区间
  raw, content, label, prefix, labelSpacing, suffix;   // 空白也要精确保存
  tags: ParsedTag[];
}
interface PromptSection { blocks: PromptBlock[]; separators: string[]; }  // N+1 个分隔符
```

- 类型判定是启发式：逗号项 ≥ 20、每项 ≤ 24 词、中文 < 16 字、英文函数词占比 < 20% → `tags`；否则 `paragraph`；带随机池语法 → `random`。
- 编辑 API 全部是 `(document, sectionIndex, blockIndex, ...) → 新 document`，最后序列化回字符串。块的 `prefix/suffix` 精确到空白，所以"只改一个 tag"不会把排版弄乱。
- 块菜单：上移 / 下移 / 转段落 / 翻译并分类 / 复制 / 存为常用块 / 删除（删除可撤销）。
- 顶部 `T / 田` 两个按钮 = 块视图 / 原文视图，切换保留内容。这是"结构化编辑不牺牲可控性"的关键：任何时候都能回退成纯文本。

---

## 2. 我们现在的差距

| 能力 | 我们现在 | 差距 |
|---|---|---|
| 记录模型 | `data/generate/history.json` 平铺数组：`{id, createdAt, model, prompt, negative, images[], fields, params, group, files}` | 没有 `parentId` / `workId` / `number` / `branchId` |
| 历史界面 | `GenResult.tsx`：按图拆卡、日期/分组筛选、两列网格 | 只能"看/回填/删"，没有"这一版从哪来、下一版在哪" |
| 提示词 | `PromptSegments.tsx`：自由分段，段内纯文本 | 段内没有块，不能逐 Tag 改权重/看译文/单独移动一个块 |
| 图像操作 | 只有 img2img（参考图）；无重绘/扩图/放大/增强 | 修图不能产出"子版本"，只能重新生成一条无关记录 |
| 回填 | `backfill(rec)` 把分段塞回草稿 | 是"覆盖草稿"，不是"以这版为父继续" |
| 存储上限 | `writeGenHistory(list.slice(0, 200))` | **一旦有树，截断会砍掉祖先，线直接断** |

---

## 3. 融入方案

### 3.1 表结构（已落地）

只取它的「节点 + 自引用」这一层，不建七张表。落成两个结构，一个文件就够：

**版本表 `data/generate/history.json`（一行一版）**

```jsonc
{
  "id": "20261204-001200-ab12",   // 主键
  "workId": "20261204-001200-ab12", // 所属作品 = 根版本 id
  "parentId": null,               // 父版本；null = 这条线的起点
  "number": 1,                    // 作品内第几版，全局递增，允许空洞
  "branchId": "20261204-...ab12", // 分支首版 id
  "branchNumber": 0,              // 0 = 主线
  "operation": { "kind": "generate" }, // generate / img2img / inpaint / …

  "createdAt": "2026/12/4 00:12:00",
  "model": "nai-diffusion-5-full",
  "prompt": "...", "negative": "...",
  "fields": [ /* 分段快照 */ ],
  "params": { "seed": 123, "seeds": [123, 456], "count": 2, "...": "..." },
  "files": ["generate/images/xxx_1.png", "generate/images/xxx_2.png"]
}
```

- `parentId` 自引用就是整棵树；`branchId` / `branchNumber` 只回答"这一版属于哪条分支"。
- **一版多图**：`files` 与 `params.seeds` 按下标一一对应。一次点击 = 一个版本，批量 N 张不再拆成 N 条记录。
- **作品不单独建表**：作品 = 根版本，名字取根提示词摘要，封面取根首图。少一张表就少一处同步。
- **分支名暂不建表**：`branchLabel()` 从 `branchNumber` 派生「主线 / 分支 N」；将来要重命名再加 `generate/branches.json`（`workId, branchId, name`）。

发号规则（`electron/lib/lineage.ts`，与 NAS 的 `append()` 对齐）：

| 情况 | workId | number | branchId | branchNumber |
|---|---|---|---|---|
| 新开一条线 | 自己 | 1 | 自己 | 0 |
| 父版没有子版 | 继承父版 | last+1 | 继承父版 | 继承父版 |
| 父版已有子版 | 继承父版 | last+1 | 自己 | 作品内下一个 |

**迁移**：读历史时一次性补齐关系字段（`operation` 按当时的 `reference` 推断 generate / img2img），并在旁边留一份 `.before-<时间>.bak`；重复读取不再改动（幂等）。悬空 `parentId`、重号、环都会就地修好。

### 3.2 三个坑已修

1. **200 条截断** → 换成 `trimHistory()`：按作品整条保留（默认 60 条作品 / 2000 版），绝不从中间截断，最新那条作品无论多大都保留。
2. **删除级联** → `deleteVersion()`：删中间版把子版接到上一版，删的是分支首版就让子版接任 `branchId`，删根则把每个子版提升为独立作品（整棵子树改 `workId`，从第 1 版重新起）。
3. **batch 拆记录** → 一次 `gen:run` 只写一条版本，`files` / `params.seeds` 对应 N 张图；版本栏将来可以直接显示"一版 N 张"。

### 3.3 界面：三层，和 NAS 一一对应

**第一层：版本栏。** 放进现有「历史与素材」窗口，加「版本 / 列表」切换，不新开页面。

- 版本行：`缩略图排（多图叠排） + 第 N 版 + 操作标签 + 一行 diff`
- 分叉处右侧挂一排小图（其他分支的首图），点一下切过去
- 悬停 400ms：完整对比（参数改动、按块分组的 Tag 增减、段落新旧）
- 右键：切换到此版 / 以此版继续 / 用这次重绘的提示词 / 与当前对比 / 重命名分支 / 删除此版 / 删除分支 / 存为组合

**第二层：分支总览。** 全屏浮层，布局算法可以照抄（约 60 行）：

```
每条分支一行；同一代对齐同一列；
从分叉那一版右边的缝拐进自己那一行；
缩放三档：<0.1 只剩方块看结构 / <0.9 每版一张图 + diff / >0.9 全部图
滚轮以指针为中心缩放，拖动平移，适应窗口，回到当前版，Ctrl 点两版对比
```

**第三层：操作条。** 主图下面保留现有操作，新增「以此版继续」；每个操作产出**子版本**而不是覆盖。

### 3.4 Tag 块怎么融进现有分段

不用推翻分段。映射关系是：

| NAS | 我们 |
|---|---|
| section / scope（基础、角色、负面） | **分段**（已经是用户自定义，语义更宽） |
| block（一个 Tag 块 / 段落） | 分段内按空行或启发式切出的**块** |
| Tag chip（名字 + 权重 + 译文） | 块内逐词条 chip |
| 块视图 / 原文（T / 田） | 分段卡片 / 段内纯文本切换 |
| 角色分区 | 暂不做（我们当前没有角色概念） |

实现要点：

- 新增 `src/lib/prompt-blocks.ts`：`parseBlocks(text) → Block[]`、`serializeBlocks(blocks) → text`、`editTag(...)`、`moveBlock(...)`。纯函数，先单测。
- **不改 `buildPrompt`**：它仍然吃 `PromptSegment[]` 的字符串。块只在编辑态存在，输出路径零改动——这是不被结构绑架的保险。
- 块的自动判定阈值要按中文重调：我们的提示词里有大量 `1.2::artist:xxx::` 权重串和中文注释行，NAS 的"中文 < 16 字"在我们的场景会把整段判成 paragraph，需要加一条"以 `//` 或 `#` 开头的行视为块标题"。
- 逐 Tag 编辑先只做三件事：**改权重、删一个、拖到另一段**。译文走现有词库/词典接口，不做在线翻译。

### 3.5 重绘闭环（最后做，但设计要现在定）

现在 `electron/lib/nai-api.ts` 只构造 `generate` / `img2img`（`action = ref ? 'img2img' : 'generate'`）。要重绘需要：

```
action: 'infill'
image: 原图 base64
mask:  蒙版 PNG（涂白 = 重画区域）
width/height: 与原图一致
strength / noise: 沿用现有参数
```

界面侧需要一块 mask 画布（涂抹 / 橡皮 / 笔刷大小 / 撤销），产出：
`operation = { kind:'inpaint', rect, maskFile, strength, prompt: 当前 segments }`，结果作为 child version。

扩图 = 画布扩边 + 分块 infill 拼接（NAS 也是这么做的，NAI 没有原生 outpaint）。

### 3.6 和「组合」「词库」的关系

- **组合**是横向的：跨作品复用一段整串。
- **版本线**是纵向的：同一作品内部的演进。
- 两者在版本行交汇：右键「存为组合」把某一版的完整提示词抽出去；组合抽屉里「送到工作台」生成一条新线的根，而不是接在别人作品后面。

---

## 4. 分阶段落地

| 阶段 | 内容 | 主要改动 | 验收 |
|---|---|---|---|
| **P0 数据底座** ✅ | lineage 字段 + 发号规则 + 迁移 + 版本树纯函数 | `electron/lib/lineage.ts`、`electron/main.ts`、`src/types.ts`、`scripts/verify-lineage.cjs` | `verify:lineage` 20 项 PASS；`smoke:data` 16 项含删除/保留链路 |
| **P1 版本栏** | 历史窗口加「版本」视图 + 一行 diff + 右键 | `GenResult.tsx`、`src/lib/version-diff.ts`、`styles.css` | GUI 冒烟：生成→改词→再生成，两版连成线；从第 1 版再生成 → 出现分支 |
| **P2 分支总览** | 全屏浮层 + lanes 布局 + 缩放平移 + Ctrl 对比 | 新 `BranchMap.tsx`、`lineage.css` | 单测 lanes 几何；冒烟点开/切版/对比 |
| **P3 块编辑** | parseBlocks + chips + 块菜单 + 双模式 | 新 `prompt-blocks.ts`、`PromptSegments.tsx` | 单测解析/序列化往返；改权重后输出正确 |
| **P4 局部重绘** | mask 画布 + infill + 子版本 | `nai-api.ts`、`Inpaint.tsx`、`main.ts` | 冒烟：涂一块 → 生成 → 版本行出现「局部重绘 · 强度 0.6」 |
| **P5 其余操作** | 扩图 / 放大 / 增强 / 变体 | 同上 + 操作条 | 每种操作都产出可回溯的子版本 |

顺序建议 P0 → P1 → P2，因为"一条线"的价值在版本栏就能看见；P3 与 P0–P2 无依赖，可以并行；P4/P5 依赖 P0 的 `operation` 字段。

---

## 5. 抄什么、不抄什么

**值得抄**：`parentId + branchId + number` 三件套；`append` 的分叉判定；`ImageOperation` 把"修图输入"也存进历史；`versionDiff` 的同名第 n 次配对；`PromptBlock` 的 range/separator 精确模型；块视图/原文双模式；分支总览的 lanes 布局。

**先不抄**：SQLite 全家桶（我们 JSON 够用，但要先修 200 条截断）；角色分区（V4 多角色，我们还没这个概念）；Agent/CLI；图片库导入与去重；导演工具；软删除 + 撤销令牌可以先简化成"删除前二次确认"。

**要改造再抄**：块类型判定阈值（中文/权重串场景需重调）；"导入原图 = 第 0 版"的特例（我们没有导入原图，根就是生成图）；一版多图（要先解决 batch 拆记录）。

---

## 6. 风险

| 风险 | 说明 | 对策 |
|---|---|---|
| 树断 | 200 条截断会砍掉祖先 | P0 必须同时改存储上限策略 |
| 覆盖写 | 渲染层整包回写 history，两个人/两个窗口同时改会丢 | 发号放主进程；回写改成按 id 合并 |
| 数据膨胀 | 每条记录都存整份 segments，几百版后 JSON 变大 | 只存必要的 `fields` + `operation.prompt`，其余按需；超过阈值再考虑 SQLite |
| 迁移误挂 | 自动按时间串链会把无关图连成一条 | 默认全部独立，只给手动「并入这条线」 |
| diff 性能 | 几百版、每版几十 Tag，全量算会卡 | 版本行只算"与父版"的 diff，按 id 缓存，切版时按需算 |

---

## 7. 进度

- **P0 数据底座：已完成。** 关系字段、发号、迁移、删除重挂、按作品保留、一版多图全部落地；`npm run verify:lineage` 20 项、`smoke:data` 16 项、`GUI_SMOKE` 均 PASS。
- 界面上已经有最小闭环：历史卡片显示「第 N 版」，右键「加载参数」（2026-12 起，原「以此版继续」并入此项；加载即接上版本线），操作条显示接续点，生成完自动把接续点挪到新版本。
- **下一步 P1**：把「历史与素材」开出「版本 / 列表」两个视图，版本行显示"相对上一版改了什么"，右键补齐分支操作；再往后是 P2 分支总览。
