import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { catClass, folderCount, folderRows, groupLabel, MERGE_GROUP, UNSECTIONED_KEY, type GroupRow } from '../../lib/domain';
import type { Entry, Groups, Section, Tag } from '../../types';

export type TagDragPayload = { kind: 'tag'; group: string; tag: Tag };
export type GroupDragPayload = { kind: 'group'; name: string };
export type DragPayload = TagDragPayload | GroupDragPayload;

export const DRAG_MIME = 'application/x-artist-entry';

// 左侧目录树：目录（可自定义）→ 顶级分组 → 子分组，层级完全由 group.section / group.parent 决定。
export function GroupTree(props: {
  groups: Groups;
  sections: Section[];
  current: string | null;
  onSelect: (name: string) => void;
  // name = null 表示点在目录树空白处（顶层），与旧版「空白处新建顶级分组」一致。
  onContext: (name: string | null, event: React.MouseEvent) => void;
  onDropTag: (payload: TagDragPayload, target: string) => void;
  onDropGroup: (payload: GroupDragPayload, target: string | null, sectionKey?: string) => void;
  onContextSection: (sectionKey: string, event: React.MouseEvent) => void;
}) {
  const { groups, sections, current, onSelect, onContext, onDropTag, onDropGroup, onContextSection } = props;
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [dropTarget, setDropTarget] = useState<string>('');

  const rowsBySection = useMemo(
    () => new Map(sections.map(section => [section.key, folderRows(groups, sections, section.key)])),
    [groups, sections]
  );
  const unsectioned = useMemo(() => folderRows(groups, sections, UNSECTIONED_KEY), [groups, sections]);
  const mergeGroup = groups[MERGE_GROUP];

  const toggle = (key: string) => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const readPayload = (event: React.DragEvent): DragPayload | null => {
    try {
      const raw = event.dataTransfer.getData(DRAG_MIME);
      return raw ? JSON.parse(raw) as DragPayload : null;
    } catch { return null; }
  };

  const dropProps = (key: string, isSection = false) => ({
    onDragOver: (event: React.DragEvent) => {
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setDropTarget(key);
    },
    onDragLeave: () => setDropTarget(prev => (prev === key ? '' : prev)),
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setDropTarget('');
      const payload = readPayload(event);
      if (!payload) return;
      if (payload.kind === 'tag') {
        if (!isSection && payload.group !== key) onDropTag(payload, key);
        return;
      }
      onDropGroup(payload, isSection ? null : key, isSection ? key : undefined);
    }
  });

  const renderRow = (row: GroupRow): React.ReactNode => {
    const hasChildren = row.children.length > 0;
    const isCollapsed = collapsed.has(row.name);
    const isDrop = dropTarget === row.name;
    return (
      <div key={row.name} className="tree-branch">
        <div
          className={`tree-row ${catClass(row.name)}${current === row.name ? ' is-active' : ''}${isDrop ? ' is-drop' : ''}`}
          style={{ paddingLeft: 12 + row.depth * 14 }}
          draggable
          onDragStart={event => {
            const payload: DragPayload = { kind: 'group', name: row.name };
            event.dataTransfer.setData(DRAG_MIME, JSON.stringify(payload));
            event.dataTransfer.effectAllowed = 'move';
          }}
          onClick={() => onSelect(row.name)}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); onContext(row.name, event); }}
          title={`${row.label} · 本级 ${row.own} 条${row.count !== row.own ? `，含子文件夹共 ${row.count} 条` : ''}`}
          {...dropProps(row.name)}
        >
          <button
            type="button"
            className={`tree-caret${hasChildren ? '' : ' is-empty'}`}
            onClick={event => { event.stopPropagation(); if (hasChildren) toggle(row.name); }}
            aria-label={isCollapsed ? '展开' : '收起'}
          >{hasChildren ? (isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />) : <span aria-hidden>·</span>}</button>
          <span className="tree-label">{row.label}</span>
          {/* 父文件夹显示「本级 / 含子」，让「105 条其实在子文件夹里」一眼可见。 */}
          <span className="tree-count">
            {row.own}
            {row.count !== row.own && <em> / {row.count}</em>}
          </span>
        </div>
        {hasChildren && !isCollapsed && row.children.map(child => renderRow(child))}
      </div>
    );
  };

  return (
    <nav
      className="tree"
      aria-label="词库目录"
      onContextMenu={event => { event.preventDefault(); onContext(null, event); }}
    >
      {mergeGroup && (
        <button
          type="button"
          className={`tree-row tree-merge ${catClass(MERGE_GROUP)}${current === MERGE_GROUP ? ' is-active' : ''}`}
          onClick={() => onSelect(MERGE_GROUP)}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); onContext(MERGE_GROUP, event); }}
          {...dropProps(MERGE_GROUP)}
        >
          <span className="tree-caret"><ChevronDown size={12} /></span>
          <span className="tree-label">{groupLabel(groups, MERGE_GROUP)}</span>
          <span className="tree-count">{(mergeGroup.tags || []).length}</span>
        </button>
      )}

      {sections.map(section => {
        const rows = rowsBySection.get(section.key) || [];
        const isCollapsed = collapsed.has(`section:${section.key}`);
        return (
          <section key={section.key} className="tree-section">
            <div
              className={`tree-folder${dropTarget === `section:${section.key}` ? ' is-drop' : ''}`}
              onDragOver={event => { event.preventDefault(); setDropTarget(`section:${section.key}`); }}
              onDragLeave={() => setDropTarget('')}
              onDrop={event => {
                event.preventDefault();
                setDropTarget('');
                const payload = readPayload(event);
                if (payload?.kind === 'group') onDropGroup(payload, null, section.key);
              }}
              onContextMenu={event => { event.preventDefault(); event.stopPropagation(); onContextSection(section.key, event); }}
            >
              <button
                type="button"
                className="tree-caret"
                onClick={() => toggle(`section:${section.key}`)}
                aria-label={isCollapsed ? '展开目录' : '收起目录'}
              >{isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}</button>
              <span className="tree-folder-label">{section.label}</span>
              <span className="tree-count">{folderCount(rows)}</span>
            </div>
            {!isCollapsed && rows.map(row => renderRow(row))}
          </section>
        );
      })}

      {unsectioned.length > 0 && (
        <section className="tree-section">
          <div className="tree-folder" onContextMenu={event => { event.preventDefault(); event.stopPropagation(); onContext(null, event); }}>
            <button
              type="button"
              className="tree-caret"
              onClick={() => toggle('standalone')}
              aria-label="展开独立顶级"
            >{collapsed.has('standalone') ? <ChevronRight size={12} /> : <ChevronDown size={12} />}</button>
            <span className="tree-folder-label">独立顶级</span>
            <span className="tree-count">{folderCount(unsectioned)}</span>
          </div>
          {!collapsed.has('standalone') && unsectioned.map(row => renderRow(row))}
        </section>
      )}

      <div
        className="tree-root-drop"
        onDragOver={event => { event.preventDefault(); setDropTarget('__root__'); }}
        onDragLeave={() => setDropTarget('')}
        onDrop={event => {
          event.preventDefault();
          setDropTarget('');
          const payload = readPayload(event);
          if (payload?.kind === 'group') onDropGroup(payload, null);
        }}
        {...(dropTarget === '__root__' ? { 'data-drop': 'active' } : {})}
      >拖到此处 → 变成顶级分组</div>
    </nav>
  );
}

export function entryFromDrag(event: React.DragEvent): TagDragPayload | null {
  try {
    const raw = event.dataTransfer.getData(DRAG_MIME);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DragPayload;
    return parsed.kind === 'tag' ? parsed : null;
  } catch { return null; }
}

export function toEntry(payload: TagDragPayload): Entry {
  return { group: payload.group, tag: payload.tag };
}
