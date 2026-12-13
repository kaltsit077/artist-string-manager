# 前端布局契约（画布窗口）

适用范围：`app_react` 的生图画布与所有放进 `cw-window` 的模块。画布窗口只有 220–320px 宽、120–500px 高，原先按三栏（左栏 340–400px）写的表单在这里会挤断。这些规则是硬约束，不是偏好。

## 五条硬规则

### 1. 按钮文字不换行，容器负责换行

按钮一律 `white-space: nowrap; flex-shrink: 0`。一行放不下时让**整行折行**，不允许把一个按钮的文字折成两行。

```css
/* 正确 */
.result-head { display: flex; flex-wrap: wrap; gap: 6px 8px; }
.result-head h2 { flex: 1 1 100%; }
.result-head .inline-actions .mini { flex: 0 0 auto; white-space: nowrap; }
```

已发生：「恢复转换图片索引」被折成 `恢复转换图 / 片索引`，「打开目录」被折成 `打开目 / 录`。

### 2. 每个 flex 行都要能折，每个可伸缩项都要有 `min-width: 0`

否则子项按内容最小宽度撑开，把兄弟元素挤出容器，出现「文字贴着滚动条」「按钮被截断」。

```css
.account-bar { flex-wrap: wrap; }
.account-pick { flex: 1 1 100%; min-width: 0; }
.account-meta { flex-wrap: wrap; }
.account-meta .anlas-line { flex: 1 1 auto; min-width: 84px; text-align: right; }
```

已发生：账户下拉与「＋ 账户管理」互相挤压；「已配置 Key / 测试连接 / Anlas」三块挤在一行分不开。

### 3. 控件占满可用宽度，不用魔法数

卡片内的下拉、输入框用 `left/right` 或 `width: calc(100% - Npx)` 占满父容器；全局 `max-width: 150px` 这类旧规则必须在具体容器里重置。

```css
.history-card-group {
  left: 6px; right: 6px; top: 3px; bottom: 3px;
  width: calc(100% - 12px); max-width: none; box-sizing: border-box;
}
```

已发生：历史卡片下方的「未分组」下拉只占卡片约七成宽，靠左悬空。

### 4. 浮层按实测尺寸夹回视口

禁止用「菜单项数 × 固定行高」或写死宽度估算位置。渲染后读 `getBoundingClientRect()`，再 clamp 到 `innerWidth/innerHeight`，并留 8px 边距。菜单项本身要 `white-space: normal; overflow-wrap: anywhere`，长文案不许靠截断解决。

已发生：右键菜单「以此版继续（接在它后面）」右侧被切，菜单整体贴在画面右缘外。

### 5. 矮窗口进入紧凑模式，模块坞新增窗口不重叠

- 窗口高 < 190px 自动加 `is-compact`：隐藏次要信息与标题 hint（完整文案放 `title`），只留主控件。`风格提示词` 在紧凑模式下只显示输入框。
- 默认左栏只放 **账户 / 模型 / 提示词** 三个窗口；风格提示词等参数模块从模块坞按需打开，不预置成一条缝。
- `addModule()` 必须扫描画布，选与现有窗口**重叠面积最小**的位置，不能一律堆在左上角。

已发生：风格提示词窗口被压到只剩标题一条缝；从模块坞连加几个窗口后全部叠在左上角。

## 验证（改样式后必须全跑）

```bash
cd app_react
npm run typecheck
npm run build
npm run verify:canvas   # 窗口几何、默认模块清单、新增窗口不重叠
npm run smoke:gui       # GUI 对齐守卫：按钮单行、下拉占满、状态行不裁切、紧凑模式、菜单在视口内
SMOKE_SHOT=1 node scripts/run-smoke.cjs   # 可选：把生图页渲染截图落到系统临时目录 wb-align-check.png
```

`smoke:gui` 里的对齐守卫是回归下限，不是目检替代品。截图必须实际打开看：有没有截断、重叠、靠边、半截文字、控件悬空。

## 字号规范

字号只在 `tokens.css` 定义，组件不散写具体 px。四档阶梯：

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `--fs-xs` | 11.5px | 可读底线：角标、计数、最小提示（旧 9~10.5px 抬到这里） |
| `--fs-sm` | 12.5px | 次要说明、`.small-text`、`.muted` |
| `--fs-base` | 14.5px | 正文基准（`body`），表单输入与按钮 |
| `--fs-lg` | 16px | 标题 |

次要文字用 `--muted` 色并带 `font-weight: 500`，保证在浅底上可辨；极弱的 `--faint` 不加粗，维持层次。**不再新增小于 11.5px 的字号**：看不清的小字比多占几像素更糟。改样式后按下面的守卫 + 目检确认按钮不换行、文字不裁切。

## 交付前自检

- [ ] 所有按钮文字在一行内完整显示
- [ ] 每个窗口的水平方向没有内容溢出或贴着滚动条
- [ ] 卡片内控件占满卡片宽度，左右边距对称
- [ ] 右键菜单、浮层、下拉面板完整落在视口内
- [ ] 窗口变矮时隐藏次要信息，而不是把主控件切掉
- [ ] 从模块坞新增窗口后不与现有窗口重叠
- [ ] 上面五条命令全绿，并目检过渲染截图
