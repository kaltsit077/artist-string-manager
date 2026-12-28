// 词库入库重名冲突：判定、合并与写回的唯一实现。
// 四个入库入口（生图页添加/分段存词库、词库页批量添加、词典加入、导入提示词）共用这一份规则。

import { normKey } from './domain';
import type { Groups, Tag } from '../types';

export type IncomingTag = {
  group: string;
  text: string;
  weight?: number;
  display_name?: string;
  note?: string;
  labels?: string[];
  link?: string;
  negative?: string;
};

export type TagConflict = {
  /** 同组同规范名的冲突只列一次：group + normKey(text) */
  key: string;
  group: string;
  existingIndex: number;
  existing: Tag;
  incoming: IncomingTag;
};

export type ConflictDecision = {
  key: string;
  action: 'keep-new' | 'keep-old' | 'edit-old';
  conflict: TagConflict;
  /** action === 'edit-old' 时，用户在冲突窗口里编辑后的词库词条 */
  edited?: Tag;
};

/** 构造一条待入库词条（字段齐全，供直接 push 到 group.tags）。 */
export function makeIncomingTag(item: IncomingTag): Tag {
  const tag: Tag = {
    text: item.text,
    weight: item.weight ?? 1,
    link: item.link || '',
    folder: '',
    display_name: item.display_name || '',
    labels: item.labels || [],
    note: item.note || '',
    uses: 0,
    favorite: false
  };
  if (item.negative) tag.negative = item.negative;
  return tag;
}

/** 按同组规范化文本拆成「可直接写入」与「与词库重名」两拨；同批内重复文本只报一次冲突。 */
export function splitIncoming(groups: Groups, incoming: IncomingTag[]): { clean: IncomingTag[]; conflicts: TagConflict[] } {
  const clean: IncomingTag[] = [];
  const conflicts: TagConflict[] = [];
  const seenConflict = new Set<string>();
  for (const item of incoming) {
    const text = String(item.text || '').trim();
    if (!text || !groups[item.group]) continue;
    const key = `${item.group}\u0000${normKey(text)}`;
    const tags = groups[item.group]?.tags || [];
    const at = tags.findIndex(tag => normKey(tag.text) === normKey(text));
    if (at >= 0) {
      if (seenConflict.has(key)) continue;
      seenConflict.add(key);
      conflicts.push({ key, group: item.group, existingIndex: at, existing: tags[at], incoming: { ...item, text } });
    } else clean.push({ ...item, text });
  }
  return { clean, conflicts };
}

/** 「保留新来的」：新文本/权重覆盖，旧词条的配图、收藏、使用次数、中文说明等已填资料保留。 */
export function mergeKeepNew(existing: Tag, incoming: IncomingTag): Tag {
  const next: Tag = {
    ...existing,
    text: incoming.text,
    weight: incoming.weight ?? existing.weight ?? 1,
    display_name: incoming.display_name || existing.display_name || '',
    note: existing.note || incoming.note || '',
    link: existing.link || incoming.link || ''
  };
  const labels = [...new Set([...(existing.labels || []), ...(incoming.labels || [])])];
  if (labels.length) next.labels = labels; else delete next.labels;
  const negative = existing.negative || incoming.negative || '';
  if (negative) next.negative = negative; else delete next.negative;
  return next;
}

/** 把冲突决定一次性写回 draft；下标失效时退回按规范名查找，避免误伤别的词条。 */
export function applyConflictDecisions(draft: Groups, decisions: ConflictDecision[]): number {
  let changed = 0;
  for (const decision of decisions) {
    const { conflict, action } = decision;
    if (action === 'keep-old') continue;
    const tags = draft[conflict.group]?.tags;
    if (!tags) continue;
    const key = normKey(conflict.incoming.text);
    let at = conflict.existingIndex;
    if (at < 0 || at >= tags.length || normKey(tags[at].text) !== key) {
      at = tags.findIndex(tag => normKey(tag.text) === key);
    }
    if (at < 0) continue;
    const current = tags[at];
    // 配图由 TagImages 自己写盘，冲突窗口的编辑不覆盖 folder，避免两处状态互相抹掉。
    tags[at] = action === 'edit-old' && decision.edited
      ? { ...current, ...decision.edited, folder: current.folder, text: decision.edited.text || current.text }
      : mergeKeepNew(current, conflict.incoming);
    changed++;
  }
  return changed;
}
