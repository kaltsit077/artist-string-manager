// Provider 与 openai-compatible 协议的纯逻辑：URL 归一化、错误归类、模型清单解析。
// 不 import electron / node:fs —— 与 electron/lib 其它纯模块同一条边界。
// 网络请求本身在 http.ts（同样纯，fetcher 由调用方注入）。

import type {
  AiCaps, AiCapsSource, AiErrorCode, AiModel, AiProvider, AiProviderView, AiProtocol, AiRoutes, AiTestResult
} from './types';
import { keyTail } from './secrets';

export const PROTOCOLS: ReadonlyArray<{ key: AiProtocol; label: string; implemented: boolean }> = [
  { key: 'openai-compatible', label: 'OpenAI 兼容（Chat Completions）', implemented: true },
  { key: 'openai-responses', label: 'OpenAI Responses', implemented: false },
  { key: 'anthropic-messages', label: 'Anthropic Messages', implemented: false },
  { key: 'google-gemini', label: 'Google Gemini', implemented: false }
];

export const DEFAULT_PROTOCOL: AiProtocol = 'openai-compatible';

/** 未声明能力时的下限：只当纯文本模型用。宁可少给能力，也不要假装能看图。 */
export function defaultCaps(source: AiCapsSource = 'manual'): AiCaps {
  return { text: true, vision: false, tools: false, json: false, stream: true, reasoning: false };
}

export function isProtocol(value: unknown): value is AiProtocol {
  return PROTOCOLS.some(item => item.key === value);
}

export function protocolLabel(value: unknown): string {
  const hit = PROTOCOLS.find(item => item.key === value);
  return hit ? hit.label : String(value ?? '未知协议');
}

export function isProtocolImplemented(value: unknown): boolean {
  const hit = PROTOCOLS.find(item => item.key === value);
  return Boolean(hit?.implemented);
}

let idSeq = 0;
export function newProviderId(existing: string[] = []): string {
  const taken = new Set(existing);
  for (let guard = 0; guard < 50; guard++) {
    idSeq += 1;
    const id = `pv-${Date.now().toString(36)}-${idSeq.toString(36)}`;
    if (!taken.has(id)) return id;
  }
  return `pv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function newModelId(existing: string[] = []): string {
  const taken = new Set(existing);
  for (let guard = 0; guard < 50; guard++) {
    idSeq += 1;
    const id = `md-${Date.now().toString(36)}-${idSeq.toString(36)}`;
    if (!taken.has(id)) return id;
  }
  return `md-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** 补协议、去尾斜杠；路径前缀原样保留（部分中转要求 /v1 之类的前缀）。 */
export function normalizeBaseUrl(value: unknown): string {
  let text = String(value ?? '').trim();
  if (!text) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;
  return text.replace(/\/+$/, '');
}

/**
 * 拼接口地址，避免出现 /v1/v1/...：
 *   https://api.openai.com/v1 + models -> https://api.openai.com/v1/models
 *   https://api.deepseek.com   + models -> https://api.deepseek.com/models
 *   https://x.com/v1           + /v1/chat/completions -> https://x.com/v1/chat/completions
 */
export function apiUrl(baseUrl: string, route: string): string {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return '';
  const clean = `/${String(route ?? '').replace(/^\/+/, '')}`;
  if (base.toLowerCase().endsWith(clean.toLowerCase())) return base;
  if (/\/v\d+(?:beta)?$/i.test(base) && /^\/v\d+(?:beta)?\//i.test(clean)) {
    return `${base}${clean.replace(/^\/v\d+(?:beta)?/i, '')}`;
  }
  return `${base}${clean}`;
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch { return false; }
}

/** 把明文 Key、Bearer 头、常见 sk- 前缀从任何要显示/落盘的文本里抹掉。 */
export function scrubSecrets(text: unknown, secrets: string[] = []): string {
  let out = String(text ?? '');
  for (const secret of secrets) {
    const value = String(secret ?? '').trim();
    if (value.length >= 6) out = out.split(value).join('***');
  }
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer ***')
    // 只认厂商前缀（sk-/pk-/rk-/ak-）后面跟 ≥6 位：像 "api-key-based" 这种普通英文不会被误伤。
    .replace(/\b(?:sk|pk|rk|ak)-[A-Za-z0-9._-]{6,}/gi, '***')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '***');
}

