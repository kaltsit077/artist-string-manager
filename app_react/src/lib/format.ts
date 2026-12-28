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
  /** 锁定后「回填」不会覆盖这一段（仍可手动编辑）；缺省视为未锁定。 */
  locked?: boolean;
  /** 画布提示词窗口双栏时的显示栏位（只影响视觉分栏与拼接顺序条标注，不改变分段顺序与拼接顺序）；缺省左栏。 */
  col?: 'left' | 'right';
};
export type OutputMode = 'lines' | 'merged';

/** 回填数值：0 是合法值（强度 0=完全按提示词重绘、噪声 0=无扰动、seed 0），
 *  只有非有限数才保留旧值。不能用 `incoming || old`——那会把 0 误判成「没填」。 */
export function numericBackfill(incoming: any, fallback: number): number {
  // null / undefined / 空串是「没填」，不能因为 Number(null)===0 被当成合法的 0。
  if (incoming == null || (typeof incoming === 'string' && !incoming.trim())) return fallback;
  const n = Number(incoming);
  return Number.isFinite(n) ? n : fallback;
}

/** 由像素尺寸推算界面上的分辨率档与比例键（回填用）：按面积取最接近的 MP 档，按比例化简取最接近的常见比例。
 *  只产出 GenParams 认识的键；尺寸是任意值时也不会产生界面上不存在的选项。 */
export function sizeKeysFromPixels(width: number, height: number): { sizeKey: string; aspect: string } {
  const w = Number(width), h = Number(height);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return { sizeKey: '1MP', aspect: '1:1' };
  // 档位面积取 GenParams 里各档标称尺寸的乘积，和选档 / 换比例时的算法同一套口径。
  // 不能按长边反推：1MP 的 9:16 是 768×1344（长边 1344），按长边会被误判成 2MP。
  // 用比例误差（对数距离）而非绝对面积差，避免大档位的绝对差值压过小档位。
  const tiers: Array<[string, number]> = [
    ['0.5MP', 768 * 512], ['1MP', 1024 * 1024], ['1.5MP', 1216 * 1216], ['2MP', 1408 * 1408]
  ];
  const area = w * h;
  const sizeKey = tiers.reduce((best, item) =>
    Math.abs(Math.log(item[1] / area)) < Math.abs(Math.log(best[1] / area)) ? item : best, tiers[1])[0];
  // 常见比例候选，取宽高比误差最小者。
  const candidates: Array<[string, number]> = [
    ['1:1', 1], ['4:3', 4 / 3], ['3:4', 3 / 4], ['16:9', 16 / 9],
    ['9:16', 9 / 16], ['3:2', 3 / 2], ['2:3', 2 / 3]
  ];
  const ratio = w / h;
  const aspect = candidates.reduce((best, item) =>
    Math.abs(Math.log(item[1] / ratio)) < Math.abs(Math.log(best[1] / ratio)) ? item : best, candidates[0])[0];
  return { sizeKey, aspect };
}

// 新用户先拿到一个完整输入框；只有自己需要分别调整时才拆成多块。
// 旧的三框数据仍由 normalizeSegments 兼容迁移。
export const DEFAULT_SEGMENTS: PromptSegment[] = [
  { id: 'prompt', name: '提示词', text: '', group: '' }
];

/**
 * 分段的 group 只表达「这段提示词被归到哪个词库分组」，空值/null/缺失一律读作
 * unassigned（尚未归类），不是 unknown（系统判断不了）。这是读取语义，不改写原始分段；
 * 归档用途另由生成记录里的 archiveRole 记录，两者互不写回。
 */
export function segmentGroupOf(group?: string | null): string {
  const value = String(group ?? '').trim();
  return value || 'unassigned';
}

/** 旧版三框表单的字段名与分段名对应，按原顺序还原成三个分段。 */
const LEGACY_SEGMENT_KEYS: Array<{ key: string; name: string; group: string }> = [
  { key: 'artist', name: '画师串', group: '画师/2D' },
  { key: 'quality', name: '质量词', group: '词条' },
  { key: 'scene', name: '场景内容', group: '词条' }
];

