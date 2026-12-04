import { useCallback, useMemo, useState } from 'react';
import { getApi } from '../../lib/api';
import {
  categoryOptions, cleanWeight, comboRecordText, currentEntries, duplicateGroups, formatTag, groupFullPath, groupSubtree,
  groupLabel, HISTORY_GROUP, isArtistGroup, isParentGroup, matchesTag, MERGE_GROUP, num, pasteModeFor,
  sortEntries, tagIndexOf, UNSECTIONED_KEY, type GroupRow
} from '../../lib/domain';
import { clearThumb } from '../../lib/thumbs';
import { useLibrary, entryKey } from '../../store/library';
import type { Entry, Tag } from '../../types';
import { ContextMenu, FormDialog, Modal, type MenuItem } from '../ui/Modal';
import { chooseAction, confirmAction } from '../ui/Confirm';
import { GroupTree, type GroupDragPayload, type TagDragPayload } from './GroupTree';
import { TagCard } from './TagCard';
import { GroupEditor, SectionsManager, TagEditor, TargetPicker } from './Dialogs';
import { BlockEditor } from '../combo/BlockEditor';

type ContextState =
  | { kind: 'tag'; entry: Entry; x: number; y: number }
  | { kind: 'group'; name: string; x: number; y: number }
  | { kind: 'section'; sectionKey: string; x: number; y: number }
  | { kind: 'root'; x: number; y: number }
  | null;

type TargetRequest = { title: string; entries: Entry[]; copy: boolean; groupSource?: string } | null;

// 词库 → 词典的检索请求：画师分组搜作品（可回设预览图），其余词条查词典释义。
export type DictRequest = {
  query: string;
  mode: 'artist' | 'tag';
  source: { group: string; tag: Tag } | null;
};

