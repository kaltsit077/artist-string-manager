// 图片内嵌生成元数据解析：从图片文件本身读出生成参数（纯本地，不发网络请求）。
// 支持：
// - PNG：tEXt / zTXt / iTXt / eXIf，以及 NovelAI 的透明通道 LSB 隐写（stealth_pnginfo / stealth_pngcomp）
// - JPEG：APP1 Exif（UserComment / XPComment / ImageDescription）
// - WebP：EXIF 块
// - 生成器：NovelAI（Comment JSON，含 V4/V4.5/V5 的角色提示词与结构化字段）、
//   AUTOMATIC1111 / Forge（parameters 文本）、ComfyUI（prompt / workflow JSON）
// 纪律：解析结果只做白名单归一化；原文与全部原始字段一并保留给界面展示。

import * as zlib from 'node:zlib';
import { PNG } from 'pngjs';
import { SAMPLERS } from './nai-api';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_TEXT_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
const MAX_PIXELS = 16 * 1024 * 1024;
const MAX_CHARACTERS = 22;

/** 回放白名单：只允许这些字段从图片元数据回到请求体，避免转发任意 JSON。 */
const REPLAY_BOOL_FIELDS = new Set([
  'straight_alpha', 'quality_boost', 'legacy_v3_extend', 'dynamic_thresholding',
  'deliberate_euler_ancestral_bug', 'prefer_brownian', 'explike_fine_detail',
  'minimize_sigma_inf', 'uncond_per_vibe', 'wonky_vibe_correlation'
]);
const REPLAY_NUMBER_FIELDS: Record<string, [number, number]> = {
  uncond_scale: [0, 10],
  skip_cfg_below_sigma: [0, 1000],
  dynamic_thresholding_percentile: [0, 1],
  dynamic_thresholding_mimic_scale: [0, 100]
};

export type ImageMetaKind = 'novelai' | 'stable-diffusion' | 'comfyui' | 'unknown';

export type ImageMetaEntry = {
  key: string;
  value: string;
  group: 'generation' | 'model' | 'image' | 'raw';
};

export type ImageMetaCharacter = {
  id: string;
  name: string;
  enabled: true;
  prompt: string;
  negativePrompt: string;
  x: number;
  y: number;
  useCoords: boolean;
};

export type ImageMetaReplay = {
  model: string;
  parameters: Record<string, boolean | number | string>;
  positive?: { use_order?: boolean; legacy_uc?: boolean };
  negative?: { use_order?: boolean; legacy_uc?: boolean };
};

export type ImageMetaImported = {
  model?: string;
  modelLabel?: string;
  effort?: 'high' | 'medium';
  width?: number;
  height?: number;
  steps?: number;
  scale?: number;
  sampler?: string;
  noiseSchedule?: string;
  seed?: number;
  seedMode?: 'fixed' | 'random';
  cfgRescale?: number;
  sm?: boolean;
  smDyn?: boolean;
  variety?: boolean;
  ucPreset?: number;
  qualityToggle?: boolean;
  transparentBackground?: boolean;
  charCaptions?: ImageMetaCharacter[];
  replay?: ImageMetaReplay;
};

export type ImageMetaReport = {
  // 兼容旧调用方的顶层字段
  prompt: string;
  negative: string;
  source: 'nai' | 'a1111' | 'comfyui' | 'text';
  meta: Record<string, any>;
  // 完整报告
  kind: ImageMetaKind;
  software: string;
  imported: ImageMetaImported;
  characters: Array<{ prompt: string; negativePrompt: string; x: number; y: number; useCoords: boolean }>;
  entries: ImageMetaEntry[];
  raw: Record<string, string>;
  rawText: string;
  warnings: string[];
};

// ===== 基础读取工具 =====

function obj(value: any): Record<string, any> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined;
}

function finiteNum(value: any): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}

function finiteInt(value: any): number | undefined {
  const n = finiteNum(value);
  return n === undefined ? undefined : Math.round(n);
}

function nonEmpty(value: any): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function clampNum(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function stringifyValue(value: any): string {
  if (typeof value === 'string') return value;
  if (value === null) return 'null';
  if (typeof value === 'object') {
    try { return JSON.stringify(value, null, 2); } catch { return String(value); }
  }
  return String(value);
}

function inflateText(data: Buffer): Buffer {
  if (data.length > MAX_TEXT_BYTES) throw new Error('元数据过大');
  return zlib.inflateSync(data, { maxOutputLength: MAX_TEXT_BYTES } as any);
}

function decodeUtf8(bytes: Buffer): string {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return bytes.toString('latin1'); }
}

function decodeLatin1(bytes: Buffer): string {
  return bytes.toString('latin1');
}

// ===== PNG 块 =====

type PngChunks = { text: Record<string, string>; exif: Record<string, string> };

function readPngChunks(buf: Buffer): PngChunks {
  const text: Record<string, string> = {};
  const exif: Record<string, string> = {};
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('不是 PNG 文件');
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > buf.length) break;
    if (type === 'IEND') break;
    const data = buf.subarray(start, end);
    try {
      if (length > MAX_TEXT_BYTES) { offset = end + 4; continue; }
      if (type === 'eXIf') {
        Object.assign(exif, readTiffMetadata(data));
      } else if (type === 'tEXt') {
        const zero = data.indexOf(0);
        if (zero > 0 && zero <= 79) {
          text[decodeLatin1(data.subarray(0, zero))] = decodeUtf8(data.subarray(zero + 1));
        }
      } else if (type === 'zTXt') {
        const zero = data.indexOf(0);
        if (zero > 0 && zero <= 79 && data[zero + 1] === 0 && zero + 2 < data.length) {
          text[decodeLatin1(data.subarray(0, zero))] = decodeUtf8(inflateText(data.subarray(zero + 2)));
        }
      } else if (type === 'iTXt') {
        const zero = data.indexOf(0);
        if (zero > 0 && zero <= 79 && zero + 2 < data.length && data[zero + 2] === 0) {
          const key = decodeLatin1(data.subarray(0, zero));
          const compressionFlag = data[zero + 1];
          let cursor = zero + 3;
          const languageEnd = data.indexOf(0, cursor);
          if (languageEnd >= 0 && (compressionFlag === 0 || compressionFlag === 1)) {
            const translatedEnd = data.indexOf(0, languageEnd + 1);
            if (translatedEnd >= 0) {
              const payload = data.subarray(translatedEnd + 1);
              text[key] = decodeUtf8(compressionFlag === 1 ? inflateText(payload) : payload);
            }
          }
        }
      }
    } catch { /* 坏块不阻断后续块 */ }
    offset = end + 4;
  }
  return { text, exif };
}

