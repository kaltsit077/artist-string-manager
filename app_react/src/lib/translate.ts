// 提示词翻译：把一段正文拆成一行一个词条，每个词条给出中英两行。
// 英文词条先查离线词典拿中文、缺的走 Google（zh-CN）；中文词条走本地 en 词典、
// 缺的走 Google（en）。结果供右侧中文对照栏展示与编辑，点「应用」才写回提示词：
// 英文行就是提示词正文，中文行只是注释、不写进 NAI 正文。

import type { ArtistApi } from './api';
import { formatTagWeight, mapPromptTags, normalizePromptPunctuation } from './format';

export type TranslateSide = 'zh' | 'en';

export type TranslateRow = {
  /** 行标识：删除 / 重翻时用来对齐，不随下标变化。 */
  id: string;
  /** 去掉权重与 `artist:` 前缀后的词条正文（查词、翻译用）。 */
  text: string;
  weight: number;
  /** 原文带的 `artist:` 前缀：写回时仍排在正文前，不丢前缀。 */
  prefix: string;
  /** 中文行（注释，不写进提示词）。 */
  zh: string;
  /** 英文行：写回提示词的正文。 */
  en: string;
  /** 翻译来源（针对原本缺的那一侧）：缺省词典或 Google。 */
  from: 'dict' | 'google' | 'user' | '';
  /** 该词条前的原始分隔符（首条为空）；写回时含换行保留换行，其余归一为 `, `。 */
  sep: string;
  /** 在原文里的起止位置（指向去权重后的正文），用来判断「翻译选中内容」覆盖哪些行。 */
  start: number;
  end: number;
};

/** 写回提示词时的分隔符：词条之间用逗号隔开，与提示词正文的写法一致。 */
export const PROMPT_TAG_SEPARATOR = ', ';

const HAS_ZH = /[\u4e00-\u9fff]/;
const ARTIST_PREFIX = /^artist\s*[:：]\s*/i;

/** 主进程抛回的错误前缀去掉，界面上只留人话。 */
function cleanError(error: unknown): string {
  const text = String((error as any)?.message || error || '');
  return text.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '').slice(0, 180);
}

/** 中文译文缓存：键是词条正文（去首尾空白、小写）。离线词典与 Google 的结果都进这里，翻译对照浮层与中文对照栏共用。 */
export type ZhEntry = { zh: string; from: 'dict' | 'google' | 'user' };
const zhCache = new Map<string, ZhEntry>();
const zhMiss = new Set<string>();
const zhKey = (text: string) => String(text || '').trim().toLowerCase();

/** 已缓存的中文译文；没查过或没译出返回 undefined。 */
export function cachedZh(text: string): ZhEntry | undefined {
  return zhCache.get(zhKey(text));
}

/** 写入中文译文（词典 / Google / 用户手改都走这里），供对照栏与翻译共用同一份缓存。 */
export function setCachedZh(text: string, zh: string, from: ZhEntry['from'] = 'user'): void {
  const clean = String(zh || '').trim();
  if (!clean) return;
  const key = zhKey(text);
  zhCache.set(key, { zh: clean, from });
  zhMiss.delete(key);
}

/** 这个词条是否已经查过词典（命中或确认没有），避免同一批缺词反复请求。 */
export function zhLookedUp(text: string): boolean {
  const key = zhKey(text);
  return zhCache.has(key) || zhMiss.has(key);
}

/** 批量查中文：缓存 → 离线词典；查不到记入未命中。返回与 texts 等长的中文数组（空串表示没有）。 */
export async function lookupZhBatch(api: ArtistApi, texts: string[]): Promise<string[]> {
  const out = texts.map(text => cachedZh(text)?.zh || '');
  const missing: number[] = [];
  texts.forEach((text, index) => {
    if (out[index] || zhMiss.has(zhKey(text))) return;
    missing.push(index);
  });
  if (!missing.length) return out;
  let dict: string[] = [];
  let ok = true;
  try { dict = (await api.dictLookup(missing.map(index => texts[index]))) || []; } catch { ok = false; }
  if (!ok) return out;
  missing.forEach((at, k) => {
    const zh = String(dict[k] || '').trim();
    if (zh && HAS_ZH.test(zh)) {
      out[at] = zh;
      setCachedZh(texts[at], zh, 'dict');
    } else {
      zhMiss.add(zhKey(texts[at]));
    }
  });
  return out;
}

/** Google 单次上限 128 条，这里分批；目标语言按方向切换。 */
async function batchGoogle(api: ArtistApi, texts: string[], target: 'zh-CN' | 'en'): Promise<string[]> {
  const out: string[] = [];
  for (let i = 0; i < texts.length; i += 128) {
    out.push(...(await api.translateGoogle(texts.slice(i, i + 128), target)));
  }
  return out;
}

/**
 * 把一段提示词按词条拆成双语对照行：一条一行（重复项各自成行，不合并）。
 * 切分只走 `mapPromptTags`（同一套逗号 / 换行 / 权重语法），每行额外记下：
 * - 原文的 `artist:` 前缀（写回保留）；
 * - 该行前面的分隔符（写回时换行仍换行，其余逗号归一为 `, `）；
 * - 在原文里的起止位置。
 */
