# ADR-0007：漫画项目数据结构（原生整页 + 独立分镜共存）

- 状态：**`accepted`（方案 B 原则批准，2026-12-16 用户拍板）**。注意：批准的是「独立漫画项目数据层 + 保留 `ComicCardData` 作成品卡片」这一**方向**；下文字段均为**草案，非最终契约**，正式实施前须进一步明确项目/章节/页面/分镜规划/生成资产之间的关系，以及整页与逐格生成的数据兼容方式，并以实施前更新的架构文档为准。
- 日期：2026-12-16
- 提出者：AI（P0 审查成果）
- 批准者：用户（原则批准方案 B，字段待细化）
- 相关规划：[总纲](../NOVELAI-AGENT-MANGA-PLAN.md) P4/P5/P6；相关需求：REQ-018
- 取代/被取代：无；本 ADR 描述**新增**结构，不替换现有单卡 `ComicCardData`
- 前置条件：P4 开工前须完成 NAI V5 API 实测（见 `P0-ARCHITECTURE-REVIEW.md §2`），未实测能力不得当已确认事实

## 背景与问题

现有漫画系统的最小单元是 `ComicCardData`（`src/components/comic/render.ts:13`）：一张卡片含 `images: ComicPicture[]`（多图纵向拼接）、文字图层 `textLayers`、打码 `marks`、`comments`、点赞等。它是一张「成品卡片」的渲染数据，能导出 PNG，但没有：

- 漫画项目 / 章节 / 页面；
- 剧本、角色配置、分镜规划；
- 原生整页图与逐格图两种来源的区分；
- 页面版式（分格位置、尺寸、阅读顺序）；
- 对白与分镜的结构化关联。

总纲 P4/P5 要同时支持「NAI 原生整页生成」与「独立分镜逐格生成」，并要求原始整页图不被覆盖、分镜规划数据与实际生成画面分离。这需要一个新的数据层，但不能推倒现有单卡（旧卡仍要能打开、导出）。

## 决策驱动因素

- **契约兼容**：现有 `ComicCardData` / `ComicPicture` 与图片编辑链路（`scene.ts`/`paint.ts#paintScene`/`render.ts`）必须继续可用，不改字段语义。
- **单一实现**：生图走 `gen:run` 一条路，归档走 `generate/history.json` + `generate/images/`（`main.ts:695,916,1175`），图片渲染走 `paintScene` 一条路——新结构只描述「内容与关系」，不重复实现这些能力。
- **来源诚实**：NAI 返回的一张整页图 ≠ 多个可编辑 Panel。数据结构必须能区分「原图」「规划分镜」「派生分镜图」，不能假装整页已经是可逐格编辑的对象。
- **可演进**：P4 只落地原生整页，P5 才加逐格；结构要能先容纳整页、后加逐格而不迁移数据。

## 候选方案

### 方案 A：直接扩展 `ComicCardData`
给单卡加 `project`/`panels`/`script` 字段。

- 优点：改动最小。
- 缺点：单卡本义是「成品渲染数据」，塞进项目/分镜后职责混淆；`paintScene` 与导出链路会被迫理解新字段；旧卡与新项目共用一种结构，兼容性判断复杂。
- 结论：否决。违反「单一职责」与「预览导出共用一条渲染链路」。

### 方案 B：新建独立漫画项目结构，单卡作为「成品出口」
`ComicProject → Chapter → Page`，页面持有剧本、分镜规划、生成资产；导出成卡片时再造一个 `ComicCardData`。

- 优点：职责清晰；旧卡完全不动；两种生成模式、后期编辑都有归属；可分阶段落地。
- 缺点：新增一层数据，卡片与项目之间需要一次「导出」转换。
- 结论：采纳。

### 方案 C：只给整页图加元数据
在现有历史记录上挂 `comicMeta`，不建项目。

- 优点：最轻。
- 缺点：无法承载剧本、分镜规划、角色、版式与多页；P5/P6 无处安放。
- 结论：否决。