// ===== EXIF / TIFF =====

function decodeUserComment(raw: Buffer): string {
  if (raw.length <= 8) return '';
  const marker = decodeLatin1(raw.subarray(0, 8));
  const payload = raw.subarray(8);
  if (marker.startsWith('ASCII')) {
    const end = payload.indexOf(0);
    return decodeUtf8(end >= 0 ? payload.subarray(0, end) : payload).trim();
  }
  if (marker.startsWith('UNICODE')) {
    try {
      if (payload.length >= 2 && payload[0] === 0xff && payload[1] === 0xfe) {
        return new TextDecoder('utf-16le').decode(payload.subarray(2)).replace(/\0+$/, '').trim();
      }
      if (payload.length >= 2 && payload[0] === 0xfe && payload[1] === 0xff) {
        return new TextDecoder('utf-16be').decode(payload.subarray(2)).replace(/\0+$/, '').trim();
      }
      return new TextDecoder('utf-16be').decode(payload).replace(/\0+$/, '').trim();
    } catch { return ''; }
  }
  const end = raw.indexOf(0);
  return decodeUtf8(end >= 0 ? raw.subarray(0, end) : raw).trim();
}

function readTiffMetadata(bytes: Buffer): Record<string, string> {
  if (bytes.length < 8) return {};
  const order = decodeLatin1(bytes.subarray(0, 2));
  const little = order === 'II';
  if (!little && order !== 'MM') return {};
  const u16 = (at: number) => little ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at);
  const u32 = (at: number) => little ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at);
  if (u16(2) !== 42) return {};

  const result: Record<string, string> = {};
  const visited = new Set<number>();

  function readValue(entry: number, type: number, count: number): Buffer | null {
    const unit = type === 1 || type === 2 || type === 7 ? 1 : type === 3 ? 2 : type === 4 ? 4 : 0;
    if (!unit || count <= 0 || count > 16_000_000) return null;
    const size = unit * count;
    const start = size <= 4 ? entry + 8 : u32(entry + 8);
    if (start < 0 || start + size > bytes.length) return null;
    return bytes.subarray(start, start + size);
  }

  function ascii(value: Buffer): string {
    const end = value.indexOf(0);
    return decodeUtf8(end >= 0 ? value.subarray(0, end) : value).trim();
  }

  function visitIfd(relativeOffset: number): void {
    const ifd = relativeOffset;
    if (relativeOffset <= 0 || visited.has(ifd) || visited.size >= 64 || ifd + 2 > bytes.length) return;
    visited.add(ifd);
    const count = u16(ifd);
    if (count > 4096 || ifd + 2 + count * 12 > bytes.length) return;
    for (let index = 0; index < count; index += 1) {
      const entry = ifd + 2 + index * 12;
      const tag = u16(entry);
      const type = u16(entry + 2);
      const valueCount = u32(entry + 4);
      if (tag === 0x8769 || tag === 0x8825) {
        visitIfd(u32(entry + 8));
        continue;
      }
      const value = readValue(entry, type, valueCount);
      if (!value) continue;
      if (tag === 0x010e) result.ImageDescription = ascii(value);
      else if (tag === 0x010d) result.Title = ascii(value);
      else if (tag === 0x0131) result.Software = ascii(value);
      else if (tag === 0x013b) result.Artist = ascii(value);
      else if (tag === 0x8298) result.Copyright = ascii(value);
      else if (tag === 0x9286) result.UserComment = decodeUserComment(value);
      else if (tag === 0x9c9c) {
        try { result.XPComment = new TextDecoder('utf-16le').decode(value).replace(/\0+$/, '').trim(); } catch { /* 非法编码跳过 */ }
      }
    }
  }

  visitIfd(u32(4));
  const parameters = [result.UserComment, result.XPComment, result.ImageDescription]
    .find(value => value && /(?:^|\n)Steps:\s*\d+/m.test(value));
  if (parameters) result.parameters = parameters;
  return normalizeExifMetadata(result);
}

/** EXIF 里可能是 NAI 的 JSON 或 WebUI 的 parameters 文本；统一成已有导入器认识的键。 */
function normalizeExifMetadata(metadata: Record<string, string>): Record<string, string> {
  for (const key of ['UserComment', 'XPComment', 'ImageDescription']) {
    const raw = metadata[key];
    if (!raw) continue;
    try {
      const decoded = JSON.parse(raw);
      const block = obj(decoded);
      if (!block) continue;
      const nested = block.Comment;
      if (typeof nested === 'string' || obj(nested)) {
        const flat: Record<string, string> = {};
        for (const [name, value] of Object.entries(block)) {
          flat[name] = typeof value === 'string' ? value : JSON.stringify(value);
        }
        return {
          ...flat,
          ...metadata,
          Comment: typeof nested === 'string' ? nested : JSON.stringify(nested)
        };
      }
      if (typeof block.prompt === 'string' || obj(block.v4_prompt)) {
        return {
          ...metadata,
          Comment: JSON.stringify(block),
          ...(metadata.ImageDescription ? { Description: metadata.ImageDescription } : {})
        };
      }
    } catch { /* 非 JSON 的 EXIF 文本继续走 parameters 路径 */ }
  }
  return metadata;
}

// ===== JPEG / WebP =====

function parseJpegMeta(buffer: Buffer): Record<string, string> {
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return {};
  let offset = 2;
  while (offset + 4 <= buffer.length) {
    if (buffer[offset] !== 0xff) { offset += 1; continue; }
    const marker = buffer[offset + 1];
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    const length = buffer.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > buffer.length) break;
    if (marker === 0xe1 && length >= 8
      && decodeLatin1(buffer.subarray(offset + 4, offset + 10)) === 'Exif\0\0') {
      return readTiffMetadata(buffer.subarray(offset + 10, offset + 2 + length));
    }
    offset += 2 + length;
  }
  return {};
}

