// 上下文预算：估算用量、接近上限时提示、超限前裁剪（阶段 1 方案 §7，阶段 2 加图片裁剪）。
//
// 只影响「发给模型的请求」，绝不改本地保存的消息——原始对话永远完整。
// 预算按 contextWindow × 0.6：剩下的留给输出、工具结果与服务商自己的开销。
// 阶段 2 裁剪顺序：旧图片 → 早期对话（工具结果留给阶段 3）；被丢的图只影响本次请求。

import type { AiMessage } from './types';
import { estimateImageTokens } from './vision';
import { estimateTokens } from './tokens';

/** 预算占比：0.6 是阶段 1 的固定口径，不做「按任务自适应」的花活。 */
export const BUDGET_RATIO = 0.6;

/** 触发提醒的阈值：用到预算的 80% 就提示，不必等到真的塞满。 */
export const DANGER_RATIO = 0.8;

export type TextPart = { type: 'text'; text: string };
export type ImagePart = { type: 'image_url'; image_url: { url: string } };
export type ChatContent = string | Array<TextPart | ImagePart>;
export type ChatTurn = { role: 'system' | 'user' | 'assistant'; content: ChatContent };

/** 图片 refId → data URL；返回 null 表示不可用（调用方追加说明，不静默丢）。 */
export type ResolveImage = (refId: string) => string | null;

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

/** 一条消息里所有 text part 拼成的纯文本（图片 part 不计入）。 */
export function messageContent(message: AiMessage): string {
  return (message.parts || [])
    .filter((part): part is { type: 'text'; text: string } => part?.type === 'text')
    .map(part => part.text)
    .join('');
}

function messageImageRefs(message: AiMessage): string[] {
  return (message.parts || [])
    .filter((part): part is { type: 'image'; refId: string } => part?.type === 'image' && Boolean(part.refId))
    .map(part => part.refId);
}

/** 一次请求的 token 估算：文本按字符，图片单独给 imageCosts，全部标 estimated。 */
export function requestTokens(
  turns: Array<{ content?: ChatContent; imageCosts?: number[] }>
): number {
  let total = 0;
  for (const turn of turns) {
    const content = turn.content;
    if (typeof content === 'string') {
      total += estimateTokens(content) + 4;
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (part.type === 'text') total += estimateTokens(part.text);
        else total += 200; // 没量到尺寸的图按最小估算
      }
      total += 4;
    }
    for (const cost of turn.imageCosts || []) total += cost;
  }
  return total;
}

export function measureBudget(turns: Array<{ content?: ChatContent }>, contextWindow: number): ContextBudget {
  const limit = budgetLimit(contextWindow);
  const used = requestTokens(turns);
  return {
    used,
    limit,
    percent: limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0,
    danger: limit > 0 && used >= limit * DANGER_RATIO,
    estimated: true
  };
}

export type TrimResult = {
  kept: AiMessage[];
  droppedIds: string[];
  /** 本轮因超出预算而未发送的 refId（阶段 2 新增；旧调用方忽略即可）。 */
  omittedImageIds: string[];
  budget: ContextBudget;
};

/**
 * 按预算裁剪历史：超限时先丢最旧消息的 image part（记 omittedImageIds），仍超再从最旧整条丢，
 * 且至少保留最后一条用户消息。所有改动只在返回副本里，本地消息对象不动。
 */
export function trimToBudget(
  messages: AiMessage[],
  contextWindow: number,
  reserveForReply = 0,
  imageCostOf?: (refId: string) => number
): TrimResult {
  const keep = messages
    .filter(message => message.status !== 'error')
    .map(message => ({ ...message, parts: message.parts.slice() }));
  const omittedImageIds: string[] = [];
  const cost = (refId: string) => (imageCostOf ? imageCostOf(refId) : 200);

  const usedOf = (list: AiMessage[]) => requestTokens(list.map(message => ({
    content: messageContent(message),
    imageCosts: messageImageRefs(message).map(cost)
  })));

  const target = Math.max(1, budgetLimit(contextWindow) - Math.max(0, reserveForReply));

  // 第一步：从最旧的消息开始摘图片，直到进预算或没有图片可摘。
  for (let i = 0; i < keep.length && usedOf(keep) > target; i += 1) {
    const parts = keep[i].parts;
    for (let p = parts.length - 1; p >= 0 && usedOf(keep) > target; p -= 1) {
      const part = parts[p];
      if (part && part.type === 'image') {
        omittedImageIds.push(part.refId);
        parts.splice(p, 1);
      }
    }
  }

  // 第二步：仍超预算则按既有规则从最旧丢整条消息，至少保留最后一条。
  const droppedIds: string[] = [];
  let start = 0;
  while (start < keep.length - 1 && usedOf(keep.slice(start)) > target) {
    droppedIds.push(keep[start].id);
    start += 1;
  }
  const kept = keep.slice(start);
  const budget = measureBudget(
    kept.filter(message => message.role !== 'system').map(message => ({ content: messageContent(message) })),
    contextWindow
  );
  return { kept, droppedIds, omittedImageIds, budget };
}

/**
 * 把消息整理成请求用的 role/content。systemText 由 runTurn 注入；
 * resolveImage 有图且能取到时返回数组形态，取不到退化成文本并追加「（引用图已不可用）」，不静默丢图。
 */
export function toChatTurns(messages: AiMessage[], systemText = '', resolveImage?: ResolveImage): ChatTurn[] {
  const turns: ChatTurn[] = [];
  if (systemText.trim()) turns.push({ role: 'system', content: systemText.trim() });
  for (const message of messages) {
    const text = messageContent(message);
    const refs = messageImageRefs(message);
    if (message.role === 'system') continue;

    const parts: Array<TextPart | ImagePart> = [];
    if (text.trim()) parts.push({ type: 'text', text });
    for (const refId of refs) {
      const url = resolveImage ? resolveImage(refId) : null;
      if (url) parts.push({ type: 'image_url', image_url: { url } });
      else parts.push({ type: 'text', text: '（引用图已不可用）' });
    }

    if (!parts.length) continue;
    const role = message.role === 'assistant' ? 'assistant' : 'user';
    if (parts.length === 1 && parts[0].type === 'text') turns.push({ role, content: (parts[0] as TextPart).text });
    else turns.push({ role, content: parts });
  }
  return turns;
}

export function estimateReplyTokens(text: string): number {
  return estimateTokens(text);
}

export { estimateImageTokens };
