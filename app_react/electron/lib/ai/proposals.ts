// P3 提案的纯逻辑：解析模型 JSON、创作数据修订号、词条级差异、写回计划、生图参数白名单。
// 纯模块：不 import electron / fs，无副作用；主进程与渲染层共用同一份实现（渲染层经 src/lib/proposal.ts 再导出）。
// 约束：解析失败返回 null，不抛错、不自动修补；写回只改目标段的目标字段，不做「整段替换」。

import type {
  AiGenerateArgs, AiProposal, AiProposalEdit, AiProposalParamEdit
} from './types';

const LIMITS = {
  edits: 12,
  paramEdits: 4,
  suggestions: 5,
  summary: 500,
  note: 1000,
  reason: 300,
  prompt: 20000,
  segmentId: 60,
  name: 40,
  artistName: 80,
  sampler: 40
} as const;

const asText = (value: unknown): string => (typeof value === 'string' ? value : '');
const cleanText = (value: unknown): string => asText(value).replace(/\s+/g, ' ').trim();

/** 取可解析的 JSON 对象：优先 ```json 代码块，其次首个 { 到末个 }。 */
export function extractJsonObject(text: string): any {
  const source = String(text || '').trim();
  if (!source) return null;
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced ? fenced[1].trim() : '', source];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try { return JSON.parse(candidate); } catch {}
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(candidate.slice(start, end + 1)); } catch {}
    }
  }
  return null;
}

