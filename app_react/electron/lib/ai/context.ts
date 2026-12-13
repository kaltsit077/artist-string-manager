// 上下文预算：估算用量、接近上限时提示、超限前裁剪（阶段 1 方案 §7）。
//
// 只影响「发给模型的请求」，绝不改本地保存的消息——原始对话永远完整。
// 预算按 contextWindow × 0.6：剩下的留给输出、工具结果与服务商自己的开销。

import type { AiMessage } from './types';
import { estimateMessages, estimateTokens } from './tokens';

/** 预算占比：0.6 是阶段 1 的固定口径，不做「按任务自适应」的花活。 */
export const BUDGET_RATIO = 0.6;

/** 触发提醒的阈值：用到预算的 80% 就提示，不必等到真的塞满。 */
export const DANGER_RATIO = 0.8;

export type ChatTurn = { role: 'system' | 'user' | 'assistant'; content: string };

export type ContextBudget = {
  used: number;
  limit: number;
  percent: number;
  danger: boolean;
  estimated: true;
};

export function budgetLimit(contextWindow: number): number {
  const window = Number(contextWindow);
  if (!Number.isFinite(window) || window <= 0) return Math.floor(128_000 * BUDGET_RATIO);
  return Math.floor(window * BUDGET_RATIO);
}

export function measureBudget(turns: Array<{ content?: string }>, contextWindow: number): ContextBudget {
  const limit = budgetLimit(contextWindow);
  const used = estimateMessages(turns);
  return {
    used,
    limit,
    percent: limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0,
    danger: limit > 0 && used >= limit * DANGER_RATIO,
    estimated: true
  };
}

/** 消息正文（阶段 1 只有 text part）。 */
export function messageContent(message: AiMessage): string {
  return (message.parts || [])
    .filter((part): part is { type: 'text'; text: string } => part?.type === 'text')
    .map(part => part.text)
    .join('');
}

/**
 * 按预算裁剪历史：从最旧的开始丢，但**至少保留最后一条用户消息**。
 * 返回被丢掉的消息 id，界面据此提示「本次只发送了最近 N 条」，而不是偷偷删本地数据。
 */
export function trimToBudget(
  messages: AiMessage[],
  contextWindow: number,
  reserveForReply = 0
): { kept: AiMessage[]; droppedIds: string[]; budget: ContextBudget } {
  const keep = messages.filter(message => message.status !== 'error');
  const turns = keep.map(message => ({ role: message.role, content: messageContent(message) }));
  let budget = measureBudget(turns, contextWindow);
  const target = Math.max(1, budgetLimit(contextWindow) - Math.max(0, reserveForReply));

  const droppedIds: string[] = [];
  let start = 0;
  while (start < keep.length - 1) {
    const used = estimateMessages(turns.slice(start));
    if (used <= target) break;
    droppedIds.push(keep[start].id);
    start += 1;
  }
  const kept = keep.slice(start);
  budget = measureBudget(kept.map(message => ({ content: messageContent(message) })), contextWindow);
  return { kept, droppedIds, budget };
}

/** 把消息整理成请求用的 role/content（阶段 1 不做工具调用折叠）。 */
export function toChatTurns(messages: AiMessage[], systemText = ''): ChatTurn[] {
  const turns: ChatTurn[] = [];
  if (systemText.trim()) turns.push({ role: 'system', content: systemText.trim() });
  for (const message of messages) {
    const content = messageContent(message);
    if (!content.trim()) continue;
    if (message.role === 'system') continue;
    turns.push({ role: message.role === 'assistant' ? 'assistant' : 'user', content });
  }
  return turns;
}

export function estimateReplyTokens(text: string): number {
  return estimateTokens(text);
}
