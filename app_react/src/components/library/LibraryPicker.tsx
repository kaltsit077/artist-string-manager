import { useEffect, useMemo, useState } from 'react';
import { catClass, flattenGroupRows, folderRows, formatTag, groupFullPath, groupLabel, matchesTag, MERGE_GROUP } from '../../lib/domain';
import { useThumb } from '../../lib/thumbs';
import type { Entry, Groups, Section, Tag } from '../../types';

function PickerThumb({ entry }: { entry: Entry }) {
  const src = useThumb(entry.tag.folder, entry.tag.preview_file || '');
  return (
    <span className="picker-thumb" aria-hidden="true">
      {src ? <img src={src} alt="" loading="lazy" /> : <span className="picker-thumb-empty">＋</span>}
    </span>
  );
}

// 词库选择器：默认定位到该输入框对应的分类，可按目录切换；搜索时跨全部分组，
// 勾选会跨分组保留（跨组多选），权重原样带入。
// 同时它是「这一段 ↔ 词库」的唯一入口：取词在列表里，存词在页脚（弹层里选目标分组）。
export function LibraryPicker(props: {
  open: boolean;
  groups: Groups;
  sections: Section[];
  defaultGroup: string;
  onClose: () => void;
  onConfirm: (texts: string[]) => void;
  /** 把触发它的那一段整段存进词库；不传就不显示存词入口。 */
  onSaveSegment?: () => void;
}) {
  const { open, groups, sections, defaultGroup, onClose, onConfirm, onSaveSegment } = props;
  const [group, setGroup] = useState('');
  const [query, setQuery] = useState('');
  const [picked, setPicked] = useState<Record<string, Entry>>({});

  useEffect(() => {
    if (!open) return;
    const names = Object.keys(groups).filter(name => name !== MERGE_GROUP);
    const hasTags = (name: string) => Array.isArray(groups[name]?.tags) && groups[name].tags.length > 0;
    // 默认分组是空壳时（例如「画师/2D」的词条都在子文件夹里），退到它下面第一个有词条的
    // 子文件夹，再退到全库第一个有词条的组：停在一个空列表上没有可选内容。
    const preferred = names.includes(defaultGroup) && hasTags(defaultGroup)
      ? defaultGroup
      : names.find(name => name.startsWith(`${defaultGroup}/`) && hasTags(name))
        || names.find(hasTags)
        || defaultGroup
        || names[0]
        || '';
    setGroup(names.includes(preferred) ? preferred : (names[0] || ''));
    setQuery('');
    setPicked({});
  }, [open, defaultGroup, groups]);

  const entries: Entry[] = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    if (!q) {
      const tags = Array.isArray(groups[group]?.tags) ? groups[group].tags : [];
      return tags
        .filter((tag: Tag) => tag && String(tag.text || '').trim())
        .map((tag: Tag) => ({ group, tag }));
    }
    const out: Entry[] = [];
    for (const [name, data] of Object.entries(groups)) {
      if (name === MERGE_GROUP) continue;
      for (const tag of data.tags || []) {
        if (tag && String(tag.text || '').trim() && matchesTag(tag, q)) out.push({ group: name, tag });
      }
    }
    return out.slice(0, 400);
  }, [groups, group, query]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const pickedList = Object.values(picked);
  if (!open) return null;

  const keyOf = (entry: Entry) => `${entry.group}\u0000${entry.tag.text}`;
  const toggle = (entry: Entry) => setPicked(prev => {
    const key = keyOf(entry);
    const next = { ...prev };
    if (next[key]) delete next[key]; else next[key] = entry;
    return next;
  });

  const confirm = () => {
    if (!pickedList.length) return;
    onConfirm(pickedList.map(entry => formatTag(groups, entry.group, entry.tag)));
    onClose();
  };

  return (
    <div className="picker-mask">
      <aside className="picker" aria-label="从词库选择">
        <header className="picker-head">
          <h2>从词库选择</h2>
          <button type="button" className="ghost small" onClick={onClose}>关闭</button>
        </header>

        <div className="picker-tools">
          <select value={group} onChange={event => setGroup(event.target.value)} aria-label="选择分组">
            {sections.map(section => {
              const rows = flattenGroupRows(folderRows(groups, sections, section.key));
              if (!rows.length) return null;
              return (
                <optgroup key={section.key} label={section.label}>
                  {rows.map(row => <option key={row.name} value={row.name}>{'　'.repeat(row.depth)}{row.label}</option>)}
                </optgroup>
              );
            })}
            <optgroup label="整合串">
              {Object.keys(groups).filter(name => name === MERGE_GROUP).map(name => (
                <option key={name} value={name}>{groupLabel(groups, name)}</option>
              ))}
            </optgroup>
          </select>
          <input
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="搜索全部分组的词条或中文说明…"
            autoComplete="off"
          />
        </div>

        <div className="picker-list">
          {entries.length === 0 && <p className="empty">该分组没有匹配的词条。</p>}
          {entries.map(entry => {
            const key = keyOf(entry);
            const active = Boolean(picked[key]);
            return (
              <button
                key={key}
                type="button"
                className={`picker-row ${catClass(entry.group)}${active ? ' is-picked' : ''}`}
                onClick={() => toggle(entry)}
              >
                <span className="picker-check">{active ? '✓' : ''}</span>
                <PickerThumb entry={entry} />
                <span className="picker-text">{entry.tag.text}</span>
                <span className="picker-note">{entry.tag.note || ''}</span>
                {query.trim() && <span className="picker-group">{groupFullPath(groups, sections, entry.group)}</span>}
                {Number(entry.tag.weight) !== 1 && <span className="picker-weight">{entry.tag.weight}</span>}
              </button>
            );
          })}
        </div>

        <footer className="picker-foot">
          <span className="picker-foot-left">
            <span className="muted">已选 {pickedList.length}</span>
            {onSaveSegment && (
              <button type="button" className="linklike"
                title="把这一段正文整段存进词库；目标分组与存入方式在弹层里选"
                onClick={onSaveSegment}>把这一段存进词库…</button>
            )}
          </span>
          <div className="picker-actions">
            <button type="button" className="ghost" onClick={() => setPicked({})} disabled={!pickedList.length}>清空</button>
            <button type="button" className="primary" onClick={confirm} disabled={!pickedList.length}>带入</button>
          </div>
        </footer>
      </aside>
    </div>
  );
}
