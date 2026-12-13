// 提示词翻译：把一段正文按词条拆开，先查离线词典，词典没覆盖的再走 Google（已配置密钥时）。
// 只负责取回中文，不写任何数据：翻译结果只用于界面展示与复制，绝不回写提示词。

import type { ArtistApi } from './api';
import { splitPromptTags } from './format';

export type TranslatedTag = {
  /** 去掉权重与 artist: 前缀后的正文，与提示词里的词条一一对应。 */
  text: string;
  weight: number;
  zh: string;
  /** 中文来自哪里：字典命中 / Google 补译 / 没查到。 */
  from: 'dict' | 'google' | '';
};

export type TranslateResult = { rows: TranslatedTag[]; error: string };

const HAS_ZH = /[\u4e00-\u9fff]/;

/** 主进程抛回的错误前缀去掉，界面上只留人话。 */
function cleanError(error: unknown): string {
  const text = String((error as any)?.message || error || '');
  return text.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '').slice(0, 180);
}

/**
 * 翻译一段提示词。
 * - 结果按词条逐行返回，重复词条只翻一次（splitPromptTags 自带去重）。
 * - Google 单次上限 128 条，这里分批；某批失败只记错误，已拿到的中文照常返回。
 */
export async function translatePrompt(api: ArtistApi, text: string): Promise<TranslateResult> {
  const entries = splitPromptTags(text);
  if (!entries.length) return { rows: [], error: '' };

  let dict: string[] = [];
  try {
    dict = (await api.dictLookup(entries.map(entry => entry.text))) || [];
  } catch { dict = []; }

  const rows: TranslatedTag[] = entries.map((entry, index) => {
    const zh = String(dict[index] || '').trim();
    const hit = HAS_ZH.test(zh) ? zh : '';
    return { text: entry.text, weight: entry.weight, zh: hit, from: hit ? 'dict' : '' };
  });

  const pending = rows.reduce<number[]>((list, row, index) => {
    if (!row.zh) list.push(index);
    return list;
  }, []);
  let error = '';
  if (pending.length) {
    try {
      const translated: string[] = [];
      for (let at = 0; at < pending.length; at += 128) {
        const chunk = pending.slice(at, at + 128);
        translated.push(...await api.translateGoogle(chunk.map(index => rows[index].text)));
      }
      pending.forEach((rowIndex, n) => {
        const zh = String(translated[n] || '').trim();
        if (zh && HAS_ZH.test(zh)) {
          rows[rowIndex].zh = zh;
          rows[rowIndex].from = 'google';
        }
      });
    } catch (e) {
      error = cleanError(e);
    }
  }
  return { rows, error };
}