function parseWebpMeta(buffer: Buffer): Record<string, string> {
  if (buffer.length < 12 || decodeLatin1(buffer.subarray(0, 4)) !== 'RIFF' || decodeLatin1(buffer.subarray(8, 12)) !== 'WEBP') return {};
  const end = buffer.readUInt32LE(4) + 8;
  if (end < 12 || end > buffer.length) return {};
  const result: Record<string, string> = {};
  let offset = 12;
  while (offset + 8 <= end) {
    const type = decodeLatin1(buffer.subarray(offset, offset + 4));
    const length = buffer.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + length > end) break;
    if (type === 'EXIF' && length <= MAX_TEXT_BYTES) {
      const hasPrefix = length >= 6 && decodeLatin1(buffer.subarray(start, start + 6)) === 'Exif\0\0';
      const chunk = buffer.subarray(start + (hasPrefix ? 6 : 0), start + length);
      const exif = readTiffMetadata(chunk);
      Object.assign(result, exif);
      // NovelAI 的 WebP 把 Source 放在 Software 里，把 Description 放在 ImageDescription 里。
      if (exif.Comment) {
        if (!result.Source && exif.Software) result.Source = exif.Software;
        if (!result.Description && exif.ImageDescription) result.Description = exif.ImageDescription;
      }
    }
    offset = start + length + (length % 2);
  }
  return result;
}

// ===== NovelAI 透明通道 LSB 隐写 =====

function readStealthPixels(data: Uint8Array, width: number, height: number): Record<string, string> {
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels < 152 || pixels > MAX_PIXELS || data.length !== pixels * 4) return {};
  try {
    let cursor = 0;
    const readByte = () => {
      if (cursor + 8 > pixels) throw new Error('truncated');
      let value = 0;
      for (let i = 0; i < 8; i++, cursor += 1) {
        // NovelAI 的隐写按列写入：x = floor(cursor / height)，y = cursor % height。
        const x = Math.floor(cursor / height);
        const y = cursor % height;
        value = (value << 1) | (data[(y * width + x) * 4 + 3] & 1);
      }
      return value;
    };
    let signature = '';
    for (let i = 0; i < 15; i += 1) signature += String.fromCharCode(readByte());
    if (signature !== 'stealth_pngcomp' && signature !== 'stealth_pnginfo') return {};
    let bits = 0;
    for (let i = 0; i < 4; i += 1) bits = bits * 256 + readByte();
    if (bits <= 0 || bits % 8 || bits > (pixels - cursor) || bits / 8 > MAX_TEXT_BYTES) return {};
    const payload = Buffer.alloc(bits / 8);
    for (let i = 0; i < payload.length; i += 1) payload[i] = readByte();
    const text = new TextDecoder('utf-8', { fatal: true }).decode(
      signature === 'stealth_pngcomp' ? inflateText(payload) : payload
    );
    const parsed = obj(JSON.parse(text));
    if (!parsed) return {};
    const out: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) out[key] = typeof value === 'string' ? value : JSON.stringify(value);
    return out;
  } catch { return {}; }
}

function readPngStealth(buffer: Buffer): Record<string, string> {
  if (buffer.length < 33 || buffer.length > MAX_IMAGE_BYTES) return {};
  try {
    if (buffer.readUInt32BE(8) !== 13 || buffer.readUInt32BE(12) !== 0x49484452) return {};
    const width = buffer.readUInt32BE(16);
    const height = buffer.readUInt32BE(20);
    const channels = buffer[25] === 6 ? 4 : buffer[25] === 4 ? 2 : 0;
    if (!width || !height || width * height < 152 || width * height > MAX_PIXELS) return {};
    if (buffer[24] !== 8 || !channels || buffer[28] !== 0) return {};
    const image = PNG.sync.read(buffer);
    if (image.width !== width || image.height !== height) return {};
    return readStealthPixels(image.data as unknown as Uint8Array, width, height);
  } catch { return {}; }
}

// ===== 生成器识别与回填字段 =====

function hasUsableGenerationMetadata(meta: Record<string, string>): boolean {
  if (meta.parameters?.trim()) return true;
  for (const key of ['Comment', 'comment', 'prompt', 'workflow']) {
    try {
      const value = JSON.parse(meta[key] ?? '');
      if (value && typeof value === 'object' && (!Array.isArray(value) || key === 'workflow') && Object.keys(value).length) return true;
    } catch { /* 忽略坏 JSON */ }
  }
  return false;
}

function hasNovelAiComment(meta: Record<string, string>): boolean {
  const signature = `${meta.Software ?? meta.software ?? ''} ${meta.Source ?? meta.source ?? ''}`;
  const comment = obj(parseJson(meta.Comment ?? meta.comment));
  if (!comment) return false;
  const hasPrompt = typeof comment.prompt === 'string' || Boolean(obj(comment.v4_prompt));
  const hasGeneration = ['steps', 'seed', 'sampler'].some(key => comment[key] !== undefined);
  return hasPrompt && hasGeneration && (/novelai/i.test(signature) || Boolean(obj(comment.v4_prompt)));
}

function parseJson(text: string | undefined): any {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return null; }
}

type ModelHit = { model: string; label: string; effort: 'high' | 'medium'; inferred: boolean };

/** 从 Comment.model/model_name/Source 推断本应用支持的模型键。 */
function modelToApp(value: string): ModelHit | undefined {
  const lower = value.toLowerCase().replace(/_/g, '-');
  if (!lower) return undefined;
  const effort: 'high' | 'medium' = /medium/.test(lower) ? 'medium' : 'high';
  const curated = /curated/.test(lower);
  const furry = /furry/.test(lower);
  const hasFullOrCurated = /(full|curated)/.test(lower);
  const hit = (model: string, label: string): ModelHit => ({ model, label, effort, inferred: effort === 'high' && !hasFullOrCurated });
  if (/nai-diffusion-5|diffusion v5|\bv5\b|nai-diffusion-5-/.test(lower)) {
    return hit(curated ? 'nai-diffusion-5-curated' : 'nai-diffusion-5-full', curated ? 'V5 Curated' : 'V5 Full');
  }
  if (/4\.5|4-5|diffusion v4\.?5|v4\.5/.test(lower)) {
    return hit(curated ? 'nai-diffusion-4-5-curated' : 'nai-diffusion-4-5-full', curated ? 'V4.5 Curated' : 'V4.5 Full');
  }
  if (/nai-diffusion-4|diffusion v4|\bv4\b/.test(lower)) {
    return hit(curated ? 'nai-diffusion-4-curated' : 'nai-diffusion-4-full', curated ? 'V4 Curated' : 'V4 Full');
  }
  if (/diffusion v3|\bv3\b|furry/.test(lower)) {
    return hit(furry ? 'nai-diffusion-3-furry' : 'nai-diffusion-3', furry ? 'V3 Furry' : 'V3');
  }
  return undefined;
}

