import { useEffect, useState } from 'react';
import { cleanWeight, groupFullPath, groupLabel, groupTargets, MERGE_GROUP, sectionLabel } from '../../lib/domain';
import { useThumb, clearThumb } from '../../lib/thumbs';
import type { Entry, Groups, Section, Tag } from '../../types';
import { Modal } from '../ui/Modal';
import { moveItem, RowDragHandle, useRowDrag } from '../ui/useRowDrag';
import { NumberInput } from '../ui/NumberInput';

// 词条编辑：文本 / 权重 / 中文说明 / 显示名 / 标签 / 链接 + 配图管理。
export function TagEditor(props: {
  open: boolean;
  entry: Entry | null;
  groups: Groups;
  sections: Section[];
  onClose: () => void;
  onSave: (patch: Tag) => void;
  onImportImages: (entry: Entry) => void;
  onClearImages: (entry: Entry) => void;
}) {
  const { open, entry, groups, sections, onClose, onSave, onImportImages, onClearImages } = props;
  const [text, setText] = useState('');
  const [negative, setNegative] = useState('');
  const [weight, setWeight] = useState('1');
  const [note, setNote] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [labels, setLabels] = useState('');
  const [link, setLink] = useState('');
  const thumb = useThumb(entry?.tag.folder);

  useEffect(() => {
    if (!open || !entry) return;
    setText(entry.tag.text || '');
    setNegative(entry.tag.negative || '');
    setWeight(String(entry.tag.weight ?? 1));
    setNote(entry.tag.note || '');
    setDisplayName(entry.tag.display_name || '');
    setLabels((entry.tag.labels || []).join(', '));
    setLink(entry.tag.link || '');
  }, [open, entry]);

  if (!entry) return null;

  // 整串卡（卡片式分组，缺省就是卡片）才有负面：单条词条在正面里用负权重表达抑制，不需要第二个正文段。
  const isCard = groups[entry.group]?.layout !== 'compact';

  const submit = () => {
    const value = text.trim();
    if (!value) return;
    const next: Tag = {
      ...entry.tag,
      text: value,
      weight: cleanWeight(weight),
      note: note.trim(),
      display_name: displayName.trim(),
      labels: labels.split(/[,，;；]/).map(x => x.trim()).filter(Boolean),
      link: link.trim()
    };
    // 负面留空就删掉这个键，旧数据里不出现空字符串字段。
    if (isCard && negative.trim()) next.negative = negative.trim();
    else delete next.negative;
    onSave(next);
    onClose();
  };

  return (
    <Modal
      open={open}
      title="编辑词条"
      subtitle={groupFullPath(groups, sections, entry.group)}
      onClose={onClose}
      size="md"
      footer={(
        <>
          <button type="button" className="ghost" onClick={onClose}>取消</button>
          <button type="button" className="primary" onClick={submit}>保存</button>
        </>
      )}
    >
      <div className="form-grid">
        <label className="form-row">
          <span className="form-label">{isCard ? '正面提示词' : '词条'}</span>
          {isCard
            ? <textarea rows={6} value={text} spellCheck={false} onChange={event => setText(event.target.value)} />
            : <input value={text} onChange={event => setText(event.target.value)} spellCheck={false} />}
        </label>
        {isCard && (
          <label className="form-row">
            <span className="form-label">负面提示词（留空表示没有）</span>
            <textarea rows={3} value={negative} spellCheck={false} placeholder="负面单独存一段，应用到生图时填进负向分段"
              onChange={event => setNegative(event.target.value)} />
          </label>
        )}
        <label className="form-row">
          <span className="form-label">权重（-10 ~ 10）</span>
          <NumberInput step={0.1} min={-10} max={10} value={cleanWeight(weight)}
            emptyValue={1} onChange={value => setWeight(String(value))} />
        </label>
        <label className="form-row">
          <span className="form-label">中文说明</span>
          <textarea rows={2} value={note} onChange={event => setNote(event.target.value)} />
        </label>
        <label className="form-row">
          <span className="form-label">显示名（留空则用词条）</span>
          <input value={displayName} onChange={event => setDisplayName(event.target.value)} />
        </label>
        <label className="form-row">
          <span className="form-label">标签（逗号分隔）</span>
          <input value={labels} onChange={event => setLabels(event.target.value)} placeholder="例如 厚涂, 冷色" />
        </label>
        <label className="form-row">
          <span className="form-label">参考链接</span>
          <input value={link} onChange={event => setLink(event.target.value)} placeholder="https://" />
        </label>
      </div>

      <div className="tag-images">
        <div className="tag-images-head">
          <span>配图</span>
          <span className="muted">{entry.tag.folder ? '已设置目录' : '还没有图片'}</span>
        </div>
        {thumb && <img className="tag-images-preview" src={thumb} alt="" />}
        <div className="inline-actions">
          <button type="button" className="ghost small" onClick={() => onImportImages(entry)}>导入图片…</button>
          <button
            type="button"
            className="ghost small danger"
            disabled={!entry.tag.folder}
            onClick={() => { clearThumb(entry.tag.folder); onClearImages(entry); }}
          >清除图片</button>
        </div>
      </div>
    </Modal>
  );
}

