// 一轮对话的唯一实现：组装请求体、读 SSE 增量、累计正文、记录用量、可取消。
// 纯模块：fetcher 与 AbortSignal 由调用方注入，不 import electron。
//
// 阶段 1 不含工具循环与上下文摘要——那些在阶段 2/3 接入，届时只扩展本文件的「准备消息」一步，
// 不新写第二条聊天链路。

import type { AiErrorCode } from './types';
import type { ChatContent } from './context';
import { apiUrl, classifyFailure } from './providers';
import { createSseParser, parseChatChunk } from './sse';
import { requestTokens } from './context';
import { estimateTokens } from './tokens';
import type { AiFetcher, AiResponseLike } from './http';

export type ChatRole = 'system' | 'user' | 'assistant';
/** 阶段 1 content 只能是字符串；阶段 2 支持 text/image_url 数组（单图视觉）。 */
export type ChatMessage = { role: ChatRole; content: ChatContent };

export type TurnUsage = {
  input: number;
  output: number;
  /** true = 本地字符估算；false = 服务商 usage 字段。 */
  estimated: boolean;
};

export type StreamResult = {
  ok: boolean;
  code: AiErrorCode;
  message: string;
  text: string;
  usage: TurnUsage;
  aborted: boolean;
  model?: string;
};

export type StreamOptions = {
  fetcher: AiFetcher;
  baseUrl: string;
  apiKey: string;
  modelId: string;
  messages: ChatMessage[];
  temperature?: number | null;
  topP?: number | null;
  maxOutputTokens?: number;
  signal?: AbortSignal;
  /** 两个 chunk 之间的最长等待；超时按 timeout 处理。 */
  idleTimeoutMs?: number;
  onDelta?: (text: string) => void;
  onReasoning?: (text: string) => void;
  /** 每收到一帧就回调，用于把 usage/model 增量带给上层。 */
  onFrame?: (frame: { text?: string; model?: string; usage?: TurnUsage }) => void;
};

/** 请求体只放模型真正支持的参数：null/undefined 一律不发，避免「某个模型不支持 top_p 就整条 400」。 */
export function buildChatBody(options: {
  modelId: string;
  messages: ChatMessage[];
  temperature?: number | null;
  topP?: number | null;
  maxOutputTokens?: number;
}) {
  return {
    model: options.modelId,
    messages: options.messages.map(message => ({ role: message.role, content: message.content })),
    stream: true,
    stream_options: { include_usage: true },
    ...(options.temperature != null ? { temperature: options.temperature } : {}),
    ...(options.topP != null ? { top_p: options.topP } : {}),
    ...(options.maxOutputTokens ? { max_tokens: options.maxOutputTokens } : {})
  };
}

const DEFAULT_IDLE_TIMEOUT = 60_000;

