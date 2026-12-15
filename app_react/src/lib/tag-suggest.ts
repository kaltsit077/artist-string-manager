// 提示词输入框的联想候选：两个来源合成一条列表。
// 词库 = 自己的词条（带分组前缀/后缀与中文说明）；词典 = 离线 Danbooru 词表（中英互查）。
// 这里只做纯计算：不发 IPC、不碰 DOM，输入框组件只负责取候选与渲染。

import { catClass, formatTag, groupFullPath, matchesTag, MERGE_GROUP } from './domain';
import type { DictItem, Groups, Section } from '../types';

export type TagSuggestion = {
  key: string;
  /** 真正写进提示词的正文。 */
  text: string;
  /** 词库词条原本的名称（display_name），显示在正文最前面，仅供辨认、不写进提示词。 */
  title?: string;
  /** 行内说明（词条备注或词典中文）。 */
  note: string;
  /** 行尾来源：词库显示完整路径，词典显示分类。 */
  from: string;
  kind: 'library' | 'dict';
  /** 词库行按分组上色；词典行用中性色。 */
  tone: string;
};

const lower = (value: unknown) => String(value ?? '').toLocaleLowerCase();

/** 把「1.2::tag::」「artist: name」还原成裸词条，用于判断这条是不是真正按词条命中。
 *  整串卡是一整段逗号分隔的正文，只有逐条比才能让它按其中某个词被搜到。 */
function bareToken(raw: string): string {
  return String(raw || '').trim()
    .replace(/^\s*-?\d+(?:\.\d+)?\s*::\s*/, '')
    .replace(/::\s*$/, '')
    .replace(/^\s*artist\s*[:：]\s*/i, '')
    .trim();
}

function relevance(tag: { text?: string; negative?: string; display_name?: string; note?: string; labels?: string[] }, q: string): number {
  const words = (value: unknown) => String(value || '').split(/[\n,，]+/).map(part => lower(bareToken(part))).filter(Boolean);
  const name = lower(tag.display_name || '').trim();
  const note = lower(tag.note || '');
  const labels = (tag.labels || []).map(lower);
  const tokens = [...words(tag.text), ...words(tag.negative)];
  // 0 精准按词条 / 显示名；1 词条前缀；2 整段开头；3 说明或标签；4 其它包含命中。
  if (name === q || tokens.includes(q)) return 0;
  if (name.startsWith(q) || tokens.some(item => item.startsWith(q))) return 1;
  if (lower(tag.text || '').startsWith(q)) return 2;
  if (name.includes(q) || note.includes(q) || labels.some(item => item.includes(q))) return 3;
  return 4;
}

/** 词库里命中的词条：按词条/显示名命中优先，整串卡也能按串内某个词被搜到。 */
export function librarySuggestions(groups: Groups, sections: Section[], query: string, limit = 6): TagSuggestion[] {
  const q = lower(query).trim();
  if (!q) return [];
  const hits: Array<TagSuggestion & { score: number; length: number }> = [];
  const seen = new Set<string>();
  for (const [group, data] of Object.entries(groups)) {
    if (group === MERGE_GROUP) continue;
    for (const tag of data.tags || []) {
      const text = String(tag?.text || '');
      if (!text.trim() || !matchesTag(tag, q)) continue;
      const key = `${group}\u0000${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({
        key, text: formatTag(groups, group, tag), title: String(tag.display_name || '').trim(),
        note: String(tag.note || ''), from: groupFullPath(groups, sections, group),
        kind: 'library', tone: catClass(group),
        score: relevance(tag, q), length: text.length
      });
    }
  }
  return hits.sort((a, b) => a.score - b.score || a.length - b.length).slice(0, limit);
}

/** 词典命中：主进程已经排好序，这里只做形状转换。 */
export function dictSuggestions(items: DictItem[], limit = 6): TagSuggestion[] {
  return (Array.isArray(items) ? items : []).slice(0, limit)
    .filter(item => String(item?.tag || '').trim())
    .map(item => ({
      key: `dict\u0000${item.tag}`,
      text: String(item.tag),
      note: String(item.zh || ''),
      from: String(item.cat || ''),
      kind: 'dict', tone: ''
    }));
}

/** 词库命中优先：自己的词条带权重与前缀，比裸 tag 更该先被选到；词典再补空缺。 */
export function mergeSuggestions(library: TagSuggestion[], dict: TagSuggestion[], limit = 9): TagSuggestion[] {
  const seen = new Set(library.map(item => lower(item.text)));
  const out = [...library];
  for (const item of dict) {
    const text = lower(item.text);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(item);
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/** 词典检索的最低输入：中文一两个字就有意义，英文至少两个字符，避免每个字母都扫一遍 5 万条。 */
export function dictQueryReady(token: string): boolean {
  const q = String(token || '').trim();
  if (!q) return false;
  return /[\u4e00-\u9fa5]/.test(q) ? q.length >= 1 : q.length >= 2;
}
