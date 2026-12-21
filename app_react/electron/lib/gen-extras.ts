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

/**
 * 解析 NovelAI `/user/subscription` 响应成界面与报价共用的订阅视图。
 * 官方响应没有顶层 anlas：余额在 trainingStepsLeft.fixedTrainingStepsLeft + purchasedTrainingSteps。
 * 中转站若直接给 anlas 则作为兜底；tier 是数字档位（3=Opus），也可能给字符串，两种情况都留得住。
 */
export function parseSubscription(sub: any): { anlas: number | null; tier: string | number; expiresAt: string; active: boolean; usage: { percent: number; isNegative: boolean; purchasedPercent: number; timeUntilNextPercent: number | null } | null } {
  const steps = sub?.trainingStepsLeft;
  const fixed = steps?.fixedTrainingStepsLeft;
  const purchased = steps?.purchasedTrainingSteps;
  const fromSteps = [fixed, purchased].some(v => v != null && Number.isFinite(Number(v)))
    ? Number(fixed || 0) + Number(purchased || 0)
    : null;
  const rawAnlas = sub?.anlas;
  const anlas = fromSteps != null ? fromSteps
    : (rawAnlas != null && Number.isFinite(Number(rawAnlas)) ? Number(rawAnlas) : null);
  const tierRaw = sub?.tier ?? sub?.subscriptionTier ?? sub?.accountType ?? '';
  const tier = typeof tierRaw === 'number' ? tierRaw : String(tierRaw);
  const exp = sub?.expiresAt ?? sub?.expirationDate ?? sub?.renewalDate;
  let expiresAt = '';
  if (exp != null && exp !== '') {
    const num = Number(exp);
    // 官方给的是秒/毫秒时间戳；纯文本日期（中转站）原样保留。
    if (Number.isFinite(num) && num > 0) {
      const ms = num < 1e12 ? num * 1000 : num;
      expiresAt = new Date(ms).toISOString().slice(0, 10);
    } else expiresAt = String(exp);
  }
  // V5 免费额度电池：官方 /user/subscription 的 usage（Opus 专属，非 Opus 无此字段）。
  // 官方只给百分比，不直接给「还能免费出几张」；张数由 estimateAnlas 按当前参数估算。
  const usageRaw = sub?.usage;
  const usage = usageRaw && typeof usageRaw === 'object' && Number.isFinite(Number(usageRaw.percent))
    ? {
      percent: Number(usageRaw.percent),
      isNegative: Boolean(usageRaw.isNegative),
      purchasedPercent: Number.isFinite(Number(usageRaw.purchasedPercent)) ? Number(usageRaw.purchasedPercent) : 0,
      timeUntilNextPercent: Number.isFinite(Number(usageRaw.timeUntilNextPercent)) ? Number(usageRaw.timeUntilNextPercent) : null
    }
    : null;
  return { anlas, tier, expiresAt, active: sub?.active != null ? Boolean(sub.active) : true, usage };
}

// —— 计费口径（与参考项目 novelai-image-desktop `src/anlas.ts` 同一套公式）——
// 模型能力判定：去 inpaint 后缀后按前缀认 V5 / V4+。
const normalizeBaseModel = (model: any): string => {
  const text = String(model || '');
  return text.endsWith('-inpainting') ? text.slice(0, -'-inpainting'.length) : text;
};
const isV5Model = (model: any): boolean => normalizeBaseModel(model).startsWith('nai-diffusion-5-');
const isV4PlusModel = (model: any): boolean => {
  const base = normalizeBaseModel(model);
  return base.startsWith('nai-diffusion-4-') || base.startsWith('nai-diffusion-5-');
};
const isMediumEffort = (options: any = {}): boolean => {
  const base = normalizeBaseModel(options.model).replace(/-medium$/, '');
  return base === 'nai-diffusion-5-full'
    && (options.effort === 'medium' || String(options.model || '').includes('-medium'));
};
const supportsPreciseReference = (model: any, effort: any): boolean => {
  if (effort === 'medium') return false;
  const base = normalizeBaseModel(model);
  return base.startsWith('nai-diffusion-4-5-')
    || (base.startsWith('nai-diffusion-5-') && !String(model || '').endsWith('-inpainting'));
};
const OPUS_FREE_MAX_PIXELS = 1048576;
const OPUS_FREE_MAX_STEPS = 28;
/** 官方基准：V5 Full · 1MP · 23 步 · High 的单张付费价（=26 Anlas），免费额度按它换算。 */
const OPUS_BENCHMARK_PRICE = (() => basePerImagePrice({ model: 'nai-diffusion-5-full', width: 1024, height: 1024, steps: 23, effort: 'high' }))();

