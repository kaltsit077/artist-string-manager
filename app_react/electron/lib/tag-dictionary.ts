// 阶段 3 等价迁移：app_electron/tag-dictionary.cjs → TypeScript。
// Danbooru / NAI 词典：解析、索引、检索。纯函数，不做文件读写。
// 支持三种来源：
//   1. NovelAIPromptStudio 的 electron/data/dso-dictionary.json（{entries:{tag:[中文, 分类码]}, categories:[...]}）
//   2. 上游 DanbooruSearchOnline 的 tags_enhanced.csv（GB18030，含 tag / cn_name / 分类列）
//   3. 自己手写的 JSON 映射（{ "long_hair": "长发" } 或 { "long_hair": ["长发", "人物与角色"] }）
// 纪律：函数体逐字保持旧逻辑；仅 require→import、module.exports→export、参数/动态对象补类型。

import { normalizeKey } from './text-key';

const SCHEMA = 1;

// DanbooruSearchOnline 的分类码顺序：Unsorted, ArtistEra, Subject, Identity, Body, Clothing, Action, Environment, Composition, StyleQuality
const DSO_CODES = ['', '画师/2D', '其他', '人物与角色', '人物与角色', '服装', '动作与姿势', '背景', '构图与镜头', '画质'];
const DSO_NAMES: Record<string, string> = {
  unsorted: '', artist_era: '画师/2D', artistera: '画师/2D', subject: '其他', identity: '人物与角色',
  body: '人物与角色', clothing: '服装', action: '动作与姿势', environment: '背景',
  composition: '构图与镜头', style_quality: '画质', stylequality: '画质'
};
const GROUP_ALIASES: Record<string, string> = {
  '画师': '画师/2D', '画师/2d': '画师/2D', '画师/油画': '画师/油画',
  '画质': '画质', '质量': '画质', '质量词': '画质', '画风': '画风', '肌肤与材质': '肌肤与材质', '肌肤': '肌肤与材质',
  '光影': '光影', '色彩': '色彩', '颜色': '色彩', '人物与角色': '人物与角色', '人物': '人物与角色', '角色': '人物与角色',
  '动作与姿势': '动作与姿势', '动作': '动作与姿势', '姿势': '动作与姿势', '服装': '服装', '表情': '表情', '背景': '背景',
  '构图与镜头': '构图与镜头', '构图': '构图与镜头', '镜头': '构图与镜头', '其他': '其他'
};

function groupFrom(value: any): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number' && Number.isFinite(value)) return DSO_CODES[value] || '';
  const raw = String(value).trim();
  if (!raw) return '';
  if (/^\d+$/.test(raw)) return DSO_CODES[Number(raw)] || '';
  const key = raw.toLowerCase().replace(/\s+/g, '_');
  if (key in DSO_NAMES) return DSO_NAMES[key];
  if (raw in GROUP_ALIASES) return GROUP_ALIASES[raw];
  if (key.replace(/_/g, '') in DSO_NAMES) return DSO_NAMES[key.replace(/_/g, '')];
  return '';
}

function toEntry(value: any, codes: any): any {
  if (typeof value === 'string') return { zh: value.trim(), cat: '' };
  if (Array.isArray(value)) {
    const code = value[1];
    const cat = codes && typeof code === 'number' ? groupFrom(codes[code]) : groupFrom(code);
    return { zh: String(value[0] ?? '').trim(), cat };
  }
  if (value && typeof value === 'object') {
    return { zh: String(value.zh ?? value.cn ?? value.cn_name ?? '').trim(), cat: groupFrom(value.cat ?? value.category) };
  }
  return null;
}

function splitCsvLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let buf = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { buf += '"'; i++; } else if (c === '"') quoted = false; else buf += c;
      continue;
    }
    if (c === '"') { quoted = true; continue; }
    if (c === delim) { out.push(buf); buf = ''; continue; }
    buf += c;
  }
  out.push(buf);
  return out;
}

function parseCsv(text: string): any {
  const lines = text.split(/\r?\n/).filter(line => line.trim());
  if (lines.length < 2) throw new Error('CSV 内容不足，至少要表头 + 一行数据');
  const delim = (lines[0].match(/\t/g) || []).length > (lines[0].match(/,/g) || []).length ? '\t' : ',';
  const header = splitCsvLine(lines[0], delim).map(h => h.trim().toLowerCase());
  const find = (names: string[]) => header.findIndex(h => names.includes(h));
  const tagIdx = find(['tag', 'name', 'tag_name', '标签', '词条']);
  const zhIdx = find(['cn_name', 'cn', 'chinese', '中文', '中文名', 'translation', '译文']);
  const catIdx = find(['category', 'main_category', 'type', '分类', '类别']);
  if (tagIdx < 0 || zhIdx < 0) throw new Error('CSV 里找不到 tag / 中文列（表头需要 tag 与 cn_name 之类）');
  const entries = new Map<string, any>();
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvLine(lines[i], delim);
    const key = normalizeKey(cells[tagIdx]);
    const zh = String(cells[zhIdx] || '').trim();
    if (!key || !zh) continue;
    entries.set(key, { zh, cat: catIdx >= 0 ? groupFrom(cells[catIdx]) : '' });
  }
  return { entries, meta: { format: 'csv', source: 'DanbooruSearchOnline CSV' } };
}

