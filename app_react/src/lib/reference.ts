// 参考图规则与 NAI Vibe 文件格式（纯函数，渲染层与测试共用）。
// 氛围迁移（Vibe Transfer）与精准参考（Precise Reference）的能力判定、类型映射、
// 官方推荐尺寸、.naiv4vibe / .naiv4vibebundle 读写都收在这一份，界面与主进程口径一致。

export const MAX_REFERENCE_IMAGES = 16;

export type VibeEncoding = { model: string; infoExtracted: number; encoding: string };

export type VibeReference = {
  id: string;
  name?: string;
  /** 纯 base64（不含 data: 前缀）；从仅有编码的 Vibefile 导入时可能为空。 */
  base64: string;
  /** 预览 data URL，仅界面使用，不进请求。 */
  preview?: string;
  width?: number;
  height?: number;
  /** 0–1，越高提取越多视觉信息。 */
  infoExtracted: number;
  /** 0–1，越高越贴近参考图氛围。 */
  strength: number;
  /** 导入的 Vibe 文件内自带的按模型编码（无原图时按当前模型挑一个）。 */
  encodings?: VibeEncoding[];
};

export const PRECISE_TYPES = ['character', 'style', 'character&style', 'costume', 'character_mainoutfit', 'character&style_anyoutfit'] as const;
export type PreciseType = (typeof PRECISE_TYPES)[number];

export const PRECISE_LABELS: Record<PreciseType, string> = {
  character: '角色',
  style: '风格',
  'character&style': '角色和风格',
  costume: '服装',
  character_mainoutfit: '角色 · 优先相同服装',
  'character&style_anyoutfit': '角色和画风 · 自由服装'
};

export const PRECISE_SELECT_TYPES_V45 = ['character', 'style', 'character&style'] as const;
export const PRECISE_SELECT_TYPES_V5 = ['character', 'style', 'character&style', 'costume'] as const;

export type PreciseReference = {
  id: string;
  name?: string;
  base64: string;
  preview?: string;
  width?: number;
  height?: number;
  type: PreciseType;
  /** V4.5: 0–1；V5: 0–5。 */
  strength: number;
  /** V4.5: 0–1（次级强度 = 1 - fidelity）；V5 不发。 */
  fidelity: number;
  informationExtracted?: number;
};

export type ReferenceKind = 'vibe' | 'precise';

export function newReferenceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const normalizeBaseModel = (model: unknown): string => {
  const text = String(model || '');
  return text.endsWith('-inpainting') ? text.slice(0, -'-inpainting'.length) : text;
};

export function isV5Model(model: unknown): boolean {
  return normalizeBaseModel(model).startsWith('nai-diffusion-5-');
}

export function isV4PlusModel(model: unknown): boolean {
  const base = normalizeBaseModel(model);
  return base.startsWith('nai-diffusion-4-') || base.startsWith('nai-diffusion-5-');
}

/** V5 不支持氛围迁移（官方限制）；V4/V4.5 可用。 */
export function supportsVibe(model: unknown): boolean {
  return !isV5Model(model);
}

/** 精准参考只在 V4.5 / V5 的 High 档可用；Medium 与 V5 inpainting 不支持。 */
export function supportsPrecise(model: unknown, effort?: unknown): boolean {
  const text = String(model || '');
  if (effort === 'medium' || /-medium$/i.test(text) || text.endsWith('-inpainting')) return false;
  const base = normalizeBaseModel(text);
  return base.startsWith('nai-diffusion-4-5-') || base.startsWith('nai-diffusion-5-');
}

/** 氛围迁移不受支持时的一键切模型：保留 curated 偏好，否则用 V4.5 Full。 */
export function switchVibeModel(model: unknown): string {
  return String(model || '').includes('curated') ? 'nai-diffusion-4-5-curated' : 'nai-diffusion-4-5-full';
}

export function preciseStrengthMax(v5: boolean): number {
  return v5 ? 5 : 1;
}

export function preciseTypeLabel(type: unknown): string {
  return PRECISE_LABELS[(PRECISE_TYPES as readonly string[]).includes(String(type))
    ? String(type) as PreciseType
    : 'character'];
}

/** 下拉显示用：V5 的服装变体折叠回基础类型（V4.5 同样只显示 character/style/character&style）。 */
export function displayPreciseType(type: unknown, v5: boolean): string {
  const text = String(type || 'character');
  if (v5) return text === 'costume' ? 'costume' : text.startsWith('character&style') ? 'character&style' : text.startsWith('character') ? 'character' : text;
  if (text === 'costume') return 'character';
  if (text === 'character_mainoutfit') return 'character';
  if (text === 'character&style_anyoutfit') return 'character&style';
  return text;
}