/** 采样器名字归一：支持 NAI 原生键与 WebUI / ComfyUI 常见别名。 */
function samplerToApp(value: string | undefined): { sampler?: string; raw?: string } {
  if (!value) return {};
  const raw = value.trim();
  if ((SAMPLERS as string[]).includes(raw)) return { sampler: raw, raw };
  const normalized = raw.toLowerCase().replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const aliases: Record<string, string> = {
    'euler a': 'k_euler_ancestral',
    'euler ancestral': 'k_euler_ancestral',
    euler: 'k_euler',
    'dpm++ 2m': 'k_dpmpp_2m',
    'dpmpp 2m': 'k_dpmpp_2m',
    'dpm++ 2m sde': 'k_dpmpp_2m_sde',
    'dpmpp 2m sde': 'k_dpmpp_2m_sde',
    'dpm++ sde': 'k_dpmpp_sde',
    'dpmpp sde': 'k_dpmpp_sde',
    'dpm++ 2s a': 'k_dpmpp_2s_ancestral',
    'dpm++ 2s ancestral': 'k_dpmpp_2s_ancestral',
    'dpmpp 2s ancestral': 'k_dpmpp_2s_ancestral',
    ddim: 'ddim_v3',
    'ddim v3': 'ddim_v3'
  };
  const mapped = aliases[normalized];
  return mapped ? { sampler: mapped, raw } : { raw };
}

function schedulerToApp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const normalized = value.toLowerCase().trim();
  if (normalized.includes('polyexponential')) return 'polyexponential';
  if (normalized.includes('karras')) return 'karras';
  if (normalized.includes('exponential')) return 'exponential';
  if (normalized === 'native' || normalized === 'normal' || normalized === 'simple') return 'native';
  return undefined;
}

function normalizeReplay(comment: Record<string, any>, model: string | undefined): ImageMetaReplay | undefined {
  if (!model) return undefined;
  const parameters: Record<string, boolean | number | string> = {};
  for (const [key, value] of Object.entries(comment)) {
    if (REPLAY_BOOL_FIELDS.has(key) && typeof value === 'boolean') parameters[key] = value;
    const range = REPLAY_NUMBER_FIELDS[key];
    if (range && typeof value === 'number' && Number.isFinite(value) && value >= range[0] && value <= range[1]) parameters[key] = value;
    if (key === 'cfg_sched_eligibility' && typeof value === 'string'
      && ['enable_for_post_summer_samplers', 'enable', 'disable'].includes(value)) parameters[key] = value;
  }
  const flags = (source: any) => {
    const input = obj(source) ?? {};
    const out: { use_order?: boolean; legacy_uc?: boolean } = {};
    if (typeof input.use_order === 'boolean') out.use_order = input.use_order;
    if (typeof input.legacy_uc === 'boolean') out.legacy_uc = input.legacy_uc;
    return out;
  };
  return {
    model,
    parameters,
    positive: flags(comment.v4_prompt),
    negative: flags(comment.v4_negative_prompt)
  };
}

export type ParsedNai = {
  prompt: string;
  negative: string;
  imported: ImageMetaImported;
  characters: ImageMetaCharacter[];
  warnings: string[];
};