const NETWORK_CODES = new Set([
  'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ECONNABORTED',
  'ETIMEDOUT', 'EADDRNOTAVAIL', 'EHOSTUNREACH', 'ENETUNREACH',
  'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'ERR_TLS_CERT_ALTNAME_INVALID'
]);

/** 从服务商返回体里取一句人能看懂的说明（OpenAI/Anthropic/Gemini 三种形状都试）。 */
export function serviceMessage(body: unknown, limit = 160): string {
  const text = String(body ?? '').trim();
  if (!text) return '';
  let message = '';
  try {
    const json = JSON.parse(text);
    message = String(
      json?.error?.message || json?.error?.msg || json?.message || json?.error || json?.detail || ''
    );
  } catch {
    message = text;
  }
  const oneLine = scrubSecrets(message).replace(/\s+/g, ' ').trim();
  return oneLine.length > limit ? `${oneLine.slice(0, limit)}…` : oneLine;
}

export type FailureInput = {
  status?: number;
  body?: unknown;
  errorName?: string;
  code?: string;
  message?: string;
  /** 本次请求用到的明文 Key，用于从回显里抹掉。 */
  secret?: string;
};

/**
 * 错误归类。渲染层按 code 分支，不解析文案。
 * 顺序有意义：先看 HTTP 状态，再看是否主动取消，最后才是网络层错误码。
 */
export function classifyFailure(input: FailureInput): { code: AiErrorCode; message: string } {
  const status = Number(input.status) || 0;
  const detail = serviceMessage(input.body, 160);
  const suffix = detail ? `：${scrubSecrets(detail, input.secret ? [input.secret] : [])}` : '';

  if (input.errorName === 'AbortError') return { code: 'cancelled', message: '请求已取消' };
  if (status === 401 || status === 403) {
    return { code: 'auth', message: `API Key 无效或没有权限（HTTP ${status}）${suffix}` };
  }
  if (status === 404 || status === 405) {
    return { code: 'not_found', message: `接口路径不匹配（HTTP ${status}），检查 Base URL 是否需要 /v1 之类的前缀${suffix}` };
  }
  if (status === 400 || status === 422) {
    return { code: 'bad_request', message: `请求被服务商拒绝（HTTP ${status}）${suffix}` };
  }
  if (status === 429) return { code: 'rate_limit', message: `请求过于频繁或额度用尽（HTTP 429）${suffix}` };
  if (status >= 500) return { code: 'provider', message: `服务商内部错误（HTTP ${status}）${suffix}` };

  const code = String(input.code ?? '').toUpperCase();
  if (code && NETWORK_CODES.has(code)) {
    return { code: 'network', message: `网络不可达（${code}），检查系统代理与网络${suffix}` };
  }
  if (status) return { code: 'provider', message: `服务商返回了未预期的状态（HTTP ${status}）${suffix}` };

  const raw = String(input.message ?? '').trim();
  return { code: 'unknown', message: raw ? scrubSecrets(raw, input.secret ? [input.secret] : []) : '未知错误' };
}

