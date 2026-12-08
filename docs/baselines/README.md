# 行为基准（阶段 1 建立，存档）

> 这份对照机制随旧版一起退休：`app_electron/scripts/capture-baseline.cjs`、`app_react/scripts/verify-baseline.cjs`、`verify-ipc-contract.cjs`、`compare-normalize.cjs` 都已在 2026-12-05 删除，`npm run baseline` / `verify:ipc` / `compare:normalize` 不再可用。本目录的 JSON 只作历史留档：`module-baseline.json` 是迁移前旧模块的输出快照，`react-module-baseline.json` 是迁移后新模块的输出快照，两者可人工比对，但无法再自动重跑。现行回归靠 `npm run verify:full`（数据、画布、生图、代理、血缘、快捷面板的冒烟与单测）。

本目录存放 TS 等价迁移前的**行为基准**，用于迁移后逐字段对照，证明"逻辑没变"。

## 文件

- `module-baseline.json`：四类纯模块输出基准，由已删除的 `app_electron/scripts/capture-baseline.cjs` 生成。

## 四类基准与采集脚本

| 基准 | 函数 | 固定输入 | 覆盖点 |
| --- | --- | --- | --- |
| parser | `parsePrompt()` / `keywordCategory()` / `normalizeTextKey()` | 4 段提示词 + 7 个词 + 3 个规范化串 | 段落标记、权重、artist 前缀、中英混排、分类 |
| nai-api | `buildPayload()` / `endpointOf()` / 常量 | 2 个 v4/v5 模型 + 1 个非法模型 | payload 分支、参数 clamp、模型回退 |
| dictionary | `createApi().search()` / `toEn()` / `normalizeKey()` | 固定 mini 词库 7 条 + 6 个查询 | 排序档位、反查、下划线归一化 |
| png-metadata | `extract()` | 内存构造的 3 个 PNG（NAI Comment / WebUI parameters / 无提示词） | 两种元数据格式 + 无提示词时**抛错**行为 |

## 如何重跑对照（TS 迁移后）

```bash
cd app_react
npm run build        # tsc -p tsconfig.electron.json → dist-electron/lib/*.js
npm run baseline     # = node scripts/verify-baseline.cjs
```

`app_react/scripts/verify-baseline.cjs` 会同时加载旧 `app_electron/*.cjs` 与新 `dist-electron/lib/*.js`：

1. **实时逐项对照**：117 组固定输入（parser 54 / nai 14 / dict 37 / png 6 / translation 6），全部 `assert.deepStrictEqual`；任一不一致即 exit 1 并打印差异。
2. **基准复现**：用同一固定输入重建 `module-baseline.json` 的结构（忽略 `capturedAt` / `note`），先用旧模块复现证明脚本输入一致，再用新模块比对证明行为未漂移。
3. 通过时输出 `VERIFY_BASELINE: PASS`，并写出 `react-module-baseline.json` 留档。

> 阶段 3 实测结果（2026-11-30）：117/117 通过，基准复现 PASS。

## 已知行为（迁移时必须保持，不要"顺手修正"）

1. `png.extract()` 在 PNG 无提示词时**抛异常**（基准 `pngMetadata.noText.throws` 已记录）——迁移后不得改成静默返回。
2. `dict.createApi()` 的 `search()` 返回的 `cat` 在某些输入下为空字符串——这是 `groupFrom()` 的既定映射行为，不得在迁移时"优化"。
3. `buildPayload()` 对非法 model 回退到 `nai-diffusion-5-full`，对 prompt 做 `trim()`——保持。
4. `parsePrompt()` 的 `sectionScope` / `marker` / `suggested` 等字段必须逐字段一致——这些是分类管线的依赖。

## 基准适用场景与边界

- 本基准是**纯函数级**对照，不含 IPC/文件/UI。
- 迁移完整行为还需 §7.2 的数据测试与集成测试（见 `../archive/MIGRATION_AUDIT.md`）。
- 基准脚本的输入全部硬编码、无外部文件依赖，保证任何机器重跑结果一致。