/** NovelAI Comment JSON → 可回填参数（字段口径对齐官方前端与参考实现）。 */
function parseNaiComment(comment: Record<string, any>, meta: Record<string, string>): ParsedNai {
  const warnings: string[] = [];
  const v4Prompt = obj(comment.v4_prompt);
  const v4Caption = obj(v4Prompt?.caption);
  const v4Negative = obj(comment.v4_negative_prompt);
  const v4NegativeCaption = obj(v4Negative?.caption);
  const prompt = String(v4Caption?.base_caption ?? comment.prompt ?? '').trim();
  const negative = String(v4NegativeCaption?.base_caption ?? comment.uc ?? comment.negative_prompt ?? '').trim();

  const positiveChars = Array.isArray(v4Caption?.char_captions) ? v4Caption.char_captions : [];
  const negativeChars = Array.isArray(v4NegativeCaption?.char_captions) ? v4NegativeCaption.char_captions : [];
  const useCoords = v4Prompt?.use_coords === true || (v4Prompt?.use_coords === undefined && comment.use_coords === true);
  const characters: ImageMetaCharacter[] = [];
  positiveChars.forEach((raw: any, index: number) => {
    if (characters.length >= MAX_CHARACTERS) return;
    const item = obj(raw);
    const text = typeof item?.char_caption === 'string' ? item.char_caption.trim() : '';
    if (!text) return;
    const centers = Array.isArray(item?.centers) ? item.centers : [];
    const center = obj(centers[0]);
    const negativeItem = obj(negativeChars[index]);
    characters.push({
      id: `char-meta-${index + 1}`,
      name: `角色 ${index + 1}`,
      enabled: true,
      prompt: text,
      negativePrompt: typeof negativeItem?.char_caption === 'string' ? negativeItem.char_caption.trim() : '',
      x: clampNum(finiteNum(center?.x) ?? 0.5, 0, 1),
      y: clampNum(finiteNum(center?.y) ?? 0.5, 0, 1),
      useCoords
    });
  });
  if (positiveChars.length > characters.length) {
    warnings.push(`角色提示词超过 ${MAX_CHARACTERS} 个，只保留前 ${MAX_CHARACTERS} 个。`);
  }

  const modelCandidate = String(comment.model || comment.model_name || meta.Source || meta.source || meta.Software || '');
  const modelHit = modelToApp(modelCandidate);
  if (modelHit?.inferred) {
    warnings.push(`元数据只写到「${modelCandidate.trim()}」，未区分 Full / Curated，已按 ${modelHit.label} 回填。`);
  }
  if (!modelHit) warnings.push('元数据没有可识别的模型代号，回填时保留当前模型。');

  const samplerInfo = samplerToApp(typeof comment.sampler === 'string' ? comment.sampler : undefined);
  if (samplerInfo.raw && !samplerInfo.sampler) {
    warnings.push(`采样器「${samplerInfo.raw}」当前不支持，已跳过；请手动选择最接近的采样器。`);
  }

  const width = finiteInt(comment.width);
  const height = finiteInt(comment.height);
  const seed = finiteInt(comment.seed);
  const replay = normalizeReplay(comment, modelHit?.model);
  const transparent = comment.tag_hint_transparent_background === true;
  if (transparent) warnings.push('原图使用了透明背景，本应用暂不支持该开关，回填时会忽略。');

  const vibeCount = Array.isArray(comment.reference_information_extracted_multiple)
    ? comment.reference_information_extracted_multiple.length : 0;
  const hasDirector = comment.director_reference_descriptions != null || comment.director_reference_strengths != null;
  if (vibeCount > 0) warnings.push('原图使用了氛围迁移；元数据不含参考图本体，无法还原参考效果，回填时会清空当前参考图。');
  if (hasDirector) warnings.push('原图使用了精准参考；元数据不含参考图本体，无法还原参考效果，回填时会清空当前参考图。');

  const imported: ImageMetaImported = {
    ...(modelHit ? { model: modelHit.model, modelLabel: modelHit.label, effort: modelHit.effort } : {}),
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    ...(finiteInt(comment.steps) !== undefined ? { steps: finiteInt(comment.steps) } : {}),
    ...(finiteNum(comment.scale) !== undefined ? { scale: finiteNum(comment.scale) } : {}),
    ...(samplerInfo.sampler ? { sampler: samplerInfo.sampler } : {}),
    ...(comment.noise_schedule ? { noiseSchedule: schedulerToApp(String(comment.noise_schedule)) || String(comment.noise_schedule) } : {}),
    ...(seed !== undefined ? { seed, seedMode: seed >= 0 ? 'fixed' as const : 'random' as const } : {}),
    ...(finiteNum(comment.cfg_rescale) !== undefined ? { cfgRescale: finiteNum(comment.cfg_rescale) } : {}),
    ...(typeof comment.sm === 'boolean' ? { sm: comment.sm } : {}),
    ...(typeof comment.sm_dyn === 'boolean' ? { smDyn: comment.sm_dyn } : {}),
    variety: comment.skip_cfg_above_sigma === 58,
    // NAI 图片的负向词已完整写在 v4_negative_prompt/uc 里；回填时关闭二次注入，避免重复追加。
    ucPreset: 3,
    qualityToggle: false,
    ...(transparent ? { transparentBackground: true } : {}),
    ...(characters.length ? { charCaptions: characters } : {}),
    ...(replay ? { replay } : {})
  };

  return { prompt, negative, imported, characters, warnings };
}

// ===== A1111 / Forge parameters =====

type StableDiffusionInfo = {
  prompt?: string;
  negativePrompt?: string;
  parameters: Record<string, string>;
};

function parseStableDiffusionParameters(text: string): StableDiffusionInfo {
  const normalized = text.replace(/\r\n?/g, '\n').trim();
  const markers = [...normalized.matchAll(/(?:^|\n)Steps:\s*/g)];
  if (!markers.length) return { parameters: {} };
  const marker = markers[markers.length - 1];
  const markerStart = marker.index ?? 0;
  const parameterStart = markerStart + (marker[0].startsWith('\n') ? 1 : 0);
  const promptBlock = normalized.slice(0, markerStart).trim();
  const parameterText = normalized.slice(parameterStart).trim();

  const negativeMarker = '\nNegative prompt:';
  const negativeAt = promptBlock.lastIndexOf(negativeMarker);
  const prompt = (negativeAt >= 0 ? promptBlock.slice(0, negativeAt) : promptBlock).trim();
  const negativePrompt = negativeAt >= 0 ? promptBlock.slice(negativeAt + negativeMarker.length).trim() : undefined;

  const parameters: Record<string, string> = {};
  const keyPattern = /(?:^|,\s)([A-Za-z][A-Za-z0-9 +_./()%-]*?):\s/g;
  const matches = [...parameterText.matchAll(keyPattern)];
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    const key = match[1].trim();
    const valueStart = (match.index ?? 0) + match[0].length;
    const valueEnd = index + 1 < matches.length ? (matches[index + 1].index ?? parameterText.length) : parameterText.length;
    parameters[key] = parameterText.slice(valueStart, valueEnd).replace(/,\s*$/, '').trim();
  }
  return { prompt: nonEmpty(prompt), negativePrompt: nonEmpty(negativePrompt), parameters };
}

// ===== ComfyUI =====

type ComfyNode = { class_type?: string; inputs?: Record<string, any>; _meta?: Record<string, any> };
type ComfyPrompt = Record<string, ComfyNode>;
type ComfyWorkflowNode = {
  id?: string | number;
  type?: string;
  mode?: number;
  inputs?: { name?: string; label?: string; link?: number | null; widget?: unknown }[];
  widgets_values?: unknown[];
};

const COMFY_WIDGET_KEYS: Record<string, string[]> = {
  KSampler: ['Seed', 'Seed mode', 'Steps', 'CFG scale', 'Sampler', 'Scheduler', 'Denoise'],
  KSamplerAdvanced: ['Add noise', 'Noise seed', 'Seed mode', 'Steps', 'CFG scale', 'Sampler', 'Scheduler', 'Start step', 'End step', 'Return with leftover noise'],
  CheckpointLoaderSimple: ['Model'],
  CheckpointLoader: ['Model', 'Config'],
  UNETLoader: ['Model', 'Weight dtype'],
  VAELoader: ['VAE'],
  CLIPLoader: ['CLIP model', 'CLIP type', 'Device'],
  DualCLIPLoader: ['CLIP model 1', 'CLIP model 2', 'CLIP type', 'Device'],
  CLIPTextEncode: ['Prompt'],
  EmptyLatentImage: ['Width', 'Height', 'Batch size'],
  EmptySD3LatentImage: ['Width', 'Height', 'Batch size'],
  LatentUpscaleBy: ['Upscale method', 'Upscale scale'],
  LatentUpscale: ['Upscale method', 'Width', 'Height', 'Crop'],
  LoraLoader: ['LoRA', 'LoRA model strength', 'LoRA CLIP strength'],
  LoraLoaderModelOnly: ['LoRA', 'LoRA model strength'],
  ControlNetLoader: ['ControlNet model'],
  LoadImage: ['Input image', 'Upload mode'],
  SaveImage: ['Filename prefix'],
  PreviewImage: [],
  FluxGuidance: ['Guidance'],
  CFGGuider: ['CFG scale'],
  BasicScheduler: ['Scheduler', 'Steps', 'Denoise'],
  RandomNoise: ['Seed', 'Seed mode']
};