/** 常用分段模板：添加时带默认词库分组，省得每次手选。 */
export const SEGMENT_TEMPLATES: Array<{ label: string; group: string }> = [
  { label: '画师串', group: '画师/2D' },
  { label: '质量词', group: '词条' },
  { label: '场景内容', group: '词条' }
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
/** 分段名预设：用户显式存下的常用段名（如「画风」），去空去重、限长 40、最多 100 个。
 *  与主进程落盘规范化同一口径；当前分段里出现过的名字另外由 GenView 汇总，不混进这份预设。 */
export function normalizeNamePresets(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    const name = String(raw ?? '').trim().slice(0, 40);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    if (out.length >= 100) break;
  }
  return out;
}

/** 预设快照：深拷贝一份，应用预设时改文本不会回写预设本身。 */
export function cloneSegments(segments: PromptSegment[]): PromptSegment[] {
  return segments.map(item => ({ ...item }));
}

/** 合并和回填后保留首个 ID，为重复项分配独立且可持久化的 ID。 */
export function uniqueSegmentIds(segments: PromptSegment[]): PromptSegment[] {
  const reserved = new Set(segments.map(item => item.id));
  const seen = new Set<string>();
  return segments.map((item, index) => {
    let id = item.id;
    if (!id || seen.has(id)) {
      let suffix = index + 1;
      do { id = `unique-seg-${suffix++}`; } while (reserved.has(id) || seen.has(id));
      reserved.add(id);
    }
    seen.add(id);
    return id === item.id ? item : { ...item, id };
  });
}

/**
 * 把现有分段的内容「按格子」灌进预设结构：预设只提供段数与每段名字（连启用 / 锁定标记），
 * 现有文字按顺序一格一格放进去，不丢、也不额外追加分段。
 * 现有分段比预设多时，多出来的段全部并进最后一格；空段不占格子，免得把后面的内容整体往后推。
 * 灌进某一格的内容原本全是停用的，这一格就跟着停用——应用预设不该让搁置的内容突然被发出去。
 */
export function fillPresetSegments(preset: PromptSegment[], current: PromptSegment[]): PromptSegment[] {
  const slots = preset.map(item => ({ ...item }));
  if (!slots.length) return slots;
  const last = slots.length - 1;
  const sources = current.filter(item => cleanField(item?.text || '') || cleanField(item?.negative || ''));
  slots.forEach((slot, index) => {
    // 前面的格子一格一段，最后一格收下所有多出来的段。
    const group = index < last ? sources.slice(index, index + 1) : sources.slice(index);
    for (const field of ['text', 'negative'] as const) {
      slot[field] = group
        .map(item => String(item?.[field] || ''))
        .filter(text => cleanField(text))
        .reduce((acc, text) => mergeSegmentText(acc, text), '');
    }
    if (group.length && group.every(item => item.enabled === false)) slot.enabled = false;
  });
  return uniqueSegmentIds(slots);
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
  if (Array.isArray(input)) return normalizeSegments(input);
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
        enabled: item.enabled !== false, locked: item.locked === true,
        ...(item.col === 'right' ? { col: 'right' as const } : {}) });
    });
    if (out.length || input.length === 0) return out;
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

// 权重钳到 [-10, 10] 并四舍五入到 2 位，与数据层（domain.ts clampWeight）保持一致。
// 本文件要求零依赖，所以不 import domain，规则在这里写一次，两边靠单测对齐。
const clampWeight = (value: number) => Math.max(-10, Math.min(10, Math.round(value * 100) / 100));

// 权重为 1 时不加 `::`，保持原文；其余原样保留数值（四舍五入到 2 位，与数据层一致）。
export function formatTagWeight(text: string, weight: number): string {
  const t = String(text || '').trim();
  if (!t) return '';
  const w = Number(weight);
  if (!Number.isFinite(w) || w === 1) return t;
  return `${clampWeight(w)}::${t}::`;
}

/**
 * 单条词条拆成「正文 + 权重」，是提示词层唯一的权重语法解析处。
 * 认两种写法：本应用输出的 `1.2::tag::`，以及外部粘贴常见的 `(tag:1.2)`。
 * 花括号 `{tag}` 不在这里折算（那是 1.05 之类的代数写法），原样当作正文保留。
 */
