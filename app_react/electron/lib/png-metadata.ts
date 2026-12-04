// 阶段 3 等价迁移：app_electron/png-metadata.cjs → TypeScript。
// 从 PNG 里读 NAI / WebUI 的提示词元数据。纯函数，不做文件读写。
// 支持：NovelAI（`Comment` 里的 JSON，含 V4 的 v4_prompt）、A1111/WebUI（`parameters` 文本）、以及裸文本。
// 纪律：函数体逐字保持旧逻辑；仅 require→import、module.exports→export、参数补类型。

import * as zlib from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function readTextChunks(buffer: any): Map<string, string> {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('不是 PNG 文件');
  const map = new Map<string, string>();
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    const start = offset + 8, end = start + length;
    if (end + 4 > buf.length) break;
    const data = buf.subarray(start, end);
    if (type === 'tEXt') {
      const zero = data.indexOf(0);
      if (zero > 0) map.set(data.toString('latin1', 0, zero), data.toString('utf8', zero + 1));
    } else if (type === 'zTXt') {
      const zero = data.indexOf(0);
      if (zero > 0) {
        try { map.set(data.toString('latin1', 0, zero), zlib.inflateSync(data.subarray(zero + 2)).toString('utf8')); } catch {}
      }
    } else if (type === 'iTXt') {
      const zero = data.indexOf(0);
      if (zero > 0) {
        const keyword = data.toString('latin1', 0, zero);
        let p = zero + 1;
        const compressed = data[p] === 1;
        p += 2;
        const langEnd = data.indexOf(0, p);
        const translatedEnd = langEnd >= 0 ? data.indexOf(0, langEnd + 1) : -1;
        if (translatedEnd >= 0) {
          const text = data.subarray(translatedEnd + 1);
          try { map.set(keyword, compressed ? zlib.inflateSync(text).toString('utf8') : text.toString('utf8')); } catch {}
        }
      }
    }
    if (type === 'IEND') break;
    offset = end + 4;
  }
  return map;
}

function parseNai(json: any, software: string): any {
  const caption = json?.v4_prompt?.caption;
  const base = String(caption?.base_caption || json.prompt || '').trim();
  const chars = Array.isArray(caption?.char_captions)
    ? caption.char_captions.map((item: any) => String(item?.char_caption || '').trim()).filter(Boolean)
    : [];
  const negative = String(json?.v4_negative_prompt?.caption?.base_caption || json.uc || json.negative_prompt || '').trim();
  return {
    prompt: [base, ...chars].filter(Boolean).join(', '),
    negative,
    source: 'nai',
    meta: { software: software || 'NovelAI', steps: json.steps, sampler: json.sampler, seed: json.seed, scale: json.scale, model: json.model }
  };
}

function parseA1111(text: string, software: string): any {
  const negativeMatch = text.match(/\n\s*Negative prompt:\s*([\s\S]*?)(?=\n\s*Steps:|\s*$)/i);
  const negative = negativeMatch ? negativeMatch[1].trim() : '';
  let prompt = negativeMatch ? text.slice(0, negativeMatch.index) : text;
  const stepsMatch = text.match(/\n\s*(Steps:[\s\S]*)$/i);
  return { prompt: prompt.trim(), negative, source: 'a1111', meta: { software: software || 'WebUI', params: stepsMatch ? stepsMatch[1].trim() : '' } };
}

function extract(buffer: any): any {
  const chunks = readTextChunks(buffer);
  const software = chunks.get('Software') || chunks.get('software') || '';
  const comment = chunks.get('Comment') || chunks.get('comment') || '';
  if (comment) {
    try {
      const json = JSON.parse(comment);
      if (json && typeof json === 'object') {
        const result = parseNai(json, software);
        if (result.prompt) return result;
      }
    } catch {}
  }
  const parameters = chunks.get('parameters') || chunks.get('Parameters');
  if (parameters) {
    const result = parseA1111(parameters, software);
    if (result.prompt) return result;
  }
  for (const key of ['prompt', 'Prompt', 'Description', 'description']) {
    const value = chunks.get(key);
    if (value && value.trim()) return { prompt: value.trim(), negative: '', source: 'text', meta: { software } };
  }
  const keywords = [...chunks.keys()];
  throw new Error(`这张 PNG 里没找到提示词（读到的文本块：${keywords.length ? keywords.join('、') : '无'}）`);
}

export { extract, readTextChunks };
