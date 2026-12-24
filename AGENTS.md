# Repository Guide

## 红线：动手前过这 9 条

> 全部来自返工事故（`lessons/LES-*`）或用户反复点名的高频错误。犯一次代价极大。
> 其余规则见下方「规则索引」，按需读详版；权威正文是 [CONTRIBUTING.md](CONTRIBUTING.md)，冲突以它为准。

1. **一件事只留一个实现。** 动手前先搜有没有现成的（权重语法、右键菜单、落盘字段、弹层、IPC、备份、页签语义）；再写一份就是分叉——本仓库最高频错误类型。
2. **先认定对象，再动手。** 截图只证明长什么样，不证明在哪个模式 / 容器 / 浮层；用类名 / 文案 / id 在 `app_react/src` 里定位，定位不到就问一句。〔LES-0001〕
3. **先确认期望，再动手。** 需求含「搬到 / 改成 / 直接在这里」就先复述「你要的是 X，做好后你会看到 Y」并等确认；不许用「先做一版给你看」代替。〔LES-0002〕
4. **一条链路一次做完。** 同一份数据的所有出口（历史页 / 生图 / 回收站 / 版本线）对齐同一组动作；单条有的批量也要有。〔LES-0003〕
5. **看得见的视觉层必须由 canvas 画。** CSS 伪元素 / filter 导出拿不到；渐隐、点赞、底色都要 `paintScene` 一份。〔LES-0004〕
6. **批量删图走 `deleteHistoryImages` 整条判定。** 别按张串行调；整条命中 / 部分命中分开处理。〔LES-0005〕
7. **`rootDir` 在 `app.whenReady()` 后读。** 注册期读到的是空串，逻辑会静默失效。〔LES-0006〕
8. **改完只跑 `typecheck` + `build` 就停手。** 不跑 smoke / verify、不写一次性脚本；冒烟与目检交给用户。〔ADR-0004〕
9. **扣费与显示以真实请求为准。** 界面档位 / 余额差都不能替实际扣费：手改宽高必须同步档位、工具条按真实像素显示；「实测扣费」只在同账户且不超过理论上限时采信，超限只记「余额异动」（中转站余额接口可能跳变）。〔LES-0007〕

## 规则索引：按需读，别在入口堆长句

| 主题 | 详版位置 |
|---|---|
| 先判定分叉 / 更小方案 / 契约影响 | `CONTRIBUTING.md`「先判定，再动手」 |
| 先认定对象 / 先确认期望 | `CONTRIBUTING.md` 同名两节；`LESSONS_LEARNED.md` LES-0001/0002 |
| 一条链路一次做完 / 复用逻辑不复用版式 | `CONTRIBUTING.md` 同名两节；LES-0003 |
| 同一件事只留一个入口 / 输入框不许锁死 / 词库入口两处 / GroupSelect / 翻译浮层 / 浮层 z 阶梯 | `CONTRIBUTING.md`「代码与视觉」；数字输入唯一实现 `components/ui/NumberInput.tsx`；浮层数值在 `styles/tokens.css` |
| 预览视觉走 canvas / 批量删图 / rootDir / 扣费口径 | `CONTRIBUTING.md`「代码与视觉」；LES-0004/0005/0006/0007；`lib/gen-cost.ts` |
| 整串三字段 / 图片渲染链路 / 页签语义 | `docs/ARCHITECTURE.md` |
| 分层 / 目录落盘 / 布局契约 | `docs/LAYERS.md`、`docs/REPO-STRUCTURE.md`、`docs/FRONTEND-LAYOUT-RULES.md` |
| 助手只做静态检查 | `CONTRIBUTING.md`「交付前校验」；`docs/decisions/ADR-0004` |
| 提交前缀 / 一项一提交 / 禁止提交内容 / 视觉核对副本 | `CONTRIBUTING.md`「分支与提交」「完成一项工作就提交一次」「不能提交的内容」「代码与视觉」 |
| 唯一实现 `app_react/` / Electron 安全边界 / Python 存档 | `CONTRIBUTING.md`「代码与视觉」；`docs/LAYERS.md` |
| 入口顺序 / 规则优先级 / 不可擅自做的事 | `AI_RULES.md` |

## 日常约束（最硬的两条）

- 完成一项工作就本地提交一次，**按路径 `git add`**，不 `git add -A`；推送交给每天 11:00 的自动化。
- 禁止提交 `data/`、图片、密钥、`node_modules/`、构建产物、`.workbuddy/`、临时目录；提交前 `git status` 目检。