function basePerImagePrice(options: any = {}): number {
  const width = clampInt(options.width, 64, 2048, 1024);
  const height = clampInt(options.height, 64, 2048, 1024);
  const pixels = Math.max(width * height, 65536);
  const medium = isMediumEffort(options);
  // Medium 档固定走 14 步的 medium 模型（与 nai-api#applyEffort 一致）。
  const steps = medium ? 14 : clampInt(options.steps, 1, 50, 14);
  const action = options.action === 'img2img' || options.action === 'infill' ? options.action : 'generate';
  const strength = action === 'generate' ? 1 : clampNum(options.strength ?? 1, 0, 1, 1);
  const v4Plus = isV4PlusModel(options.model);
  const smeaMultiplier = !v4Plus && options.smDyn ? 1.4 : !v4Plus && options.sm ? 1.2 : 1;
  const base = 2951823174884865e-21;
  const step = 5753298233447344e-22;
  const official = Math.ceil(base * pixels + step * pixels * steps * (medium ? 1 / 1.06521739 : 1));
  return Math.min(140, Math.max(2, Math.ceil(official * smeaMultiplier * (isV5Model(options.model) ? 1.5 : 1) * strength)));
}

function isActiveOpus(subscription: any): boolean {
  if (!subscription || subscription.active !== true) return false;
  const tierText = String(subscription.tier ?? '');
  return /opus/i.test(tierText) || Number(subscription.tier) === 3;
}

/** Opus 订阅的 V5 免费额度条件（参考项目 calculateImageGenerationAnlas 的 opusFree）。 */
function opusFreeEligible(options: any = {}, subscription: any = {}): boolean {
  if (!isActiveOpus(subscription)) return false;
  if (options.action === 'img2img' || options.action === 'infill') return false;
  const width = clampInt(options.width, 64, 2048, 1024);
  const height = clampInt(options.height, 64, 2048, 1024);
  const steps = isMediumEffort(options) ? 14 : clampInt(options.steps, 1, 50, 14);
  if (width * height > OPUS_FREE_MAX_PIXELS || steps > OPUS_FREE_MAX_STEPS) return false;
  if (!isV5Model(options.model)) return true;
  const usage = subscription.usage;
  if (usage && typeof usage === 'object') {
    if (usage.isNegative === true) return false;
    if (Number.isFinite(Number(usage.percent)) && Number(usage.percent) <= 0) return false;
  }
  return true;
}

/**
 * V5 免费额度百分比 → 还能免费出几张（参考项目 estimateOpusImages 同式）：
 * floor(17.3 × 剩余百分比 × 基准价 26 / 当前参数的单张付费价)。
 * 官方口径 1MP/23 步 1% ≈ 17 张；尺寸超过 1MP 或步数超过 28 不再适用免费额度（返回 0）。
 * 只估 V5 模型；不是 V5 返回 0。
 */
export function estimateOpusImages(options: any = {}, percent: any): number {
  const pct = Number(percent);
  if (!isV5Model(options.model) || !Number.isFinite(pct)) return 0;
  const width = clampInt(options.width, 64, 2048, 1024);
  const height = clampInt(options.height, 64, 2048, 1024);
  const steps = isMediumEffort(options) ? 14 : clampInt(options.steps, 1, 50, 14);
  if (width * height > OPUS_FREE_MAX_PIXELS || steps > OPUS_FREE_MAX_STEPS) return 0;
  const unit = basePerImagePrice(options);
  return Math.max(0, Math.floor(17.3 * Math.max(0, Math.min(100, pct)) * OPUS_BENCHMARK_PRICE / Math.max(1, unit)));
}

/**
 * V5 免费额度（Opus 订阅的用量百分比）按当前参数换算还能免费出几张。
 * 与参考项目同一口径：只对 V5 模型给出张数；非 Opus、无 usage 时返回 null（界面退回 Anlas 报价）。
 */
export function estimateFreeQuota(subscription: any, options: any = {}): { percent: number; remainingCount: number | null; isNegative: boolean; purchasedPercent: number; timeUntilNextPercent: number | null } | null {
  const usage = subscription?.usage;
  if (!usage || !Number.isFinite(Number(usage.percent))) return null;
  if (!isActiveOpus(subscription) || !isV5Model(options.model)) return null;
  const percent = Math.max(0, Number(usage.percent));
  const isNegative = usage.isNegative === true;
  const remainingCount = isNegative ? 0 : estimateOpusImages(options, percent);
  return {
    percent,
    remainingCount,
    isNegative,
    purchasedPercent: Math.max(0, Number(usage.purchasedPercent) || 0),
    timeUntilNextPercent: usage.timeUntilNextPercent
  };
}

