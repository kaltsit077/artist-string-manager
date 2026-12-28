// 词库状态中枢：所有写操作都先改内存副本 → 立即 setState → 再走 groups:save 落盘，
// 与旧版「先本地渲染、后持久化」的顺序一致，避免每次点击都等 IPC 往返。
// 数据形状不做转换：groups 就是 data/artist_group_tags.json 的对象。

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode
} from 'react';
import { getApi } from '../lib/api';
import { clearThumb, invalidateList } from '../lib/thumbs';
import { groupLabel, isDescendantGroup, dedupeTags, dissolveGroup as planDissolve, groupSubtree, tagIndexOf, removeTagsByIdentity } from '../lib/domain';
import { applyConflictDecisions, makeIncomingTag, splitIncoming, type ConflictDecision, type IncomingTag, type TagConflict } from '../lib/tag-conflict';
import { TagConflictDialog } from '../components/library/TagConflictDialog';
import type { ComboRecord, Entry, Groups, Section, Tag } from '../types';
import { COMIC_GROUP, COMIC_PRESETS } from '../lib/comic-presets';

type PersistOptions = { persist?: boolean };

type LibraryContextValue = {
  ready: boolean;
  groups: Groups;
  sections: Section[];
  current: string | null;
  history: ComboRecord[];
  items: Entry[];
  separator: string;
  selecting: boolean;
  selected: Set<string>;
  toastMessage: string;
  setCurrent: (name: string) => void;
  setSeparator: (value: string) => void;
  setSelecting: (value: boolean) => void;
  toast: (message: string) => void;
  copyText: (text: string, message?: string) => Promise<boolean>;
  reload: () => Promise<void>;
  /** 窗口重新聚焦时的兜底同步：先比 data:stamp，词库文件没变就不重读 snapshot。 */
  reloadIfChanged: () => Promise<void>;
  mutate: (fn: (draft: Groups) => void, options?: PersistOptions) => Promise<void>;
  createGroup: (key: string, group: GroupInit) => Promise<boolean>;
  renameGroup: (from: string, to: string) => Promise<boolean>;
  deleteGroup: (name: string) => Promise<boolean>;
  // 解散子文件夹：内容上浮到父级（同名按信息全的保留），图片目录一起归位，壳删除。
  dissolveGroup: (name: string) => Promise<boolean>;
  moveGroup: (source: string, target: string | null) => Promise<boolean>;
  assignSection: (name: string, sectionKey: string) => Promise<void>;
  saveSections: (next: Section[]) => Promise<boolean>;
  importImages: (entry: Entry) => Promise<void>;
  clearTagImages: (entry: Entry) => Promise<void>;
  /** 统一的词条入库：同组重名不静默跳过，弹冲突窗口逐条决定保留哪一个。 */
  commitTagEntries: (entries: IncomingTag[]) => Promise<{ added: number; conflicts: TagConflict[] }>;
  /** 供走主进程 prompt:commit 的入口交回冲突列表，共用同一个冲突窗口。 */
  askTagConflicts: (conflicts: TagConflict[]) => Promise<ConflictDecision[]>;
  setPreviewImage: (entry: Entry, file: string) => Promise<void>;
  importPreviewImages: (entry: Entry) => Promise<void>;
  importHistoryPreview: (entry: Entry, source: string) => Promise<void>;
  moveEntries: (entries: Entry[], target: string, copy: boolean) => Promise<void>;
  removeEntries: (entries: Entry[]) => Promise<void>;
  dedupeGroup: (name: string) => Promise<{ removed: number; orphanFolders: string[] }>;
  toggleFavorite: (entry: Entry) => Promise<void>;
  bumpUses: (entry: Entry) => void;
  addCombo: (entry: Entry) => void;
  removeComboAt: (index: number) => void;
  clearCombo: () => void;
  moveCombo: (from: number, to: number) => void;
  setComboItems: (items: Entry[]) => void;
  addHistory: (record: ComboRecord) => Promise<void>;
  deleteHistory: (record: ComboRecord) => Promise<void>;
  toggleSelected: (entry: Entry) => void;
  clearSelected: () => void;
  pushUndo: (label: string, run: () => Promise<void>) => void;
  undoLast: () => Promise<void>;
  undoLabel: string;
};