function parseEnabled(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  if (value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

function normalizeEdit(raw: any): AiProposalEdit | null {
  if (!raw || typeof raw !== 'object') return null;
  const segmentId = String(raw.segmentId ?? raw.segment_id ?? '').trim().slice(0, LIMITS.segmentId);
  if (!segmentId) return null;
  const target: AiProposalEdit['target'] = raw.target === 'negative' ? 'negative' : 'prompt';
  const field: AiProposalEdit['field'] = raw.field === 'name' || raw.field === 'enabled' ? raw.field : 'text';
  if (field === 'enabled') {
    const before = parseEnabled(raw.before);
    const after = parseEnabled(raw.after);
    if (before === null || after === null) return null;
    return { target, segmentId, field, before, after };
  }
  if (typeof raw.before !== 'string' || typeof raw.after !== 'string') return null;
  return {
    target, segmentId, field,
    before: raw.before.slice(0, LIMITS.prompt),
    after: raw.after.slice(0, LIMITS.prompt)
  };
}

function normalizeParamEdit(raw: any): AiProposalParamEdit | null {
  if (!raw || typeof raw !== 'object') return null;
  const key = raw.key === 'steps' || raw.key === 'model' ? raw.key : null;
  if (!key) return null;
  if (key === 'steps') {
    const before = Number(raw.before);
    const after = Number(raw.after);
    if (!Number.isFinite(before) || !Number.isFinite(after)) return null;
    return { key, before: Math.round(before), after: Math.round(after) };
  }
  if (typeof raw.before !== 'string' || typeof raw.after !== 'string') return null;
  const before = raw.before.trim().slice(0, 80);
  const after = raw.after.trim().slice(0, 80);
  if (!before || !after) return null;
  return { key, before, after };
}

function normalizeActionArgs(raw: any): AiGenerateArgs | null {
  if (!raw || typeof raw !== 'object') return null;
  const args: AiGenerateArgs = {};
  const prompt = asText(raw.prompt).slice(0, LIMITS.prompt);
  if (prompt.trim()) args.prompt = prompt;
  const negative = asText(raw.negative).slice(0, LIMITS.prompt);
  if (negative.trim()) args.negative = negative;
  const model = cleanText(raw.model).slice(0, 80);
  if (model) args.model = model;
  const number = (value: unknown): number | undefined => {
    if (value === null || value === undefined || value === '') return undefined;
    const n = Number(value);
    return Number.isFinite(n) ? n : undefined;
  };
  const steps = number(raw.steps);
  if (steps !== undefined) args.steps = steps;
  const width = number(raw.width);
  if (width !== undefined) args.width = width;
  const height = number(raw.height);
  if (height !== undefined) args.height = height;
  const scale = number(raw.scale);
  if (scale !== undefined) args.scale = scale;
  const seed = number(raw.seed);
  if (seed !== undefined) args.seed = seed;
  const sampler = cleanText(raw.sampler).slice(0, LIMITS.sampler);
  if (sampler) args.sampler = sampler;
  if (raw.seedMode === 'fixed' || raw.seedMode === 'random') args.seedMode = raw.seedMode;
  return Object.keys(args).length ? args : null;
}

/**
 * 解析模型输出的提案。至少要有一个结构化字段（edits / paramEdits / artistSuggestions / action），
 * 否则返回 null，界面回落显示原文。字段裁剪与类型校验只做钳制，不抛错。
 */
export function parseProposal(text: string): AiProposal | null {
  const raw = extractJsonObject(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const edits = (Array.isArray(raw.edits) ? raw.edits : [])
    .slice(0, LIMITS.edits)
    .map(normalizeEdit)
    .filter((item: AiProposalEdit | null): item is AiProposalEdit => Boolean(item));

  const paramEdits = (Array.isArray(raw.paramEdits) ? raw.paramEdits : [])
    .slice(0, LIMITS.paramEdits)
    .map(normalizeParamEdit)
    .filter((item: AiProposalParamEdit | null): item is AiProposalParamEdit => Boolean(item));

  const artistSuggestions = (Array.isArray(raw.artistSuggestions) ? raw.artistSuggestions : [])
    .slice(0, LIMITS.suggestions)
    .map((item: any) => {
      const name = cleanText(item?.name).slice(0, LIMITS.artistName);
      if (!name) return null;
      return { name, reason: cleanText(item?.reason).slice(0, LIMITS.reason) };
    })
    .filter((item: { name: string; reason: string } | null): item is { name: string; reason: string } => Boolean(item));

  const actionArgs = raw.action && typeof raw.action === 'object' && raw.action.tool === 'generate'
    ? normalizeActionArgs(raw.action.args)
    : null;

  if (!edits.length && !paramEdits.length && !artistSuggestions.length && !actionArgs) return null;

  const summary = cleanText(raw.summary).slice(0, LIMITS.summary) || '修改提案';
  const proposal: AiProposal = { summary, edits };
  if (paramEdits.length) proposal.paramEdits = paramEdits;
  if (artistSuggestions.length) proposal.artistSuggestions = artistSuggestions;
  if (actionArgs) proposal.action = { tool: 'generate', args: actionArgs };
  const note = cleanText(raw.note).slice(0, LIMITS.note);
  if (note) proposal.note = note;
  return proposal;
}

// ---------- 修订号与参数摘要（纯 JS 双 FNV-1a，不依赖 node:crypto，主进程/渲染层都能跑）----------

function fnv1a(text: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function hashString(text: string): string {
  const source = String(text ?? '');
  return fnv1a(source, 0x811c9dc5) + fnv1a(source, 0x9e3779b9);
}

export type ProposalSnapshot = {
  promptSegments?: any[];
  negativeSegments?: any[];
  steps?: number;
  model?: string;
};

function canonicalSegments(list: any): any[] {
  if (!Array.isArray(list)) return [];
  return list.map((seg: any) => [
    String(seg?.id ?? ''),
    String(seg?.name ?? ''),
    String(seg?.text ?? ''),
    String(seg?.negative ?? ''),
    String(seg?.group ?? ''),
    seg?.enabled !== false,
    seg?.locked === true
  ]);
}

/** 创作数据修订号：只覆盖 AI 可改动的范围（分段两套 + steps + model）。 */
export function proposalRevision(snapshot: ProposalSnapshot): string {
  const canonical = {
    promptSegments: canonicalSegments(snapshot?.promptSegments),
    negativeSegments: canonicalSegments(snapshot?.negativeSegments),
    steps: Math.round(Number(snapshot?.steps) || 0),
    model: String(snapshot?.model ?? '')
  };
  return hashString(JSON.stringify(canonical));
}

/** 生图参数的规范形：只含白名单键，固定键序，供 argsHash 使用。 */
export function canonicalArgs(args: AiGenerateArgs): AiGenerateArgs {
  const out: AiGenerateArgs = {};
  if (args.prompt !== undefined) out.prompt = args.prompt;
  if (args.negative !== undefined) out.negative = args.negative;
  if (args.model !== undefined) out.model = args.model;
  if (args.steps !== undefined) out.steps = args.steps;
  if (args.width !== undefined) out.width = args.width;
  if (args.height !== undefined) out.height = args.height;
  if (args.scale !== undefined) out.scale = args.scale;
  if (args.sampler !== undefined) out.sampler = args.sampler;
  if (args.seed !== undefined) out.seed = args.seed;
  if (args.seedMode !== undefined) out.seedMode = args.seedMode;
  return out;
}

export function hashArgs(args: AiGenerateArgs): string {
  return hashString(JSON.stringify(canonicalArgs(args)));
}

export type NormalizeArgsResult =
  | { ok: true; args: AiGenerateArgs }
  | { ok: false; message: string };

/** 生图参数白名单 + 钳制；模型必须在给定清单内。 */
export function normalizeGenerateArgs(raw: any, options: { modelKeys?: string[] } = {}): NormalizeArgsResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: '生图请求参数无效' };
  const prompt = asText(raw.prompt).slice(0, LIMITS.prompt);
  if (!prompt.trim()) return { ok: false, message: '生图请求缺少 prompt' };
  const args: AiGenerateArgs = { prompt };

  const negative = asText(raw.negative).slice(0, LIMITS.prompt);
  if (negative.trim()) args.negative = negative;

  const model = cleanText(raw.model).slice(0, 80);
  if (model) {
    const keys = options.modelKeys || [];
    if (keys.length && !keys.includes(model)) return { ok: false, message: `模型 ${model} 不在 NAI 模型清单内` };
    args.model = model;
  }

  const clampInt = (value: unknown, min: number, max: number): number | undefined => {
    if (value === null || value === undefined || value === '') return undefined;
    const n = Number(value);
    if (!Number.isFinite(n)) return undefined;
    return Math.max(min, Math.min(max, Math.round(n)));
  };
  const steps = clampInt(raw.steps, 1, 50);
  if (steps !== undefined) args.steps = steps;
  const width = clampInt(raw.width, 64, 2048);
  if (width !== undefined) args.width = width;
  const height = clampInt(raw.height, 64, 2048);
  if (height !== undefined) args.height = height;
  if (raw.scale !== null && raw.scale !== undefined && raw.scale !== '') {
    const scale = Number(raw.scale);
    if (Number.isFinite(scale)) args.scale = Math.max(1, Math.min(10, scale));
  }
  if (raw.seed !== null && raw.seed !== undefined && raw.seed !== '') {
    const seed = Number(raw.seed);
    if (Number.isFinite(seed)) args.seed = Math.max(0, Math.floor(seed));
  }
  const sampler = cleanText(raw.sampler).slice(0, LIMITS.sampler);
  if (sampler) args.sampler = sampler;
  if (raw.seedMode === 'fixed' || raw.seedMode === 'random') args.seedMode = raw.seedMode;
  return { ok: true, args };
}

// ---------- 词条级差异（展示用）----------

/** 按顶层逗号切词条；:: 权重块内的逗号与括号内逗号不切。 */
export function tokenizePrompt(text: string): string[] {
  const source = String(text ?? '');
  const tokens: string[] = [];
  let current = '';
  let inWeight = false;
  let depth = 0;
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index];
    if (ch === ':' && source[index + 1] === ':') {
      inWeight = !inWeight;
      current += '::';
      index += 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') depth += 1;
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1);
    if (ch === ',' && !inWeight && depth === 0) {
      const token = current.trim();
      if (token) tokens.push(token);
      current = '';
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail) tokens.push(tail);
  return tokens;
}

/** 多重集差异：removed = 原文有而改后没有的词条，added = 改后新增的词条。 */
export function diffTags(before: string, after: string): { removed: string[]; added: string[] } {
  const beforeTokens = tokenizePrompt(before);
  const afterTokens = tokenizePrompt(after);
  const counts = new Map<string, number>();
  for (const token of afterTokens) counts.set(token, (counts.get(token) || 0) + 1);
  const removed: string[] = [];
  for (const token of beforeTokens) {
    const left = counts.get(token) || 0;
    if (left > 0) counts.set(token, left - 1);
    else removed.push(token);
  }
  const beforeCounts = new Map<string, number>();
  for (const token of beforeTokens) beforeCounts.set(token, (beforeCounts.get(token) || 0) + 1);
  const added: string[] = [];
  for (const token of afterTokens) {
    const left = beforeCounts.get(token) || 0;
    if (left > 0) beforeCounts.set(token, left - 1);
    else added.push(token);
  }
  return { removed, added };
}

// ---------- 写回计划（不改传入对象；全部校验通过才返回新数组）----------

export type ProposalApplyResult =
  | {
    ok: true;
    next: { promptSegments: any[]; negativeSegments: any[]; steps?: number; model?: string };
    applied: Array<{ target: AiProposalEdit['target']; segmentId: string; field: AiProposalEdit['field'] }>;
    paramKeys: string[];
  }
  | { ok: false; code: 'conflict' | 'invalid_input'; message: string };

function cloneList(list: any): any[] {
  if (!Array.isArray(list)) return [];
  return list.map((item: any) => (item && typeof item === 'object' ? { ...item } : item));
}

/**
 * 生成写回计划：按 segmentId 找段、按 before 校验当前值、只改目标字段；
 * 保留未改分段、停用段、group/locked/negative 等其它字段；不改分组顺序与数组长度。
 */
export function applyProposalEdits(
  snapshot: ProposalSnapshot,
  proposal: Pick<AiProposal, 'edits' | 'paramEdits'>,
  options: { modelKeys?: string[] } = {}
): ProposalApplyResult {
  const next: { promptSegments: any[]; negativeSegments: any[]; steps?: number; model?: string } = {
    promptSegments: cloneList(snapshot?.promptSegments),
    negativeSegments: cloneList(snapshot?.negativeSegments)
  };
  const applied: Array<{ target: AiProposalEdit['target']; segmentId: string; field: AiProposalEdit['field'] }> = [];
  const paramKeys: string[] = [];

  for (const edit of proposal.edits || []) {
    const list = edit.target === 'negative' ? next.negativeSegments : next.promptSegments;
    const segment = list.find((item: any) => item && String(item.id) === edit.segmentId);
    if (!segment) {
      return { ok: false, code: 'conflict', message: `分段 ${edit.segmentId} 已不存在，提案失效` };
    }
    const current: string | boolean = edit.field === 'enabled'
      ? segment.enabled !== false
      : String(segment[edit.field] ?? '');
    if (current !== edit.before) {
      return { ok: false, code: 'conflict', message: `分段「${String(segment.name || edit.segmentId)}」当前内容与提案不一致` };
    }
    if (current === edit.after) continue;
    segment[edit.field] = edit.after;
    applied.push({ target: edit.target, segmentId: edit.segmentId, field: edit.field });
  }

  for (const edit of proposal.paramEdits || []) {
    if (edit.key === 'steps') {
      if (snapshot?.steps !== undefined && Math.round(Number(snapshot.steps)) !== Number(edit.before)) {
        return { ok: false, code: 'conflict', message: '步数当前值与提案不一致' };
      }
      const value = Math.round(Number(edit.after));
      if (!Number.isFinite(value)) return { ok: false, code: 'invalid_input', message: '步数不是有效数字' };
      const clamped = Math.max(1, Math.min(50, value));
      if (snapshot?.steps !== undefined && Math.round(Number(snapshot.steps)) === clamped) continue;
      next.steps = clamped;
      paramKeys.push('steps');
    } else if (edit.key === 'model') {
      if (snapshot?.model !== undefined && String(snapshot.model) !== String(edit.before)) {
        return { ok: false, code: 'conflict', message: '模型当前值与提案不一致' };
      }
      const model = String(edit.after || '').trim();
      const keys = options.modelKeys || [];
      if (!model || (keys.length && !keys.includes(model))) {
        return { ok: false, code: 'invalid_input', message: `模型 ${model || '（空）'} 不在 NAI 模型清单内` };
      }
      if (snapshot?.model !== undefined && String(snapshot.model) === model) continue;
      next.model = model;
      paramKeys.push('model');
    }
  }

  return { ok: true, next, applied, paramKeys };
}
