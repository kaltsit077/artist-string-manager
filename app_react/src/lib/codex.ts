// 法典纯逻辑只在主进程侧一份（electron/lib/prompt-codex.ts：数据模型、解析、去重、分类标签）；
// 渲染层经这里取同一份实现与类型，不再另写解析或分类规则（与 lib/proposal.ts 同一做法）。
export {
  CODEX_BOOKS,
  CODEX_CATEGORIES,
  CODEX_CATEGORY_LABELS,
  dedupeCodexEntries,
  extractCodexIntroduction,
  isCodexIntroductionEntry
} from '../../electron/lib/prompt-codex';
export type {
  CodexBook,
  CodexCategory,
  CodexEntry,
  CodexIntroduction,
  CodexResult,
  CodexSnapshot
} from '../../electron/lib/prompt-codex';