export function parseTranslateRows(text: string): TranslateRow[] {
  const source = String(text || '');
  const rows: TranslateRow[] = [];
  let lastEnd: number | null = null;
  mapPromptTags(source, chunk => {
    const match = chunk.text.match(ARTIST_PREFIX);
    const prefix = match ? match[0] : '';
    const bare = prefix ? chunk.text.slice(prefix.length).trim() : chunk.text;
    const sep = lastEnd == null ? '' : source.slice(lastEnd, chunk.start);
    lastEnd = chunk.end + chunk.trail.length;
    const body = bare || chunk.text;
    const hasZh = HAS_ZH.test(body);
    rows.push({
      id: `row-${rows.length}`,
      text: body,
      weight: chunk.weight,
      prefix: bare ? prefix : '',
      zh: hasZh ? body : '',
      en: hasZh ? '' : body,
      from: '',
      sep,
      start: chunk.start,
      end: chunk.end
    });
    return chunk.body;
  });
  return rows;
}

/**
 * 把当前对照表写成可覆盖原文的正文：英文行（没译出时用原词条兜底）原样保留权重与前缀。
 * 首条不带分隔符；后续行若原文在该行前含换行则仍换行，否则统一用 `, `。
 */
export function rowsToPrompt(rows: TranslateRow[]): string {
  const parts: string[] = [];
  rows.forEach(row => {
    const body = formatTagWeight(
      normalizePromptPunctuation(`${row.prefix}${row.en.trim() || row.text}`),
      row.weight
    );
    if (!body) return;
    const sep = parts.length === 0 ? '' : (/[\r\n]/.test(row.sep) ? '\n' : PROMPT_TAG_SEPARATOR);
    parts.push(`${sep}${body}`);
  });
  return parts.join('');
}

/**
 * 给传入的行补齐缺失的一侧译文（原地改写 zh / en / from）：
 * 英文行缺中文 → 离线词典优先、缺的走 Google（zh-CN）；
 * 中文行缺英文 → Google（en），没配 Key / 失败时用本地 en 词典逐条兜底。
 * 某批失败只记错误，已拿到的译文照常留下。
 */
export async function fillTranslations(api: ArtistApi, rows: TranslateRow[]): Promise<{ error: string }> {
  const needZh = rows.filter(row => !row.zh);
  const needEn = rows.filter(row => !row.en);
  let error = '';

  if (needZh.length) {
    // 先读缓存，缺的走离线词典，仍缺的再走 Google；结果写回共享缓存，下次不再请求。
    const pending: TranslateRow[] = [];
    needZh.forEach(row => {
      const hit = cachedZh(row.text);
      if (hit) { row.zh = hit.zh; row.from = hit.from; }
      else pending.push(row);
    });
    if (pending.length) {
      const dictZh = await lookupZhBatch(api, pending.map(row => row.en));
      const missing: TranslateRow[] = [];
      pending.forEach((row, index) => {
        const zh = String(dictZh[index] || '').trim();
        if (zh && HAS_ZH.test(zh)) { row.zh = zh; row.from = 'dict'; }
        else missing.push(row);
      });
      if (missing.length) {
        try {
          const out = await batchGoogle(api, missing.map(row => row.en), 'zh-CN');
          missing.forEach((row, index) => {
            const zh = String(out[index] || '').trim();
            if (zh && HAS_ZH.test(zh)) {
              row.zh = zh;
              row.from = row.from || 'google';
              setCachedZh(row.text, zh, 'google');
            }
          });
        } catch (e) { error = cleanError(e); }
      }
    }
  }

  if (needEn.length) {
    try {
      const out = await batchGoogle(api, needEn.map(row => row.zh), 'en');
      needEn.forEach((row, index) => {
        const en = String(out[index] || '').trim();
        if (en && !HAS_ZH.test(en)) { row.en = en; row.from = row.from || 'google'; }
      });
    } catch (e) {
      if (!error) error = cleanError(e);
      await Promise.all(needEn.filter(row => !row.en).map(async row => {
        try {
          const en = String((await api.translate(row.zh)).en || '').trim();
          if (en) { row.en = en.replace(/^英:\s*/, ''); row.from = 'dict'; }
        } catch { /* 查不到就留空，用户可手动填 */ }
      }));
    }
  }

  return { error };
}

/**
 * 失焦后只重翻被编辑的那一侧对应的另一行：
 * side='zh' 表示用户改了中文行 → 翻成英文；side='en' 表示改了英文行 → 翻成中文。
 */
export async function retranslateLine(api: ArtistApi, source: string, side: TranslateSide): Promise<string> {
  const text = String(source || '').trim();
  if (!text) return '';
  if (side === 'zh') {
    try {
      const en = String((await api.translate(text)).en || '').trim();
      if (en) return en.replace(/^英:\s*/, '');
    } catch { /* 落到 Google */ }
    const out = await api.translateGoogle([text], 'en');
    return String(out[0] || '').trim();
  }
  try {
    const dict = (await api.dictLookup([text])) || [];
    const zh = String(dict[0] || '').trim();
    if (HAS_ZH.test(zh)) return zh;
  } catch { /* 落到 Google */ }
  const out = await api.translateGoogle([text], 'zh-CN');
  return String(out[0] || '').trim();
}
