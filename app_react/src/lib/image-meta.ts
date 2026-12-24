// 图片原数据报告的类型与「回填到生图参数」唯一实现。
// 主进程 electron/lib/png-metadata.ts 负责解析；渲染层只通过 metaParamPatch 把解析结果映射成参数补丁，
// 原数据页、拖入图片回填、历史页「应用到生图」三处共用同一套口径，避免各写一份字段清单。
import { sizeKeysFromPixels } from './format';

export type ImageMetaEntry = {
  key: string;
  value: string;
  group: 'generation' | 'model' | 'image' | 'raw';
};

export type ImageMetaCharacter = {
  id?: string;
  name?: string;
  enabled?: boolean;
  prompt: string;
  negativePrompt?: string;
  x?: number;
  y?: number;
  useCoords?: boolean;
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
  prompt: string;
  negative?: string;
  source?: string;
  fileName?: string;
  meta?: Record<string, any>;
  kind?: 'novelai' | 'stable-diffusion' | 'comfyui' | 'unknown';
  software?: string;
  imported?: ImageMetaImported;
  characters?: Array<{ prompt: string; negativePrompt: string; x: number; y: number; useCoords: boolean }>;
  entries?: ImageMetaEntry[];
  raw?: Record<string, string>;
  rawText?: string;
  warnings?: string[];
};

export const META_GROUP_LABEL: Record<ImageMetaEntry['group'], string> = {
  generation: '生成参数',
  model: '模型与来源',
  image: '图像',
  raw: '其他原始字段'
};

export const META_REPLAY_LABEL: Record<string, string> = {
  straight_alpha: '直通透明通道',
  quality_boost: '质量增强',
  legacy_v3_extend: '旧版 V3 扩展',
  dynamic_thresholding: '动态阈值',
  deliberate_euler_ancestral_bug: 'Euler A 旧行为',
  prefer_brownian: '布朗噪声偏好',
  explike_fine_detail: '细节增强',
  minimize_sigma_inf: '最小化 Sigma 无穷',
  uncond_per_vibe: '参考图独立无条件',
  wonky_vibe_correlation: '参考相关修正',
  cfg_sched_eligibility: 'CFG 调度资格',
  uncond_scale: '无条件缩放',
  skip_cfg_below_sigma: '低 Sigma 跳过 CFG',
  dynamic_thresholding_percentile: '动态阈值百分位',
  dynamic_thresholding_mimic_scale: '动态阈值缩放',
  use_order: '角色按序',
  legacy_uc: '旧版负面词',
  use_coords: '角色坐标'
};

const UC_PRESET_LABEL: Record<number, string> = { 0: 'Heavy（强负面）', 1: 'Light（轻负面）', 2: 'Human Focus（人物优先）', 3: 'None（无）' };

/** 来源显示的完整名称。 */
export function metaSourceLabel(report: ImageMetaReport | null | undefined): string {
  if (!report) return '';
  switch (report.kind) {
    case 'novelai': return 'NovelAI';
    case 'stable-diffusion': return 'Stable Diffusion WebUI / Forge';
    case 'comfyui': return 'ComfyUI';
    default: return report.software || (report.source === 'nai' ? 'NovelAI' : report.source === 'a1111' ? 'Stable Diffusion WebUI' : '文本 / 未识别');
  }
}

export function metaImageMime(fileName: string): string {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/png';
}

/** 把解析报告映射成 params 补丁：只回填解析到的字段；NAI 未解析到的原采样/角色字段清空，防止旧值混入。 */
export function metaParamPatch(report: ImageMetaReport | null | undefined): Record<string, any> {
  if (!report) return {};
  const imp: ImageMetaImported = report.imported || {};
  const legacy = report.meta || {};
  const patch: Record<string, any> = {};

  // 模型与档位：元数据没有模型代号时保留当前模型（不瞎猜）。
  const model = imp.model || (typeof legacy.model === 'string' ? legacy.model : undefined);
  if (model) {
    patch.model = model;
    patch.effort = imp.effort || 'high';
  } else if (imp.effort) {
    patch.effort = imp.effort;
  }

  const width = Number(imp.width ?? legacy.width);
  const height = Number(imp.height ?? legacy.height);
  if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
    patch.width = Math.round(width);
    patch.height = Math.round(height);
    Object.assign(patch, sizeKeysFromPixels(patch.width, patch.height));
  }

  const steps = Number(imp.steps ?? legacy.steps);
  if (Number.isFinite(steps) && steps > 0) patch.steps = Math.round(steps);
  const scale = Number(imp.scale ?? legacy.scale);
  if (Number.isFinite(scale) && scale > 0) patch.scale = scale;
  const sampler = imp.sampler || (typeof legacy.sampler === 'string' ? legacy.sampler : undefined);
  if (sampler) patch.sampler = sampler;
  const seedRaw = imp.seed ?? legacy.seed;
  const seed = Number(seedRaw);
  if (seedRaw !== undefined && seedRaw !== null && Number.isFinite(seed)) {
    patch.seed = Math.round(seed);
    patch.seedMode = imp.seedMode || (seed >= 0 ? 'fixed' : 'random');
  }

  // 高级采样与原始标记：没有就显式写回 undefined，交给请求构造使用默认值。
  patch.noiseSchedule = imp.noiseSchedule;
  patch.cfgRescale = Number.isFinite(Number(imp.cfgRescale)) ? Number(imp.cfgRescale) : undefined;
  patch.sm = typeof imp.sm === 'boolean' ? imp.sm : undefined;
  patch.smDyn = typeof imp.smDyn === 'boolean' ? imp.smDyn : undefined;
  patch.variety = imp.variety === true;
  patch.ucPreset = Number.isFinite(Number(imp.ucPreset)) ? Number(imp.ucPreset) : undefined;
  patch.qualityToggle = typeof imp.qualityToggle === 'boolean' ? imp.qualityToggle : undefined;
  patch.metaReplay = imp.replay || undefined;

  // 角色提示词：原图没有角色提示词就清空当前角色，避免旧角色混进还原结果。
  const chars = Array.isArray(imp.charCaptions)
    ? imp.charCaptions
    : Array.isArray(report.characters) && report.kind === 'novelai'
      ? report.characters.map((item: any, index: number) => ({
          id: `char-meta-${index + 1}`, name: `角色 ${index + 1}`, enabled: true,
          prompt: item.prompt || '', negativePrompt: item.negativePrompt || '',
          useCoords: item.useCoords === true, x: item.x, y: item.y
        }))
      : [];
  patch.charCaptions = chars
    .filter((item: any) => item && String(item.prompt || '').trim() && item.enabled !== false)
    .slice(0, 22)
    .map((item: any, index: number) => ({
      id: String(item.id || `char-meta-${index + 1}`),
      name: String(item.name || `角色 ${index + 1}`),
      enabled: true,
      prompt: String(item.prompt || '').trim(),
      negativePrompt: String(item.negativePrompt || '').trim(),
      ...(item.useCoords === true && Number.isFinite(Number(item.x)) && Number.isFinite(Number(item.y))
        ? { useCoords: true, x: Number(item.x), y: Number(item.y) }
        : {})
    }));
  return patch;
}

