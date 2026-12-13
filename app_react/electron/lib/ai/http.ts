// outbound HTTP 的唯一封装（阶段 1：JSON 请求 + 超时 + 取消）。
// 纯模块：fetcher 由调用方注入（主进程传 electron net.fetch，测试传假的），这里不 import electron。
//
// 刻意不复用 main.ts 的 naiFetch：那条链把请求绑在 `nai-proxy` 这个 session 上，
// 是给 NAI 中转站专用代理规则用的；AI 请求要走系统代理，不能共用同一个 session。

import type { AiErrorCode } from './types';
import { classifyFailure, scrubSecrets } from './providers';

export type AiByteReader = {
  read: () => Promise<{ done: boolean; value?: Uint8Array }>;
  cancel: () => Promise<void> | void;
};

export type AiResponseLike = {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
  /** 流式响应才有；没有时调用方退回 text() 一次性读。 */
  body?: { getReader: () => AiByteReader } | null;
};

export type AiFetcher = (url: string, init: {
  method: string;
  headers: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}) => Promise<AiResponseLike>;

export type RequestResult = {
  ok: boolean;
  status: number;
  data: any;
  text: string;
  code: AiErrorCode;
  message: string;
  /** true = 因超时中止（与用户取消区分开）。 */
  timedOut: boolean;
  aborted: boolean;
};

export type RequestOptions = {
  fetcher: AiFetcher;
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 明文 Key，仅用于把回显里的密钥抹掉，不会写进任何结构。 */
  secret?: string;
};

const DEFAULT_TIMEOUT = 15_000;

export async function requestJson(options: RequestOptions): Promise<RequestResult> {
  const {
    fetcher, url, method = 'GET', headers = {}, body,
    timeoutMs = DEFAULT_TIMEOUT, signal, secret
  } = options;

  const controller = new AbortController();
  let timedOut = false;
  let aborted = false;

  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, Math.max(1_000, Number(timeoutMs) || DEFAULT_TIMEOUT));
  const onAbort = () => { aborted = true; controller.abort(); };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    const response = await fetcher(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
      signal: controller.signal
    });
    const text = await response.text().catch(() => '');
    let data: any = null;
    if (text.trim()) {
      try { data = JSON.parse(text); } catch { data = null; }
    }
    if (response.ok) {
      return { ok: true, status: response.status, data, text, code: 'ok', message: '', timedOut: false, aborted: false };
    }
    const failure = classifyFailure({ status: response.status, body: text, secret });
    return { ok: false, status: response.status, data, text, ...failure, timedOut: false, aborted: false };
  } catch (error: any) {
    if (timedOut) {
      return {
        ok: false, status: 0, data: null, text: '', code: 'timeout',
        message: `请求超时（${Math.round(timeoutMs / 1000)}s），检查网络或代理`,
        timedOut: true, aborted: false
      };
    }
    if (aborted || error?.name === 'AbortError') {
      return { ok: false, status: 0, data: null, text: '', code: 'cancelled', message: '请求已取消', timedOut: false, aborted: true };
    }
    const failure = classifyFailure({
      code: error?.code,
      errorName: error?.name,
      message: error?.message,
      secret
    });
    return { ok: false, status: 0, data: null, text: '', ...failure, timedOut: false, aborted: false };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

/** 拼 Authorization 头；没有 Key 时不带（连接测试会先拦「没 Key」）。 */
export function authHeaders(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  const key = String(apiKey ?? '').trim();
  return {
    Accept: 'application/json',
    ...(key ? { Authorization: `Bearer ${key}` } : {}),
    ...extra
  };
}

export { scrubSecrets };