// 分组设置：名称（改名会连带子分组 key）、前缀、后缀、归属目录。
export function GroupEditor(props: {
  open: boolean;
  name: string | null;            // null = 新建
  parent: string | null;
  groups: Groups;
  sections: Section[];
  onClose: () => void;
  onSubmit: (values: { name: string; prefix: string; suffix: string; section: string }) => void;
}) {
  const { open, name, parent, groups, sections, onClose, onSubmit } = props;
  const group = name ? groups[name] : null;
  const isTop = name ? !group?.parent : !parent;
  // 新建子分类：前缀/后缀统一跟随父分组，不再重复询问。
  const creatingSub = !name && Boolean(parent);
  const parentGroup = parent ? groups[parent] : null;
  const [form, setForm] = useState({ name: '', prefix: '', suffix: '', section: '' });

  useEffect(() => {
    if (!open) return;
    setForm({
      name: name ? (group?.label || name.split('/').pop() || name) : '',
      prefix: group?.prefix || (creatingSub ? parentGroup?.prefix : '') || '',
      suffix: group?.suffix || (creatingSub ? parentGroup?.suffix : '') || '',
      section: group?.section || ''
    });
    // 只在打开时初始化；parentGroup 随 groups 刷新，但不该重置用户正在输入的内容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, name, parent]);

  return (
    <Modal
      open={open}
      title={name ? '编辑分组' : parent ? `在「${groupLabel(groups, parent)}」下新建子分类` : '新建顶级分组'}
      subtitle={name ? name : '分组归属存在数据里，随时可以改'}
      onClose={onClose}
      size="sm"
      footer={(
        <>
          <button type="button" className="ghost" onClick={onClose}>取消</button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              if (!form.name.trim()) return;
              onSubmit({ ...form, name: form.name.trim() });
            }}
          >保存</button>
        </>
      )}
    >
      <div className="form-grid">
        <label className="form-row">
          <span className="form-label">分组名称</span>
          <input
            value={form.name}
            autoFocus
            onChange={event => setForm(prev => ({ ...prev, name: event.target.value }))}
          />
        </label>
        {creatingSub ? (
          <p className="muted small form-row">
            前缀 / 后缀跟随父分组「{groupLabel(groups, parent!)}」，不单独设置。
          </p>
        ) : (
          <>
            <label className="form-row">
              <span className="form-label">固定前缀（拼在权重之后，如 artist:）</span>
              <input value={form.prefix} onChange={event => setForm(prev => ({ ...prev, prefix: event.target.value }))} />
            </label>
            <label className="form-row">
              <span className="form-label">固定后缀</span>
              <input value={form.suffix} onChange={event => setForm(prev => ({ ...prev, suffix: event.target.value }))} />
            </label>
          </>
        )}
        {isTop && (
          <label className="form-row">
            <span className="form-label">归属目录</span>
            <select value={form.section} onChange={event => setForm(prev => ({ ...prev, section: event.target.value }))}>
              <option value="">独立顶级（不归入目录）</option>
              {sections.map(section => <option key={section.key} value={section.key}>{section.label}</option>)}
            </select>
          </label>
        )}
      </div>
    </Modal>
  );
}

