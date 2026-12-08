// 提示词拼接纯函数。分段由用户自己决定：分段顺序 = 发送顺序，空段跳过，不去重、不改权重。
// 无论拆成几段，最终都按同一顺序拼成一条提示词发给 NAI。
// 这里保持零依赖：单测脚本会单独转译这个文件，不能引其它模块。
export type PromptSegment = {
  id: string;
  /** 分段名，只用于界面区分，不参与拼接。 */
  name: string;
  /** 分段正文。 */
  text: string;
  /** 同一分段对应的负向提示词。 */
  negative?: string;
  /** 从词库选时默认定位的分组（可空）。 */
  group?: string;
  /** 关掉后这一段不拼进提示词，内容原样保留；缺省视为启用。 */
  enabled?: boolean;
};
export type OutputMode = 'lines' | 'merged';

// 新用户先拿到一个完整输入框；只有自己需要分别调整时才拆成多块。
// 旧的三框数据仍由 normalizeSegments 兼容迁移。
export const DEFAULT_SEGMENTS: PromptSegment[] = [
  { id: 'prompt', name: '提示词', text: '', group: '' }
];

/** 旧版三框表单的字段名与分段名对应，按原顺序还原成三个分段。 */
const LEGACY_SEGMENT_KEYS: Array<{ key: string; name: string; group: string }> = [
  { key: 'artist', name: '画师串', group: '画师/2D' },
  { key: 'quality', name: '质量词', group: '画质' },
  { key: 'scene', name: '场景内容', group: '人物与角色' }
];

/** 常用分段模板：添加时带默认词库分组，省得每次手选。 */
export const SEGMENT_TEMPLATES: Array<{ label: string; group: string }> = [
  { label: '画师串', group: '画师/2D' },
  { label: '质量词', group: '画质' },
  { label: '场景内容', group: '人物与角色' }
];

export type PromptSegmentPreset = { id: string; name: string; segments: PromptSegment[]; negativeSegments?: PromptSegment[] };

let seq = 0;
/** 生成一个空分段；id 只用于界面标识与增删定位。 */
export function newSegment(name = '新分段', group = ''): PromptSegment {
  seq += 1;
  return { id: `seg-${Date.now().toString(36)}-${seq}`, name, text: '', group };
}

let presetSeq = 0;
export function newPresetId(): string {
  presetSeq += 1;
  return `preset-${Date.now().toString(36)}-${presetSeq}`;
}
/** 预设快照：深拷贝一份，应用预设时改文本不会回写预设本身。 */
export function cloneSegments(segments: PromptSegment[]): PromptSegment[] {
  return segments.map(item => ({ ...item }));
}

export function normalizeSegmentPresets(input: unknown): PromptSegmentPreset[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: PromptSegmentPreset[] = [];
  input.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return;
    const item = raw as Partial<PromptSegmentPreset>;
    const name = String(item.name ?? '').trim() || `预设 ${index + 1}`;
    let id = String(item.id || '').trim() || `preset-${index + 1}`;
    while (seen.has(id)) id = `${id}-${index + 1}`;
    seen.add(id);
    const preset: PromptSegmentPreset = { id, name, segments: normalizeSegments(item.segments) };
    // 老预设没有独立负面分段，保留 undefined，应用时就不动当前负面。
    if (Array.isArray(item.negativeSegments)) preset.negativeSegments = normalizeSegments(item.negativeSegments);
    out.push(preset);
  });
  return out;
}

/**
 * 负面分段：与正面完全解绑，各存一套。
 * 旧数据把负面词挂在每段 `negative` 上，按有内容的段迁出来；全空则给一个空段。
 */
export function normalizeNegativeSegments(input: unknown, legacy?: PromptSegment[]): PromptSegment[] {
  if (Array.isArray(input) && input.length) return normalizeSegments(input);
  const migrated = (legacy || [])
    .filter(item => cleanField(item.negative || ''))
    .map(item => ({ id: `neg-${item.id}`, name: item.name, text: item.negative || '', group: item.group || '' }));
  if (migrated.length) return migrated;
  return DEFAULT_NEGATIVE_SEGMENTS.map(item => ({ ...item }));
}

