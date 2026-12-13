# ADR-0005：图片区与卡片只走一条渲染链路（Scene + paintScene）

- 状态：`accepted`
- 日期：2026-12（本次按既有实现登记，具体落地日以提交历史为准）
- 提出者：AI（重构）/ 用户（验收）
- 批准者：用户
- 相关需求：REQ-005
- 取代/被取代：取代此前「DOM `object-fit` 排版 + canvas 导出各算一遍坐标」的做法

## 背景与问题

图片要出现在三处：漫画卡图片框、文字卡片配图、图片工具取景窗。最初预览用 DOM（`object-fit` + CSS 伪元素装饰），导出用 canvas 另算一套矩形。结果是同一个画面在预览与导出里对不上：位置、裁切、渐隐都可能不同。典型事故是漫画卡底部渐隐——写在 `.comic-image-wrap::before` 里，预览有、导出没有。

## 决策驱动因素

- 约束：导出必须是 canvas（无 DOM）。
- 质量属性：预览与导出像素级一致；一处修改两处生效。
- 兼容性：`Scene.pictures[].crop` 只在「画布就是取景窗口」时传，卡片只传 `src`。

## 候选方案

### 方案 A：保留 DOM 预览，导出时再对齐一次 CSS
- 优点：预览写起来简单。
- 缺点：两套坐标与两套装饰，永远会对不上；每加一个视觉效果就要写两遍。
- 风险：事故不可枚举（渐隐、圆角、滤镜都会各自出错）。

### 方案 B：几何抽成纯数据，绘制只写一份 canvas 函数，预览也用 canvas
- 优点：预览与导出调同一个函数，视觉差异不可能存在。
- 缺点：预览失去 DOM 的便利（文字排版、可访问性、样式继承都要自己做）。
- 风险：字号与换行需要自己量，得有一套稳定的度量方法。

## 决策

采用方案 B，三条边界固定下来：

- 几何：`components/comic/scene.ts`（纯计算，不持状态）。
- 绘制：`components/comic/paint.ts#paintScene`（预览 `CanvasStage` 与导出 `renderComicCard` / `renderImageDoc` 共用）。
- 交互：`components/comic/CanvasStage.tsx`（拖动文字、裁剪框）。

新增任何「预览里看得见」的装饰，必须画进 `paintScene`，不允许只写 CSS 伪元素 / `filter` / `box-shadow`。尺寸常量放在 `render.ts`（如 `FRAME_FADE_H`），预览与导出传同一个值。

## 后果

- 正面：视觉一致性问题从「逐项排查」变成「结构上不可能」；图片工具与卡片共用裁剪几何（`lib/image-edit.ts`）。
- 负面：文字排版要自己实现度量与换行；不能直接用 DOM 的样式能力。
- 需同步：`docs/ARCHITECTURE.md`「图片区渲染：Scene（纯几何）+ paintScene（唯一绘制入口）」、`CONTRIBUTING.md`「预览里看得见的视觉层必须由 paintScene 画」。

## 验证与回顾

- 验证：`npm run verify:canvas`（画布几何回归）；改完对比预览截图与导出图。
- 回顾触发：若出现「预览与导出不一致」的用户报告，先查是不是有人绕开 `paintScene` 写了第二套绘制。