function parseJson(text: string, meta: any): any {
  const value = JSON.parse(text);
  const entries = new Map<string, any>();
  if (value && typeof value === 'object' && value.entries && typeof value.entries === 'object') {
    const codes = Array.isArray(value.categories) ? value.categories : null;
    for (const [rawKey, rawValue] of Object.entries(value.entries)) {
      const key = normalizeKey(rawKey);
      const entry = toEntry(rawValue, codes);
      if (!key || !entry || !entry.zh) continue;
      entries.set(key, entry);
    }
    return {
      entries,
      meta: { format: 'dso-json', source: value?.source?.name || value?.source?.repo || 'DanbooruSearchOnline', stats: value.stats || null }
    };
  }
  if (Array.isArray(value)) throw new Error('JSON 数组格式不支持，请用 { "tag": ["中文", 分类] } 这种映射');
  for (const [rawKey, rawValue] of Object.entries(value || {})) {
    if (rawKey === 'schema' || rawKey === 'source' || rawKey === 'stats' || rawKey === 'categories') continue;
    const key = normalizeKey(rawKey);
    const entry = toEntry(rawValue, null);
    if (!key || !entry || !entry.zh) continue;
    entries.set(key, entry);
  }
  return { entries, meta: { format: 'json-map', source: meta?.fileName || 'JSON 词典' } };
}

function decodeBuffer(buf: any): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {}
  try { return new TextDecoder('gb18030').decode(bytes); } catch {}
  return new TextDecoder('latin1').decode(bytes);
}

function parse(text: any, meta: any = {}): any {
  const raw = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!raw) throw new Error('词典文件是空的');
  const parsed = raw.startsWith('{') || raw.startsWith('[') ? parseJson(raw, meta) : parseCsv(raw);
  if (!parsed.entries.size) throw new Error('没有解析出任何词条，请检查文件格式');
  return parsed;
}

// 落盘格式：条目压缩成 [中文, 本应用分类]，方便下次直接装载。
function serialize(parsed: any, meta: any = {}): any {
  const entries: Record<string, any> = {};
  for (const [key, entry] of parsed.entries) entries[key] = [entry.zh, entry.cat || ''];
  return {
    schema: SCHEMA,
    source: {
      name: meta.source || parsed.meta?.source || '',
      fileName: meta.fileName || '',
      importedAt: meta.importedAt || '',
      format: meta.format || parsed.meta?.format || '',
      stats: parsed.meta?.stats || null
    },
    entries
  };
}

const MISSING = Object.freeze({ zh: '', cat: '' });

function createApi(source: any): any {
  const entries = new Map<string, any>();
  const input = source instanceof Map ? source : (source && typeof source === 'object' ? source.entries || source : {});
  for (const [rawKey, rawValue] of (input instanceof Map ? input : Object.entries(input)) as Iterable<[any, any]>) {
    const key = normalizeKey(rawKey);
    const entry = toEntry(rawValue, null);
    if (key && entry) entries.set(key, entry);
  }
  let reverse: any = null;

  const get = (text: any): any => {
    const key = normalizeKey(text);
    return key ? entries.get(key) || MISSING : MISSING;
  };
  const zh = (text: any): string => get(text).zh;
  const category = (text: any): string => get(text).cat;
  const toEn = (zhText: any): string => {
    const target = String(zhText || '').trim();
    if (!target) return '';
    if (!reverse) {
      reverse = new Map<string, string>();
      // 一个中文可能对应多个 tag（如「微笑」还有颜文字 `;d`）：优先正常英文单词、词少的、短的。
      const score = (tag: string): number => (/^[a-z0-9][a-z0-9 _().'-]*$/i.test(tag) ? 0 : 1000) + tag.split(' ').length * 100 + tag.length;
      const best = new Map<string, string>();
      for (const [tag, entry] of entries) {
        if (!entry.zh) continue;
        const current = best.get(entry.zh);
        if (!current || score(tag) < score(current)) best.set(entry.zh, tag);
      }
      reverse = best;
    }
    return reverse.get(target) || '';
  };
  // 和参考项目一致：完全相等 → 中文完全相等 → 前缀 → 整词 → 子串；同档短词优先。
  const rank = (tag: string, zhText: string, q: string, rawQuery: string): number => {
    if (tag === q) return 0;
    if (zhText && zhText === rawQuery) return 0.5;
    if (tag.startsWith(q)) return 1;
    if (zhText && zhText.startsWith(rawQuery)) return 1.5;
    if (tag.split(' ').includes(q)) return 2;
    if (tag.includes(q)) return 3;
    if (zhText && zhText.includes(rawQuery)) return 3.5;
    return Infinity;
  };
  // 打分 + 排序只做一份：search（联想，取前 N）与 searchPage（面板翻页）都走它。
  const rankAll = (query: any): any[] => {
    const rawQuery = String(query || '').trim();
    const q = normalizeKey(rawQuery);
    if (!q && !rawQuery) return [];
    const out: any[] = [];
    for (const [tag, entry] of entries) {
      const score = rank(tag, entry.zh, q, rawQuery);
      if (score === Infinity) continue;
      out.push({ tag, zh: entry.zh, cat: entry.cat, score });
    }
    out.sort((a, b) => a.score - b.score || a.tag.length - b.tag.length || a.tag.localeCompare(b.tag));
    return out;
  };
  const search = (query: any, limit: number = 30): any[] => {
    const max = Math.max(1, Math.min(50, Number(limit) || 30));
    return rankAll(query).slice(0, max);
  };
  // 翻页：offset 起取 limit 条，同时回传命中总数供界面算页数。总数来自同一份 rankAll，与切片必一致。
  const searchPage = (query: any, limit: number = 30, offset: number = 0): any => {
    const max = Math.max(1, Math.min(50, Number(limit) || 30));
    const start = Math.max(0, Math.floor(Number(offset) || 0));
    const all = rankAll(query);
    return { items: all.slice(start, start + max), total: all.length };
  };
  return { get, zh, category, toEn, search, searchPage, size: entries.size };
}

function empty(): any { return createApi(new Map()); }

export { SCHEMA, normalizeKey, groupFrom, parse, serialize, createApi, empty, decodeBuffer };