// 目录管理：改名只动 label（key 稳定）；删除后组内分组变独立顶级，数据不丢。
export function SectionsManager(props: {
  open: boolean;
  sections: Section[];
  groups: Groups;
  onClose: () => void;
  onSave: (next: Section[]) => Promise<boolean>;
}) {
  const { open, sections, groups, onClose, onSave } = props;
  const [draft, setDraft] = useState<Section[]>([]);
  const rowDrag = useRowDrag((from, to) => setDraft(prev => moveItem(prev, from, to)));

  useEffect(() => { if (open) setDraft(sections.map(section => ({ ...section }))); }, [open, sections]);

  const newKey = () => {
    let n = draft.length + 1;
    let key = `section_${n}`;
    while (draft.some(section => section.key === key)) key = `section_${++n}`;
    return key;
  };

  const usage = (key: string) => Object.entries(groups)
    .filter(([name, group]) => group?.section === key && name !== MERGE_GROUP)
    .length;

  return (
    <Modal
      open={open}
      title="管理目录"
      subtitle="改名不影响归入的分组；删除目录后，其中的分组会变成独立顶级，不会丢数据。"
      onClose={onClose}
      size="md"
      footer={(
        <>
          <button type="button" className="ghost" onClick={() => setDraft(prev => [...prev, { key: newKey(), label: '新目录' }])}>＋ 新增目录</button>
          <span className="grow" />
          <button type="button" className="ghost" onClick={onClose}>取消</button>
          <button
            type="button"
            className="primary"
            onClick={async () => { if (await onSave(draft)) onClose(); }}
          >保存</button>
        </>
      )}
    >
      <div className="section-rows" ref={rowDrag.listRef}>
        {draft.map((section, index) => (
          <div key={section.key} {...rowDrag.rowProps(index)}
            className="section-row">
            <input
              className="section-label"
              value={section.label}
              maxLength={40}
              aria-label="目录名称"
              onChange={event => setDraft(prev => prev.map((item, i) => (i === index ? { ...item, label: event.target.value } : item)))}
            />
            <span className="muted section-usage">{usage(section.key)} 个分组</span>
            <RowDragHandle drag={rowDrag} index={index} label={`拖动第 ${index + 1} 个目录调整顺序`} />
            <button
              type="button" className="icon-button" title="上移" disabled={index === 0}
              onClick={() => setDraft(prev => {
                const next = [...prev];
                [next[index - 1], next[index]] = [next[index], next[index - 1]];
                return next;
              })}
            >↑</button>
            <button
              type="button" className="icon-button" title="下移" disabled={index === draft.length - 1}
              onClick={() => setDraft(prev => {
                const next = [...prev];
                [next[index + 1], next[index]] = [next[index], next[index + 1]];
                return next;
              })}
            >↓</button>
            <button
              type="button" className="icon-button danger" title="删除目录"
              onClick={() => setDraft(prev => prev.filter((_, i) => i !== index))}
            >×</button>
          </div>
        ))}
        {draft.length === 0 && <p className="empty">至少保留一个目录。</p>}
      </div>
      <p className="muted small">当前目录：{sections.map(section => sectionLabel(sections, section.key)).join(' / ')}</p>
    </Modal>
  );
}

// 选择目标分组（移动 / 复制）。父分类与整合串不作为目标，避免词条堆到不可写节点下。
// 选项来源与 GroupSelect 同一份（domain#groupTargets），只是这里按列表铺开而不是下拉。
export function TargetPicker(props: {
  open: boolean;
  title: string;
  groups: Groups;
  sections: Section[];
  exclude?: string[];
  onClose: () => void;
  onPick: (target: string) => void;
}) {
  const { open, title, groups, sections, exclude = [], onClose, onPick } = props;
  const [query, setQuery] = useState('');
  useEffect(() => { if (open) setQuery(''); }, [open]);
  const options = groupTargets(groups, sections)
    .filter(option => !exclude.includes(option.key))
    .filter(option => !query.trim()
      || option.label.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())
      || option.path.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  return (
    <Modal open={open} title={title} onClose={onClose} size="sm">
      <input
        className="target-search"
        value={query}
        autoFocus
        placeholder="搜索分组…"
        onChange={event => setQuery(event.target.value)}
      />
      <div className="target-list">
        {options.map(option => (
          <button key={option.key} type="button" className="target-row" onClick={() => { onPick(option.key); onClose(); }}>
            <span>{option.path}</span>
            <span className="muted">{(groups[option.key]?.tags || []).length}</span>
          </button>
        ))}
        {options.length === 0 && <p className="empty">没有可用的目标分组。</p>}
      </div>
    </Modal>
  );
}
