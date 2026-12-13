# 仓库文件结构

> 这份文档回答两件事：文件该放哪，以及「分组」到底落在磁盘的什么地方。
> 行为契约见 [`GROUPING.md`](GROUPING.md)；分层约束见 [`LAYERS.md`](LAYERS.md)。

## 1. 根目录

```text
画师串管理器/
├─ app_react/            唯一维护的实现（Electron 主进程 + React 渲染层）
├─ artist_manager/       Python 回退版源码，只作存档，不随功能迭代改动
├─ data/                 本机数据目录（不入库，布局见第 3 节）
├─ docs/                 契约、架构、设计规则与历史报告
├─ prototypes/           画布工作台原型（单文件 HTML，不参与构建）
├─ _archive/             本地归档：旧版源码备份、参考仓库、历史临时库（不入库）
├─ release/              本机安装包 / 构建产物（不入库）
├─ .scratch/             冒烟与临时脚本工作区（不入库，冒烟后自动清理）
├─ build.py              旧 Python 版单文件打包脚本（只服务 artist_manager）
├─ 启动新版.bat          源码启动入口（等价于在 app_react 里 npm start）
├─ AGENTS.md             给协作方的仓库规则
├─ CONTRIBUTING.md       提交规范与禁止入库清单
├─ README.md             用户视角的功能与使用说明
└─ .github/workflows/    自动检查
```

本机工具环境 `.venv/`、`.dotnet-cli/`、`.workbuddy/` 是隐藏目录，各自被工具使用，不属于仓库结构。

### 放置规则

| 要放的东西 | 位置 |
| --- | --- |
| 功能代码 | `app_react/`，按第 2 节分层 |
| 新的说明文档 / 契约 | `docs/`，文件名用大写主题词（如 `GROUPING.md`） |
| 一次性的阶段报告、审计、迁移记录 | `docs/archive/`，并在 [`archive/README.md`](archive/README.md) 挂一行索引 |
| 安装包、打包产物、旧版 exe | `release/` |
| 旧版源码快照、外部参考仓库 | `_archive/` |
| 冒烟副本、调试脚本、临时数据副本 | `.scratch/`（用 `ARTIST_DATA_DIR` 指向这里，别指向 `data/`） |
| 数据备份 | `data/.backups/`（由主进程 `backupFile()` 统一写入） |

`data/`、`_archive/`、`release/`、`.scratch/`、`*.bak`、`node_modules/`、构建产物都不进版本库。

## 2. app_react 分层

```text
app_react/
├─ electron/                 主进程（系统层）
│  ├─ main.ts                窗口 / 菜单 / 文件读写 / 所有 IPC 注册
│  ├─ preload.ts             渲染层唯一入口（主窗与词库小窗共用），方法名与 src/lib/api.ts 一一对应
│  └─ lib/                   纯模块，不 import electron，可单测
│     ├─ nai-api.ts          NovelAI 请求体、模型与采样器表、图生图
│     ├─ prompt-parser.ts    分词 / 权重 / 分组合并
│     ├─ tag-dictionary.ts   词典读写与译名
│     ├─ png-metadata.ts     PNG 元数据读取与回填
│     ├─ translation-service.ts  Google 翻译
│     ├─ lineage.ts          版本线与历史规范化
│     ├─ gen-extras.ts       Anlas 估算、批量种子等附加参数
│     ├─ text-key.ts         词条身份（归一化比较）
│     └─ zip-writer.ts       导出 ZIP
├─ src/                      渲染层（UI）
│  ├─ App.tsx / main.tsx     页签骨架与挂载
│  ├─ components/
│  │  ├─ library/            词库：分组树、列表、词条卡、弹窗
│  │  ├─ gen/                生图：主视图、画廊、预览、版本线、账户
│  │  ├─ canvas/             可组合画布工作台
│  │  ├─ combo/              组合抽屉
│  │  ├─ comic/              条漫/文本卡
│  │  ├─ dict/               词典页
│  │  ├─ imports/            粘贴导入
│  │  └─ ui/                 通用控件（Modal / Confirm / SearchSelect / 设置）
│  ├─ store/library.tsx      词库全局状态与写操作
│  ├─ lib/                   渲染层纯逻辑：api 类型、format、canvas-layout、lineage-view、thumbs、theme
│  └─ styles/                设计令牌 `tokens.css` + 分模块 CSS
├─ scripts/                  启动、构建、校验、冒烟、截图、changelog
├─ dist/ dist-electron/      构建产物（不入库）
└─ .dev-data/                Electron 开发 userData（不入库）
```

