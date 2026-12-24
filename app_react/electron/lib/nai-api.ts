// 阶段 3 等价迁移：app_electron/nai-api.cjs → TypeScript。
// NovelAI 生图接口 + ZIP 解包。只做网络和字节处理，不碰文件系统。
// 文档参考：POST {endpoint}/ai/generate-image，返回 application/zip（内含若干 png）。
// 纪律：函数体逐字保持旧逻辑；仅 require→import、module.exports→export、参数/动态对象补类型。

import * as zlib from 'node:zlib';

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
const SAMPLERS = ['k_euler', 'k_euler_ancestral', 'k_dpmpp_2m', 'k_dpmpp_sde', 'k_dpmpp_2s_ancestral', 'k_dpmpp_2m_sde', 'ddim_v3', 'ddim'];
const NOISE_SCHEDULES = ['native', 'karras', 'exponential', 'polyexponential'];
const SIZES = [
  { key: '832x1216', label: '竖 832×1216', width: 832, height: 1216 },
  { key: '1216x832', label: '横 1216×832', width: 1216, height: 832 },
  { key: '1024x1024', label: '方 1024×1024', width: 1024, height: 1024 },
  { key: '512x768', label: '小竖 512×768', width: 512, height: 768 },
  { key: '768x512', label: '小横 768×512', width: 768, height: 512 }
];

const clampInt = (value: any, min: number, max: number, fallback: number): number => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const clampNum = (value: any, min: number, max: number, fallback: number): number => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
// NAI 要求边长为 64 的倍数。
const clampSize = (value: any): number => Math.min(2048, Math.max(64, Math.round((Number(value) || 832) / 64) * 64));

/**
 * 把超时信号与调用方传入的中止信号合并：生图队列「停止」时由主进程 abort 在飞请求。
 * 没有外部信号时与原逻辑一致（仍是 AbortSignal.timeout）；旧运行时没有 AbortSignal.any 时退回外部信号。
 */
function requestSignal(timeoutMs: number, external?: any): any {
  if (typeof AbortSignal === 'undefined') return external;
  const signals: any[] = [];
  if (AbortSignal.timeout) signals.push(AbortSignal.timeout(timeoutMs));
  if (external) signals.push(external);
  if (!signals.length) return undefined;
  if (signals.length === 1) return signals[0];
  const anySignal = (AbortSignal as any).any;
  return typeof anySignal === 'function' ? anySignal(signals) : external;
}