## 决策

采用**方案 B**。新增独立的漫画项目数据层，现有 `ComicCardData` 保留为「导出/成品卡片」结构。

### 数据结构草案（字段名为建议，实施前随需求细化）

```
ComicProject {
  id, title, createdAt, updatedAt
  characters: ComicCharacter[]        // 角色配置，引用现有角色提示词/参考图，不复制
  chapters: ComicChapter[]
}
ComicChapter { id, title, pages: ComicPage[] }
ComicPage {
  id, index
  mode: 'native-full' | 'per-panel'    // 生成模式，必须记录，不可伪装
  script?: ComicScript                 // 剧情整理结果
  panelsPlan: PanelPlan[]              // 分镜规划（剧情/动作/景别/对白），非图片
  asset: PageAsset                     // 生成结果资产
  derivedPanels: DerivedPanel[]        // 从整页裁切的派生图，P5 用
}
PageAsset {
  kind: 'full-page'                    // P4 只有整页
  file, url, seed, prompt, charCaptions, params, createdAt
  historyId                            // 关联 generate/history.json 的版本记录
}
PanelPlan {
  id, order, purpose, characters, action, expression, shot, angle, composition, dialogue
}
DerivedPanel {
  id, fromPlanId, file, crop           // 裁切产物，原图不动
}
// P5 逐格模式：PageAsset 增加 kind:'per-panel'，每格各自持有历史引用。
```

### 关键规则

1. **原始资产不可覆盖**：`PageAsset.file` 指向的整页原图只读；裁切结果进 `derivedPanels`，导出成新版本，不写回原图。
2. **规划与结果分离**：`panelsPlan` 是规划文本，`DerivedPanel`/逐格图是实际画面。NAI 实际分格可能与规划不同，不做「规划即画面」的假设。
3. **复用现有链路**：生成只经 `gen:run`；`file`/`seed`/`prompt`/`params` 写入现有历史与 `generate/images/`；不新建图片根目录、不新建第二套生图客户端。
4. **预览与导出**：页面预览若用 canvas，几何走 `scene.ts`、绘制走 `paintScene`；不在组件里另写一套坐标换算。导出卡片时把选中画面转成 `ComicCardData`，走既有 `renderComicCard`。
5. **默认无字**：P4 原生整页默认不生成画内文字，对白走后期文字图层；原生文字模式作为可选，须实测 API 后开放。
6. **兼容旧数据**：旧 `ComicCardData` 无项目归属，读回时按现有单卡打开与导出，不强制迁移。

### 落地顺序（受依赖约束，非本 ADR 授权实施）

- P4：先建 `ComicProject/Chapter/Page` + `PageAsset(kind:'full-page')` + 剧本/分镜规划，接 `gen:run` 整页生成，原始资产归档。
- P5：加 `kind:'per-panel'` 与 `DerivedPanel`、单格重抽、页面版式编辑。
- P6：对白/气泡排版，导出成 `ComicCardData`。
- 每步以需求获批为前提，先改文档再改代码。

## 后果

- 正面：两种生成模式在同一项目里共存且来源可辨；旧卡不受影响；AI 只产出内容，写入/生图/导出仍在应用层。
- 负面：新增一层数据与一次「导出成卡片」的转换；页面预览若要复用 `paintScene` 需适配页面版式几何。
- 需同步（获批后）：`docs/ARCHITECTURE.md` 增「漫画项目数据层」条目、`REQUIREMENTS.md` 登记需求、`PROJECT_STATE.md` 更新状态。

## 验证与回顾

-  approval 前的「验证」仅为设计评审：确认能同时表达整页与逐格、能区分规划与结果、兼容旧卡、不产生第二套链路。
- 实施后的技术验证按仓库约定：只跑 `npm run typecheck && npm run build`，目检与冒烟留给用户。
- 回顾触发：若 P0 实测发现 API 返回分格边界元数据，可评估让 `DerivedPanel` 自动填充；若发现旧卡需批量迁移，另起 ADR。