/** 各家 /models 的形状不同：OpenAI `data[].id`、Anthropic `models[].id`、Gemini `models[].name`。 */
export function parseModelIds(json: unknown): string[] {
  const box = json as any;
  const list = Array.isArray(box) ? box : Array.isArray(box?.data) ? box.data : Array.isArray(box?.models) ? box.models : [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const raw = typeof item === 'string'
      ? item
      : String(item?.id || item?.name || item?.model || '').trim();
    if (!raw) continue;
    const id = raw.replace(/^models\//, '');
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export function toProviderView(provider: AiProvider, plainKey: string): AiProviderView {
  // 密文只留在主进程：视图里显式去掉 keyCipher，避免任何「顺手透传」把它带到渲染层。
  const { keyCipher: _cipher, ...rest } = provider;
  return { ...rest, hasKey: Boolean(plainKey), keyTail: keyTail(plainKey) };
}

export type NormalizeProviderResult =
  | { ok: true; provider: AiProvider }
  | { ok: false; code: AiErrorCode; message: string };

/**
 * 归一化一个服务商记录。`previous` 用来继承密文与 lastTest：
 * 前端不持有密文，保存时 keyCipher 必须由上一版带过来，否则「改个名字就把 Key 删了」。
 */
export function normalizeProvider(
  raw: any,
  options: { index?: number; existingIds?: string[]; previous?: AiProvider | null } = {}
): NormalizeProviderResult {
  if (!raw || typeof raw !== 'object') return { ok: false, code: 'invalid_input', message: '服务商数据无效' };
  const baseUrl = normalizeBaseUrl(raw.baseUrl);
  if (!baseUrl) return { ok: false, code: 'invalid_input', message: '请填写 Base URL' };
  if (!isHttpUrl(baseUrl)) return { ok: false, code: 'invalid_input', message: 'Base URL 不是有效的 http/https 地址' };

  const protocol = isProtocol(raw.protocol) ? raw.protocol : DEFAULT_PROTOCOL;
  if (!isProtocolImplemented(protocol)) {
    return { ok: false, code: 'invalid_input', message: `${protocolLabel(protocol)} 还没实现，阶段 1 只支持 openai-compatible` };
  }

  const name = String(raw.name ?? '').trim().slice(0, 40) || `服务商 ${(options.index ?? 0) + 1}`;
  const previous = options.previous || null;
  const wantedId = String(raw.id ?? '').trim();
  const id = wantedId || newProviderId([...(options.existingIds || []), ...(previous ? [previous.id] : [])]);

  return {
    ok: true,
    provider: {
      id,
      name,
      protocol,
      baseUrl,
      keyCipher: previous && previous.id === id ? previous.keyCipher : '',
      enabled: raw.enabled !== false,
      lastTest: previous && previous.id === id ? previous.lastTest : null
    }
  };
}

/** 测试结果的落盘形态：只留摘要，不保留服务商返回的原始清单。 */
export function makeTestResult(ok: boolean, code: AiErrorCode, message: string, modelCount?: number): AiTestResult {
  return {
    at: new Date().toISOString(),
    ok,
    code,
    message: String(message ?? '').slice(0, 300),
    ...(modelCount != null ? { modelCount } : {})
  };
}

export function normalizeRoute(value: unknown, models: AiModel[]): AiRoutes {
  const wanted = String(value ?? '').trim();
  const exists = models.some(model => model.id === wanted);
  return { chat: exists ? wanted : '' };
}

/**
 * 阶段 2：扩成多任务路由。只接受已存在的模型 id；未提供的键保留前值 / 空串，
 * chat 行为与阶段 1 一致；reverse 必须指向 vision 模型，否则由调用方拒绝。
 */
export function normalizeRoutes(
  next: Partial<AiRoutes> | undefined,
  models: AiModel[],
  previous: AiRoutes | null = null
): AiRoutes {
  const valid = new Set(models.map(model => model.id));
  const pick = (key: keyof AiRoutes, raw: unknown) => {
    const wanted = String(raw ?? '').trim();
    if (!wanted) return '';
    return valid.has(wanted) ? wanted : (previous?.[key] || '');
  };
  return {
    chat: pick('chat', next?.chat ?? previous?.chat),
    reverse: pick('reverse', next?.reverse ?? previous?.reverse),
    optimize: pick('optimize', next?.optimize ?? previous?.optimize),
    compile: pick('compile', next?.compile ?? previous?.compile),
    propose: pick('propose', next?.propose ?? previous?.propose),
    diagnose: pick('diagnose', next?.diagnose ?? previous?.diagnose),
    style: pick('style', next?.style ?? previous?.style),
    batch: pick('batch', next?.batch ?? previous?.batch)
  };
}

/** reverse 路由指向的模型必须标了视觉能力；空串表示回落 chat，不校验。 */
export function routeNeedsVision(routes: AiRoutes, models: AiModel[]): boolean {
  const id = String(routes.reverse || '').trim();
  if (!id) return false;
  const model = models.find(item => item.id === id);
  return Boolean(model && !model.caps.vision);
}

/** 没填上下文窗口时的保守假设：128k 上下文 / 8k 输出，只用于预算估算，不是服务商声明。 */
export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_OUTPUT = 8_192;

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
};

const clampNumber = (value: unknown, min: number, max: number): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
};

export function normalizeCaps(raw: any, previous?: AiCaps | null): { caps: AiCaps; source: AiCapsSource } {
  const base = previous || defaultCaps('manual');
  if (!raw || typeof raw !== 'object') return { caps: base, source: previous ? 'manual' : 'manual' };
  const pick = (key: keyof AiCaps, fallback: boolean) => (typeof raw[key] === 'boolean' ? raw[key] : fallback);
  const caps: AiCaps = {
    text: pick('text', true),
    vision: pick('vision', base.vision),
    tools: pick('tools', base.tools),
    json: pick('json', base.json),
    stream: pick('stream', base.stream),
    reasoning: pick('reasoning', base.reasoning)
  };
  // 用户手改过的能力一律记 manual；probe 只能由真实请求结果写入，不接受界面直接声明。
  const source: AiCapsSource = raw.capsSource === 'declared' ? 'declared' : 'manual';
  return { caps, source };
}

export type NormalizeModelResult =
  | { ok: true; model: AiModel }
  | { ok: false; code: AiErrorCode; message: string };

/**
 * 归一化一个模型。providerId 必须指向已存在的服务商；
 * 上下文与输出上限只做区间钳制，不替用户猜「这个模型支持多少」——猜错会让预算算出假数。
 */
export function normalizeModel(
  raw: any,
  options: { index?: number; existingIds?: string[]; previous?: AiModel | null; providerIds: string[] } = { providerIds: [] }
): NormalizeModelResult {
  if (!raw || typeof raw !== 'object') return { ok: false, code: 'invalid_input', message: '模型数据无效' };
  const providerId = String(raw.providerId ?? options.previous?.providerId ?? '').trim();
  if (!options.providerIds.includes(providerId)) {
    return { ok: false, code: 'invalid_input', message: '先选一个已保存的服务商' };
  }
  const modelId = String(raw.modelId ?? '').trim().slice(0, 200);
  if (!modelId) return { ok: false, code: 'invalid_input', message: '请填写 Model ID' };

  const previous = options.previous || null;
  const wantedId = String(raw.id ?? '').trim();
  const id = wantedId || newModelId([...(options.existingIds || []), ...(previous ? [previous.id] : [])]);

  const contextWindow = clampInt(
    raw.contextWindow ?? previous?.contextWindow, 1_000, 2_000_000, DEFAULT_CONTEXT_WINDOW
  );
  const maxOutputTokens = clampInt(
    raw.maxOutputTokens ?? previous?.maxOutputTokens, 64, Math.min(contextWindow, 400_000), DEFAULT_MAX_OUTPUT
  );
  const caps = normalizeCaps(raw.caps, previous?.caps);

  return {
    ok: true,
    model: {
      id,
      providerId,
      modelId,
      displayName: String(raw.displayName ?? '').trim().slice(0, 60) || modelId,
      contextWindow,
      maxOutputTokens,
      caps: caps.caps,
      capsSource: caps.source,
      params: {
        temperature: clampNumber(raw.params?.temperature ?? previous?.params?.temperature, 0, 2),
        topP: clampNumber(raw.params?.topP ?? previous?.params?.topP, 0, 1),
        reasoningEffort: ['low', 'medium', 'high'].includes(String(raw.params?.reasoningEffort ?? ''))
          ? (String(raw.params.reasoningEffort) as 'low' | 'medium' | 'high')
          : null
      }
    }
  };
}

/** 模型所属的服务商被删掉时，一起清掉模型与指向它的默认路由。 */
export function pruneModels(file: { models: AiModel[]; routes: AiRoutes }, providerId: string) {
  file.models = file.models.filter(model => model.providerId !== providerId);
  if (!file.models.some(model => model.id === file.routes.chat)) file.routes = { chat: '' };
}