function comfyWorkflowNodes(raw: any): ComfyWorkflowNode[] {
  const source = Array.isArray(raw) ? raw : (obj(raw)?.nodes && Array.isArray(obj(raw)!.nodes) ? obj(raw)!.nodes : []);
  return source.filter((node: any) => node && typeof node === 'object');
}

function comfyWorkflowEntries(value: any): { entries: ImageMetaEntry[]; imported: ImageMetaImportPatch } {
  const nodes = comfyWorkflowNodes(value);
  const entries: ImageMetaEntry[] = [];
  let imported: ImageMetaImportPatch = {};
  const add = (key: string, raw: any, type: string, id: any) => {
    if (raw === undefined || raw === null || raw === '') return;
    const valueText = stringifyValue(raw);
    const group: ImageMetaEntry['group'] = /model|vae|clip|lora|controlnet|dtype|config/i.test(key)
      ? 'model' : /width|height|size|upscale|crop|image/i.test(key) ? 'image' : 'generation';
    entries.push({ key, value: nodes.length > 1 ? `[${type} #${String(id ?? '?')}] ${valueText}` : valueText, group });
  };
  for (const node of nodes) {
    if (node.mode === 4) continue;
    const type = node.type ?? 'ComfyUI node';
    const widgets = Array.isArray(node.widgets_values) ? node.widgets_values : [];
    const knownKeys = COMFY_WIDGET_KEYS[type];
    if (knownKeys) {
      knownKeys.forEach((key, index) => add(key, widgets[index], type, node.id));
    } else {
      let widgetIndex = 0;
      for (const input of node.inputs ?? []) {
        if (!input.widget || (input.link !== null && input.link !== undefined)) continue;
        add(`${type} · ${input.label || input.name || `值 ${widgetIndex + 1}`}`, widgets[widgetIndex], type, node.id);
        widgetIndex += 1;
      }
    }
    if (/^KSampler$/i.test(type)) {
      Object.assign(imported, cleanImported({
        ...imported,
        seed: finiteInt(widgets[0]),
        steps: finiteInt(widgets[2]),
        scale: finiteNum(widgets[3]),
        sampler: samplerToApp(nonEmpty(widgets[4]))?.sampler,
        noiseSchedule: schedulerToApp(nonEmpty(widgets[5]))
      }));
    } else if (/Empty(?:SD3)?LatentImage/i.test(type)) {
      Object.assign(imported, cleanImported({ ...imported, width: finiteInt(widgets[0]), height: finiteInt(widgets[1]) }));
    } else if (/CLIPTextEncode/i.test(type) && !imported.prompt) {
      Object.assign(imported, cleanImported({ ...imported, prompt: nonEmpty(widgets[0]) }));
    }
  }
  const unique = [...new Map(entries.map(entry => [`${entry.key}\0${entry.value}`, entry])).values()];
  return { entries: unique, imported };
}

type ImageMetaImportPatch = ImageMetaImported & { prompt?: string; negative?: string };

function cleanImported<T extends Record<string, any>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== '')) as T;
}

function comfyRefId(value: any): string | undefined {
  return Array.isArray(value) && value.length > 0 && (typeof value[0] === 'string' || typeof value[0] === 'number')
    ? String(value[0]) : undefined;
}

function findComfyUpstream(prompt: ComfyPrompt, start: any, predicate: (node: ComfyNode) => boolean): ComfyNode | undefined {
  const queue = [comfyRefId(start)].filter(Boolean) as string[];
  const seen = new Set<string>();
  while (queue.length) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const node = prompt[id];
    if (!node) continue;
    if (predicate(node)) return node;
    for (const value of Object.values(node.inputs ?? {})) {
      const next = comfyRefId(value);
      if (next) queue.push(next);
    }
  }
  return undefined;
}

function comfyText(prompt: ComfyPrompt, reference: any): string | undefined {
  const node = findComfyUpstream(prompt, reference, candidate =>
    /CLIPTextEncode/i.test(candidate.class_type ?? '') || typeof candidate.inputs?.text === 'string');
  return nonEmpty(node?.inputs?.text);
}

