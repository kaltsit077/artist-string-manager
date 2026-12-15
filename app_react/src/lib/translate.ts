// 提示词翻译：把一段正文按词条拆开，每个词条给出中英对照两行。
// 英文词条先查离线词典拿中文、缺的走 Google（zh-CN）；中文词条走本地 en 词典、
// 缺的走 Google（en）。结果用于界面展示、编辑与应用回原文，绝不自动写回。

import type { ArtistApi } from './api';
import { splitPromptTags, formatTagWeight } from './format';

export type TranslatedTag = {
  /** 去掉权重与 artist: 前缀后的原始词条，与提示词里的词条一一对应；编辑不改写它。 */
  text: string;
  weight: number;
  /** 中文行。 */
  zh: string;
  /** 英文行。 */
  en: string;
  /** 翻译来源（针对原本缺的那一侧）：字典命中 / Google 补译 / 没查到。 */
  from: 'dict' | 'google' | '';
};

export type TranslateResult = { rows: TranslatedTag[]; error: string };
/** 失焦后要重翻的方向：改了中文行就翻成英文，改了英文行就翻成中文。 */
export type TranslateSide = 'zh' | 'en';

const HAS_ZH = /[\u4e00-\u9fff]/;

/** 主进程抛回的错误前缀去掉，界面上只留人话。 */
function cleanError(error: unknown): string {
  const text = String((error as any)?.message || error || '');
  return text.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '').slice(0, 180);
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
 * 翻译一段提示词：按逗号/换行拆成一行一个词条（splitPromptTags 自带同项去重），
 * 每个词条都尽量给出中英两行——原文是哪一侧，另一侧就是翻译结果。
 * 某批失败只记错误，已拿到的译文照常返回。
 */
export async function translatePrompt(api: ArtistApi, text: string): Promise<TranslateResult> {
  const entries = splitPromptTags(text);
  if (!entries.length) return { rows: [], error: '' };

  const rows: TranslatedTag[] = entries.map(entry => {
    const hasZh = HAS_ZH.test(entry.text);
    return {
      text: entry.text,
      weight: entry.weight,
      zh: hasZh ? entry.text : '',
      en: hasZh ? '' : entry.text,
      from: ''
    };
  });
  const needZh = rows.filter(row => !row.zh); // 英文词条 → 补中文
  const needEn = rows.filter(row => !row.en); // 中文词条 → 补英文
  let error = '';

  // 英文 → 中文：离线词典批量优先。
  if (needZh.length) {
    let dict: string[] = [];
    try { dict = (await api.dictLookup(needZh.map(row => row.en))) || []; } catch { dict = []; }
    needZh.forEach((row, index) => {
      const zh = String(dict[index] || '').trim();
      if (HAS_ZH.test(zh)) { row.zh = zh; row.from = 'dict'; }
    });
    const missing = needZh.filter(row => !row.zh);
    if (missing.length) {
      try {
        const out = await batchGoogle(api, missing.map(row => row.en), 'zh-CN');
        missing.forEach((row, index) => {
          const zh = String(out[index] || '').trim();
          if (zh && HAS_ZH.test(zh)) { row.zh = zh; row.from = 'google'; }
        });
      } catch (e) { error = cleanError(e); }
    }
  }

  // 中文 → 英文：Google（en）；没配 Key 时用本地 en 词典逐条兜底。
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

  return { rows, error };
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

/** 应用回提示词时的分隔符：词条之间用逗号隔开，与提示词正文的写法一致。 */
export const PROMPT_TAG_SEPARATOR = ', ';

/**
 * 把当前对照表写成可覆盖原文的正文：每个词条用逗号连接（一行一个对应表里的行，
 * 写进正文时用 `, ` 分隔），沿用 splitPromptTags 已做的同项去重；写的是英文行，
 * 某行没译出时用原词条兜底，避免漏词。权重原样保留。
 */
export function rowsToPrompt(rows: TranslatedTag[]): string {
  return rows
    .map(row => formatTagWeight(row.en.trim() || row.text, row.weight))
    .filter(Boolean)
    .join(PROMPT_TAG_SEPARATOR);
}