export type GroupInit = Partial<{
  prefix: string; suffix: string; sort_mode: string; section: string; parent: string; label: string; layout: 'cards' | 'compact';
  tags: Tag[];
}>;

const LibraryContext = createContext<LibraryContextValue | null>(null);

export function entryKey(entry: Entry): string {
  // 下标参与 key：同组同名词条必须能分别选中、分别删除。
  return `${entry.group}\u0000${entry.tag?.text || ''}\u0000${entry.index ?? ''}`;
}

export function useLibrary(): LibraryContextValue {
  const value = useContext(LibraryContext);
  if (!value) throw new Error('useLibrary 必须在 LibraryProvider 内使用');
  return value;
}

export function LibraryProvider({ children }: { children: ReactNode }) {
  const api = getApi();
  const [ready, setReady] = useState(false);
  const [groups, setGroups] = useState<Groups>({});
  const [sections, setSections] = useState<Section[]>([]);
  const [current, setCurrentState] = useState<string | null>(null);
  const [history, setHistory] = useState<ComboRecord[]>([]);
  const [items, setItems] = useState<Entry[]>([]);
  const [separator, setSeparator] = useState(', ');
  const [selecting, setSelectingState] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [toastMessage, setToastMessage] = useState('');
  const [undoStack, setUndoStack] = useState<Array<{ label: string; run: () => Promise<void> }>>([]);
  const [conflictState, setConflictState] = useState<{
    conflicts: TagConflict[];
    resolve: (decisions: ConflictDecision[]) => void;
  } | null>(null);

  const groupsRef = useRef<Groups>({});
  const sectionsRef = useRef<Section[]>([]);
  const toastTimer = useRef<number | undefined>(undefined);

  const applyGroups = useCallback((next: Groups) => {
    groupsRef.current = next;
    setGroups(next);
  }, []);
  const applySections = useCallback((next: Section[]) => {
    sectionsRef.current = next;
    setSections(next);
  }, []);

  const toast = useCallback((message: string) => {
    setToastMessage(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToastMessage(''), 2800);
  }, []);

  const pickDefaultGroup = useCallback((next: Groups) => {
    if (next['整合串']) return '整合串';
    const keys = Object.keys(next);
    return keys.find(key => (next[key]?.tags || []).length)
      || keys.find(key => !Object.values(next).some(g => g?.parent === key))
      || keys[0] || null;
  }, []);

  const stampRef = useRef('');
  const reloadCheckRef = useRef(0);

  const load = useCallback(async () => {
    if (!api) return;
    try {
      const readStamp = typeof api.libraryStamp === 'function' ? api.libraryStamp().catch(() => '') : Promise.resolve('');
      const [stamp, snap, hist] = await Promise.all([readStamp, api.snapshot(), api.loadHistory().catch(() => [])]);
      if (snap?.groups) {
        applyGroups(snap.groups);
        applySections(snap.sections || []);
        setCurrentState(prev => (prev && snap.groups[prev] ? prev : pickDefaultGroup(snap.groups)));
      }
      if (stamp) stampRef.current = stamp;
      setHistory(Array.isArray(hist) ? hist : []);
      setReady(true);
    } catch (e: any) {
      toast(`读取词库失败：${e?.message || e}`);
    }
  }, [api, applyGroups, applySections, pickDefaultGroup, toast]);

  const reloadIfChanged = useCallback(async () => {
    if (!api) return;
    const now = Date.now();
    if (now - reloadCheckRef.current < 800) return;
    reloadCheckRef.current = now;
    try {
      const stamp = typeof api.libraryStamp === 'function' ? await api.libraryStamp() : '';
      if (stamp && stamp === stampRef.current) return;
      await load();
    } catch { /* 校验失败保留当前数据，下次聚焦再试 */ }
  }, [api, load]);

  useEffect(() => { void load(); }, [load]);

  // 主窗与词库小窗共用同一份 groups：对方写盘后主进程会推 library:changed，
  // 这里静默重读，避免两边各拿旧副本互相覆盖。写方自己不会收到（主进程排除 sender）。
  useEffect(() => {
    if (!api?.onLibraryChanged) return;
    return api.onLibraryChanged(() => { void load(); });
  }, [api, load]);

  // 阶段 7 去重：复制到剪贴板的「空文本判断 + 失败提示」原本散落在 7 个组件里，收敛到这里。
  const copyText = useCallback(async (text: string, message = '已复制') => {
    if (!text || !String(text).trim()) { toast('没有可复制的内容'); return false; }
    try {
      await api?.copy(String(text));
      toast(message);
      return true;
    } catch (e: any) {
      toast(`复制失败：${e?.message || e}`);
      return false;
    }
  }, [api, toast]);

  const persistGroups = useCallback(async (next: Groups) => {
    applyGroups(next);
    if (!api) return next;
    try {
      const snap = await api.save(next);
      if (snap?.groups) { applyGroups(snap.groups); return snap.groups; }
    } catch (e: any) {
      toast(`保存失败：${e?.message || e}`);
    }
    return next;
  }, [api, applyGroups, toast]);

  const mutate = useCallback(async (fn: (draft: Groups) => void, options: PersistOptions = {}) => {
    const draft = structuredClone(groupsRef.current);
    fn(draft);
    if (options.persist === false) { applyGroups(draft); return; }
    await persistGroups(draft);
  }, [applyGroups, persistGroups]);

  const comicSeeded = useRef(false);
  useEffect(() => {
    if (!ready || comicSeeded.current) return;
    comicSeeded.current = true;
    if (groupsRef.current[COMIC_GROUP]) return;
    void mutate(draft => {
      if (draft[COMIC_GROUP]) return;
      draft[COMIC_GROUP] = {
        layout: 'cards', sort_mode: 'asc',
        tags: COMIC_PRESETS.map(preset => ({
          display_name: preset.name, text: preset.prompt,
          note: preset.panels.map((_, index) => `第${index + 1}格`).join('、')
        }))
      };
    });
  }, [ready, mutate]);

  const setCurrent = useCallback((name: string) => {
    setCurrentState(name);
    setSelected(new Set());
    setSelectingState(false);
  }, []);

  const setSelecting = useCallback((value: boolean) => {
    setSelectingState(value);
    if (!value) setSelected(new Set());
  }, []);

  const reload = useCallback(async () => { await load(); }, [load]);

  const pushUndo = useCallback((label: string, run: () => Promise<void>) => {
    setUndoStack(prev => [...prev.slice(-19), { label, run }]);
  }, []);

  const undoLast = useCallback(async () => {
    const last = undoStack[undoStack.length - 1];
    if (!last) { toast('没有可撤回的操作'); return; }
    setUndoStack(prev => prev.slice(0, -1));
    try { await last.run(); toast(`已撤回：${last.label}`); }
    catch (e: any) { toast(`撤回失败：${e?.message || e}`); }
  }, [toast, undoStack]);

  const createGroup = useCallback(async (key: string, group: GroupInit) => {
    if (!key || groupsRef.current[key]) return false;
    await mutate(draft => {
      draft[key] = { prefix: '', suffix: '', sort_mode: 'asc', dir: '', tags: [], ...group };
    });
    // 只有顶级分组才抢选中：子分组是空壳，切过去会像「父级内容被搬走了」。
    if (!group.parent) setCurrentState(key);
    return true;
  }, [mutate]);

  // 改名/移动都会连带子分组 key 一起改，避免出现 2D/2D/油画 这类拼接坏键。
  const rekeyGroups = useCallback(async (renames: Map<string, string>) => {
    const draft = structuredClone(groupsRef.current);
    const moved: Array<[string, string, Groups[string]]> = [];
    for (const [from, to] of renames) {
      const group = draft[from];
      if (!group) continue;
      delete draft[from];
      draft[to] = group;
      moved.push([from, to, group]);
    }
    for (const [, to, group] of moved) {
      if (to.includes('/')) { group.parent = to.slice(0, to.lastIndexOf('/')); group.label = to.slice(to.lastIndexOf('/') + 1); }
      else { delete group.parent; delete group.label; }
    }
    setItems(prev => prev.map(item => {
      const next = renames.get(item.group);
      return next ? { ...item, group: next } : item;
    }));
    await persistGroups(draft);
    return moved;
  }, [persistGroups]);

  const renameGroup = useCallback(async (from: string, to: string) => {
    if (!from || !to || from === to || !groupsRef.current[from]) return false;
    if (groupsRef.current[to]) { toast('分组名重复'); return false; }
    const renames = new Map<string, string>([[from, to]]);
    for (const key of Object.keys(groupsRef.current)) {
      if (key.startsWith(`${from}/`)) renames.set(key, to + key.slice(from.length));
    }
    for (const target of renames.values()) {
      if (groupsRef.current[target] && !renames.has(target)) { toast(`目标分组「${target}」已存在`); return false; }
    }
    await rekeyGroups(renames);
    setCurrentState(prev => (prev && renames.has(prev) ? renames.get(prev)! : prev));
    return true;
  }, [rekeyGroups, toast]);

  const moveGroup = useCallback(async (source: string, target: string | null) => {
    if (!source || !groupsRef.current[source]) return false;
    if (target && (target === source || isDescendantGroup(groupsRef.current, target, source))) {
      toast('不能移动到自己的子分组里');
      return false;
    }
    const label = source.split('/').pop() || source;
    const nextKey = target ? `${target}/${label}` : label;
    if (nextKey === source) return false;
    if (groupsRef.current[nextKey] && !nextKey.startsWith(`${source}/`)) { toast(`目标下已经有「${label}」`); return false; }
    const renames = new Map<string, string>([[source, nextKey]]);
    for (const key of Object.keys(groupsRef.current)) {
      if (key.startsWith(`${source}/`)) renames.set(key, nextKey + key.slice(source.length));
    }
    const before = structuredClone(groupsRef.current);
    await rekeyGroups(renames);
    setCurrentState(nextKey);
    pushUndo(`移动分组「${groupLabel(groupsRef.current, nextKey)}」`, async () => {
      const reverse = new Map<string, string>();
      for (const [from, to] of renames) reverse.set(to, from);
      applyGroups(before);
      setItems(prev => prev.map(item => {
        const next = reverse.get(item.group);
        return next ? { ...item, group: next } : item;
      }));
      await persistGroups(before);
      setCurrentState(source);
    });
    toast(`已把「${label}」移到${target ? '「' + target + '」下' : '顶级'}`);
    return true;
  }, [applyGroups, persistGroups, pushUndo, rekeyGroups, toast]);

  const deleteGroup = useCallback(async (name: string) => {
    if (!name || !groupsRef.current[name] || !api) return false;
    const names = [name, ...Object.keys(groupsRef.current).filter(key => key.startsWith(`${name}/`))];
    const backup: Groups = {};
    for (const key of names) backup[key] = structuredClone(groupsRef.current[key]);
    const trashed: Array<{ dir: string; trash: string }> = [];
    for (const key of names) {
      try {
        const result = await api.deleteGroup(key);
        if (result?.trash) trashed.push({ dir: backup[key]?.dir || '', trash: result.trash });
      } catch (e: any) { toast(`删除「${key}」失败：${e?.message || e}`); }
    }
    const draft = structuredClone(groupsRef.current);
    for (const key of names) delete draft[key];
    const removedEntries: Entry[] = [];
    setItems(prev => prev.filter(item => { const keep = !names.includes(item.group); if (!keep) removedEntries.push(item); return keep; }));
    await persistGroups(draft);
    setCurrentState(prev => (prev && names.includes(prev) ? pickDefaultGroup(draft) : prev));
    pushUndo(`删除分组「${name}」`, async () => {
      const restored = structuredClone(groupsRef.current);
      for (const [key, group] of Object.entries(backup)) restored[key] = group;
      for (const item of trashed) {
        // 还原图片目录：回收站文件名带时间戳，必须回到原来 images/<dir> 才算真正恢复。
        if (!item.dir) continue;
        try { await api.trashRestore(item.trash, `images/${item.dir}`); } catch { /* 图片恢复失败不阻塞数据恢复 */ }
      }
      await persistGroups(restored);
      setCurrentState(name);
    });
    return true;
  }, [api, persistGroups, pickDefaultGroup, pushUndo, toast]);

  // 解散子文件夹：自身与全部后代的词条上浮到父级，图片目录跟着归位，只删空壳。
  // 与 deleteGroup 的分工：后者连内容一起删（进回收站），前者保证内容不丢。
  const dissolveGroup = useCallback(async (name: string) => {
    if (!api || !name) return false;
    const plan = planDissolve(groupsRef.current, name);
    if (!plan) return false;
    const before = structuredClone(groupsRef.current);
    const label = groupLabel(groupsRef.current, name);
    const parentLabel = groupLabel(groupsRef.current, plan.parent);
    // 合并后仍被引用的目录才搬，避免给「被并掉的同名副本」搬出一个没人用的目录。
    const used = new Set(plan.tags.map(tag => tag.folder || ''));
    const moves = plan.folders.filter(folder => used.has(folder)).map(rel => ({ rel, target: plan.parent }));
    const moved = new Map<string, string>();
    if (moves.length) {
      try {
        for (const item of await api.moveImagesMany(moves)) {
          if (item?.rel && item?.moved && item.moved !== item.rel) moved.set(item.rel, item.moved);
        }
      } catch { /* 搬图失败保留原路径，图片仍在磁盘上，不影响显示 */ }
    }
    const draft = structuredClone(groupsRef.current);
    draft[plan.parent].tags = plan.tags.map(tag => {
      const next = moved.get(tag.folder || '');
      return next ? { ...tag, folder: next } : tag;
    });
    for (const key of groupSubtree(draft, name)) delete draft[key];
    await persistGroups(draft);
    setCurrentState(plan.parent);
    pushUndo(`解散文件夹「${label}」`, async () => {
      // 先恢复分组并落盘：主进程的 groups 只在 groups:save 时更新，
      // 不先保存的话 moveImages 找不到目标文件夹，会把图片留在父级目录。
      const restored = structuredClone(before);
      applyGroups(restored);
      await persistGroups(restored);
      if (moved.size) {
        try {
          const back = await api.moveImagesMany([...moved.entries()].map(([, next]) => ({ rel: next, target: name })));
          const paths = new Map<string, string>();
          for (const item of back) if (item?.rel && item?.moved) paths.set(item.rel, item.moved);
          // 搬回时目录名可能被占用（会加 _2 后缀），按实际路径回写 folder，保证词条与图片对得上。
          for (const group of Object.values(restored)) {
            for (const tag of group.tags || []) {
              const next = paths.get(tag.folder || '');
              if (next) tag.folder = next;
            }
          }
          await persistGroups(restored);
        } catch { /* 搬图失败：folder 保持原值，图片仍在磁盘上 */ }
      }
      setCurrentState(name);
    });
    toast(`已把「${label}」的 ${plan.incoming} 条并入「${parentLabel}」${plan.merged ? `，合并同名 ${plan.merged} 条` : ''}`);
    return true;
  }, [api, applyGroups, persistGroups, pushUndo, toast]);

  const assignSection = useCallback(async (name: string, sectionKey: string) => {
    await mutate(draft => {
      const group = draft[name];
      if (!group || group.parent) return;
      if (sectionKey) group.section = sectionKey;
      else delete group.section;
    });
  }, [mutate]);

  const saveSections = useCallback(async (next: Section[]) => {
    if (!api) return false;
    const clean: Section[] = [];
    const seen = new Set<string>();
    for (const item of next) {
      const label = String(item.label || '').trim();
      if (!label || seen.has(label)) continue;
      seen.add(label);
      clean.push({ key: item.key, label });
    }
    if (!clean.length) { toast('至少保留一个目录'); return false; }
    try {
      const before = sectionsRef.current;
      const snap = await api.saveSections(clean);
      const saved = snap?.sections || clean;
      const removed = before.filter(s => !saved.some(n => n.key === s.key)).map(s => s.key);
      applySections(saved);
      if (removed.length) {
        const draft = structuredClone(groupsRef.current);
        for (const group of Object.values(draft)) if (group.section && removed.includes(group.section)) delete group.section;
        await persistGroups(draft);
      }
      toast(`已保存 ${saved.length} 个目录`);
      return true;
    } catch (e: any) {
      toast(`保存目录失败：${e?.message || e}`);
      return false;
    }
  }, [api, applySections, persistGroups, toast]);

  const importImages = useCallback(async (entry: Entry) => {
    if (!api) return;
    const files = await api.pickImages(true);
    if (!files?.length) return;
    const result = await api.importImages(entry.group, entry.tag, files);
    await mutate(draft => {
      const list = draft[entry.group]?.tags || [];
      const at = tagIndexOf(list, entry);
      if (at >= 0) list[at].folder = result.folder;
    });
    toast(`已导入 ${result.count} 张图片`);
  }, [api, mutate, toast]);

  const clearTagImages = useCallback(async (entry: Entry) => {
    if (!api) return;
    await api.clearImages(entry.tag.folder || '');
    await mutate(draft => {
      const list = draft[entry.group]?.tags || [];
      const at = tagIndexOf(list, entry);
      if (at >= 0) list[at].folder = '';
    });
    clearThumb(entry.tag.folder);
    toast('已清除图片');
  }, [api, mutate, toast]);

  // ===== 入库重名冲突：四个入口共用一个窗口、一份写回规则 =====
  const askTagConflicts = useCallback((conflicts: TagConflict[]) => {
    if (!conflicts.length) return Promise.resolve<ConflictDecision[]>([]);
    return new Promise<ConflictDecision[]>(resolve => setConflictState({ conflicts, resolve }));
  }, []);

  const finishConflicts = useCallback(async (decisions: ConflictDecision[]) => {
    const current = conflictState;
    setConflictState(null);
    if (!current) return;
    let changed = 0;
    await mutate(draft => { changed = applyConflictDecisions(draft, decisions); });
    if (changed) toast(`已按选择处理 ${changed} 条重名词条`);
    current.resolve(decisions);
  }, [conflictState, mutate, toast]);

  const cancelConflicts = useCallback(() => {
    const current = conflictState;
    setConflictState(null);
    current?.resolve([]);
  }, [conflictState]);

  const commitTagEntries = useCallback(async (entries: IncomingTag[]) => {
    const { clean, conflicts } = splitIncoming(groupsRef.current, entries);
    if (clean.length) {
      await mutate(draft => {
        for (const item of clean) {
          const target = draft[item.group];
          if (!target) continue;
          target.tags = target.tags || [];
          target.tags.push(makeIncomingTag(item));
        }
      });
    }
    if (conflicts.length) await askTagConflicts(conflicts);
    return { added: clean.length, conflicts };
  }, [askTagConflicts, mutate]);

  // 把词条目录里已有的某张图设为首选预览（写 preview_file + 失效缩略图缓存）。
  const setPreviewImage = useCallback(async (entry: Entry, file: string) => {
    if (!api) return;
    await api.setPreviewImage(entry.tag.folder || '', file);
    await mutate(draft => {
      const list = draft[entry.group]?.tags || [];
      const at = tagIndexOf(list, entry);
      if (at >= 0) list[at].preview_file = file;
    });
    clearThumb(entry.tag.folder, file);
    invalidateList(entry.tag.folder);
    toast(`预览图已设为 ${file}`);
  }, [api, mutate, toast]);

  // 把已拿到的图片路径导入词条目录并设为首选预览；磁盘选择与历史生成共用这一段。
  const importPreviewFrom = useCallback(async (entry: Entry, files: string[], source: string) => {
    if (!api || !files?.length) return;
    const result = await api.importImages(entry.group, entry.tag, files);
    if (!result.files?.length) { toast('没有可导入的图片'); return; }
    await api.setPreviewImage(result.folder, result.files[0]);
    await mutate(draft => {
      const list = draft[entry.group]?.tags || [];
      const at = tagIndexOf(list, entry);
      if (at >= 0) {
        list[at].folder = result.folder;
        list[at].preview_file = result.files[0];
      }
    });
    clearThumb(result.folder, result.files[0]);
    invalidateList(result.folder);
    toast(`已导入 ${result.count} 张图片，预览图设为 ${result.files[0]}（来源：${source}）`);
  }, [api, mutate, toast]);

  // 从磁盘导入图片并默认把第一张设为首选预览。
  const importPreviewImages = useCallback(async (entry: Entry) => {
    if (!api) return;
    const files = await api.pickImages(true);
    await importPreviewFrom(entry, files, '磁盘');
  }, [api, importPreviewFrom]);

  // 从历史生成里挑一张：图片已经在磁盘上，直接复用导入逻辑复制进词条目录。
  const importHistoryPreview = useCallback(async (entry: Entry, imagePath: string) => {
    await importPreviewFrom(entry, [imagePath], '历史生成');
  }, [importPreviewFrom]);

  const moveEntries = useCallback(async (entries: Entry[], target: string, copy: boolean) => {
    if (!api || !entries.length || !groupsRef.current[target]) return;
    const draft = structuredClone(groupsRef.current);
    for (const entry of entries) {
      const source = draft[entry.group];
      if (!source || entry.group === target) continue;
      const at = tagIndexOf(source.tags || [], entry);
      if (at < 0) continue;
      const tag = source.tags![at];
      if (copy) {
        const cloned: Tag = { ...structuredClone(tag), folder: '' };
        if (tag.folder) cloned.folder = await api.moveImages(tag.folder, target, true);
        draft[target].tags = [...(draft[target].tags || []), cloned];
      } else {
        source.tags = (source.tags || []).filter((_, i) => i !== at);
        if (tag.folder) tag.folder = await api.moveImages(tag.folder, target, false);
        draft[target].tags = [...(draft[target].tags || []), tag];
      }
    }
    await persistGroups(draft);
    toast(`${copy ? '已复制' : '已移动'} ${entries.length} 条到「${target}」`);
  }, [api, persistGroups, toast]);

  // 精确删除：只删选中的那条（下标身份），同组同名的其他副本保持不动，图片只清自己的目录。
  const removeEntries = useCallback(async (entries: Entry[]) => {
    if (!api || !entries.length) return;
    const draft = structuredClone(groupsRef.current);
    const byGroup = new Map<string, Entry[]>();
    for (const entry of entries) {
      const list = byGroup.get(entry.group);
      if (list) list.push(entry); else byGroup.set(entry.group, [entry]);
    }
    const removedTags: Tag[] = [];
    for (const [group, list] of byGroup) {
      const target = draft[group];
      if (!target) continue;
      const result = removeTagsByIdentity(target.tags || [], list);
      target.tags = result.tags;
      removedTags.push(...result.removed);
    }
    const keys = new Set(entries.map(entryKey));
    setItems(prev => prev.filter(item => !keys.has(entryKey(item))));
    // 删除后同组下标会整体前移，旧的选择键全部失效，直接清空避免选中错行。
    setSelected(new Set());
    await persistGroups(draft);
    for (const tag of removedTags) {
      if (tag.folder) { try { await api.clearImages(tag.folder); } catch { /* 图片已不存在 */ } }
    }
    toast(`已删除 ${removedTags.length} 条记录`);
  }, [api, persistGroups, toast]);

  // 组内去重：合并同名副本，保留信息最全的一条；只保留一条，不会连带删掉别的词条。
  const dedupeGroup = useCallback(async (name: string) => {
    if (!api || !groupsRef.current[name]) return { removed: 0, orphanFolders: [] as string[] };
    const before = structuredClone(groupsRef.current);
    const draft = structuredClone(groupsRef.current);
    const result = dedupeTags(draft[name].tags || []);
    if (!result.removed.length) { toast('这个分组没有重复词条'); return { removed: 0, orphanFolders: [] as string[] }; }
    draft[name].tags = result.tags;
    setSelected(new Set());
    await persistGroups(draft);
    pushUndo(`清理「${name}」重复词条`, async () => { await persistGroups(before); });
    const extra = result.orphanFolders.length ? `；${result.orphanFolders.length} 个图片目录仍留在磁盘` : '';
    toast(`已合并 ${result.removed.length} 条重复词条${extra}`);
    return { removed: result.removed.length, orphanFolders: result.orphanFolders };
  }, [api, persistGroups, pushUndo, toast]);

  const toggleFavorite = useCallback(async (entry: Entry) => {
    await mutate(draft => {
      const list = draft[entry.group]?.tags || [];
      const at = tagIndexOf(list, entry);
      if (at >= 0) list[at].favorite = !list[at].favorite;
    });
  }, [mutate]);

  const bumpUses = useCallback((entry: Entry) => {
    const draft = structuredClone(groupsRef.current);
    const list = draft[entry.group]?.tags || [];
    const at = tagIndexOf(list, entry);
    if (at < 0) return;
    list[at].uses = (Number(list[at].uses) || 0) + 1;
    applyGroups(draft);
    if (api) api.save(draft).catch(() => { /* 使用次数失败不影响主流程 */ });
  }, [api, applyGroups]);

  const addCombo = useCallback((entry: Entry) => {
    setItems(prev => {
      if (prev.some(item => item.group === entry.group && item.tag.text === entry.tag.text)) {
        toast('已经在组合里');
        return prev;
      }
      return [...prev, entry];
    });
    bumpUses(entry);
  }, [bumpUses, toast]);

  const removeComboAt = useCallback((index: number) => {
    setItems(prev => prev.filter((_, i) => i !== index));
  }, []);

  const clearCombo = useCallback(() => setItems([]), []);

  const moveCombo = useCallback((from: number, to: number) => {
    setItems(prev => {
      if (from === to || from < 0 || to < 0 || from >= prev.length || to >= prev.length) return prev;
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }, []);

  const addHistory = useCallback(async (record: ComboRecord) => {
    const next = [...history, record];
    setHistory(next);
    try { await api?.saveHistory(next); } catch (e: any) { toast(`保存组合记录失败：${e?.message || e}`); }
  }, [api, history, toast]);

  const deleteHistory = useCallback(async (record: ComboRecord) => {
    const next = history.filter(item => item !== record);
    setHistory(next);
    try { await api?.saveHistory(next); } catch { /* 忽略 */ }
  }, [api, history]);

  const toggleSelected = useCallback((entry: Entry) => {
    const key = entryKey(entry);
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);

  const clearSelected = useCallback(() => setSelected(new Set()), []);

  const value = useMemo<LibraryContextValue>(() => ({
    ready, groups, sections, current, history, items, separator, selecting, selected, toastMessage,
    setCurrent, setSeparator, setSelecting, toast, copyText, reload, reloadIfChanged, mutate,
    createGroup, renameGroup, deleteGroup, dissolveGroup, moveGroup, assignSection, saveSections,
    importImages, clearTagImages, commitTagEntries, askTagConflicts, setPreviewImage, importPreviewImages, importHistoryPreview, moveEntries, removeEntries, dedupeGroup, toggleFavorite, bumpUses,
    addCombo, removeComboAt, clearCombo, moveCombo, setComboItems: setItems,
    addHistory, deleteHistory, toggleSelected, clearSelected,
    pushUndo, undoLast, undoLabel: undoStack[undoStack.length - 1]?.label || ''
  }), [
    ready, groups, sections, current, history, items, separator, selecting, selected, toastMessage,
    setCurrent, setSeparator, setSelecting, toast, copyText, reload, reloadIfChanged, mutate,
    createGroup, renameGroup, deleteGroup, dissolveGroup, moveGroup, assignSection, saveSections,
    importImages, clearTagImages, commitTagEntries, askTagConflicts, setPreviewImage, importPreviewImages, importHistoryPreview, moveEntries, removeEntries, dedupeGroup, toggleFavorite, bumpUses,
    addCombo, removeComboAt, clearCombo, moveCombo,
    addHistory, deleteHistory, toggleSelected, clearSelected, pushUndo, undoLast, undoStack
  ]);

  return (
    <LibraryContext.Provider value={value}>
      {children}
      <TagConflictDialog
        open={Boolean(conflictState)}
        conflicts={conflictState?.conflicts || []}
        groups={groups}
        sections={sections}
        onClose={cancelConflicts}
        onResolve={decisions => { void finishConflicts(decisions); }}
        onImportImages={entry => { void importImages(entry); }}
        onClearImages={entry => { void clearTagImages(entry); }}
      />
    </LibraryContext.Provider>
  );
}

export function useSnapshotInfo(): { rootDir: string } {
  const [rootDir, setRootDir] = useState('');
  useEffect(() => {
    getApi()?.snapshot().then(snap => setRootDir(snap?.rootDir || '')).catch(() => { /* 忽略 */ });
  }, []);
  return { rootDir };
}
