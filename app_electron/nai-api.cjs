'use strict';

// NovelAI 生图接口 + ZIP 解包。只做网络和字节处理，不碰文件系统。
// 文档参考：POST {endpoint}/ai/generate-image，返回 application/zip（内含若干 png）。

const zlib = require('node:zlib');

const MODELS = [
  { key: 'nai-diffusion-5-full', label: 'V5 Full（最新）' },
  { key: 'nai-diffusion-5-curated', label: 'V5 Curated' },
  { key: 'nai-diffusion-4-5-full', label: 'V4.5 Full' },
  { key: 'nai-diffusion-4-5-curated', label: 'V4.5 Curated' },
  { key: 'nai-diffusion-4-full', label: 'V4 Full' },
  { key: 'nai-diffusion-4-curated', label: 'V4 Curated' },
  { key: 'nai-diffusion-3', label: 'V3' },
  { key: 'nai-diffusion-3-furry', label: 'V3 Furry' }
];
const SAMPLERS = ['k_euler', 'k_euler_ancestral', 'k_dpmpp_2m', 'k_dpmpp_sde', 'k_dpmpp_2s_ancestral', 'k_dpmpp_2m_sde', 'ddim'];
const SIZES = [
  { key: '832x1216', label: '竖 832×1216', width: 832, height: 1216 },
  { key: '1216x832', label: '横 1216×832', width: 1216, height: 832 },
  { key: '1024x1024', label: '方 1024×1024', width: 1024, height: 1024 },
  { key: '512x768', label: '小竖 512×768', width: 512, height: 768 },
  { key: '768x512', label: '小横 768×512', width: 768, height: 512 }
];

const clampInt = (value, min, max, fallback) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const clampNum = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
// NAI 要求边长为 64 的倍数。
const clampSize = value => Math.min(2048, Math.max(64, Math.round((Number(value) || 832) / 64) * 64));

function buildPayload(options = {}) {
  const model = MODELS.some(m => m.key === options.model) ? options.model : 'nai-diffusion-5-full';
  const prompt = String(options.prompt || '').trim();
  const negative = String(options.negative || '').trim();
  const width = clampSize(options.width);
  const height = clampSize(options.height);
  const seed = clampInt(options.seed, 0, 4294967295, 0);
  const base = {
    width, height,
    scale: clampNum(options.scale, 1, 10, 5),
    sampler: SAMPLERS.includes(options.sampler) ? options.sampler : 'k_euler',
    steps: clampInt(options.steps, 1, 50, 28),
    n_samples: clampInt(options.count, 1, 4, 1),
    seed,
    ucPreset: 0,
    qualityToggle: true,
    sm: false, sm_dyn: false,
    dynamic_thresholding: false,
    controlnet_strength: 1,
    add_original_image: false,
    cfg_rescale: 0,
    noise_schedule: 'native',
    negative_prompt: negative
  };
  const v4 = /-5-|-4-5|-4-/.test(model);
  if (!v4) return { input: prompt, model, action: 'generate', parameters: base };
  return {
    input: prompt,
    model,
    action: 'generate',
    parameters: {
      ...base,
      params_version: 3,
      legacy: false,
      legacy_v3_extend: false,
      use_coords: false,
      autoSmea: false,
      prefer_brownian: true,
      normalize_reference_strength_multiple: true,
      v4_prompt: { caption: { base_caption: prompt, char_captions: [] }, use_coords: false, use_order: true },
      v4_negative_prompt: { caption: { base_caption: negative, char_captions: [] } }
    }
  };
}

const findEocd = buf => {
  const start = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= start; i--) if (buf.readUInt32LE(i) === 0x06054b50) return i;
  return -1;
};
function extractZip(buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 22) throw new Error('返回内容不是有效的 ZIP');
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('返回内容不是有效的 ZIP');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (localOffset + 30 > buf.length || buf.readUInt32LE(localOffset) !== 0x04034b50) continue;
    const dataStart = localOffset + 30 + buf.readUInt16LE(localOffset + 26) + buf.readUInt16LE(localOffset + 28);
    const raw = buf.subarray(dataStart, dataStart + compSize);
    if (method === 0) entries.push({ name, data: Buffer.from(raw) });
    else if (method === 8) {
      try { entries.push({ name, data: zlib.inflateRawSync(raw) }); } catch {}
    }
  }
  return entries;
}

function describeError(status, buffer) {
  const text = buffer.toString('utf8').slice(0, 500);
  try {
    const json = JSON.parse(text);
    const message = json.message || json.error || json.detail;
    if (message) return `NovelAI 返回 ${status}：${typeof message === 'string' ? message : JSON.stringify(message)}`;
  } catch {}
  return `NovelAI 返回 ${status}${text ? `：${text.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`;
}

function endpointOf(settings = {}) {
  return String(settings.endpoint || 'https://image.novelai.net').trim().replace(/\/+$/, '');
}
async function callApi(path, settings, body) {
  const apiKey = String(settings.apiKey || '').trim();
  if (!apiKey) throw new Error('还没有设置 API Key');
  const request = { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${apiKey}`, Accept: body ? 'application/zip' : 'application/json' } };
  if (body) { request.headers['Content-Type'] = 'application/json'; request.body = JSON.stringify(body); }
  const timeout = Number(settings.timeout) || 180000;
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) request.signal = AbortSignal.timeout(timeout);
  const response = await fetch(`${endpointOf(settings)}${path}`, request);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!response.ok) throw new Error(describeError(response.status, buffer));
  return { response, buffer };
}

async function generate(options, settings) {
  const { buffer } = await callApi('/ai/generate-image', settings, buildPayload(options));
  if (!buffer.length) throw new Error('NovelAI 没有返回内容');
  const images = extractZip(buffer).filter(entry => /\.png$/i.test(entry.name) && entry.data.length);
  if (!images.length) throw new Error('返回的 ZIP 里没有 PNG（可能被内容审核拦截）');
  return images;
}
async function testConnection(settings) {
  await callApi('/user/subscription', settings);
  return true;
}

module.exports = { MODELS, SAMPLERS, SIZES, buildPayload, extractZip, generate, testConnection, endpointOf };