/** V5 的「优先相同服装」开关：从基础类型切到对应带服装约束的类型。 */
export function withOutfitPreference(type: unknown, prefer: boolean): PreciseType {
  const text = String(type || 'character');
  if (text.startsWith('character&style')) return prefer ? 'character&style' : 'character&style_anyoutfit';
  return prefer ? 'character_mainoutfit' : 'character';
}

export function precisePrefersOutfit(type: unknown): boolean {
  const text = String(type || '');
  return text === 'character_mainoutfit' || text === 'character&style';
}

export function normalizePreciseType(value: unknown): PreciseType {
  return (PRECISE_TYPES as readonly string[]).includes(String(value)) ? String(value) as PreciseType : 'character';
}

/** 官方 V5 参考图尺寸：64px 网格，面积不超过 1MP，按原图比例取最接近的桶。 */
export function v5ReferenceSize(width: number, height: number): { width: number; height: number } {
  const aspect = Math.log(width / height);
  let best = { width: 1024, height: 1024 };
  let distance = Math.abs(aspect);
  for (let long = 1088; long <= 4096; long += 64) {
    const short = Math.floor(1024 * 1024 / long / 64) * 64;
    const candidate = width >= height ? { width: long, height: short } : { width: short, height: long };
    const delta = Math.abs(aspect - Math.log(candidate.width / candidate.height));
    if (delta < distance) { best = candidate; distance = delta; }
  }
  return best;
}

const PRECISE_REF_SIZES = [
  { width: 1024, height: 1536 },
  { width: 1472, height: 1472 },
  { width: 1536, height: 1024 }
];

/** 精准参考上传前的参考画布：V5 走 64px 网格（≤1MP），V4.5 走官方三档里比例最接近的一档。
 *  返回目标尺寸与按比例缩放后的白边占比；主进程会按同一口径实际缩放并白底补边。 */
export function recommendPreciseSize(width?: number, height?: number, v5 = false): { target: { width: number; height: number }; exact: boolean; padPercent: number } | null {
  if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height)) return null;
  const aspect = width / height;
  const target = v5
    ? v5ReferenceSize(width, height)
    : PRECISE_REF_SIZES.reduce((best, candidate) =>
      Math.abs(candidate.width / candidate.height - aspect) < Math.abs(best.width / best.height - aspect) ? candidate : best, PRECISE_REF_SIZES[0]);
  const exact = width === target.width && height === target.height;
  const scale = Math.min(target.width / width, target.height / height);
  const padPercent = Math.round((1 - (Math.round(width * scale) * Math.round(height * scale)) / (target.width * target.height)) * 100);
  return { target, exact, padPercent };
}

const VIBE_ALIASES: Record<string, string> = {
  v4full: 'nai-diffusion-4-full',
  v4curated: 'nai-diffusion-4-curated-preview',
  'v4-5full': 'nai-diffusion-4-5-full',
  'v4-5curated': 'nai-diffusion-4-5-curated'
};
const vibeModelName = (value: string): string => (Object.prototype.hasOwnProperty.call(VIBE_ALIASES, value) ? VIBE_ALIASES[value] : value);
const vibeModelKey = (value: string): string => {
  const hit = Object.entries(VIBE_ALIASES).find(([, model]) => model === value);
  return hit ? hit[0] : value;
};
const asObject = (value: unknown): Record<string, any> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
const unitValue = (value: unknown, fallback: number): number => {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1) throw new Error('Vibe 参数超出 0–1 范围');
  return n;
};
const vibeBase64 = (value: unknown): string => {
  const text = typeof value === 'string' ? value : '';
  if (!text) return '';
  if (text.length > 70_000_000 || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) {
    throw new Error('Vibe 图片数据无效');
  }
  return text;
};
export const stripDataUrl = (value: unknown): string => {
  const text = String(value || '').trim();
  const comma = text.indexOf(',');
  return comma >= 0 && /^data:/i.test(text) ? text.slice(comma + 1) : text;
};
export const validBase64Text = (value: unknown): string => {
  const text = stripDataUrl(value);
  return text && /^[A-Za-z0-9+/=]+$/.test(text) ? text : '';
};