新增一组功能时的落位：业务组件进 `src/components/<模块>/`，只读逻辑进 `src/lib/`，文件系统操作进 `electron/main.ts` 并新增 `<>:<>` 形式的 IPC 通道，样式追加到 `src/styles/<模块>.css`，间距一律用 `tokens.css` 的 `--gap-*`。

## 3. data 目录

```text
data/
├─ artist_group_tags.json   词库唯一真相源：分组、层级、词条
├─ sections.json            目录（扁平分类，只有一层）
├─ dictionary.json          Danbooru 词典（用户自行导入，不随仓库分发）
├─ prompt_imports.json      粘贴导入历史
├─ artist_combo_history.json 组合历史
├─ translation-settings.json 在线翻译密钥（safeStorage 加密）
├─ images/<分组目录>/<词条目录>/<图片>   词条配图（见第 4 节）
├─ generate/
│  ├─ settings.json         生图设置：账户、模型、步数、画布布局、分段……
│  ├─ history.json          生成记录（含分组标签、版本线、参数）
│  └─ images/*.png          生成图，全部平铺在这一层
├─ .backups/                所有 .bak 备份，按「原文件名.原因-时间戳.bak」命名
├─ .trash/                  删除图片的回收站，只保留最近 30 项
├─ .audit-baseline/         迁移期的数据基线，只读留档
└─ .initialized             首次初始化标记，避免空库被当成新装重复播种
```

## 4. 图片分组：实际用的是目录，不是「未分组 / 分组1」占位文件夹

词库的图片按 **分组 → 词条** 两级目录落盘：

```text
data/images/
├─ 2D/                          ← 分组「画师/2D」的 dir
│  ├─ akagi_rio_2/              ← 词条目录（按词条文本安全化）
│  │  └─ akagi_rio_danbooru857574.jpg
│  └─ bunchi/
│     └─ __hatsune_miku...jpg
├─ 画师_肉感油腻/                ← 分组「画师/肉感油腻」的 dir
├─ 人物与角色/                   ← 顶级分组
├─ 画师串/                       ← 顶级分组「画师串」，它的词条是整串
└─ …
```

- 第一层目录名来自 `artist_group_tags.json[key].dir`，是独立字段，**和分组 key 解耦**：改分组名、把分组拖到别的父级，图片目录名都不变，图片跟着走；`画师/2D` 的 dir 是 `2D`，`画师/肉感油腻` 的 dir 是 `画师_肉感油腻`。
- 第二层是词条目录，用词条文本经 `safeName()` 处理后命名；同名自动加 `_2`、`_2_2` 避免覆盖。
- 只有「有配图的词条」才占一个目录，没有配图就不建目录；**不存在「未分组」文件夹**，也不存在「分组1 / 分组2」这种按序号命名的目录。
- 父分组（带子分类的那一层）自己可以挂词条，但所有写入入口都不直接往父级存；词条只能落在具体文件夹里。
- 分组被删时整目录移到 `data/.trash/`，撤回时再挪回原路径。

生图的「分组」是另一套，**不是文件夹**：

- `data/generate/images/` 是平铺的，所有生成图都在这一层。
- 分组只是 `history.json` 里每条记录的 `group` 字符串；没填就是「未分组」。
- 在画廊里把图移到别的分组，只改记录标签，不动文件；删分组也只把记录回落成「未分组」，图片保留。
- 只有导出 ZIP 时才按分组名建顶层目录（`未分组/xxx.png`）。

## 5. 验证

改完代码按改动面跑对应检查；交付前跑完整链路：

```bash
cd app_react
npm run typecheck && npm run build          # 分层与类型边界
npm run verify:canvas                       # 画布布局守卫
npm run smoke:data                          # 数据层冒烟（用 .scratch 副本）
npm run smoke:gui                           # GUI 冒烟（用 .scratch 副本，跑完还原 data）
# 或一次性：npm run verify:full
```
