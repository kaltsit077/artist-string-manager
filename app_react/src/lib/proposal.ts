// P3：提案解析与词条差异只有一份实现（主进程侧纯模块），渲染层这里只做再导出，
// 避免「卡片解析」与「应用时主进程再解析」两份逻辑漂移。

export { parseProposal, diffTags, tokenizePrompt } from '../../electron/lib/ai/proposals';
