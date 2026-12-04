// 提示词拼接纯函数。分段由用户自己决定：分段顺序 = 发送顺序，空段跳过，不去重、不改权重。
// 无论拆成几段，最终都按同一顺序拼成一条提示词发给 NAI。
export type PromptSegment = {
  id: string;
  /** 分段名，只用于界面区分，不参与拼接。 */
  name: string;
  /** 分段正文。 */
  text: string;
  /** 从词库选时默认定位的分组（可空）。 */
  group?: string;
};
export type OutputMode = 'lines' | 'merged';

// 新用户先拿到一个完整输入框；只有自己需要分别调整时才拆成多块。
// 旧的三框数据仍由 normalizeSegments 兼容迁移。
export const DEFAULT_SEGMENTS: PromptSegment[] = [
  { id: 'prompt', name: '提示词', text: '', group: '' }
];

/** 常用分段模板：添加时带默认词库分组，省得每次手选。 */
export const SEGMENT_TEMPLATES: Array<{ label: string; group: string }> = [
  { label: '画师串', group: '画师/2D' },
  { label: '质量词', group: '画质' },
  { label: '场景内容', group: '人物与角色' }
];

export type PromptSegmentPreset = { id: string; name: string; segments: PromptSegment[] };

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
    out.push({ id, name, segments: normalizeSegments(item.segments) });
  });
  return out;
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
      out.push({ id, name, text: String(item.text ?? ''), group: String(item.group || '') });
    });
    if (out.length) return out;
  }
  if (input && typeof input === 'object') {
    const legacy = input as Record<string, unknown>;
    const out = DEFAULT_SEGMENTS.map(item => ({ ...item, text: String(legacy[item.id] ?? '') }));
    if (out.some(item => cleanField(item.text))) return out;
  }
  return DEFAULT_SEGMENTS.map(item => ({ ...item }));
}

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

export function buildPrompt(segments: PromptSegment[], mode: OutputMode): string {
  const parts = segments.map(item => cleanField(item?.text || '')).filter(Boolean);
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

/** 分段总计词条数（界面统计与生成前校验共用）。 */
export function countSegmentsTags(segments: PromptSegment[]): number {
  return segments.reduce((sum, item) => sum + countTags(item.text), 0);
}