function buildPayload(options: any = {}): any {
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
    steps: clampInt(options.steps, 1, 50, 14),
    n_samples: clampInt(options.count, 1, 4, 1),
    seed,
    // 恢复图片原数据时原样回填；普通生图不传这些字段，保持原默认值不变。
    ucPreset: clampInt(options.ucPreset, 0, 3, 0),
    qualityToggle: options.qualityToggle === false ? false : true,
    sm: options.sm === true,
    sm_dyn: options.sm === true && options.smDyn === true,
    dynamic_thresholding: false,
    controlnet_strength: 1,
    add_original_image: false,
    cfg_rescale: clampNum(options.cfgRescale, 0, 1, 0),
    noise_schedule: NOISE_SCHEDULES.includes(options.noiseSchedule) ? options.noiseSchedule : 'native',
    negative_prompt: negative
  };
  // 基础 img2img：带参考图时切 action 并附 image/strength/noise；无参考图输出不变。
  const image = typeof options.image === 'string' ? options.image.trim() : '';
  const ref = image.length > 0;
  const refParams = ref
    ? {
        image,
        strength: clampNum(options.strength ?? 0.6, 0.01, 0.99, 0.6),
        noise: clampNum(options.noise ?? 0.2, 0, 0.99, 0.2)
      }
    : {};
  const action = ref ? 'img2img' : 'generate';

  const v4 = /-5-|-4-5|-4-/.test(model);
  if (!v4) return { input: prompt, model, action, parameters: { ...base, ...refParams } };
  return {
    input: prompt,
    model,
    action,
    parameters: {
      ...base,
      ...refParams,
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

const findEocd = (buf: Buffer): number => {
  const start = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= start; i--) if (buf.readUInt32LE(i) === 0x06054b50) return i;
  return -1;
};
function extractZip(buffer: any): any[] {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 22) throw new Error('返回内容不是有效的 ZIP');
  const eocd = findEocd(buf);
  if (eocd < 0) throw new Error('返回内容不是有效的 ZIP');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const entries: any[] = [];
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

function describeError(status: any, buffer: Buffer): string {
  const text = buffer.toString('utf8').slice(0, 500);
  try {
    const json = JSON.parse(text);
    const message = json.message || json.error || json.detail;
    if (message) return `NovelAI 返回 ${status}：${typeof message === 'string' ? message : JSON.stringify(message)}`;
  } catch {}
  return `NovelAI 返回 ${status}${text ? `：${text.replace(/\s+/g, ' ').slice(0, 160)}` : ''}`;
}

function endpointOf(settings: any = {}): string {
  return String(settings.endpoint || 'https://image.novelai.net').trim().replace(/\/+$/, '');
}
/** 生图专用地址：中转站可能把出图放在另一个域名/前缀，没填就沿用 API 地址。 */
function imageEndpointOf(settings: any = {}): string {
  return String(settings.imageEndpoint || '').trim().replace(/\/+$/, '') || endpointOf(settings);
}
async function callApi(path: string, settings: any, body?: any, baseUrl?: string, contentType?: string): Promise<any> {
  const apiKey = String(settings.apiKey || '').trim();
  if (!apiKey) throw new Error('还没有设置 API Key');
  const request: any = { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${apiKey}`, Accept: body ? 'application/zip' : 'application/json' } };
  if (body) {
    const raw = Buffer.isBuffer(body);
    request.headers['Content-Type'] = contentType || (raw ? 'application/octet-stream' : 'application/json');
    request.body = raw ? body : JSON.stringify(body);
  }
  const timeout = Number(settings.timeout) || 180000;
  const signal = requestSignal(timeout, settings.signal);
  if (signal) request.signal = signal;
  // 代理由调用方注入：主进程传 net.fetch（继承系统代理/VPN），纯模块默认仍用全局 fetch。
  const loader = typeof settings.fetcher === 'function' ? settings.fetcher : fetch;
  const url = `${baseUrl || endpointOf(settings)}${path}`;
  let response: any;
  try {
    response = await loader(url, request);
  } catch (error: any) {
    if (settings.signal?.aborted) throw new Error('已停止生成');
    const cause = error?.cause?.code || error?.cause?.message || error?.message || '';
    throw new Error(`连接 NovelAI 失败（${cause || '网络不可达'}）。若在国内网络，请在「账户管理 → 代理」启用系统代理或填本地代理地址后重试。`);
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!response.ok) throw new Error(describeError(response.status, buffer));
  return { response, buffer };
}

const stripBase64Prefix = (value: any): string => {
  const text = String(value || '').trim();
  const comma = text.indexOf(',');
  return comma >= 0 && /^data:/i.test(text) ? text.slice(comma + 1) : text;
};

/**
 * 精准参考（director_reference_*）必须走 multipart：参考图作为 director_ref_N 二进制部件上传，
 * JSON 里 director_reference_images_cached 只放 sha256 缓存键引用。与参考项目一致；
 * 没有精准参考时返回 null，原样走 JSON POST。
 */
function buildMultipartBody(payload: any): { body: Buffer; contentType: string } | null {
  const params = payload?.parameters;
  const cached = params?.director_reference_images_cached;
  if (!Array.isArray(cached) || !cached.length) return null;
  const request = JSON.parse(JSON.stringify(payload));
  const rp = request.parameters;
  delete rp.director_reference_images;
  const boundary = `----artist-manager-${Date.now().toString(16)}${Math.random().toString(16).slice(2)}`;
  const chunks: Buffer[] = [];
  const pushText = (text: string) => chunks.push(Buffer.from(text, 'utf8'));
  const part = (name: string, data: Buffer, type: string, filename?: string) => {
    pushText(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"${filename ? `; filename="${filename}"` : ''}\r\nContent-Type: ${type}\r\n\r\n`);
    chunks.push(data);
    pushText('\r\n');
  };
  for (const field of ['image', 'mask'] as const) {
    const raw = rp[field];
    if (typeof raw === 'string' && raw) {
      part(field, Buffer.from(stripBase64Prefix(raw), 'base64'), 'image/png', field);
      rp[field] = field;
    }
  }
  part('request', Buffer.from(JSON.stringify(request), 'utf8'), 'application/json');
  const images = Array.isArray(params.director_reference_images) ? params.director_reference_images : [];
  images.forEach((b64: string, index: number) => {
    part(`director_ref_${index}`, Buffer.from(stripBase64Prefix(b64), 'base64'), 'image/png', 'blob');
  });
  pushText(`--${boundary}--\r\n`);
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

async function generateBuilt(payload: any, settings: any): Promise<any> {
  const multipart = buildMultipartBody(payload);
  const { buffer } = multipart
    ? await callApi('/ai/generate-image', settings, multipart.body, imageEndpointOf(settings), multipart.contentType)
    : await callApi('/ai/generate-image', settings, payload, imageEndpointOf(settings));
  if (!buffer.length) throw new Error('NovelAI 没有返回内容');
  const images = extractZip(buffer).filter(entry => /\.png$/i.test(entry.name) && entry.data.length);
  if (!images.length) throw new Error('返回的 ZIP 里没有 PNG（可能被内容审核拦截）');
  return images;
}

async function generate(options: any, settings: any): Promise<any> {
  return generateBuilt(buildPayload(options), settings);
}
async function testConnection(settings: any): Promise<boolean> {
  await callApi('/user/subscription', settings);
  return true;
}

// ===== V5 Effort 挡位 =====
// 语义对齐参考实现（docs.novelai.net/en/image/effort）：
//   Medium 走专用模型 nai-diffusion-5-full(-inpainting)-medium，固定 14 步、
//   k_euler_ancestral、无负向词（服务端内置重 UC）；High 完全使用用户参数。
// 独立于 buildPayload，保证旧等价基准（117 项固定输入）零漂移。
const EFFORT_MODELS: Record<string, { medium: string }> = {
  'nai-diffusion-5-full': { medium: 'nai-diffusion-5-full-medium' },
  'nai-diffusion-5-full-inpainting': { medium: 'nai-diffusion-5-full-medium-inpainting' }
};

type Effort = 'medium' | 'high';

function normalizeEffort(value: any): Effort {
  return value === 'medium' ? 'medium' : 'high';
}

// 仅 V5 Full（含 inpainting）支持；其他模型原样透传并归一 effort 字段。
function applyEffort(options: any = {}): any {
  const effort = normalizeEffort(options.effort);
  const base = { ...options, effort };
  if (effort === 'high') return base;
  const mapped = EFFORT_MODELS[base.model];
  if (!mapped) return base;
  return { ...base, model: mapped.medium, steps: 14, sampler: 'k_euler_ancestral', negative: '' };
}

export { MODELS, SAMPLERS, SIZES, buildPayload, extractZip, generate, generateBuilt, testConnection, endpointOf, imageEndpointOf, applyEffort, normalizeEffort, EFFORT_MODELS };