/** 兼容三种输入：新数组、旧的 {artist,quality,scene} 对象、空值。 */
export function normalizeSegments(input: unknown): PromptSegment[] {
  if (Array.isArray(input)) {
    const seen = new Set<string>();
    const out: PromptSegment[] = [];
    input.forEach((raw, index) => {
      if (!raw || typeof raw !== 'object') return;
      const item = raw as Partial<PromptSegment>;
      const name = String(item.name ?? '').trim() || `分段 ${index + 1}`;
      let id = String(item.id || '').trim() || `seg-${index + 1}`;
      while (seen.has(id)) id = `${id}-${index + 1}`;
      seen.add(id);
      out.push({ id, name, text: String(item.text ?? ''), negative: String(item.negative ?? ''), group: String(item.group || ''),
        enabled: item.enabled !== false });
    });
    if (out.length) return out;
  }
  if (input && typeof input === 'object') {
    const legacy = input as Record<string, unknown>;
    // 旧三框：{artist, quality, scene}，按原顺序还原；三框全空则落到下面的默认单框。
    if (LEGACY_SEGMENT_KEYS.some(item => typeof legacy[item.key] === 'string')) {
      const migrated = LEGACY_SEGMENT_KEYS.map(item => ({
        id: item.key,
        name: item.name,
        text: String(legacy[item.key] ?? ''),
        group: item.group
      }));
      if (migrated.some(item => cleanField(item.text))) return migrated;
    }
    const out = DEFAULT_SEGMENTS.map(item => ({ ...item, text: String(legacy[item.id] ?? '') }));
    if (out.some(item => cleanField(item.text))) return out;
  }
  return DEFAULT_SEGMENTS.map(item => ({ ...item }));
}

/** 负面提示词自己的分段列表；与正面正数、顺序互不影响。 */
export const DEFAULT_NEGATIVE_SEGMENTS: PromptSegment[] = [
  { id: 'negative', name: '负面提示词', text: '', group: '' }
];

export function cleanField(value: string): string {
  return String(value || '').replace(/\r\n?/g, '\n').trim();
}

// 权重为 1 时不加 `::`，保持原文；其余原样保留数值（四舍五入到 2 位，与数据层一致）。
export function formatTagWeight(text: string, weight: number): string {
  const t = String(text || '').trim();
  if (!t) return '';
  const w = Number(weight);
  if (!Number.isFinite(w) || w === 1) return t;
  return `${Math.round(w * 100) / 100}::${t}::`;
}

export function buildPrompt(segments: PromptSegment[], mode: OutputMode, field: 'text' | 'negative' = 'text'): string {
  // 停用的分段整段跳过：内容留在界面上，下次勾回来接着用。
  const parts = segments
    .filter(item => item?.enabled !== false)
    .map(item => cleanField(item?.[field] || ''))
    .filter(Boolean);
  if (mode === 'lines') return parts.join('\n');
  // 合并：段内换行转逗号，再整体逗号拼接；不排序、不去重。
  return parts
    .map(p => p.split(/\n+/).map(s => s.trim()).filter(Boolean).join(', '))
    .filter(Boolean)
    .join(', ');
}

export function appendTags(current: string, tags: string[]): string {
  const incoming = tags.map(t => String(t || '').trim()).filter(Boolean);
  if (!incoming.length) return current;
  const existing = cleanField(current).replace(/,\s*$/, '');
  return existing ? `${existing}, ${incoming.join(', ')}` : incoming.join(', ');
}

export function countTags(text: string): number {
  return cleanField(text).split(/[\n,，]/).map(s => s.trim()).filter(Boolean).length;
}

/** 分段总计词条数（界面统计与生成前校验共用）：只数启用中的分段，和实际发出去的一致。 */
export function countSegmentsTags(segments: PromptSegment[]): number {
  return segments
    .filter(item => item.enabled !== false)
    .reduce((sum, item) => sum + countTags(item.text), 0);
}

/**
 * 把一段拼好的提示词拆回单条词条：识别 `1.2::tag::` 权重写法，去掉 `artist:` 前缀。
 * 存取画师分组时用：分组会自己补前缀，词条里再带一遍就成了 `artist:artist:xxx`。
 */
export function splitPromptTags(text: string): Array<{ text: string; weight: number }> {
  const out: Array<{ text: string; weight: number }> = [];
  const seen = new Set<string>();
  for (const raw of String(text || '').split(/[\n,，]+/)) {
    let item = raw.trim();
    if (!item) continue;
    let weight = 1;
    const weighted = item.match(/^(-?\d+(?:\.\d+)?)::(.+)::$/);
    if (weighted) {
      weight = Math.max(-10, Math.min(10, Math.round(Number(weighted[1]) * 100) / 100));
      item = weighted[2].trim();
    }
    item = item.replace(/^artist\s*[:：]\s*/i, '').trim();
    if (!item) continue;
    const key = item.trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text: item, weight });
  }
  return out;
}