export function parseTagWeight(raw: string): { text: string; weight: number } {
  const source = String(raw || '').trim();
  if (!source) return { text: '', weight: 1 };
  const nai = source.match(/^(-?\d+(?:\.\d+)?)\s*::\s*([\s\S]+?)\s*::$/);
  if (nai) {
    const weight = Number(nai[1]);
    return { text: nai[2].trim(), weight: Number.isFinite(weight) ? clampWeight(weight) : 1 };
  }
  const sd = source.match(/^\(([\s\S]+):(-?\d+(?:\.\d+)?)\)$/);
  if (sd) {
    const weight = Number(sd[2]);
    return { text: sd[1].trim(), weight: Number.isFinite(weight) ? clampWeight(weight) : 1 };
  }
  return { text: source, weight: 1 };
}

/**
 * 遍历正文里的每一条词条，按回调决定保留 / 改写 / 删除。
 * 逗号、换行、缩进、空格与尾随分隔符尽量原样保留（改的只是词条本身），
 * 这样右键加权、清单里的删除 / 去重 / 改权重共用同一套切分规则。
 * 回调返回 null 表示整条删除；其余返回写回去的词条正文（可带权重语法）。
 */
export type PromptTagChunk = {
  /** 去掉前后空白的词条原文（可能带权重语法）。 */
  body: string;
  /** 去权重后的正文。 */
  text: string;
  weight: number;
  /** 归一键（tagKey）。 */
  key: string;
  /** 在整段正文里的起止位置，指向 body，不含前后空白；用于清单跳转定位。 */
  start: number;
  end: number;
  /** 这是同一个归一键的第几次出现，从 0 开始；去重时保留第 0 次。 */
  index: number;
  lead: string;
  trail: string;
};

export function mapPromptTags(text: string, edit: (chunk: PromptTagChunk) => string | null): string {
  const source = String(text || '');
  const tokens = source.split(/([,\n，]+)/);
  const out: string[] = [];
  const seen = new Map<string, number>();
  let cursor = 0;
  let dropped = false;
  for (let i = 0; i < tokens.length; i += 2) {
    const raw = tokens[i] ?? '';
    const sep = i > 0 ? (tokens[i - 1] ?? '') : '';
    cursor += sep.length;
    const lead = raw.match(/^\s*/)?.[0] ?? '';
    const trail = raw.match(/\s*$/)?.[0] ?? '';
    const body = raw.slice(lead.length, raw.length - trail.length);
    const start = cursor + lead.length;
    cursor += raw.length;
    if (!body) continue;
    const parsed = parseTagWeight(body);
    if (!parsed.text) continue;
    const key = tagKey(parsed.text);
    const index = seen.get(key) ?? 0;
    seen.set(key, index + 1);
    const next = edit({ body, text: parsed.text, weight: parsed.weight, key, start, end: start + body.length, index, lead, trail });
    if (next === null) { dropped = true; continue; }
    if (out.length) out.push(sep);
    // 前面的词条被删掉时，新首条不能继承「原本跟在分隔符后面」的空格。
    const keepLead = out.length > 0 || !dropped ? lead : '';
    out.push(`${keepLead}${next}${trail}`);
  }
  // 原文以逗号/换行结尾且没有删词时，尾随分隔符也原样留着。
  if (!dropped && out.length && tokens.length >= 2 && tokens[tokens.length - 1] === '') {
    out.push(tokens[tokens.length - 2] ?? '');
  }
  return out.join('');
}

/**
 * 给「选中的一段提示词」整体加权：按逗号/换行切开，每条独立套权重，
 * 原有的逗号、换行、缩进、空格全部原样保留（只改词条本身）。
 * weight=1 时等于取消加权，词条回到裸文本。
 */
export function reweightSelection(text: string, weight: number): string {
  return mapPromptTags(text, chunk => formatTagWeight(chunk.text, weight));
}

/**
 * 权重档位：0.1 ~ 2.0，步长 0.1。输入框右键加权菜单用这一份，
 * 改范围只改这里，不要各写一套。
 */
export const WEIGHT_PRESETS: number[] = Array.from({ length: 20 }, (_, index) => Number(((index + 1) / 10).toFixed(1)));