// 词库主视图：目录树 + 词条卡片 + 搜索 + 批量操作。
export function LibraryView({ onOpenImport, onSearchDict }: { onOpenImport: () => void; onSearchDict: (request: DictRequest) => void }) {
  const lib = useLibrary();
  const api = getApi();
  const { groups, sections, current, items, selecting, selected, separator, toast, mutate } = lib;

  const [query, setQuery] = useState('');
  const [context, setContext] = useState<ContextState>(null);
  const [tagEditor, setTagEditor] = useState<Entry | null>(null);
  const [blockEntry, setBlockEntry] = useState<Entry | null>(null);
  const [groupEditor, setGroupEditor] = useState<{ name: string | null; parent: string | null } | null>(null);
  const [sectionsOpen, setSectionsOpen] = useState(false);
  const [target, setTarget] = useState<TargetRequest>(null);
  const [sectionChange, setSectionChange] = useState<{ open: boolean; name: string }>({ open: false, name: '' });
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchText, setBatchText] = useState('');
  const [retranslate, setRetranslate] = useState<{ group: string; backup: string; notes: Record<string, string> } | null>(null);

  const currentGroup = current ? groups[current] : undefined;
  const sortMode = currentGroup?.sort_mode || 'asc';
  const layout = currentGroup?.layout === 'compact' ? 'compact' : 'cards';
  const favOnly = sortMode === 'fav';
  const search = query.trim().toLocaleLowerCase();

  const sectionsData = useMemo(() => {
    if (!search) {
      if (!current) return [];
      return [{ group: current, items: sortEntries(groups, currentEntries(groups, current), sortMode), history: false }];
    }
    const out: Array<{ group: string; items: Entry[]; history: boolean }> = [];
    for (const [group, data] of Object.entries(groups)) {
      const list = (data.tags || [])
        .map((tag, index) => ({ tag, index }))
        .filter(({ tag }) => matchesTag(tag, search) && (!favOnly || tag.favorite))
        .map(({ tag, index }) => ({ group, tag, index }));
      if (list.length) out.push({ group, items: list, history: false });
    }
    const history = lib.history.filter(record =>
      `${record.title || ''} ${record.text || ''} ${record.created || ''}`.toLocaleLowerCase().includes(search));
    if (history.length) {
      out.push({
        group: HISTORY_GROUP,
        items: history.map(record => ({ group: HISTORY_GROUP, tag: { text: comboRecordText(record) }, record } as any)),
        history: true
      });
    }
    return out;
  }, [groups, current, search, sortMode, favOnly, lib.history]);

  const total = sectionsData.reduce((n, section) => n + section.items.length, 0);
  const selectedEntries = useMemo(
    () => sectionsData.flatMap(section => section.items).filter(entry => selected.has(entryKey(entry))),
    [sectionsData, selected]
  );

  const copyEntry = useCallback((entry: Entry) => {
    void lib.copyText(
      formatTag(groups, entry.group, entry.tag),
      `已复制 ${num(entry.tag.weight)} ${String(entry.tag.text).slice(0, 24)}`
    );
  }, [groups, lib]);

  // 顶栏「复制整组」与右键「复制整组」共用同一实现。
  const copyGroupBy = useCallback((name: string) => {
    const list = currentEntries(groups, name);
    if (!list.length) { toast('该分组没有词条'); return; }
    void lib.copyText(
      list.map(entry => formatTag(groups, entry.group, entry.tag)).join(separator),
      `已复制「${groupLabel(groups, name)}」的 ${list.length} 条词条`
    );
  }, [groups, lib, separator, toast]);

  const saveTag = useCallback(async (entry: Entry, patch: Tag) => {
    // 画师组的 artist: 由分组前缀输出；手动编辑时也不把 artist: 存进词条名。
    const next = isArtistGroup(groups, entry.group)
      ? { ...patch, text: String(patch.text || '').replace(/^\s*artist\s*[:：]\s*/i, '').trim() || patch.text }
      : patch;
    await mutate(draft => {
      const list = draft[entry.group]?.tags || [];
      const at = tagIndexOf(list, entry);
      if (at >= 0) list[at] = next;
    });
    toast('已保存词条');
  }, [groups, mutate, toast]);

  const removeEntries = useCallback(async (entries: Entry[]) => {
    if (!entries.length) return;
    if (entries.length > 1) {
      const ok = await confirmAction({
        title: '删除记录',
        message: `删除这 ${entries.length} 条记录及其图片？`,
        confirmText: '删除',
        danger: true
      });
      if (!ok) return;
    } else {
      const entry = entries[0];
      const siblings = (groups[entry.group]?.tags || [])
        .filter(tag => tag.text.trim().toLowerCase() === entry.tag.text.trim().toLowerCase()).length;
      const extra = siblings > 1 ? `\n\n同组还有 ${siblings - 1} 条同名记录，只会删掉选中的这一条。` : '';
      const ok = await confirmAction({
        title: '删除记录',
        message: `删除「${entry.tag.text}」及其图片？${extra}`,
        confirmText: '删除',
        danger: true
      });
      if (!ok) return;
    }
    for (const entry of entries) clearThumb(entry.tag.folder);
    await lib.removeEntries(entries);
  }, [lib]);

  const retranslateGroup = useCallback(async (name: string) => {
    if (!api) return;
    if (name.startsWith('画师') || name === MERGE_GROUP) { toast('该分组不支持批量修正译名'); return; }
    if (!await confirmAction({
      title: '批量修正译名',
      message: `重新翻译「${groupLabel(groups, name)}」里所有词条的中文说明？\n\n覆盖前会自动备份词库，可一键撤回。`,
      confirmText: '开始修正'
    })) return;
    try {
      const result = await api.retranslateGroup(name);
      await lib.reload();
      if (result.changed) setRetranslate({ group: name, backup: result.backup, notes: result.notes });
      toast(result.changed
        ? `已修正 ${result.changed} 条（词典 ${result.byDictionary} · Google ${result.byGoogle}），可撤回`
        : '没有需要修正的译名');
    } catch (e: any) {
      toast(`批量修正失败：${String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*/, '')}`);
    }
  }, [api, groups, lib, toast]);

  const undoRetranslate = useCallback(async () => {
    if (!api || !retranslate) return;
    try {
      await api.undoRetranslate(retranslate);
      await lib.reload();
      setRetranslate(null);
      toast('已撤回上次批量修正译名');
    } catch (e: any) { toast(`撤回失败：${e?.message || e}`); }
  }, [api, lib, retranslate, toast]);

  const createGroup = useCallback(async (values: { name: string; prefix: string; suffix: string; section: string }) => {
    const parent = groupEditor?.parent || null;
    const key = parent ? `${parent}/${values.name}` : values.name;
    if (groups[key]) { toast('该分组已存在'); return; }
    await lib.createGroup(key, {
      prefix: values.prefix,
      suffix: values.suffix,
      parent: parent || undefined,
      label: parent ? values.name : undefined,
      section: !parent && values.section ? values.section : undefined
    });
    setGroupEditor(null);
    // 子文件夹是空壳：新建不会搬动父级词条，提示里说清，避免误以为内容被转移。
    toast(parent
      ? `已在「${groupLabel(groups, parent)}」下新建「${values.name}」，原有词条仍留在父级`
      : `已新建「${values.name}」`);
  }, [groups, groupEditor, lib, toast]);

  const editGroup = useCallback(async (values: { name: string; prefix: string; suffix: string; section: string }) => {
    const name = groupEditor?.name;
    if (!name) return;
    const group = groups[name];
    if (!group) return;
    let key = name;
    const oldLabel = group.label || name.split('/').pop() || name;
    if (values.name !== oldLabel) {
      const nextKey = group.parent ? `${group.parent}/${values.name}` : values.name;
      if (!await lib.renameGroup(name, nextKey)) return;
      key = nextKey;
    }
    await mutate(draft => {
      const target = draft[key];
      if (!target) return;
      target.prefix = values.prefix;
      target.suffix = values.suffix;
      if (!target.parent) {
        if (values.section) target.section = values.section;
        else delete target.section;
      }
    });
    setGroupEditor(null);
    toast('已保存分组设置');
  }, [groups, groupEditor, lib, mutate, toast]);

  const batchAdd = useCallback(async () => {
    if (!current || current === MERGE_GROUP || isParentGroup(groups, current)) { toast('先在左侧选一个具体分组'); return; }
    const lines = batchText.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!lines.length) { toast('没有可添加的词条'); return; }
    const parsed = lines.map(line => {
      const weighted = line.match(/^(-?\d+(?:\.\d+)?)::(.+)::$/);
      if (weighted) return { text: weighted[2].trim(), weight: cleanWeight(weighted[1]) };
      return { text: line, weight: 1 };
    }).map(item => (isArtistGroup(groups, current)
      ? { ...item, text: item.text.replace(/^artist\s*[:：]\s*/i, '').trim() }
      : item)).filter(item => item.text);
    await mutate(draft => {
      const group = draft[current];
      if (!group) return;
      group.tags = group.tags || [];
      for (const item of parsed) {
        if (group.tags.some(tag => String(tag.text).trim().toLowerCase() === item.text.toLowerCase())) continue;
        group.tags.push({
          text: item.text, weight: item.weight, link: '', folder: '', display_name: '',
          labels: [], note: '', uses: 0, favorite: false
        });
      }
    });
    setBatchOpen(false);
    setBatchText('');
    toast(`已添加 ${parsed.length} 条到「${groupLabel(groups, current)}」`);
  }, [batchText, current, groups, mutate, toast]);

  // 画师分组走「搜作品」，其余走「查词典」：与旧版右键菜单同一套判断。
  const contextIsArtist = context?.kind === 'tag' ? isArtistGroup(groups, context.entry.group) : false;

  const tagMenu: MenuItem[] = context?.kind === 'tag' ? [
    { key: 'combo', label: '加入组合' },
    { key: 'copy', label: '复制词条' },
    { key: 'copyZh', label: '复制中文说明' },
    contextIsArtist
      ? { key: 'danbooru', label: '搜索该画师的作品' }
      : { key: 'dictSearch', label: '在 Danbooru 标签词典中查找' },
    { key: 'fav', label: context.entry.tag.favorite ? '取消收藏' : '收藏' },
    { key: 'sep1', label: '', separator: true },
    { key: 'edit', label: '编辑词条…' },
    { key: 'blocks', label: '块视图（看结构）…' },
    { key: 'images', label: '导入图片…' },
    { key: 'open', label: '打开图片目录', disabled: !context.entry.tag.folder },
    { key: 'sep2', label: '', separator: true },
    { key: 'move', label: '移动到分组…' },
    { key: 'copyTo', label: '复制到分组…' },
    { key: 'sep3', label: '', separator: true },
    { key: 'delete', label: '删除记录', danger: true }
  ] : [];

  // 右键分组时先算好该组有多少条同名词条副本，菜单直接显示数量，避免点了才发现没有重复。
  const duplicateTotal = context?.kind === 'group'
    ? duplicateGroups(groups[context.name]?.tags || []).reduce((n, item) => n + item.indexes.length - 1, 0)
    : 0;

  const groupMenu: MenuItem[] = context?.kind === 'group' ? [
    { key: 'sub', label: '新建子分类…', disabled: context.name === MERGE_GROUP },
    {
      key: 'sibling',
      label: groups[context.name]?.parent
        ? `新建同级分组（在「${groupLabel(groups, groups[context.name].parent as string)}」下）…`
        : '新建顶级分组…'
    },
    { key: 'edit', label: '编辑分组…' },
    {
      key: 'section',
      label: groups[context.name]?.parent ? '更改归属目录（子分组跟随父分组，拖到目录可提为顶级）' : '更改归属目录…',
      disabled: Boolean(groups[context.name]?.parent)
    },
    { key: 'move', label: '移动到其他分组…' },
    { key: 'moveTop', label: '移到顶级', disabled: !groups[context.name]?.parent },
    { key: 'sep1', label: '', separator: true },
    { key: 'retranslate', label: '批量修正译名…', disabled: context.name.startsWith('画师') || context.name === MERGE_GROUP },
    { key: 'copyAll', label: '复制整组' },
    {
      key: 'dedupe',
      label: duplicateTotal ? `清理重复词条（${duplicateTotal} 条同名副本）…` : '清理重复词条',
      disabled: !duplicateTotal
    },
    { key: 'batch', label: '批量添加词条…', disabled: context.name === MERGE_GROUP || isParentGroup(groups, context.name) },
    { key: 'sep2', label: '', separator: true },
    { key: 'delete', label: '删除文件夹…', danger: true }
  ] : [];

  // 目录树空白处右键：旧版在这里给「新建顶级分组 / 在当前分组下新建子分组」。
  const rootMenu: MenuItem[] = context?.kind === 'root' ? [
    { key: 'newTop', label: '新建顶级分组…' },
    {
      key: 'newSub',
      label: current && current !== MERGE_GROUP ? `新建子分组（在「${groupLabel(groups, current)}」下）…` : '新建子分组（先选一个分组）…',
      disabled: !current || current === MERGE_GROUP
    }
  ] : [];

  const onPickTagMenu = async (key: string) => {
    if (context?.kind !== 'tag') return;
    const entry = context.entry;
    if (key === 'combo') return lib.addCombo(entry);
    if (key === 'copy') return copyEntry(entry);
    if (key === 'copyZh') {
      if (entry.tag.note?.trim()) { void lib.copyText(entry.tag.note.trim(), '中文说明已复制'); return; }
      const result = await api?.translate(entry.tag.text, entry.group).catch(() => null);
      if (result?.zh) void lib.copyText(result.zh, '已翻译并复制');
      else toast('没有可用的中文翻译');
      return;
    }
    if (key === 'fav') return lib.toggleFavorite(entry);
    if (key === 'danbooru' || key === 'dictSearch') {
      // Danbooru 的画师检索要求空格换成下划线，且不接受 artist: 前缀。
      const text = String(entry.tag.text || '').replace(/^artist\s*[:：]\s*/i, '').trim();
      if (!text) { toast('这条词条没有可检索的 tag 名'); return; }
      const artist = key === 'danbooru';
      onSearchDict({
        query: artist ? text.replace(/\s+/g, '_') : text,
        mode: artist ? 'artist' : 'tag',
        source: { group: entry.group, tag: entry.tag }
      });
      return;
    }
    if (key === 'edit') { setTagEditor(entry); return; }
    if (key === 'blocks') { setBlockEntry(entry); return; }
    if (key === 'images') return lib.importImages(entry);
    if (key === 'open') { if (entry.tag.folder) api?.openFolder(entry.tag.folder); return; }
    if (key === 'move') { setTarget({ title: `移动「${entry.tag.text}」到分组`, entries: [entry], copy: false }); return; }
    if (key === 'copyTo') { setTarget({ title: `复制「${entry.tag.text}」到分组`, entries: [entry], copy: true }); return; }
    if (key === 'delete') return removeEntries([entry]);
  };

  const onPickGroupMenu = async (key: string) => {
    if (context?.kind !== 'group') return;
    const name = context.name;
    if (key === 'sub') { setGroupEditor({ name: null, parent: name }); return; }
    if (key === 'sibling') { setGroupEditor({ name: null, parent: groups[name]?.parent || null }); return; }
    if (key === 'edit') { setGroupEditor({ name, parent: null }); return; }
    if (key === 'section') { setSectionChange({ open: true, name }); return; }
    if (key === 'move') { setTarget({ title: `移动分组「${groupLabel(groups, name)}」到…`, entries: [], copy: false, groupSource: name }); return; }
    if (key === 'moveTop') {
      const ok = await lib.moveGroup(name, null);
      if (ok) toast(`「${groupLabel(groups, name)}」已移到顶级`);
      return;
    }
    if (key === 'retranslate') return retranslateGroup(name);
    if (key === 'copyAll') { copyGroupBy(name); return; }
    if (key === 'dedupe') {
      const group = groups[name];
      const count = duplicateGroups(group?.tags || []).reduce((n, item) => n + item.indexes.length - 1, 0);
      if (!count) { toast('这个分组没有重复词条'); return; }
      if (!await confirmAction({
        title: '清理重复词条',
        message: `「${groupLabel(groups, name)}」有 ${count} 条同名词条，将合并为一条（保留有图片 / 有预览 / 有说明的那条）。\n\n被合并掉的图片目录不会删除，操作可一键撤回。`,
        confirmText: '合并'
      })) return;
      await lib.dedupeGroup(name);
      return;
    }
    if (key === 'batch') { lib.setCurrent(name); setBatchOpen(true); return; }
    if (key === 'delete') {
      if (name === MERGE_GROUP) { toast('「整合串」是整串留档根，不能删除'); return; }
      const label = groupLabel(groups, name);
      const own = (groups[name]?.tags || []).length;
      const childCount = groupSubtree(groups, name).length - 1;
      const extra = childCount ? `，另有 ${childCount} 个下级文件夹` : '';
      const parent = groups[name]?.parent || '';
      if (parent) {
        // 删除必须明确二选一：只删壳（内容上浮）还是连内容一起进回收站。
        const action = await chooseAction({
          title: '删除文件夹',
          message: `「${label}」本级 ${own} 条词条${extra}。\n\n`
            + `只删文件夹\n内容并入「${groupLabel(groups, parent)}」，同名合并，图片归位。\n\n`
            + `连内容一起删\n词条与图片进回收站，可撤回。`,
          actions: [
            { key: 'shell', label: '只删文件夹', variant: 'primary' },
            { key: 'purge', label: '连内容一起删', variant: 'danger' }
          ]
        });
        if (action === 'shell') { await lib.dissolveGroup(name); return; }
        if (action !== 'purge') return;
      } else if (!await confirmAction({
        title: '删除文件夹',
        message: `「${label}」是顶级文件夹，没有上级可回。\n\n`
          + `将删除它${childCount ? `及 ${childCount} 个下级文件夹` : ''}的全部词条（本级 ${own} 条），图片进回收站，可撤回。`,
        confirmText: '删除文件夹',
        danger: true
      })) return;
      await lib.deleteGroup(name);
      toast('文件夹已删除，可点「撤回」恢复');
    }
  };

  const onPickRootMenu = (key: string) => {
    if (context?.kind !== 'root') return;
    if (key === 'newTop') { setGroupEditor({ name: null, parent: null }); return; }
    if (key === 'newSub' && current && current !== MERGE_GROUP) setGroupEditor({ name: null, parent: current });
  };

  const onDropTag = async (payload: TagDragPayload, targetGroup: string) => {
    if (targetGroup === MERGE_GROUP) { toast('「整合串」只存整串留档，不能直接拖入单条词条'); return; }
    // 父文件夹不直接存词条（批量添加 / 粘贴 / 词典都这么挡），拖拽也保持一致。
    if (isParentGroup(groups, targetGroup)) {
      toast(`「${groupLabel(groups, targetGroup)}」下面还有子文件夹，词条请拖到具体文件夹`);
      return;
    }
    await lib.moveEntries([{ group: payload.group, tag: payload.tag }], targetGroup, false);
  };

  // 目录只归顶级分组：folderRows 只扫 topLevelGroups，子分组自己的 section 字段不会被渲染，
  // 它出现在哪个目录由父分组决定。所以拖子分组进目录时，唯一有意义的做法是先把它提为顶级。
  const onDropGroup = async (payload: GroupDragPayload, targetGroup: string | null, sectionKey?: string) => {
    if (sectionKey) {
      const group = groups[payload.name];
      if (!group) return;
      const sectionName = sections.find(section => section.key === sectionKey)?.label || sectionKey;
      if (group.parent) {
        const label = groupLabel(groups, payload.name);
        const parentLabel = groupLabel(groups, group.parent);
        const ok = await confirmAction({
          title: '子分组不能单独归入目录',
          message: `「${label}」是「${parentLabel}」下的子分组，目录跟着父分组走，不能单独归入「${sectionName}」。\n\n`
            + `要把「${label}」提为顶级分组、再放进「${sectionName}」吗？提出后它不再属于「${parentLabel}」，词条和图片都会跟着走。`,
          confirmText: '提为顶级并归入',
          cancelText: '保持原样'
        });
        if (!ok) { toast(`已取消，「${label}」仍在「${parentLabel}」下`); return; }
        if (!await lib.moveGroup(payload.name, null)) { toast(`提为顶级失败：可能已有同名顶级分组「${label}」`); return; }
        // moveGroup 提到顶级时用最后一段作为新键，再用新键归目录（旧键此时已不存在）。
        await lib.assignSection(label, sectionKey);
        toast(`已把「${label}」提为顶级并归入「${sectionName}」`);
        return;
      }
      await lib.assignSection(payload.name, sectionKey);
      toast(`已归入「${sectionName}」`);
      return;
    }
    await lib.moveGroup(payload.name, targetGroup);
  };

  const renderGrid = (list: Entry[], group: string) => {
    const mode = group === HISTORY_GROUP ? 'cards' : (groups[group]?.layout === 'compact' ? 'compact' : 'cards');
    if (group === HISTORY_GROUP) {
      return (
        <div className="history-grid">
          {list.map((entry: any) => (
            <button
              key={entry.record.id || entry.record.title}
              type="button"
              className="history-card"
              onClick={() => { void lib.copyText(entry.record.text || '', '组合记录已复制'); }}
            >
              <span className="history-title">{comboRecordText(entry.record)}</span>
              <span className="history-text">{String(entry.record.text || '').slice(0, 120)}</span>
              <span className="history-time">{entry.record.created || ''}</span>
            </button>
          ))}
        </div>
      );
    }
    return (
      <div className={`tag-grid${mode === 'compact' ? ' is-compact' : ''}`}>
        {list.map(entry => (
          <TagCard
            key={entryKey(entry)}
            entry={entry}
            layout={mode}
            selecting={selecting}
            selected={selected.has(entryKey(entry))}
            onOpen={item => (selecting ? lib.toggleSelected(item) : copyEntry(item))}
            onToggleSelect={lib.toggleSelected}
            onCombo={lib.addCombo}
            onContext={(item, event) => setContext({ kind: 'tag', entry: item, x: event.clientX, y: event.clientY })}
            onSetPreview={(item, file) => { void lib.setPreviewImage(item, file); }}
            onImportPreview={item => { void lib.importPreviewImages(item); }}
          />
        ))}
      </div>
    );
  };

  return (
    <div className="library-view">
      <aside className="library-side">
        <div className="side-head">
          <span>词库目录</span>
          <div className="side-actions">
            <button type="button" className="icon-button" title="新建顶级分组" onClick={() => setGroupEditor({ name: null, parent: null })}>＋</button>
            <button type="button" className="icon-button" title="管理目录" onClick={() => setSectionsOpen(true)}>⚙</button>
          </div>
        </div>
        <GroupTree
          groups={groups}
          sections={sections}
          current={current}
          onSelect={lib.setCurrent}
          onContext={(name, event) => setContext(
            name
              ? { kind: 'group', name, x: event.clientX, y: event.clientY }
              : { kind: 'root', x: event.clientX, y: event.clientY }
          )}
          onDropTag={onDropTag}
          onDropGroup={onDropGroup}
          onContextSection={(sectionKey, event) => setContext({ kind: 'section', sectionKey, x: event.clientX, y: event.clientY })}
        />
      </aside>

      <section className="library-main">
        <header className="library-toolbar">
          <div className="tb-group is-grow">
            <input
              className="search-input"
              type="search"
              value={query}
              placeholder="搜索词条 / 中文说明 / 组合记录…"
              onChange={event => setQuery(event.target.value)}
            />
          </div>
          <div className="tb-group">
            <select
              value={sortMode}
              onChange={event => {
                const mode = event.target.value;
                if (!current) return;
                void mutate(draft => { if (draft[current]) draft[current].sort_mode = mode; });
              }}
              aria-label="排序"
            >
              <option value="asc">名称 ↑</option>
              <option value="desc">名称 ↓</option>
              <option value="uses">使用最多</option>
              <option value="fav">我的收藏</option>
            </select>
            <div className="mode-toggle" role="group" aria-label="视图密度">
              <button
                type="button" className={layout === 'cards' ? 'is-active' : ''}
                onClick={() => current && mutate(draft => { if (draft[current]) draft[current].layout = 'cards'; })}
              >卡片</button>
              <button
                type="button" className={layout === 'compact' ? 'is-active' : ''}
                onClick={() => current && mutate(draft => { if (draft[current]) draft[current].layout = 'compact'; })}
              >紧凑</button>
            </div>
          </div>
          <div className="tb-group is-end">
            <button type="button" className="ghost small" onClick={() => current && copyGroupBy(current)} disabled={!current}>复制整组</button>
            <button type="button" className="ghost small" onClick={() => setBatchOpen(true)}>批量添加</button>
            <button type="button" className={selecting ? 'ghost small is-on' : 'ghost small'} onClick={() => lib.setSelecting(!selecting)}>
              {selecting ? '退出选择' : '选择'}
            </button>
            <button type="button" className="primary small" onClick={onOpenImport}>导入提示词</button>
          </div>
        </header>

        <div className="library-stats">
          <span>{search ? '全部分组' : current ? groupLabel(groups, current) : '全部分组'}</span>
          <span className="muted">{total} 条{search ? ' · 全部' : ''}</span>
          <span className="grow" />
          {retranslate && (
            <button type="button" className="quiet small" onClick={undoRetranslate}>
              撤回「{groupLabel(groups, retranslate.group)}」译名修正
            </button>
          )}
          {api && (
            <button type="button" className="ghost small" onClick={() => { api.openQuickPalette(); }}>打开小窗</button>
          )}
        </div>

        <div className="library-cards">
          {sectionsData.length === 0 && (
            <p className="empty-hint">
              {search ? '没有匹配的词条' : favOnly ? '还没有收藏。点卡片右上角 ☆ 收藏。' : '该分类还没有词条。点「导入提示词」粘贴一整段 NAI5 提示词试试。'}
            </p>
          )}
          {sectionsData.map(section => (
            <section key={section.group} className="group-section">
              {search && (
                <button
                  type="button"
                  className="group-heading"
                  onClick={() => { setQuery(''); if (section.group !== HISTORY_GROUP) lib.setCurrent(section.group); }}
                  disabled={section.group === HISTORY_GROUP}
                >
                  {section.group === HISTORY_GROUP ? '组合记录' : groupFullPath(groups, sections, section.group)}（{section.items.length}）
                  {section.group !== HISTORY_GROUP && ' ↗'}
                </button>
              )}
              {renderGrid(section.items, section.group)}
            </section>
          ))}
        </div>

        {selecting && (
          <footer className="selection-bar">
            <span>已选 {selectedEntries.length} 条</span>
            <button
              type="button" className="ghost small" disabled={!selectedEntries.length}
              onClick={() => setTarget({ title: `移动 ${selectedEntries.length} 条到分组`, entries: selectedEntries, copy: false })}
            >移动到…</button>
            <button
              type="button" className="ghost small" disabled={!selectedEntries.length}
              onClick={() => setTarget({ title: `复制 ${selectedEntries.length} 条到分组`, entries: selectedEntries, copy: true })}
            >复制到…</button>
            <button
              type="button" className="ghost small"
              disabled={!selectedEntries.length}
              onClick={() => {
                const text = selectedEntries.map(entry => formatTag(groups, entry.group, entry.tag)).join(separator);
                void lib.copyText(text, `已复制 ${selectedEntries.length} 条`);
              }}
            >复制所选</button>
            <button
              type="button" className="ghost small"
              disabled={!selectedEntries.length}
              onClick={() => selectedEntries.forEach(entry => lib.addCombo(entry))}
            >加入组合</button>
            <span className="grow" />
            <button type="button" className="ghost small danger" disabled={!selectedEntries.length} onClick={() => removeEntries(selectedEntries)}>删除</button>
            <button type="button" className="ghost small" onClick={() => lib.clearSelected()}>清空</button>
          </footer>
        )}
      </section>

      <ContextMenu
        open={context?.kind === 'tag'}
        x={context?.x || 0}
        y={context?.y || 0}
        items={tagMenu}
        onPick={onPickTagMenu}
        onClose={() => setContext(null)}
      />
      <ContextMenu
        open={context?.kind === 'group'}
        x={context?.x || 0}
        y={context?.y || 0}
        items={groupMenu}
        onPick={onPickGroupMenu}
        onClose={() => setContext(null)}
      />
      <ContextMenu
        open={context?.kind === 'root'}
        x={context?.x || 0}
        y={context?.y || 0}
        items={rootMenu}
        onPick={onPickRootMenu}
        onClose={() => setContext(null)}
      />
      <ContextMenu
        open={context?.kind === 'section'}
        x={context?.x || 0}
        y={context?.y || 0}
        items={[{ key: 'manage', label: '管理目录…' }]}
        onPick={() => setSectionsOpen(true)}
        onClose={() => setContext(null)}
      />

      <TargetPicker
        open={Boolean(target)}
        title={target?.title || ''}
        groups={groups}
        sections={sections}
        exclude={target?.groupSource ? [target.groupSource] : []}
        onClose={() => setTarget(null)}
        onPick={name => {
          if (target?.groupSource) { void lib.moveGroup(target.groupSource, name); return; }
          if (target?.entries.length) void lib.moveEntries(target.entries, name, target.copy);
        }}
      />

      <BlockEditor
        open={Boolean(blockEntry)}
        title={blockEntry?.tag.display_name || blockEntry?.tag.text || ''}
        text={blockEntry?.tag.text || ''}
        separator={separator}
        groups={groups}
        onClose={() => setBlockEntry(null)}
        onToast={toast}
        onCopy={text => { void lib.copyText(text, '已复制块视图输出'); }}
        onOverwrite={async (text, count) => {
          const entry = blockEntry;
          if (!entry) return;
          await mutate(draft => {
            const list = draft[entry.group]?.tags || [];
            const at = tagIndexOf(list, entry);
            if (at < 0) return;
            const tag = list[at];
            tag.text = text;
            tag.labels = ['整串', `${count}词`];
            tag.note = `${new Date().toLocaleString('zh-CN', { hour12: false })} · 块视图编辑`;
          });
          setBlockEntry(null);
          toast('整串已按块视图覆盖保存');
        }}
        onSaveAs={async (text, count) => {
          await mutate(draft => {
            const merge = draft[MERGE_GROUP];
            if (!merge) return;
            merge.tags = merge.tags || [];
            merge.tags.unshift({
              text, weight: 1, link: '', folder: '', display_name: `整串 · 编辑 ${count}词`,
              labels: ['整串', `${count}词`], note: `${new Date().toLocaleString('zh-CN', { hour12: false })} · 块视图另存`,
              uses: 0, favorite: false
            });
          });
          setBlockEntry(null);
          toast('已另存为新的整串');
        }}
      />

      <TagEditor
        open={Boolean(tagEditor)}
        entry={tagEditor}
        groups={groups}
        sections={sections}
        onClose={() => setTagEditor(null)}
        onSave={patch => { if (tagEditor) void saveTag(tagEditor, patch); }}
        onImportImages={entry => { void lib.importImages(entry); }}
        onClearImages={async entry => {
          await api?.clearImages(entry.tag.folder || '');
          await mutate(draft => {
            const list = draft[entry.group]?.tags || [];
            const at = tagIndexOf(list, entry);
            if (at >= 0) list[at].folder = '';
          });
          toast('已清除图片');
        }}
      />

      <GroupEditor
        open={Boolean(groupEditor)}
        name={groupEditor?.name ?? null}
        parent={groupEditor?.parent ?? null}
        groups={groups}
        sections={sections}
        onClose={() => setGroupEditor(null)}
        onSubmit={values => { void (groupEditor?.name ? editGroup(values) : createGroup(values)); }}
      />

      <SectionsManager
        open={sectionsOpen}
        sections={sections}
        groups={groups}
        onClose={() => setSectionsOpen(false)}
        onSave={lib.saveSections}
      />

      <FormDialog
        open={sectionChange.open}
        title={`「${sectionChange.name ? groupLabel(groups, sectionChange.name) : ''}」的归属目录`}
        hint="子分组跟随父分组，只有顶级分组能改归属。"
        fields={[{
          name: 'section', label: '归属目录', type: 'select',
          options: [{ key: '', label: '独立顶级（不归入目录）' }, ...sections.map(section => ({ key: section.key, label: section.label }))]
        }]}
        initial={{ section: sectionChange.name ? (groups[sectionChange.name]?.section || '') : '' }}
        submitLabel="保存"
        onCancel={() => setSectionChange({ open: false, name: '' })}
        onSubmit={async values => {
          const name = sectionChange.name;
          setSectionChange({ open: false, name: '' });
          await lib.assignSection(name, values.section || '');
          toast(values.section ? `已归入「${sections.find(section => section.key === values.section)?.label || values.section}」` : '已改为独立顶级分组');
        }}
      />

      <Modal
        open={batchOpen}
        title="批量添加词条"
        subtitle="每行一条；支持 1.2::tag:: 权重语法。重复词条会自动跳过。"
        onClose={() => setBatchOpen(false)}
        size="sm"
        footer={(
          <>
            <button type="button" className="ghost" onClick={() => setBatchOpen(false)}>取消</button>
            <button type="button" className="primary" onClick={batchAdd}>添加到「{current ? groupLabel(groups, current) : ''}」</button>
          </>
        )}
      >
        <textarea
          className="batch-text"
          rows={10}
          value={batchText}
          spellCheck={false}
          onChange={event => setBatchText(event.target.value)}
          placeholder={'long_hair\n1.2::blue_eyes::\n银发'}
        />
      </Modal>
    </div>
  );
}