function inspectComfy(meta: Record<string, string>): { imported: ImageMetaImportPatch; entries: ImageMetaEntry[]; warnings: string[] } {
  const workflow = comfyWorkflowEntries(parseJson(meta.workflow));
  const promptObject = obj(parseJson(meta.prompt));
  if (!promptObject) {
    return {
      imported: cleanImported({ prompt: workflow.imported.prompt, negative: workflow.imported.negative, ...workflow.imported }),
      entries: workflow.entries,
      warnings: ['ComfyUI prompt JSON 缺失或格式不合法；原始 workflow 仍可查看。']
    };
  }
  const prompt = promptObject as ComfyPrompt;
  const outputNodes = Object.entries(prompt)
    .filter(([, node]) => /SaveImage|PreviewImage/i.test(node.class_type ?? '')).map(([id]) => id);
  let sampler: ComfyNode | undefined;
  for (const id of outputNodes) {
    sampler = findComfyUpstream(prompt, [id, 0], node => /KSampler/i.test(node.class_type ?? ''));
    if (sampler) break;
  }
  sampler ??= Object.values(prompt).find(node => /KSampler/i.test(node.class_type ?? ''));
  if (!sampler) {
    return { imported: workflow.imported, entries: workflow.entries, warnings: ['未找到兼容的 ComfyUI KSampler 节点；可在原始 workflow 中查看全部节点数据。'] };
  }
  const inputs = sampler.inputs ?? {};
  const latent = findComfyUpstream(prompt, inputs.latent_image,
    node => finiteInt(node.inputs?.width) !== undefined && finiteInt(node.inputs?.height) !== undefined);
  const checkpoint = findComfyUpstream(prompt, inputs.model,
    node => typeof node.inputs?.ckpt_name === 'string' || /CheckpointLoader/i.test(node.class_type ?? ''));
  const positive = comfyText(prompt, inputs.positive);
  const negative = comfyText(prompt, inputs.negative);
  const modelName = nonEmpty(checkpoint?.inputs?.ckpt_name);
  const samplerName = nonEmpty(inputs.sampler_name);
  const scheduler = nonEmpty(inputs.scheduler);
  const samplerInfo = samplerToApp(samplerName);
  const entries: ImageMetaEntry[] = [
    positive ? { key: 'Positive prompt', value: positive, group: 'generation' } : null,
    negative ? { key: 'Negative prompt', value: negative, group: 'generation' } : null,
    finiteInt(inputs.seed) !== undefined ? { key: 'Seed', value: String(finiteInt(inputs.seed)), group: 'generation' } : null,
    finiteInt(inputs.steps) !== undefined ? { key: 'Steps', value: String(finiteInt(inputs.steps)), group: 'generation' } : null,
    finiteNum(inputs.cfg) !== undefined ? { key: 'CFG scale', value: String(finiteNum(inputs.cfg)), group: 'generation' } : null,
    samplerName ? { key: 'Sampler', value: samplerName, group: 'generation' } : null,
    scheduler ? { key: 'Scheduler', value: scheduler, group: 'generation' } : null,
    finiteNum(inputs.denoise) !== undefined ? { key: 'Denoise', value: String(finiteNum(inputs.denoise)), group: 'generation' } : null,
    finiteInt(latent?.inputs?.width) !== undefined ? { key: 'Width', value: String(finiteInt(latent?.inputs?.width)), group: 'image' } : null,
    finiteInt(latent?.inputs?.height) !== undefined ? { key: 'Height', value: String(finiteInt(latent?.inputs?.height)), group: 'image' } : null,
    modelName ? { key: 'Model', value: modelName, group: 'model' } : null
  ].filter(Boolean) as ImageMetaEntry[];
  const warnings: string[] = [];
  if (samplerName && !samplerInfo.sampler) warnings.push(`采样器「${samplerName}」当前不支持，已跳过；请手动选择最接近的采样器。`);
  const allEntries = [...entries, ...workflow.entries];
  const merged = cleanImported({
    ...workflow.imported,
    ...cleanImported({
      prompt: positive,
      negative,
      steps: finiteInt(inputs.steps),
      scale: finiteNum(inputs.cfg),
      seed: finiteInt(inputs.seed),
      seedMode: finiteInt(inputs.seed) !== undefined ? 'fixed' as const : undefined,
      width: finiteInt(latent?.inputs?.width),
      height: finiteInt(latent?.inputs?.height),
      sampler: samplerInfo.sampler,
      noiseSchedule: schedulerToApp(scheduler)
    })
  });
  return {
    imported: merged,
    entries: [...new Map(allEntries.map(entry => [`${entry.key}\0${entry.value}`, entry])).values()],
    warnings
  };
}

// ===== 汇总报告 =====

function rawTextOf(meta: Record<string, string>): string {
  return Object.entries(meta).map(([key, value]) => `${key}\n${value}`).join('\n\n');
}

function entriesForNai(comment: Record<string, any>, meta: Record<string, string>, novelAiComment: boolean): ImageMetaEntry[] {
  const entries: ImageMetaEntry[] = [];
  const description = meta.Description ?? meta.description;
  const source = meta.Source ?? meta.source;
  if (description) entries.push({ key: 'Description', value: description, group: 'generation' });
  if (source) entries.push({ key: 'Source', value: source, group: 'model' });
  for (const [key, value] of Object.entries(comment)) {
    entries.push({
      key,
      value: stringifyValue(value),
      group: /model|source|lora|reference/i.test(key) ? 'model' : /width|height/i.test(key) ? 'image' : 'generation'
    });
  }
  if (novelAiComment && meta.parameters) entries.push({ key: 'parameters', value: meta.parameters, group: 'raw' });
  return entries;
}