/** 改同一个词条（含重复项）的权重：复用权重语法，不写第二套正则。 */
export function reweightTag(text: string, key: string, weight: number): string {
  return mapPromptTags(text, chunk => chunk.key === key ? formatTagWeight(chunk.text, weight) : chunk.body);
}

/** 从正文里删掉同一个词条的全部出现；其它词条（含它们的权重）原样保留。 */
export function removeTag(text: string, key: string): string {
  return mapPromptTags(text, chunk => chunk.key === key ? null : chunk.body);
}

/** 同项去重：保留首次出现（连同它当时的权重），删掉后面的重复项。 */
export function dedupeTag(text: string, key: string): string {
  return mapPromptTags(text, chunk => (chunk.key === key && chunk.index > 0) ? null : chunk.body);
}

/** 按逗号和换行识别词条，保留启用分段中首次出现的词及其权重。 */
export function dedupePromptSegments(segments: PromptSegment[], field: 'text' | 'negative'): PromptSegment[] {
  const seen = new Set<string>();
  return segments.map(segment => {
    if (segment.enabled === false) return segment;
    let removed = false;
    const value = mapPromptTags(segment[field] || '', chunk => {
      if (seen.has(chunk.key)) { removed = true; return null; }
      seen.add(chunk.key);
      return chunk.body;
    });
    return removed ? { ...segment, [field]: value } : segment;
  });
}

/**
 * 把归一组 key 的所有出现（各自权重原样带着）整体搬到 targetKey 组的位置。
 * 词条清单的一行就是一组（重复项合成一行），拖动一行 = 整组移动，正文顺序随之改变。
 * 分隔符沿用原正文里第一次出现的那个，不另造；拆词与权重只走 parseTagWeight/tagKey/formatTagWeight。
 */