/** 预览地址：优先导入文件自带的预览图，否则按 base64 前缀猜图片格式。 */
export function referencePreviewUrl(ref: any): string {
  if (typeof ref?.preview === 'string' && ref.preview) return ref.preview;
  const b64 = validBase64Text(ref?.base64);
  if (!b64) return '';
  const mime = b64.startsWith('iVBOR') ? 'png'
    : b64.startsWith('/9j/') ? 'jpeg'
      : b64.startsWith('UklGR') ? 'webp'
        : b64.startsWith('R0lGOD') ? 'gif' : 'png';
  return `data:image/${mime};base64,${b64}`;
}

/** 当前模型可用的氛围编码：先找文件内同模型同提取量的编码，否则退回原图。 */
export function vibeBase64ForModel(ref: any, model: unknown): string {
  const encodings: VibeEncoding[] = Array.isArray(ref?.encodings) ? ref.encodings : [];
  const target = vibeModelName(String(model || ''));
  const hit = encodings.find(e => vibeModelName(String(e?.model || '')) === target
    && Math.abs(Number(e?.infoExtracted) - Number(ref?.infoExtracted ?? 1)) < 1e-8);
  if (hit?.encoding) return validBase64Text(hit.encoding);
  return validBase64Text(ref?.base64);
}

/** 没有原图且没有当前模型的编码时提示可用组合。 */
export function vibeModelWarning(ref: any, model: unknown): string {
  if (vibeBase64ForModel(ref, model)) return '';
  const encodings: VibeEncoding[] = Array.isArray(ref?.encodings) ? ref.encodings : [];
  const available = encodings.length
    ? `请切到下列模型与提取值：${encodings.map(e => `${e.model}（${Number(e.infoExtracted).toFixed(2)}）`).join('、')}`
    : '这张参考没有可用的原图或编码';
  return `该编码没有原图，当前模型 ${String(model || '未选择')} 无法使用：${available}`;
}

export function normalizeVibeReference(ref: any): VibeReference {
  const encodings = Array.isArray(ref?.encodings)
    ? ref.encodings.filter((e: any) => e && typeof e.encoding === 'string').map((e: any) => ({
      model: vibeModelName(String(e.model || '')),
      infoExtracted: Math.min(1, Math.max(0, Number(e.infoExtracted ?? 1) || 0)),
      encoding: stripDataUrl(e.encoding)
    }))
    : undefined;
  return {
    id: String(ref?.id || newReferenceId()),
    name: typeof ref?.name === 'string' ? ref.name.slice(0, 160) : undefined,
    base64: validBase64Text(ref?.base64) || validBase64Text(encodings?.[0]?.encoding),
    preview: typeof ref?.preview === 'string' ? ref.preview : undefined,
    width: Number(ref?.width) > 0 ? Number(ref.width) : undefined,
    height: Number(ref?.height) > 0 ? Number(ref.height) : undefined,
    infoExtracted: Math.min(1, Math.max(0, Number(ref?.infoExtracted ?? 1))),
    strength: Math.min(1, Math.max(0, Number(ref?.strength ?? 1))),
    encodings: encodings?.length ? encodings : undefined
  };
}

export function normalizePreciseReference(ref: any): PreciseReference {
  return {
    id: String(ref?.id || newReferenceId()),
    name: typeof ref?.name === 'string' ? ref.name.slice(0, 160) : undefined,
    base64: validBase64Text(ref?.base64),
    preview: typeof ref?.preview === 'string' ? ref.preview : undefined,
    width: Number(ref?.width) > 0 ? Number(ref.width) : undefined,
    height: Number(ref?.height) > 0 ? Number(ref.height) : undefined,
    type: normalizePreciseType(ref?.type),
    strength: Math.max(0, Math.min(5, Number(ref?.strength ?? 1))),
    fidelity: Math.min(1, Math.max(0, Number(ref?.fidelity ?? 1))),
    informationExtracted: 1
  };
}

export type ImportedVibe = VibeReference;

/**
 * 解析 NovelAI 的 .naiv4vibe / .naiv4vibebundle（或同名 JSON）。
 * 官方单文件 identifier = novelai-vibe-transfer，合集 = novelai-vibe-transfer-bundle；
 * 没有原图（type=encoding）时按模型 + 提取值保留编码，界面再用当前模型挑选。
 */