export async function streamChat(options: StreamOptions): Promise<StreamResult> {
  const idleTimeout = Math.max(5_000, Number(options.idleTimeoutMs) || DEFAULT_IDLE_TIMEOUT);
  const controller = new AbortController();
  let aborted = false;
  let timedOut = false;

  let timer: ReturnType<typeof setTimeout> | null = null;
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timedOut = true; controller.abort(); }, idleTimeout);
  };
  const disarm = () => { if (timer) { clearTimeout(timer); timer = null; } };

  const onAbort = () => { aborted = true; controller.abort(); };
  if (options.signal) {
    if (options.signal.aborted) onAbort();
    else options.signal.addEventListener('abort', onAbort, { once: true });
  }

  let text = '';
  let model = '';
  let usage: TurnUsage | null = null;
  let streamError = '';

  const parser = createSseParser({
    onData: (data) => {
      let json: any = null;
      try { json = JSON.parse(data); } catch { return; }
      const chunk = parseChatChunk(json);
      if (chunk.error) { streamError = chunk.error; return; }
      if (chunk.model) model = chunk.model;
      let frameUsage: TurnUsage | undefined;
      if (chunk.usage) {
        frameUsage = { input: chunk.usage.input, output: chunk.usage.output, estimated: false };
        usage = frameUsage;
      }
      if (chunk.text) {
        text += chunk.text;
        options.onDelta?.(chunk.text);
      }
      if (chunk.reasoning) options.onReasoning?.(chunk.reasoning);
      if (chunk.text || chunk.model || frameUsage) {
        options.onFrame?.({
          ...(chunk.text ? { text: chunk.text } : {}),
          ...(chunk.model ? { model: chunk.model } : {}),
          ...(frameUsage ? { usage: frameUsage } : {})
        });
      }
    }
  });

  const finish = (input: Partial<StreamResult> & { code: AiErrorCode; message: string; ok: boolean }): StreamResult => {
    disarm();
    if (options.signal) options.signal.removeEventListener('abort', onAbort);
    const finalUsage: TurnUsage = usage || {
      input: requestTokens(options.messages.map(message => ({ content: message.content }))),
      output: estimateTokens(text),
      estimated: true
    };
    return {
      ok: input.ok,
      code: input.code,
      message: input.message,
      text,
      usage: finalUsage,
      aborted: input.aborted ?? aborted,
      ...(model || input.model ? { model: model || input.model } : {})
    };
  };

  arm();

  let response: AiResponseLike;
  try {
    response = await options.fetcher(apiUrl(options.baseUrl, 'chat/completions'), {
      method: 'POST',
      headers: {
        Accept: 'text/event-stream',
        'Content-Type': 'application/json',
        ...(options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {})
      },
      body: JSON.stringify(buildChatBody(options)),
      signal: controller.signal
    });
  } catch (error: any) {
    if (timedOut) return finish({ ok: false, code: 'timeout', message: `连接超时（${Math.round(idleTimeout / 1000)}s）` });
    if (aborted || error?.name === 'AbortError') return finish({ ok: false, code: 'cancelled', message: '已停止', aborted: true });
    const failure = classifyFailure({ code: error?.code, errorName: error?.name, message: error?.message, secret: options.apiKey });
    return finish({ ok: false, ...failure });
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const failure = classifyFailure({ status: response.status, body, secret: options.apiKey });
    return finish({ ok: false, ...failure });
  }

  const body = (response as any).body as { getReader: () => any } | null | undefined;
  if (!body || typeof body.getReader !== 'function') {
    // 中转站偶尔忽略 stream:true，直接回一整个 JSON。
    const raw = await response.text().catch(() => '');
    try {
      const json = JSON.parse(raw);
      const chunk = parseChatChunk(json);
      if (chunk.text) { text += chunk.text; options.onDelta?.(chunk.text); }
      if (chunk.error) return finish({ ok: false, code: 'provider', message: chunk.error });
      if (chunk.usage) usage = { input: chunk.usage.input, output: chunk.usage.output, estimated: false };
      if (chunk.model) model = chunk.model;
      return finish({ ok: true, code: 'ok', message: '' });
    } catch {
      return finish({ ok: false, code: 'provider', message: '服务商返回的内容无法解析' });
    }
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      arm();
      if (value) parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.flush();
  } catch (error: any) {
    try { await reader.cancel(); } catch {}
    if (timedOut) return finish({ ok: false, code: 'timeout', message: `流式响应中断（${Math.round(idleTimeout / 1000)}s 没有新数据）` });
    if (aborted || error?.name === 'AbortError') return finish({ ok: false, code: 'cancelled', message: '已停止', aborted: true });
    const failure = classifyFailure({ code: error?.code, errorName: error?.name, message: error?.message, secret: options.apiKey });
    return finish({ ok: false, ...failure });
  }

  if (streamError) return finish({ ok: false, code: 'provider', message: streamError });
  if (!text.trim()) return finish({ ok: false, code: 'provider', message: '服务商没有返回任何内容' });
  return finish({ ok: true, code: 'ok', message: '' });
}
