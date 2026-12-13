# REQUIREMENTS.md — 需求索引与范围边界

> 需求索引层。单项需求的详细验收标准放 `docs/requirements/`（暂无独立文件，够复杂时再拆），本页只做**范围边界 + 索引**。
> 已实现的行为细节以代码与 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) 为准；本页不替代它们。

## 1. 项目目标

给个人使用的 Windows 桌面工具：把散落的画师串、提示词词条、词典收进一个可检索的本地词库，从这里组装提示词、抽画师串，直接调用 NovelAI 出图，并把结果排成可导出的漫画卡 / 文字卡片。数据留在本机 `data/`，不依赖账号与云服务。

## 2. 范围

### 本项目包含

- 词库：分组、侧栏目录（用户可编辑）、词条（含权重语法）、组合词、词典（Danbooru）导入与联想、目标分组单控件。
- 提示词：分段编辑、分段预设、词条清单（去重 / 加权 / 定位）、右键翻译（只读）、画师串抽卡。
- 生图：NovelAI 文生图 / 图生图、采样参数、历史与版本线、回收站、加载参数。
- 产出：漫画卡（图片区 + 评论区 + 点赞 + 打码 + 导出）、文字卡片、图片工具（裁剪 + 文字图层）。
- 画布：自由画布的模块窗口（可移动 / 缩放 / 记忆布局）、词库小窗（置顶独立窗口）。
- AI 创作助手：阶段 1（模型与对话基础设施，`data/ai/` 独立存放）。

### 本项目不包含

- 多用户、账号体系、权限模型。
- 云同步、在线协作、把 `data/` 上传到任何服务。
- 词库内容的自动翻译回写（翻译结果只读，见 `CONTRIBUTING.md`）。
- 对外发布 API 或插件体系。

### 暂缓事项

- 文生图三栏工作台：`GenView#BENCH_ENABLED = false` 暂停，恢复时改回 `true`，不要另写一套三栏。
- AI 创作助手阶段 2 及以后：设计见 `docs/AI-PHASE2-PLAN.md`，未批准实施。
- macOS / Linux 发布形态：`[UNKNOWN]` 是否需要，当前只按 Windows 开发。

## 3. 需求管理规则

- 每项需求有稳定 ID：`REQ-NNN`，不复用编号。
- 每条至少含：标题与背景、用户价值、行为与边界条件、验收标准、优先级、状态、相关模块 / ADR、来源与批准记录。
- 状态：`proposed / approved / in_progress / implemented / verified / deferred / rejected`。
- **不得凭 AI 推断创建 `approved` 需求**；AI 提的建议一律 `proposed`。
- `implemented` 只表示代码里有实现；`verified` 需要用户验收记录，两者不混用。

## 4. 验收标准

写可观察的结果，不写实现方式：

- 合格：「在卡片评论区里直接改评论，不弹浮窗，导出图里不出现编辑控件。」
- 不合格：「用更好的方式处理评论编辑。」

重要功能优先用 Given / When / Then：

```text
Given：初始条件
When：用户或系统执行某动作
Then：可观察结果
And：必须保持的约束
```

## 5. 已登记需求（索引）

> 状态 `implemented` = 代码中可观察到实现（`[OBSERVED]`）；验收记录尚未逐条补齐，因此不标 `verified`。

| ID | 需求 | 状态 | 落实位置（证据） |
|---|---|---|---|
| REQ-001 | 生图页词库入口只有「坞里一项 + 每段取词图标」，坞里打开的是置顶词库小窗 | implemented | `src/QuickApp.tsx`、`electron/main.ts`（`query: {quick:'1'}`）、`docs/ARCHITECTURE.md`「词库小窗 = 词库本体」 |
| REQ-002 | 历史删图支持单张与批量，回收站对齐批量恢复 / 批量永久删除 | implemented | `lib/gen-history.ts#deleteHistoryImages`、`GenView#restoreRecords/deleteRecords`、`gen:delete-many` |
| REQ-003 | 分段预设只取段数与段名，现有文字按序灌入，绝不覆盖内容 | implemented | `lib/format.ts#fillPresetSegments`、`components/gen/PromptSegments.tsx` |
| REQ-004 | 选词库目标分组只有一个控件（表单里 `type:'group'`） | implemented | `components/library/GroupSelect.tsx`、`lib/domain.ts#groupTargets` |
| REQ-005 | 图片区预览与导出共用一条渲染链路，渐隐等装饰由 canvas 绘制 | implemented | `components/comic/scene.ts`、`paint.ts#paintScene`、`render.ts#FRAME_FADE_H` |
| REQ-006 | 提示词翻译只读，不回写正文 | implemented | `ui/TranslateCard.tsx`、`lib/translate.ts` |
| REQ-007 | 画布窗口按模块设最小尺寸，窄窗收缩次要信息，画布不自己滚动 | implemented | `CANVAS_MODULE_MIN`、`.cw-*` 的 `overflow: clip`、`PromptSegments#scrollBodyTo` |

## 6. 已确认的产品约束（不属于新需求，改之前必须先问）

- 文生图工作台暂停用，不新增三栏实现。
- 词库入口只有两处，不加回顶栏「小窗」按钮与页内「打开小窗」按钮。
- 不引入节点连线这类未被要求的可视化机制。
- 视觉沿用「朱砂档案」令牌，不套通用模板。
- 助手不替用户跑冒烟 / 截图，只跑 `typecheck` + `build`（见 `CONTRIBUTING.md`「交付前校验」）。

## 7. 需求变更

变更必须说明：改了什么与为什么、对已有验收标准的影响、对架构 / 接口 / 数据 / 测试的影响、是否需要 ADR、由谁批准。
不得通过改实现或改措辞悄悄改变已确认的需求。