export function inspectImageMetadata(meta: Record<string, string>): ImageMetaReport {
  const lower = Object.fromEntries(Object.entries(meta).map(([key, value]) => [key.toLowerCase(), value]));
  const software = meta.Software ?? meta.software ?? '';
  const novelAiComment = hasNovelAiComment(meta);
  const warnings: string[] = [];

  if (novelAiComment) {
    const comment = obj(parseJson(meta.Comment ?? meta.comment)) ?? {};
    const parsed = parseNaiComment(comment, meta);
    const entries = entriesForNai(comment, meta, true);
    return {
      prompt: parsed.prompt,
      negative: parsed.negative,
      source: 'nai',
      meta: {
        software: software || 'NovelAI',
        steps: parsed.imported.steps,
        sampler: parsed.imported.sampler,
        seed: parsed.imported.seed,
        scale: parsed.imported.scale,
        model: parsed.imported.model,
        modelLabel: parsed.imported.modelLabel,
        width: parsed.imported.width,
        height: parsed.imported.height,
        noiseSchedule: parsed.imported.noiseSchedule,
        cfgRescale: parsed.imported.cfgRescale,
        samplerRaw: typeof comment.sampler === 'string' ? comment.sampler : undefined
      },
      kind: 'novelai',
      software: software || 'NovelAI',
      imported: parsed.imported,
      characters: parsed.characters.map(item => ({
        prompt: item.prompt, negativePrompt: item.negativePrompt, x: item.x, y: item.y, useCoords: item.useCoords
      })),
      entries,
      raw: meta,
      rawText: rawTextOf(meta),
      warnings: [...parsed.warnings, ...warnings]
    };
  }

  const parametersText = lower.parameters;
  if (parametersText && /(?:^|\n)Steps:\s*\d+/m.test(parametersText)) {
    const sd = parseStableDiffusionParameters(parametersText);
    const p = sd.parameters;
    const size = p.Size?.match(/(\d+)\s*[x×]\s*(\d+)/i);
    const samplerInfo = samplerToApp(p.Sampler);
    const seed = finiteInt(p.Seed);
    const imported = cleanImported<ImageMetaImported>({
      steps: finiteInt(p.Steps),
      scale: finiteNum(p['CFG scale'] ?? p.CFG),
      seed,
      seedMode: seed !== undefined ? 'fixed' as const : undefined,
      width: size ? Number(size[1]) : finiteInt(p.Width),
      height: size ? Number(size[2]) : finiteInt(p.Height),
      sampler: samplerInfo.sampler,
      noiseSchedule: schedulerToApp(p.Scheduler ?? p['Schedule type'])
    });
    const entries: ImageMetaEntry[] = [
      sd.prompt ? { key: 'Positive prompt', value: sd.prompt, group: 'generation' } : null,
      sd.negativePrompt ? { key: 'Negative prompt', value: sd.negativePrompt, group: 'generation' } : null,
      ...Object.entries(p).map(([key, value]) => ({
        key, value,
        group: (/model|vae|lora|checkpoint/i.test(key) ? 'model' : /size|width|height/i.test(key) ? 'image' : 'generation') as ImageMetaEntry['group']
      }))
    ].filter(Boolean) as ImageMetaEntry[];
    if (p.Sampler && !samplerInfo.sampler) warnings.push(`采样器「${p.Sampler}」当前不支持，已跳过；请手动选择最接近的采样器。`);
    if (p.Model || p['Model hash']) warnings.push('Stable Diffusion 模型无法在 NovelAI 中选择，模型字段仅供查看。');
    return {
      prompt: sd.prompt || '',
      negative: sd.negativePrompt || '',
      source: 'a1111',
      meta: {
        software: software || 'Stable Diffusion WebUI',
        steps: imported.steps, sampler: imported.sampler, seed: imported.seed,
        scale: imported.scale, width: imported.width, height: imported.height,
        noiseSchedule: imported.noiseSchedule, samplerRaw: p.Sampler, modelLabel: p.Model
      },
      kind: 'stable-diffusion',
      software: software || 'Stable Diffusion WebUI',
      imported,
      characters: [],
      entries,
      raw: meta,
      rawText: parametersText,
      warnings
    };
  }

  if (lower.prompt || lower.workflow) {
    const comfy = inspectComfy({ ...meta, prompt: lower.prompt ?? '', workflow: lower.workflow ?? '' });
    const prompt = String(comfy.imported.prompt ?? '');
    if (prompt || comfy.entries.length) {
      return {
        prompt,
        negative: String(comfy.imported.negative ?? ''),
        source: 'comfyui',
        meta: {
          software: software || 'ComfyUI',
          steps: comfy.imported.steps, sampler: comfy.imported.sampler, seed: comfy.imported.seed,
          scale: comfy.imported.scale, width: comfy.imported.width, height: comfy.imported.height,
          noiseSchedule: comfy.imported.noiseSchedule
        },
        kind: 'comfyui',
        software: software || 'ComfyUI',
        imported: comfy.imported,
        characters: [],
        entries: comfy.entries,
        raw: meta,
        rawText: rawTextOf(meta),
        warnings: comfy.warnings
      };
    }
  }

  for (const key of ['prompt', 'Prompt', 'Description', 'description']) {
    const value = meta[key];
    if (value && value.trim()) {
      return {
        prompt: value.trim(),
        negative: '',
        source: 'text',
        meta: { software },
        kind: 'unknown',
        software: software || '纯文本元数据',
        imported: {},
        characters: [],
        entries: [{ key, value: value.trim(), group: 'generation' }],
        raw: meta,
        rawText: rawTextOf(meta),
        warnings: ['这是一段纯文本提示词，没有可回填的采样参数。']
      };
    }
  }

  return {
    prompt: '', negative: '', source: 'text', meta: { software },
    kind: 'unknown', software: software || '未知', imported: {}, characters: [],
    entries: Object.entries(meta).map(([key, value]) => ({ key, value, group: 'raw' as const })),
    raw: meta, rawText: rawTextOf(meta), warnings: []
  };
}

/** 读取任意受支持图片的元数据映射（PNG / JPEG / WebP），不抛「无提示词」错误。 */
function readImageMetaMap(buffer: Buffer): Record<string, string> {
  if (!buffer.length) throw new Error('图片文件为空');
  if (buffer.length > MAX_IMAGE_BYTES) throw new Error('图片超过 64 MB 上限，暂不解析');
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(SIGNATURE)) {
    const { text, exif } = readPngChunks(buffer);
    let merged = normalizeExifMetadata({ ...exif, ...text });
    if (!hasUsableGenerationMetadata(merged)) {
      const stealth = readPngStealth(buffer);
      if (Object.keys(stealth).length) merged = normalizeExifMetadata({ ...merged, ...stealth });
    }
    return merged;
  }
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xd8) return parseJpegMeta(buffer);
  if (decodeLatin1(buffer.subarray(0, 4)) === 'RIFF' && decodeLatin1(buffer.subarray(8, 12)) === 'WEBP') return parseWebpMeta(buffer);
  throw new Error('只支持 PNG、JPG、JPEG、WebP 图片');
}

// ===== 对外入口（兼容旧调用方） =====

/** 对外主入口：读取图片元数据并返回可回填参数与完整原始字段。 */
function extract(buffer: any): ImageMetaReport {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const meta = readImageMetaMap(buf);
  const keys = Object.keys(meta);
  if (!keys.length) throw new Error('这张图片里没有内嵌元数据（可能被压缩或导出时已剥离）');
  const report = inspectImageMetadata(meta);
  if (!report.prompt.trim() && !report.entries.some(entry => entry.group === 'generation')) {
    throw new Error(`这张图片里没找到生成参数（读到的元数据字段：${keys.join('、')}）`);
  }
  return report;
}

/** 旧接口：只取 PNG 文本块映射（保留给已有调用/脚本）。 */
function readTextChunks(buffer: any): Map<string, string> {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  const { text, exif } = readPngChunks(buf);
  const map = new Map<string, string>();
  for (const [key, value] of Object.entries(exif)) map.set(key, value);
  for (const [key, value] of Object.entries(text)) map.set(key, value);
  return map;
}

export { extract, readTextChunks, parseStableDiffusionParameters, modelToApp };
