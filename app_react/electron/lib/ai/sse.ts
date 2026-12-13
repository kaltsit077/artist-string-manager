// 零依赖 SSE 增量解析。纯模块，不碰网络与文件。
//
// 契约（阶段 1 方案 §6.1）：一个网络数据块不必刚好是一条完整消息；不重复、不乱序、正确认结束标记。
// 只用 '\n' 分行是安全的：SSE 规范里 \r 只是行尾修饰，逐行 trim 掉即可。

export type SseHandlers = {
  /** 每收到一条完整事件（多行 data: 用 \n 拼接）回调一次。 */
  onData: (data: string) => void;
  /** 收到 `[DONE]` 或流自然结束时的收尾回调（只调一次）。 */
  onDone?: () => void;
};

export type SseParser = {
  push: (chunk: string) => void;
  /** 流结束后把残留在缓冲里的最后一行吐出去（没有尾随空行时用）。 */
  flush: () => void;
};

export function createSseParser(handlers: SseHandlers): SseParser {
  let buffer = '';
  let pending: string[] = [];
  let done = false;

  const dispatch = () => {
    if (!pending.length) return;
    const data = pending.join('\n');
    pending = [];
    if (data.trim() === '[DONE]') {
      if (!done) { done = true; handlers.onDone?.(); }
      return;
    }
    handlers.onData(data);
  };

  const feedLine = (raw: string) => {
    const line = raw.replace(/\r$/, '');
    if (!line) { dispatch(); return; }
    // 注释行（`: ping`）与未认识的字段（event: / id: / retry:）都不该进正文。
    if (line.startsWith(':')) return;
    if (line.startsWith('data:')) {
      pending.push(line.slice(5).replace(/^ /, ''));
      return;
    }
  };

  return {
    push(chunk: string) {
      if (!chunk) return;
      buffer += chunk;
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        feedLine(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf('\n');
      }
    },
    flush() {
      if (buffer) { feedLine(buffer); buffer = ''; }
      dispatch();
      if (!done) { done = true; handlers.onDone?.(); }
    }
  };
}

export type ChatChunk = {
  /** 正文增量。 */
  text?: string;
  /** 推理模型的思考增量（DeepSeek/OpenAI 的 reasoning 字段形状不同，这里统一成文本）。 */
  reasoning?: string;
  finishReason?: string;
  usage?: { input: number; output: number };
  model?: string;
  /** 服务商在流里塞的错误对象。 */
  error?: string;
};

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : 0;
};

/** 解析一条 OpenAI 兼容的 chunk；不认识的形状返回空对象，让调用方跳过而不是中断。 */
export function parseChatChunk(json: any): ChatChunk {
  if (!json || typeof json !== 'object') return {};
  const out: ChatChunk = {};
  if (json.error) {
    out.error = String(json.error?.message || json.error?.msg || json.error || '服务商返回错误');
  }
  if (typeof json.model === 'string') out.model = json.model;

  const choice = Array.isArray(json.choices) ? json.choices[0] : null;
  if (choice) {
    const delta = choice.delta || choice.message || {};
    if (typeof delta.content === 'string' && delta.content) out.text = delta.content;
    // 推理字段：DeepSeek/OpenRouter 用 reasoning_content / reasoning，Anthropic 兼容层用 thinking。
    const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content
      : typeof delta.reasoning === 'string' ? delta.reasoning
        : typeof (delta as any).thinking === 'string' ? (delta as any).thinking : '';
    if (reasoning) out.reasoning = reasoning;
    if (choice.finish_reason) out.finishReason = String(choice.finish_reason);
  }

  const usage = json.usage;
  if (usage && typeof usage === 'object') {
    const input = num(usage.prompt_tokens ?? usage.input_tokens);
    const output = num(usage.completion_tokens ?? usage.output_tokens);
    if (input || output) out.usage = { input, output };
  }
  return out;
}
