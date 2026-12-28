// 词库纯逻辑层：全部函数与旧版 app_electron/renderer.js 中的同名实现等价，
// 只是去掉了 DOM 依赖，便于单测与复用。这里是阶段 6 的唯一算法来源。

import type {
  ComboRecord, DictItem, Entry, Group, Groups, ParsedEntry, Section, SortMode, Tag, VariantRef
} from '../types';

export const MERGE_GROUP = '整合串';
export const UNSECTIONED_KEY = '__unsectioned__';
export const HISTORY_GROUP = '__combo_history__';

const SORT_MODES: SortMode[] = ['asc', 'desc', 'uses', 'fav'];
const SORT_ALIAS: Record<string, SortMode> = {
  manual: 'asc', name_asc: 'asc', name_desc: 'desc', weight_asc: 'asc', weight_desc: 'desc', shuffle: 'asc'
};

const CAT_CLASS: Record<string, string> = {
  '画师': 'artist', '画师/2D': 'artist', '画师/油画': 'artist', '词条': 'other',
  '画质': 'quality', '画风': 'style', '肌肤与材质': 'material', '光影': 'light', '色彩': 'color',
  '人物与角色': 'character', '动作与姿势': 'action', '服装': 'clothing', '表情': 'expression',
  '背景': 'background', '构图与镜头': 'composition', '其他': 'other', '整合串': 'merge'
};

const SECTION_MARKER_TEXT = /^[<＜〈]\s*[^<>＜＞〈〉]{1,24}\s*[>＞〉]$/;

export function num(value: unknown): string {
  const n = Number(value ?? 1);
  return Number.isFinite(n) ? (Math.round(n * 100) / 100).toString() : '1';
}

// 权重统一 clamp 到 [-10, 10]；非法输入回退 1，避免把 NaN 写进 JSON。
export function cleanWeight(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 1;
  return Math.max(-10, Math.min(10, Math.round(n * 100) / 100));
}

export function normKey(text: unknown): string {
  return String(text || '').trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
}

export function isSectionMarkerText(text: unknown): boolean {
  return SECTION_MARKER_TEXT.test(String(text || '').trim());
}