// 官方前端估算公式（与参考项目 anlas.ts 同系数），含 Opus 免费判定与账号余额信息。
export function estimateAnlas(options: any = {}): { amount: number; perImage: number; count: number; details: string[]; balance: number | null; remaining: number | null; remainingCount: number | null; free: boolean; freeQuota: ReturnType<typeof estimateFreeQuota> } {
  const width = clampInt(options.width, 64, 2048, 1024);
  const height = clampInt(options.height, 64, 2048, 1024);
  const pixels = Math.max(width * height, 65536);
  const medium = isMediumEffort(options);
  const steps = medium ? 14 : clampInt(options.steps, 1, 50, 14);
  const count = clampInt(options.count, 1, 100, 1);
  const v5 = isV5Model(options.model);
  const base = 2951823174884865e-21;
  const step = 5753298233447344e-22;
  const perImage = basePerImagePrice(options);
  const subscription = options.subscription && typeof options.subscription === 'object' ? options.subscription : {};
  const opusFree = opusFreeEligible(options, subscription);
  const perImageCost = opusFree ? 0 : perImage;
  // 氛围迁移只对 V4+ 且非 V5 生效：编码 2 Anlas/张（一次性、不乘张数），超过 4 张的附加费按张计。
  const vibeRaw = Array.isArray(options.vibeImages) ? options.vibeImages.length : 0;
  const vibe = isV4PlusModel(options.model) && !v5 ? vibeRaw : 0;
  const vibeCost = vibe > 0 ? 2 * vibe + 2 * Math.max(0, vibe - 4) * count : 0;
  // 精准参考按「参考图数 × 出图张数 × 5」计费；Medium 与不支持的模型不计入（与参考项目能力判定一致）。
  const preciseRaw = Array.isArray(options.preciseReferences) ? options.preciseReferences.length : 0;
  const precise = supportsPreciseReference(options.model, options.effort) ? preciseRaw : 0;
  const preciseCost = precise > 0 ? 5 * precise * count : 0;
  const details = [
    `${width}×${height} · ${steps} 步${medium ? '（Medium）' : ''} · ${count} 张`,
    opusFree ? 'Opus 订阅条件符合：本次基础生成预计免费' : `单张 ${perImage} Anlas${v5 ? '（V5 ×1.5）' : ''}`
  ];
  if (vibeCost) details.push(`氛围迁移 ${vibeCost} Anlas（编码 2/张，超过 4 张按张计费）`);
  if (preciseCost) details.push(`精准参考 ${preciseCost} Anlas（5/张/图）`);
  if (opusFree && (vibeCost || preciseCost)) details.push('参考图附加费用仍计入预估');
  const amount = Math.ceil(perImageCost * count + vibeCost + preciseCost);
  const balance = subscription.anlas == null || !Number.isFinite(Number(subscription.anlas)) ? null : Number(subscription.anlas);
  const remaining = balance == null ? null : Math.max(0, balance - amount);
  // 按当前这套参数（含批量与参考图附加）的平均单张成本换算「还能生成几张」。
  // 免费条件成立且没有附加费时成本为 0，张数没有意义，交给界面显示「订阅条件内免费」。
  const avgPerImage = count > 0 ? Math.ceil(amount / count) : perImageCost;
  const remainingCount = balance == null || avgPerImage <= 0 ? null : Math.floor(balance / avgPerImage);
  return { amount, perImage: perImageCost, count, details, balance, remaining, remainingCount, free: opusFree, freeQuota: estimateFreeQuota(subscription, options) };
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
    .map(item => ({ positive: String(item.prompt || '').trim(), negative: String(item.negativePrompt || '').trim() }))
    .filter(item => item.positive);
  if (!clean.length) return;
  if (!payload.parameters?.v4_prompt?.caption) {
    throw new Error('NAI 角色提示词仅支持 V4、V4.5 和 V5 模型，请切换到兼容模型后再生成。');
  }
  const model = String(payload.model || '');
  const isV5 = /^nai-diffusion-5-/.test(model);
  const maxCharacters = isV5 ? 22 : 6;
  if (clean.length > maxCharacters) {
    throw new Error(`${isV5 ? 'V5' : 'V4/V4.5'} 最多支持 ${maxCharacters} 个启用角色，当前有 ${clean.length} 个。`);
  }
  // NAI 的外部角色 caption 接口需要有效的中心坐标；AI 自动排布仍由 use_coords=false 控制。
  const caption = (text: string) => ({ char_caption: text, centers: [{ x: 0.5, y: 0.5 }] });
  payload.parameters.v4_prompt.caption.char_captions = clean.map(item => caption(item.positive));
  if (payload.parameters?.v4_negative_prompt?.caption) {
    payload.parameters.v4_negative_prompt.caption.char_captions = clean.map(item => caption(item.negative));
  }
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