export function parseVibeFile(text: string): ImportedVibe[] {
  if (String(text || '').length > 70_000_000) throw new Error('Vibe 文件超过 50 MB');
  let parsed: any;
  try { parsed = JSON.parse(String(text).replace(/^\uFEFF/, '')); }
  catch { throw new Error('不是有效的 Vibe JSON 文件'); }
  const root = asObject(parsed);
  if (Number(root.version) !== 1) throw new Error('不支持的 Vibe 文件版本');
  const list = root.identifier === 'novelai-vibe-transfer-bundle' ? root.vibes
    : root.identifier === 'novelai-vibe-transfer' ? [root] : null;
  if (!Array.isArray(list) || !list.length || list.length > MAX_REFERENCE_IMAGES) {
    throw new Error(`Vibe 文件需要包含 1–${MAX_REFERENCE_IMAGES} 张参考`);
  }
  return list.map((value: any, index: number) => {
    const v = asObject(value);
    const info = asObject(v.importInfo);
    if (v.identifier !== 'novelai-vibe-transfer' || Number(v.version) !== 1 || !['image', 'encoding'].includes(v.type)) {
      throw new Error('Vibe 文件里有无法识别的条目');
    }
    const encodings: VibeEncoding[] = [];
    for (const [key, variants] of Object.entries(asObject(v.encodings))) {
      for (const raw of Object.values(asObject(variants))) {
        const e = asObject(raw);
        const params = asObject(e.params);
        const extracted = params.information_extracted ?? (vibeModelName(key) === vibeModelName(String(info.model || '')) ? info.information_extracted : undefined);
        if (extracted === undefined) continue;
        encodings.push({ model: vibeModelName(key), infoExtracted: unitValue(extracted, 1), encoding: vibeBase64(e.encoding) });
      }
    }
    const image = v.type === 'image' && v.image ? vibeBase64(v.image) : '';
    if (image && !/^(iVBOR|\/9j\/|UklGR)/.test(image)) throw new Error('不支持的 Vibe 图片格式');
    if (!image && !encodings.length) throw new Error('Vibe 文件里没有可用的图片或编码');
    const infoExtracted = unitValue(info.information_extracted, encodings[0]?.infoExtracted ?? 1);
    if (!image && !encodings.some(e => Math.abs(e.infoExtracted - infoExtracted) < 1e-8)) {
      throw new Error('Vibe 提取值在文件里找不到对应编码');
    }
    return {
      id: newReferenceId(),
      name: typeof v.name === 'string' ? v.name.slice(0, 160) : `Vibe ${index + 1}`,
      base64: image,
      encodings: encodings.length ? encodings : undefined,
      infoExtracted,
      strength: unitValue(info.strength, 1),
      preview: image ? referencePreviewUrl({ base64: image }) : undefined
    };
  });
}

/** 由一张图的 base64 建一条默认参数的参考条目（添加图片 / 从历史选 / 设为参考图共用）。 */
export function createReference(
  kind: ReferenceKind,
  base64: string,
  name?: string,
  size?: { width?: number; height?: number } | null
): VibeReference | PreciseReference {
  const clean = validBase64Text(base64);
  const common = {
    id: newReferenceId(), name: name || undefined, base64: clean,
    preview: clean ? referencePreviewUrl({ base64: clean }) : undefined,
    width: Number(size?.width) > 0 ? Number(size?.width) : undefined,
    height: Number(size?.height) > 0 ? Number(size?.height) : undefined
  };
  return kind === 'vibe'
    ? normalizeVibeReference({ ...common, infoExtracted: 1, strength: 1 })
    : normalizePreciseReference({ ...common, type: 'character', strength: 1, fidelity: 1 });
}

/** 在渲染层量出 base64 图片的像素尺寸；不是在浏览器里或解码失败时返回 null。 */
export function probeReferenceSize(base64: string): Promise<{ width: number; height: number } | null> {
  if (typeof Image === 'undefined') return Promise.resolve(null);
  const url = referencePreviewUrl({ base64 });
  if (!url) return Promise.resolve(null);
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

/** 导出成 NovelAI Vibe Bundle 格式，可再导回官方前端或本应用。 */
export function exportVibeFile(items: VibeReference[]): string {
  return JSON.stringify({
    identifier: 'novelai-vibe-transfer-bundle',
    version: 1,
    vibes: items.map((v, index) => {
      const encodings: Record<string, Record<string, unknown>> = Object.create(null);
      for (const e of v.encodings || []) {
        const key = vibeModelKey(e.model);
        (encodings[key] ??= {})[String(e.infoExtracted)] = { encoding: e.encoding, params: { information_extracted: e.infoExtracted } };
      }
      return {
        identifier: 'novelai-vibe-transfer', version: 1,
        type: v.base64 ? 'image' : 'encoding',
        name: v.name || `Vibe ${index + 1}`,
        image: v.base64 || undefined,
        encodings,
        importInfo: { model: v.encodings?.[0]?.model, information_extracted: v.infoExtracted, strength: v.strength }
      };
    })
  });
}
