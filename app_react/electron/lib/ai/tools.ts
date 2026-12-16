// P3 工具注册表（纯模块）：登记 AI 可用的工具与级别，供 system prompt 的【可用工具】与文档共用。
// 级别：read 只读（主进程直接执行并注入结果）；propose 提案（只产出结构化建议，不改数据）；
//       execute 执行请求（先产出请求，用户授权后由应用层调用现有 gen:run）。
// 这里只登记定义，不执行任何副作用；读写逻辑分别在 ipc/ai.ts 与 proposals.ts。

import type { AiTask } from './types';

export type AiToolLevel = 'read' | 'propose' | 'execute';

export type AiToolDef = {
  name: string;
  level: AiToolLevel;
  label: string;
  description: string;
};

export const AI_TOOLS: AiToolDef[] = [
  {
    name: 'read_segments', level: 'read', label: '读当前分段',
    description: '读取当前正面与负面分段的原文（含停用段标记），只读'
  },
  {
    name: 'read_params', level: 'read', label: '读当前参数',
    description: '读取当前模型与步数，只读'
  },
  {
    name: 'read_artists', level: 'read', label: '读画师串候选',
    description: '读取词库「画师串」分组的名称与截断预览，只读'
  },
  {
    name: 'read_tag_library', level: 'read', label: '读词库参考',
    description: '读取词库「构图与镜头 / 动作与姿势 / 表情 / 画风 / 光影」五组 tag，只读'
  },
  {
    name: 'read_history', level: 'read', label: '读最近生成',
    description: '读取最近 5 条生成记录的模型与提示词摘要，只读'
  },
  {
    name: 'propose_edits', level: 'propose', label: '提交修改提案',
    description: '输出 edits / paramEdits / artistSuggestions 的 JSON 提案；只展示、不改数据，用户点「应用」后由应用层校验并写回'
  },
  {
    name: 'propose_generate', level: 'execute', label: '请求授权生图',
    description: '输出 action: {tool:"generate", args:{prompt, negative?, model?, steps?, width?, height?}}；用户点「授权并生成」后由应用层领取一次性票据并调用现有 gen:run'
  }
];

/** 只有 propose 任务注入工具清单；其它任务的 system prompt 保持 P1/P2 形态。 */
export function toolsForTask(task: AiTask): AiToolDef[] {
  return task === 'propose' ? AI_TOOLS : [];
}
