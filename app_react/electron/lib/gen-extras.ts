// 生图扩展纯模块：在既有 nai-api.buildPayload 之后追加参考图/角色提示参数，
// 并提供本地费用估算与批量种子推导。不依赖 electron / fs / DOM。
// 纪律：buildPayload 本身保持零改动，旧输入逐字节不变；扩展只在调用方显式传入时生效。

const clampInt = (value: any, min: number, max: number, fallback: number): number => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};
const clampNum = (value: any, min: number, max: number, fallback: number): number => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

// 官方前端估算公式（与参考项目 anlas.ts 同系数），无订阅优惠与账号余额信息。
export function estimateAnlas(options: any = {}): { amount: number; perImage: number; count: number; details: string[] } {
  const width = clampInt(options.width, 64, 2048, 1024);
  const height = clampInt(options.height, 64, 2048, 1024);
  const pixels = Math.max(width * height, 65536);
  const medium = options.effort === 'medium';
  const steps = clampInt(options.steps, 1, 50, medium ? 14 : 28);
  const count = clampInt(options.count, 1, 100, 1);
  const v5 = String(options.model || '').includes('-5-');
  const strength = options.action === 'generate' ? 1 : clampNum(options.strength ?? 1, 0, 1, 1);
  const base = 2951823174884865e-21;
  const step = 5753298233447344e-22;
  const official = Math.ceil(base * pixels + step * pixels * steps * (medium ? 1 / 1.06521739 : 1));
  const perImage = Math.min(140, Math.max(2, Math.ceil(official * (v5 ? 1.5 : 1) * strength)));
  const vibe = Array.isArray(options.vibeImages) ? options.vibeImages.length : 0;
  const precise = Array.isArray(options.preciseReferences) ? options.preciseReferences.length : 0;
  const vibeCost = vibe > 0 ? 2 * vibe + 2 * Math.max(0, vibe - 4) * count : 0;
  const preciseCost = precise > 0 ? 5 * precise * count : 0;
  const details = [
    `${width}×${height} · ${steps} 步 · ${count} 张`,
    `单张 ${perImage} Anlas${v5 ? '（V5 ×1.5）' : ''}`
  ];
  if (vibeCost) details.push(`氛围迁移 ${vibeCost} Anlas（编码 2/张，超过 4 张按张计费）`);
  if (preciseCost) details.push(`精准参考 ${preciseCost} Anlas（5/张/图）`);
  return { amount: Math.ceil(perImage * count + vibeCost + preciseCost), perImage, count, details };
}

// 批量种子：固定模式全部相同；随机模式每张给不同种子，避免只用同一个 seed。
export function batchSeed(base: any, index: number, random = false): number {
  if (random || !base) return Math.floor(Math.random() * 4294967296);
  return (clampInt(base, 0, 4294967295, 0) + index) >>> 0;
}

const validBase64 = (value: any): string => {
  const text = String(value || '').trim();
  if (!text) return '';
  const base64 = text.includes(',') ? text.slice(text.indexOf(',') + 1) : text;
  return /^[A-Za-z0-9+/=]+$/.test(base64) ? base64 : '';
};

// V5/V4.5 精准参考：director_reference_descriptions 描述类型与强度，图像走 reference_image_multiple。
function applyPrecise(payload: any, refs: any[]): void {
  const clean = refs
    .map(ref => ({
      base64: validBase64(ref?.base64),
      type: ['character', 'style', 'character&style', 'costume', 'character_mainoutfit', 'character&style_anyoutfit'].includes(ref?.type) ? ref.type : 'character',
      strength: clampNum(ref?.strength ?? 1, 0, 5, 1),
      fidelity: clampNum(ref?.fidelity ?? 0.5, 0, 1, 0.5)
    }))
    .filter(ref => ref.base64);
  if (!clean.length) return;
  payload.parameters.director_reference_descriptions = clean.map(ref => ({
    caption: { base_caption: ref.type, char_captions: [] },
    strength: ref.strength,
    fidelity: ref.fidelity
  }));
  payload.parameters.reference_image_multiple = clean.map(ref => ref.base64);
  payload.parameters.reference_strength_multiple = clean.map(ref => ref.strength / 5);
  payload.parameters.reference_information_extracted_multiple = clean.map(() => 1);
}

// V4.5 氛围迁移：单张走 reference_image，多张走 multiple 系列。
function applyVibe(payload: any, refs: any[]): void {
  const clean = refs
    .map(ref => ({
      base64: validBase64(ref?.base64),
      infoExtracted: clampNum(ref?.infoExtracted ?? 1, 0, 1, 1),
      strength: clampNum(ref?.strength ?? 1, 0, 1, 1)
    }))
    .filter(ref => ref.base64);
  if (!clean.length) return;
  if (clean.length === 1) {
    payload.parameters.reference_image = clean[0].base64;
    payload.parameters.reference_strength = clean[0].strength;
    payload.parameters.reference_information_extracted = clean[0].infoExtracted;
    return;
  }
  payload.parameters.reference_image_multiple = clean.map(ref => ref.base64);
  payload.parameters.reference_strength_multiple = clean.map(ref => ref.strength);
  payload.parameters.reference_information_extracted_multiple = clean.map(ref => ref.infoExtracted);
}

// 角色提示：V4+ 的 char_captions，启用项写入 v4_prompt.caption.char_captions。
function applyCharacters(payload: any, captions: any[]): void {
  const clean = (captions || [])
    .filter(item => item && item.enabled !== false && String(item.prompt || '').trim())
    .map(item => ({
      enabled: true,
      prompt: String(item.prompt).trim(),
      negativePrompt: String(item.negativePrompt || '').trim()
    }));
  if (!clean.length || !payload.parameters?.v4_prompt?.caption) return;
  payload.parameters.v4_prompt.caption.char_captions = clean;
}

// 在 buildPayload 产物上追加扩展字段。options 未携带扩展时原样返回，零副作用。
export function applyGenerateExtras(payload: any, options: any = {}): any {
  if (!payload?.parameters) return payload;
  const vibe = Array.isArray(options.vibeImages) ? options.vibeImages : [];
  const precise = Array.isArray(options.preciseReferences) ? options.preciseReferences : [];
  const chars = Array.isArray(options.charCaptions) ? options.charCaptions : [];
  if (precise.length) applyPrecise(payload, precise);
  else if (vibe.length) applyVibe(payload, vibe);
  if (chars.length) applyCharacters(payload, chars);
  if (options.variety === true) payload.parameters.variety = true;
  if (options.sm === true) payload.parameters.sm = true;
  if (options.smDyn === true) payload.parameters.sm_dyn = true;
  return payload;
}