export function tagUses(tag: Tag | undefined | null): number {
  const n = Number(tag && tag.uses);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function catClass(group?: string | null): string {
  return `cat-${CAT_CLASS[group || ''] || 'other'}`;
}

export function normalizeSort(mode: unknown): SortMode {
  const key = String(mode || '');
  if ((SORT_MODES as string[]).includes(key)) return key as SortMode;
  return SORT_ALIAS[key] || 'asc';
}

export function groupLabel(groups: Groups, name: string): string {
  return groups[name]?.label || name;
}

export function isParentGroup(groups: Groups, name: string): boolean {
  return Object.keys(groups).some(key => groups[key]?.parent === name);
}

export function groupTotal(groups: Groups, name: string, seen = new Set<string>()): number {
  const group = groups[name];
  if (!group || seen.has(name)) return 0;
  seen.add(name);
  let total = (group.tags || []).length;
  for (const [key, child] of Object.entries(groups)) {
    if (child?.parent === name) total += groupTotal(groups, key, seen);
  }
  return total;
}

export function topLevelGroups(groups: Groups): string[] {
  return Object.keys(groups).filter(name => {
    const group = groups[name];
    if (!group || name === MERGE_GROUP) return false;
    if (name === group.parent) return false;
    return !group.parent || !groups[group.parent];
  });
}

export function sectionLabel(sections: Section[], key: string): string {
  return sections.find(s => s.key === key)?.label || key || '未归档';
}

export function rootSectionOf(groups: Groups, name: string): string {
  let current = name, guard = 0;
  while (groups[current]?.parent && guard++ < 30) current = groups[current].parent || '';
  return groups[current]?.section || '';
}

export function groupFullPath(groups: Groups, sections: Section[], name: string): string {
  const parts: string[] = [];
  let current = name, guard = 0;
  while (current && groups[current] && guard++ < 30) {
    parts.unshift(groupLabel(groups, current));
    current = groups[current].parent || '';
  }
  const section = rootSectionOf(groups, name);
  if (section) parts.unshift(sectionLabel(sections, section));
  return parts.join(' / ') || groupLabel(groups, name);
}

// 路径提示：只留「目录 / 父分组」，给可搜索下拉当第二行，避免和标题重复。
export function groupPathHint(groups: Groups, sections: Section[], name: string): string {
  const full = groupFullPath(groups, sections, name);
  const label = groupLabel(groups, name);
  const rest = full.endsWith(label) ? full.slice(0, full.length - label.length) : full;
  return rest.replace(/[·/\s]+$/g, '').trim();
}

export function unsectionedGroups(groups: Groups, sections: Section[]): string[] {
  return topLevelGroups(groups).filter(name => {
    const section = groups[name]?.section;
    return !section || !sections.some(s => s.key === section);
  });
}

export type GroupRow = { name: string; label: string; count: number; own: number; depth: number; children: GroupRow[] };

export function groupRow(groups: Groups, name: string, depth = 0): GroupRow {
  const children = Object.keys(groups)
    .filter(key => groups[key]?.parent === name && key !== name)
    .map(key => groupRow(groups, key, depth + 1));
  return {
    name, label: groupLabel(groups, name),
    count: groupTotal(groups, name),
    own: (groups[name]?.tags || []).length,
    children, depth
  };
}

// 目录行：先按 group.section 找顶级根，再按 parent 递归展开。
// 与目录同名的根直接展开子分类，避免多一层同名行（「画师」下直接列 2D / 油画）。
export function folderRows(groups: Groups, sections: Section[], sectionKey: string): GroupRow[] {
  let roots: string[];
  if (sectionKey === UNSECTIONED_KEY) {
    roots = unsectionedGroups(groups, sections);
  } else if (sections.some(s => s.key === sectionKey)) {
    roots = topLevelGroups(groups).filter(name => groups[name]?.section === sectionKey);
  } else {
    return [];
  }
  const rows: GroupRow[] = [];
  for (const name of roots) {
    const children = Object.keys(groups).filter(key => groups[key]?.parent === name && key !== name);
    if (children.length && name === sectionKey) rows.push(...children.map(key => groupRow(groups, key)));
    else rows.push(groupRow(groups, name));
  }
  return rows;
}

// 把树行按深度优先摊平，供下拉选项使用（optgroup 内需要带缩进的选择项）。
export function flattenGroupRows(rows: GroupRow[]): Array<{ name: string; label: string; depth: number }> {
  const out: Array<{ name: string; label: string; depth: number }> = [];
  const walk = (list: GroupRow[], depth: number) => {
    for (const row of list) {
      out.push({ name: row.name, label: row.label, depth });
      if (row.children.length) walk(row.children, depth + 1);
    }
  };
  walk(rows, 0);
  return out;
}

export function folderCount(rows: GroupRow[]): number {
  return rows.reduce((n, row) => n + row.count, 0);
}

export function isDescendantGroup(groups: Groups, name: string, ancestor: string): boolean {
  let current: Group | undefined = groups[name], guard = 0;
  while (current?.parent && guard++ < 20) {
    if (current.parent === ancestor) return true;
    current = groups[current.parent];
  }
  return false;
}

// 选中父分类时聚合自身与所有后代词条，避免父节点看起来是空的。
export function currentEntries(groups: Groups, name: string): Entry[] {
  const group = groups[name];
  if (!group) return [];
  const list: Entry[] = (group.tags || []).map((tag, index) => ({ group: name, tag, index }));
  const walk = (parent: string) => {
    for (const [key, child] of Object.entries(groups)) {
      if (child?.parent !== parent || key === parent) continue;
      (child.tags || []).forEach((tag, index) => list.push({ group: key, tag, index }));
      walk(key);
    }
  };
  walk(name);
  return list;
}

export function allTags(groups: Groups): Entry[] {
  return Object.entries(groups).flatMap(([group, data]) =>
    (data.tags || []).map((tag, index) => ({ group, tag, index })));
}

// 同组同名词条可以并存（旧数据、批量粘贴、跨组搬移都会留下副本），
// 因此「是哪一条」只能由下标决定，按 text 反查会把同名兄弟一起误伤。
export function tagIndexOf(tags: Tag[], entry: Pick<Entry, 'tag' | 'index'> | Tag): number {
  const list = tags || [];
  const text = normKey((entry as Entry).tag ? (entry as Entry).tag.text : (entry as Tag).text);
  const at = typeof (entry as Entry).index === 'number' ? (entry as Entry).index as number : -1;
  if (at >= 0 && at < list.length && normKey(list[at]?.text) === text) return at;
  return list.findIndex(tag => normKey(tag.text) === text);
}

// 精确删除：下标命中删下标，下标失效才退回同名第一条；同名的其他词条不动。
export function removeTagsByIdentity(tags: Tag[], targets: Array<Pick<Entry, 'tag' | 'index'>>): { tags: Tag[]; removed: Tag[] } {
  const list = tags || [];
  const drop = new Set<number>();
  for (const target of targets) {
    const at = tagIndexOf(list, target);
    if (at >= 0) drop.add(at);
  }
  const kept: Tag[] = [], removed: Tag[] = [];
  list.forEach((tag, i) => (drop.has(i) ? removed.push(tag) : kept.push(tag)));
  return { tags: kept, removed };
}

// 按规范化文本归并重复项：每组保留信息最全的一条，其余字段合并进来。
export function duplicateGroups(tags: Tag[]): Array<{ key: string; indexes: number[]; text: string }> {
  const buckets = new Map<string, number[]>();
  (tags || []).forEach((tag, i) => {
    const key = normKey(tag.text);
    if (!key) return;
    const list = buckets.get(key);
    if (list) list.push(i); else buckets.set(key, [i]);
  });
  return [...buckets.entries()]
    .filter(([, indexes]) => indexes.length > 1)
    .map(([key, indexes]) => ({ key, indexes, text: String(tags[indexes[0]]?.text || '') }));
}

function tagScore(tag: Tag): number {
  return (tag.folder ? 8 : 0)
    + (tag.preview_file ? 4 : 0)
    + (String(tag.note || '').trim() ? 2 : 0)
    + (tag.display_name ? 1 : 0)
    + (tagUses(tag) ? 1 : 0);
}

// 把 other 的元信息并进 kept：只补空缺，不改已有值；uses 取大、收藏取或。
export function mergeTagInfo(kept: Tag, other: Tag) {
  kept.uses = Math.max(tagUses(kept), tagUses(other));
  kept.favorite = Boolean(kept.favorite || other.favorite);
  if (!String(kept.note || '').trim() && String(other.note || '').trim()) kept.note = other.note;
  if (!kept.display_name && other.display_name) kept.display_name = other.display_name;
  if (!kept.link && other.link) kept.link = other.link;
  if (!kept.folder && other.folder) kept.folder = other.folder;
  if (!kept.preview_file && other.preview_file && other.folder && other.folder === kept.folder) kept.preview_file = other.preview_file;
  const labels = [...(kept.labels || [])];
  for (const label of other.labels || []) if (!labels.includes(label)) labels.push(label);
  if (labels.length) kept.labels = labels;
}

export type DedupeResult = { tags: Tag[]; removed: Tag[]; orphanFolders: string[]; merged: number };

// 组内去重：保留得分最高（有图片 > 有预览 > 有说明）的一条，把其余副本的元信息并进去。
// 被丢弃副本的图片目录不删除，交给调用方提示，避免误删素材。
export function dedupeTags(tags: Tag[]): DedupeResult {
  const list = tags || [];
  const groups = duplicateGroups(list);
  if (!groups.length) return { tags: [...list], removed: [], orphanFolders: [], merged: 0 };
  const dropped = new Set<number>();
  const next = list.map(tag => ({ ...tag }));
  for (const group of groups) {
    const keeper = group.indexes.reduce((best, i) => (tagScore(list[i]) > tagScore(list[best]) ? i : best), group.indexes[0]);
    const kept = next[keeper];
    for (const i of group.indexes) {
      if (i === keeper) continue;
      mergeTagInfo(kept, list[i]);
      dropped.add(i);
    }
  }
  const removed = [...dropped].sort((a, b) => a - b).map(i => list[i]);
  const keptFolders = new Set(next.filter((_, i) => !dropped.has(i)).map(tag => tag.folder || ''));
  const orphanFolders = [...new Set(removed.map(tag => tag.folder || ''))]
    .filter(folder => Boolean(folder) && !keptFolders.has(folder));
  return { tags: next.filter((_, i) => !dropped.has(i)), removed, orphanFolders, merged: removed.length };
}

export type DissolvePlan = {
  parent: string;
  tags: Tag[];
  incoming: number;
  merged: number;
  folders: string[];
};

// 收集某个文件夹及其全部后代的词条（深度优先，父在前、子在后）。
export function collectGroupTags(groups: Groups, name: string, seen = new Set<string>()): Tag[] {
  if (seen.has(name)) return [];
  seen.add(name);
  const out: Tag[] = [...(groups[name]?.tags || [])];
  for (const [key, group] of Object.entries(groups)) {
    if (key === name || group?.parent !== name) continue;
    out.push(...collectGroupTags(groups, key, seen));
  }
  return out;
}

// 整棵子树（含自身），删除/移动时统一处理。
export function groupSubtree(groups: Groups, name: string): string[] {
  const out = [name];
  for (const [key, group] of Object.entries(groups)) {
    if (key === name || group?.parent !== name) continue;
    out.push(...groupSubtree(groups, key));
  }
  return out;
}

// 解散文件夹：自身与全部后代的词条上浮到父级，同名按「保留信息最全」合并（只补空缺）。
// 只算数据、不碰磁盘：folders 交给调用方搬图，搬完再落盘，避免数据先指向旧路径。
export function dissolveGroup(groups: Groups, name: string): DissolvePlan | null {
  const group = groups[name];
  const parent = String(group?.parent || '');
  if (!group || !parent || parent === name || !groups[parent]) return null;
  const incoming = collectGroupTags(groups, name);
  const next = (groups[parent].tags || []).map(tag => ({ ...tag }));
  const index = new Map<string, number>();
  next.forEach((tag, at) => {
    const key = normKey(tag.text);
    if (key && !index.has(key)) index.set(key, at);
  });
  let merged = 0;
  for (const tag of incoming) {
    const key = normKey(tag.text);
    const at = key ? index.get(key) : undefined;
    if (at === undefined) {
      if (key) index.set(key, next.length);
      next.push({ ...tag });
      continue;
    }
    mergeTagInfo(next[at], tag);
    merged++;
  }
  const folders = [...new Set(incoming.map(tag => tag.folder || '').filter(Boolean))];
  return { parent, tags: next, incoming: incoming.length, merged, folders };
}

export function matchesTag(tag: Tag, query: string): boolean {
  const q = query.toLocaleLowerCase();
  // negative 也参与检索：整串卡把选中负面词存这里，漏掉它就会出现
  // 「右键存进去了，但按那段词搜不到」的情况。
  return [tag.text, tag.display_name, tag.negative, tag.link, tag.note, ...(tag.labels || [])]
    .some(value => String(value || '').toLocaleLowerCase().includes(q));
}

export function sortEntries(groups: Groups, items: Entry[], mode: unknown): Entry[] {
  const sort = normalizeSort(mode);
  const copy = [...items];
  const nameOf = (item: Entry) => String(item.tag.display_name || item.tag.text || '').toLocaleLowerCase();
  const byName = (a: Entry, b: Entry) => nameOf(a).localeCompare(nameOf(b), 'zh-Hans-CN');
  const byUses = (a: Entry, b: Entry) => tagUses(b.tag) - tagUses(a.tag);
  if (sort === 'desc') copy.sort((a, b) => byName(b, a));
  else if (sort === 'uses') copy.sort((a, b) => byUses(a, b) || byName(a, b));
  else if (sort === 'fav') {
    const favs = copy.filter(item => Boolean(item.tag.favorite));
    favs.sort((a, b) => byUses(a, b) || byName(a, b));
    return favs;
  } else copy.sort(byName);
  return copy;
}

// 有前后缀的分类（画师串）按 权重+前缀+词条+后缀 输出；其余输出合法 NAI 权重语法。
// 画师词条只存名字本身：分组前缀没带 artist: 时，这里统一补上，避免复制出去缺前缀。
export function formatTag(groups: Groups, group: string, tag: Tag): string {
  const data = groups[group] || {};
  const prefix = (data.prefix || '').replaceAll('：', ':');
  const suffix = (data.suffix || '').replaceAll('：', ':');
  const weight = num(tag.weight);
  let text = tag.text || '';
  if (isArtistGroup(groups, group) && !/artist/i.test(prefix) && !/^\s*artist\s*[:：]/i.test(text)) {
    text = `artist:${text}`;
  }
  if (prefix || suffix) return `${weight}${prefix}${text}${suffix}`;
  return Number(tag.weight ?? 1) === 1 ? text : `${weight}::${text}::`;
}

/**
 * 一条「串」的两段正文：正面（卡自己的 text + 当前选中的画师串）与负面。
 *
 * 整串卡（画师串 / 画面质量 / 整合串）的规范只有这三个字段：
 *   `text` 正面、`negative` 负面、`variants` 可替换的画师串（存引用，不存快照）。
 * 所有出口——复制、应用到生图、变体面板、历史回填——都必须经过这里，
 * 免得每处各拼一套「正面 + 画师串」的顺序。
 */
export function cardParts(tag: Tag | null | undefined, variantText?: string): { positive: string; negative: string } {
  const base = String(tag?.text || '').trim();
  const variant = String(variantText || '').trim();
  return {
    positive: [base, variant].filter(Boolean).join(', '),
    negative: String(tag?.negative || '').trim()
  };
}

/** 卡上是否有需要提示的负向信息：独立负面词，或串内的负权重（labels 里的「含负向」）。 */
export function cardHasNegative(tag: Tag | null | undefined): { negative: boolean; negativeWeight: boolean } {
  return {
    negative: Boolean(String(tag?.negative || '').trim()),
    negativeWeight: (tag?.labels || []).includes('含负向')
  };
}

/**
 * 解析卡片上挂的变体引用：名字先按 display_name 匹配，再退回 text。
 * 引用失效（卡被改名或删掉）时 entry 为 null，面板里标成「已失效」而不是让整行消失。
 */
export function resolveVariants(
  groups: Groups,
  refs?: VariantRef[]
): Array<{ ref: VariantRef; entry: Entry | null; label: string }> {
  if (!Array.isArray(refs) || !refs.length) return [];
  return refs.map(ref => {
    const tags = groups[ref.group]?.tags || [];
    const wanted = String(ref.name || '').trim();
    let at = tags.findIndex(tag => String(tag.display_name || '').trim() === wanted);
    if (at < 0) at = tags.findIndex(tag => String(tag.text || '').trim() === wanted);
    if (at < 0) return { ref, entry: null, label: wanted };
    const tag = tags[at];
    return { ref, entry: { group: ref.group, tag, index: at }, label: tag.display_name?.trim() || tag.text };
  });
}

/**
 * 纯文本判据：一段提示词看起来是不是画师串。只判内容，不问它在哪个分组。
 * 词库卡的一键应用与归档弹层的自动预标共用这一份，避免两处各写一套正则。
 */
export function looksLikeArtistString(text: string): boolean {
  const src = String(text || '');
  if (!src.trim() || /[＜<]/.test(src)) return false;
  const chunks = src.split(/[,\n]+/).map(item => item.trim()).filter(Boolean);
  if (chunks.length < 3) return false;
  const prefixed = chunks.filter(item => /^(?:-?\d+(?:\.\d+)?\s*::\s*)?artist\s*[:：]/i.test(item)).length;
  return prefixed / chunks.length >= 0.6;
}

/** 归档复用：按规范化正文在目标分组里找同内容卡；同组同名词条并存时取下标最小的一条。 */
export function findReusableCard(groups: Groups, group: string, text: string): { group: string; index: number; name: string } | null {
  const key = normKey(text);
  if (!key) return null;
  const tags = groups[group]?.tags || [];
  const at = tags.findIndex(tag => normKey(String(tag.text || '').replace(/^\s*artist\s*[:：]\s*/i, '')) === key
    || normKey(tag.text) === key);
  if (at < 0) return null;
  const tag = tags[at];
  return { group, index: at, name: String(tag.display_name || '').trim() || String(tag.text || '').trim() };
}

export function isArtistGroup(groups: Groups, name: string): boolean {
  const group = groups[name];
  if (!group) return false;
  return String(name).startsWith('画师') || /artist/i.test(group.prefix || '') || /artist/i.test(group.suffix || '');
}

// 可写入的具体分组（整合串与父分类除外）。
export function categoryOptions(groups: Groups): Array<{ key: string; label: string }> {
  return Object.entries(groups)
    .filter(([name, group]) => name !== MERGE_GROUP && name !== group?.parent && !isParentGroup(groups, name))
    .map(([name]) => ({ key: name, label: groupLabel(groups, name) }));
}

/** 分组的顶级目录名：本身没有上级分组时返回自己。 */
export function groupDir(groups: Groups, name: string): string {
  let current = String(name || ''), guard = 0;
  while (guard++ < 30) {
    const parent = String(groups[current]?.parent || '');
    if (!parent || parent === current || !groups[parent]) break;
    current = parent;
  }
  return current;
}

/** 目录下的直接子文件夹，顺序沿用数据里的先后。 */
export function childFolders(groups: Groups, dir: string): Array<{ key: string; label: string }> {
  if (!dir) return [];
  return Object.keys(groups)
    .filter(key => key !== dir && groups[key]?.parent === dir)
    .map(key => ({ key, label: groupLabel(groups, key) }));
}

/**
 * 目录下的全部后代文件夹（任意层级），标签用相对路径拼，三级以上才分得清。
 * 例如「画师」下会给出「2D」「2D / 细分类」两行，值仍是完整分组名。
 */
export function descendantFolders(groups: Groups, dir: string): Array<{ key: string; label: string; depth: number }> {
  if (!dir) return [];
  const out: Array<{ key: string; label: string; depth: number }> = [];
  const seen = new Set<string>([dir]);
  const walk = (parent: string, prefix: string[], depth: number) => {
    for (const key of Object.keys(groups)) {
      const group = groups[key];
      if (!group || key === parent || group.parent !== parent || seen.has(key)) continue;
      seen.add(key);
      const path = [...prefix, groupLabel(groups, key)];
      out.push({ key, label: path.join(' / '), depth });
      walk(key, path, depth + 1);
    }
  };
  walk(dir, [], 1);
  return out;
}

/**
 * 顶级目录选项：写成「目标目录 + 目标文件夹」两段时用。
 * 只作容器的父分组（如「画师」）也列进来，由文件夹那一段展开它的子文件夹。
 */
export function dirOptions(groups: Groups): Array<{ key: string; label: string }> {
  return Object.keys(groups)
    .filter(name => {
      const group = groups[name];
      if (!group || name === MERGE_GROUP) return false;
      const parent = String(group.parent || '');
      return !parent || parent === name || !groups[parent];
    })
    .map(name => ({ key: name, label: groupLabel(groups, name) }));
}

/**
 * 可写入的目标分组清单：全项目「把词条存到哪个分组」只有一个来源。
 *
 * 只列能直接挂词条的那一层（父分组与「整合串」不出现），带完整路径与层级，
 * 让「画师 / 2D / 细分类」这种同名子分组也分得清。排序先按目录顺序、再按路径。
 * 任何「选目标分组」的界面都应从这里取选项，不要再自己拼 dir + folder 两级下拉。
 */
export type GroupTarget = {
  key: string;
  label: string;
  /** 完整路径（含目录），用作提示行与选中后的展示。 */
  path: string;
  /** 去掉自身名字后的父级路径，给可搜索下拉当第二行。 */
  hint: string;
  depth: number;
};

export function groupTargets(groups: Groups, sections: Section[]): GroupTarget[] {
  const order = new Map<string, number>();
  sections.forEach((section, index) => order.set(section.key, index));
  return categoryOptions(groups)
    .map(option => {
      let depth = 0;
      let current = option.key;
      while (groups[current]?.parent && depth < 30) { depth += 1; current = groups[current].parent as string; }
      return {
        key: option.key,
        label: option.label,
        path: groupFullPath(groups, sections, option.key),
        hint: groupPathHint(groups, sections, option.key),
        depth
      };
    })
    .sort((a, b) => {
      const sa = order.get(rootSectionOf(groups, a.key)) ?? 99;
      const sb = order.get(rootSectionOf(groups, b.key)) ?? 99;
      if (sa !== sb) return sa - sb;
      return a.path.localeCompare(b.path, 'zh-Hans-CN');
    });
}

export function pasteModeFor(groups: Groups, name = ''): 'merge' | 'artist' | 'tag' {
  // 整合串、父文件夹都不能直接写词条，按整串处理（旧版也是这么判的）。
  if (!name || name === MERGE_GROUP || isParentGroup(groups, name)) return 'merge';
  return isArtistGroup(groups, name) ? 'artist' : 'tag';
}

// 某种模式可以写入的目标分组：画师模式只列画师分组，其余模式只列非画师分组（对齐旧版 groupTargetOptions）。
export function targetOptionsFor(groups: Groups, mode: string): Array<{ key: string; label: string }> {
  if (mode !== 'artist' && mode !== 'tag') return [];
  return categoryOptions(groups).filter(option =>
    mode === 'artist' ? isArtistGroup(groups, option.key) : !isArtistGroup(groups, option.key));
}

// 默认目标：当前分组可写且类别对得上就用它，否则退回同类第一个可写分组（旧版 defaultTargetFor）。
export function defaultTargetFor(groups: Groups, mode: string, current = ''): string {
  if (mode !== 'artist' && mode !== 'tag') return '';
  const list = targetOptionsFor(groups, mode);
  if (current && list.some(option => option.key === current)) return current;
  return list[0]?.key || '';
}

export type LibraryMatch = { group: string; tag: Tag; entry: ParsedEntry };

// 粘贴匹配：按归一化 key 建索引，词条命中多个分组时优先画师分组。
export function findLibraryMatches(
  groups: Groups,
  entries: ParsedEntry[]
): { matches: LibraryMatch[]; unmatched: ParsedEntry[] } {
  const index = new Map<string, Entry[]>();
  for (const [group, data] of Object.entries(groups)) {
    if (group === MERGE_GROUP) continue;
    for (const tag of data.tags || []) {
      if (isSectionMarkerText(tag.text)) continue;
      const key = normKey(String(tag.text || '').replace(/^artist\s*[:：]\s*/i, ''));
      if (!key) continue;
      if (!index.has(key)) index.set(key, []);
      index.get(key)!.push({ group, tag });
    }
  }
  const matches: LibraryMatch[] = [];
  const unmatched: ParsedEntry[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = normKey(String(entry.text || '').replace(/^artist\s*[:：]\s*/i, ''));
    const hits = index.get(key) || [];
    if (!hits.length) { unmatched.push(entry); continue; }
    const hit = hits.find(item => isArtistGroup(groups, item.group)) || hits[0];
    const id = `${hit.group}\u0000${hit.tag.text}`;
    if (seen.has(id)) continue;
    seen.add(id);
    matches.push({ group: hit.group, tag: hit.tag, entry });
  }
  return { matches, unmatched };
}

export function comboGroupName(groups: Groups, group: string): string {
  return String(group).startsWith('画师') ? '画师' : groupLabel(groups, group);
}

export function comboGroups(items: Entry[]): Array<{ group: string; items: Entry[] }> {
  const order: string[] = [];
  const map = new Map<string, Entry[]>();
  for (const item of items) {
    if (!map.has(item.group)) { map.set(item.group, []); order.push(item.group); }
    map.get(item.group)!.push(item);
  }
  return order.map(group => ({ group, items: map.get(group)! }));
}

// 带 <分类> 段标记的完整输出。
export function comboOutput(groups: Groups, items: Entry[], separator = ', '): string {
  return comboGroups(items)
    .map(({ group, items: list }) =>
      `<${comboGroupName(groups, group)}>\n${list.map(x => formatTag(groups, x.group, x.tag)).join(separator)}`)
    .join('\n');
}

// 送生图时去掉段标记，只留合法 tag。
export function comboPromptText(groups: Groups, items: Entry[], separator = ', '): string {
  return comboGroups(items)
    .map(({ items: list }) => list.map(x => formatTag(groups, x.group, x.tag)).join(separator))
    .join(separator);
}

export function comboRecordText(record: ComboRecord): string {
  return String(record.title || record.text || record.created || '组合记录');
}

export type Block = { cat: string; tags: Array<{ text: string; weight: number; zh: string }> };

export function entryBlocks(entries: ParsedEntry[]): Block[] {
  const blocks: Block[] = [];
  const index = new Map<string, Block>();
  for (const entry of entries) {
    const cat = entry.suggested || '未分类';
    if (!index.has(cat)) {
      const block: Block = { cat, tags: [] };
      index.set(cat, block);
      blocks.push(block);
    }
    index.get(cat)!.tags.push({ text: entry.text, weight: Number(entry.weight ?? 1), zh: entry.zh || '' });
  }
  return blocks;
}

export function blockText(blocks: Block[], separator = ', '): string {
  return blocks
    .flatMap(block => block.tags)
    .map(tag => {
      const weight = Number.isFinite(tag.weight) ? tag.weight : 1;
      return Math.abs(weight - 1) < 0.001 ? tag.text : `${num(weight)}::${tag.text}::`;
    })
    .join(separator);
}

export function blockCount(blocks: Block[]): number {
  return blocks.reduce((n, block) => n + block.tags.length, 0);
}

// 临时组合文本：按勾选顺序拼接，分隔符沿用组合面板设置。
export function tempComboText(picked: DictItem[], separator = ', '): string {
  const sep = String(separator).replaceAll('\\n', '\n');
  return picked.map(item => String(item?.tag || '').trim()).filter(Boolean).join(sep);
}

export function dictResultsToTags(results: DictItem[]): Tag[] {
  const seen = new Set<string>();
  const tags: Tag[] = [];
  for (const item of results) {
    const text = String(item?.tag || '').trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push({
      text, weight: 1, link: '', folder: '', display_name: '',
      labels: [], note: String(item.zh || '').trim(), uses: 0, favorite: false
    });
  }
  return tags;
}

export function breakdownText(groups: Groups, breakdown: Record<string, number> = {}): string {
  return Object.entries(breakdown)
    .map(([group, count]) => `${groupLabel(groups, group)} ${count}`)
    .join('、');
}