/** 原数据页摘要：只列这份图片真正能回填的字段。 */
export function metaSummaryRows(report: ImageMetaReport | null | undefined): Array<{ label: string; value: string }> {
  if (!report) return [];
  const imp: ImageMetaImported = report.imported || {};
  const legacy = report.meta || {};
  const rows: Array<{ label: string; value: string }> = [];
  const add = (label: string, value: any) => {
    if (value === undefined || value === null || value === '') return;
    rows.push({ label, value: String(value) });
  };

  const model = imp.model || (typeof legacy.model === 'string' ? legacy.model : '');
  if (model) add('模型', `${imp.modelLabel || model}${imp.effort === 'medium' ? ' · Medium 档' : ''}`);
  else add('模型', '保持当前（元数据未标注）');
  const w = imp.width ?? legacy.width, h = imp.height ?? legacy.height;
  if (Number.isFinite(Number(w)) && Number.isFinite(Number(h))) add('尺寸', `${w} × ${h} px`);
  const steps = imp.steps ?? legacy.steps;
  if (steps !== undefined) add('步数', steps);
  const scale = imp.scale ?? legacy.scale;
  if (scale !== undefined) add('CFG', scale);
  const sampler = imp.sampler || legacy.sampler;
  if (sampler || legacy.samplerRaw) add('采样器', imp.sampler ? `${imp.sampler}${legacy.samplerRaw && legacy.samplerRaw !== imp.sampler ? `（原值 ${legacy.samplerRaw}）` : ''}` : `${legacy.samplerRaw}（不支持，已跳过）`);
  if (imp.noiseSchedule) add('噪声调度', imp.noiseSchedule);
  const seed = imp.seed ?? legacy.seed;
  if (seed !== undefined && seed !== null) add('种子', `${seed}${imp.seedMode === 'random' ? '（随机）' : ''}`);
  if (imp.cfgRescale !== undefined) add('CFG Rescale', imp.cfgRescale);
  if (imp.sm !== undefined) add('SMEA', imp.sm ? '开' : '关');
  if (imp.smDyn !== undefined) add('SMEA Dyn', imp.smDyn ? '开' : '关');
  if (imp.variety !== undefined) add('多样化 Variety+', imp.variety ? '开' : '关');
  if (imp.ucPreset !== undefined) add('UC 预设', UC_PRESET_LABEL[imp.ucPreset] || String(imp.ucPreset));
  if (imp.qualityToggle !== undefined) add('质量词开关', imp.qualityToggle ? '开' : '关');
  if (imp.transparentBackground) add('透明背景', '原图开启（本应用暂不支持，已忽略）');
  const chars = Array.isArray(imp.charCaptions) ? imp.charCaptions : (report.characters || []).filter(item => item?.prompt);
  if (report.kind === 'novelai' || chars.length) {
    const useCoords = chars.some((item: any) => item?.useCoords === true);
    add('角色提示词', chars.length ? `${chars.length} 个 · ${useCoords ? '按原坐标' : 'AI 自动排布'}` : '无（回填时清空当前角色）');
  }
  const replayCount = Object.keys(imp.replay?.parameters || {}).length
    + (imp.replay?.positive ? Object.keys(imp.replay.positive).length : 0)
    + (imp.replay?.negative ? Object.keys(imp.replay.negative).length : 0);
  if (replayCount) add('原采样标记', `${replayCount} 项随请求原样回放`);
  return rows;
}

/** 回填前预检：至少要有提示词或可回填参数。 */
export function metaCanApply(report: ImageMetaReport | null | undefined): boolean {
  if (!report) return false;
  return Boolean(String(report.prompt || '').trim() || (report.imported && Object.keys(report.imported).length));
}