export function movePromptTagGroup(text: string, key: string, targetKey: string): string {
  if (!key || key === targetKey) return text;
  const source = String(text || '');
  const tokens = source.split(/([,\n，]+)/);
  type Item = { body: string; key: string; text: string; weight: number };
  const items: Item[] = [];
  for (let i = 0; i < tokens.length; i += 2) {
    const body = (tokens[i] ?? '').trim();
    if (!body) continue;
    const parsed = parseTagWeight(body);
    if (!parsed.text) continue;
    items.push({ body, key: tagKey(parsed.text), text: parsed.text, weight: parsed.weight });
  }
  const moving = items.filter(item => item.key === key);
  if (!moving.length || !items.some(item => item.key === targetKey)) return text;
  const rest = items.filter(item => item.key !== key);
  // 落到目标组最后一次出现之后：整组保持在正文里连成一段，和清单「一行一组」对应。
  let at = rest.findIndex(item => item.key === targetKey);
  for (let i = 0; i < rest.length; i++) if (rest[i].key === targetKey) at = i;
  const next = [...rest.slice(0, at + 1), ...moving, ...rest.slice(at + 1)];
  const sep = tokens.find(token => /^[,\n，]+$/.test(token)) || ', ';
  return next.map(item => formatTagWeight(item.text, item.weight)).join(sep);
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

/**
 * 分段合并用的文本拼接：保留两边的原文，只在中间补一个分隔符。
 * 上一段已以逗号结尾就不再补；任一侧含换行时改用换行，避免把多行分段挤成一行。
 */
export function mergeSegmentText(prev: string, next: string): string {
  const left = String(prev || '').replace(/\s+$/, '');
  const right = String(next || '').replace(/^\s+/, '');
  if (!left) return right;
  if (!right) return left;
  if (/[,\uFF0C]$/.test(left)) return `${left} ${right}`;
  if (left.includes('\n') || right.includes('\n')) return `${left}\n${right}`;
  return `${left}, ${right}`;
}

/** 合并方向：up = 并入上一段（本段内容接在上一段后面），down = 并入下一段（本段内容排在下一段前面）。 */
export type SegmentMergeDirection = 'up' | 'down';

/**
 * 合并分段：把本段内容并入相邻段，保留下来的目标段沿用原 id / 段名 / 分组。
 * - up 并入上一段：上一段在前、本段在后；down 并入下一段：本段在前、下一段在后，词条顺序不变。
 * - 任一侧原本停用，合并结果就保持停用：不把刻意排除的内容带回提示词。
 * - 任一侧原本锁定，合并结果保持锁定：不让合进去的内容在回填时被覆盖。
 * - 已经在边界（首段没有上一段 / 末段没有下一段）或 id 未知时原样返回同一个引用。
 */
export function mergeSegment(
  segments: PromptSegment[],
  id: string,
  direction: SegmentMergeDirection,
  field: 'text' | 'negative' = 'text'
): PromptSegment[] {
  const at = segments.findIndex(item => item.id === id);
  if (at < 0) return segments;
  const targetAt = direction === 'up' ? at - 1 : at + 1;
  if (targetAt < 0 || targetAt >= segments.length) return segments;
  const source = segments[at];
  const target = segments[targetAt];
  const merged: PromptSegment = {
    ...target,
    [field]: direction === 'up'
      ? mergeSegmentText(target[field] || '', source[field] || '')
      : mergeSegmentText(source[field] || '', target[field] || ''),
    enabled: target.enabled !== false && source.enabled !== false,
    locked: Boolean(target.locked || source.locked)
  };
  const list = segments.slice();
  list[targetAt] = merged;
  list.splice(at, 1);
  return list;
}

/**
 * 回填分段：把加载的参数还原成分段，段数以「能放下所有待回填段」为准——加载几段就得到几段。
 * - 待回填段多于当前段：扩展出足够槽位，多出来的段照原顺序追加，绝不丢内容（加载 8 段就得到 8 段）。
 * - 待回填段少于当前段：当前多出来的尾部未锁定段直接收掉，不保留旧内容（否则加载 2 段记录后
 *   提示词里仍混着当前第 3、4 段的旧词，看起来就像「回填不回去」）。
 * - 锁定段原位保留，并先按段名吃掉同名的待回填段，避免它的内容被挤进别的槽位。
 * - 全都锁定时不动任何一段，返回原列表副本。
 *
 * 前缀槽位沿用当前 id 稳住 React key，扩展出来的新槽位用待回填段自己的 id；
 * 最后统一去重 id，防止当前槽位 id 与扩展槽位 id 撞车。
 */
export function backfillSegments(prev: PromptSegment[], incoming: PromptSegment[]): PromptSegment[] {
  const copy = prev.map(item => ({ ...item }));
  if (!incoming.length || (copy.length && copy.every(item => item.locked))) return copy;
  const consumed = new Set<number>();
  copy.forEach(slot => {
    if (!slot.locked) return;
    const name = String(slot.name || '').trim();
    if (!name) return;
    const at = incoming.findIndex((item, index) =>
      !consumed.has(index) && String(item?.name || '').trim() === name);
    if (at >= 0) consumed.add(at);
  });
  const rest = incoming.filter((_item, index) => !consumed.has(index));
  const out: PromptSegment[] = [];
  let cursor = 0;
  for (const slot of copy) {
    if (slot.locked) { out.push(slot); continue; }
    const next = rest[cursor++];
    // 位置沿用原来的 id：React key 和折叠状态不会因为回填而重置；
    // 没有对应待回填段时这个未锁定槽位属于当前多出来的尾部，直接收掉，不留旧内容。
    if (next) out.push({ ...next, id: slot.id, locked: false });
  }
  for (; cursor < rest.length; cursor++) out.push({ ...rest[cursor], locked: false });
  return uniqueSegmentIds(out);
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
 * 词条的比较键：大小写、下划线、前后与重复空格都不算差异。
 * 与主进程词典的 normalizeKey 同一规则；「去重」只认这一处，不再各写一份。
 */
export function tagKey(text: string): string {
  return String(text || '').trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
}

/** 中文 / 全角标点 → 英文半角标点：提示词内部用 ASCII 标点，避免中文逗号、括号被当成正文。 */
const PROMPT_PUNCT_MAP: Record<string, string> = {
  '，': ',', '。': '.', '、': ',', '；': ';', '：': ':', '！': '!', '？': '?',
  '（': '(', '）': ')', '【': '[', '】': ']', '［': '[', '］': ']', '｛': '{', '｝': '}',
  '＜': '<', '＞': '>', '《': '<', '》': '>', '“': '"', '”': '"', '‘': "'", '’': "'",
  '～': '~', '－': '-', '＋': '+', '＝': '=', '／': '/', '＼': '\\', '｜': '|',
  '＃': '#', '＆': '&', '＊': '*', '＠': '@', '＄': '$', '％': '%', '＾': '^',
  '＿': '_', '｀': '`', '＂': '"', '＇': "'", '　': ' '
};
const PROMPT_PUNCT_RE = /[\u3000\u2018\u2019\u201C\u201D\u3001\u3002\u3010\u3011\uFF01-\uFF5E]/g;

/**
 * 提示词里的中文标点一键转英文：只做 1:1 字符替换（长度不变），
 * 失焦自动规范化或右键转换时，光标 / 选区与右键菜单捕获的偏移都不会错位。
 * 全角字母数字不在映射表里，原样保留（不是标点）。
 */
export function normalizePromptPunctuation(text: string): string {
  return String(text || '').replace(PROMPT_PUNCT_RE, ch => PROMPT_PUNCT_MAP[ch] ?? ch);
}

/** 一条词条在正文里的出现位置（指向去权重后的正文，不含前后空白）。 */
export type PromptTagOccurrence = { start: number; end: number; weight: number };

/** 一条词条在正文里的一个分组：重复项合到同一组，组序 = 首次出现的顺序。 */
export type PromptTagGroup = {
  /** 比较用的归一键（tagKey）。 */
  key: string;
  /** 首次出现时的词条原文（已去掉权重语法）。 */
  text: string;
  /** 出现次数。 */
  count: number;
  /** 每次出现的权重，顺序与正文一致；重复项权重不同时这里会有多个值。 */
  weights: number[];
  /** 每次出现的字符位置，供清单点击跳转时选中文本框里对应的那一条。 */
  occurrences: PromptTagOccurrence[];
};

/**
 * 把一段提示词按逗号/换行切成词条并按「同项」归组：
 * 一组一行，重复项不再散落在列表各处；权重与正文保持原样。
 * 排序不是字母序——组的位置就是它第一次出现的位置，用户看到的顺序仍是提示词顺序。
 */
export function groupPromptTags(text: string): PromptTagGroup[] {
  const groups = new Map<string, PromptTagGroup>();
  const source = String(text || '');
  const re = /[^,\n，]+/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(source))) {
    const chunk = match[0];
    const lead = chunk.match(/^\s*/)?.[0] ?? '';
    const trail = chunk.match(/\s*$/)?.[0] ?? '';
    const body = chunk.slice(lead.length, chunk.length - trail.length);
    if (!body) continue;
    const parsed = parseTagWeight(body);
    if (!parsed.text) continue;
    const key = tagKey(parsed.text);
    if (!key) continue;
    const start = match.index + lead.length;
    const occurrence = { start, end: start + body.length, weight: parsed.weight };
    const hit = groups.get(key);
    if (hit) {
      hit.count += 1;
      hit.weights.push(parsed.weight);
      hit.occurrences.push(occurrence);
      continue;
    }
    groups.set(key, { key, text: parsed.text, count: 1, weights: [parsed.weight], occurrences: [occurrence] });
  }
  return [...groups.values()];
}

/**
 * 把一段拼好的提示词拆回单条词条：识别 `1.2::tag::` 权重写法，去掉 `artist:` 前缀。
 * 存取画师分组时用：分组会自己补前缀，词条里再带一遍就成了 `artist:artist:xxx`。
 */
export function splitPromptTags(text: string): Array<{ text: string; weight: number }> {
  const out: Array<{ text: string; weight: number }> = [];
  const seen = new Set<string>();
  for (const raw of String(text || '').split(/[\n,，]+/)) {
    // 权重语法只认 parseTagWeight 一处，避免这里和右键加权各写一套规则。
    const parsed = parseTagWeight(raw);
    if (!parsed.text) continue;
    const weight = parsed.weight;
    const item = parsed.text.replace(/^artist\s*[:：]\s*/i, '').trim();
    if (!item) continue;
    const key = tagKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text: item, weight });
  }
  return out;
}
