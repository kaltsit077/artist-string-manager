import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Split } from 'lucide-react';
import {
  SEGMENT_TEMPLATES, countSegmentsTags, countTags, type PromptSegment, type PromptSegmentPreset
} from '../lib/format';
import { TagSuggestTextarea } from './ui/TagSuggestTextarea';

/** 随内容增高的文本框：不再固定几行，窗口内放得下多少就显示多少。 */
export function AutoTextarea(props: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  minHeight?: number;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const { id, value, onChange, placeholder, className, minHeight = 66, disabled, ariaLabel } = props;
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(minHeight, el.scrollHeight + 2)}px`;
  }, [value, minHeight]);

  return (
    <textarea
      ref={ref}
      id={id}
      className={className}
      value={value}
      disabled={disabled}
      onChange={event => onChange(event.target.value)}
      aria-label={ariaLabel}
      placeholder={placeholder}
      spellCheck={false}
      autoComplete="off"
      rows={2}
    />
  );
}

/** 分段输入：默认一整框，用户需要时从光标处拆块、改名、排序；可存预设随时切回。 */
export function PromptSegments(props: {
  segments: PromptSegment[];
  presets: PromptSegmentPreset[];
  onChange: (id: string, patch: Partial<PromptSegment>) => void;
  onAdd: (name?: string, group?: string) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, delta: -1 | 1) => void;
  onSplit: (id: string, caret: number) => void;
  onPick: (id: string) => void;
  onClear: () => void;
  onSavePreset: (name: string) => void;
  onApplyPreset: (id: string) => void;
  onDeletePreset: (id: string) => void;
}) {
  const { segments, presets, onChange, onAdd, onRemove, onMove, onSplit, onPick, onClear,
    onSavePreset, onApplyPreset, onDeletePreset } = props;
  const total = countSegmentsTags(segments);
  const areas = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const [presetName, setPresetName] = useState('');
  const [selected, setSelected] = useState('');
  // 收起只是当前会话的视觉状态：不进预设、不落盘。
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const activeId = presets.some(item => item.id === selected) ? selected : (presets[0]?.id || '');
  const toggleCollapse = (id: string) => setCollapsed(prev => ({ ...prev, [id]: !prev[id] }));

  return (
    <div className="pseg">
      <div className="pseg-presets">
        <span className="muted small-text">分段预设</span>
        <input className="pseg-preset-name" value={presetName} aria-label="新预设名称"
          placeholder="给当前分块起个名" onChange={event => setPresetName(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'Enter' || !presetName.trim()) return;
            event.preventDefault();
            onSavePreset(presetName.trim()); setPresetName('');
          }} />
        <button type="button" className="mini" disabled={!presetName.trim()} onClick={() => { onSavePreset(presetName.trim()); setPresetName(''); }}>存为预设</button>
        <select className="pseg-preset-list" value={activeId} aria-label="选择分段预设"
          onChange={event => setSelected(event.target.value)}>
          <option value="">选择预设…</option>
          {presets.map(item => <option key={item.id} value={item.id}>{item.name} · {item.segments.length} 段</option>)}
        </select>
        <button type="button" className="mini" disabled={!activeId} onClick={() => activeId && onApplyPreset(activeId)}>应用</button>
        <button type="button" className="mini danger" disabled={!activeId} onClick={() => activeId && onDeletePreset(activeId)}>删除</button>
      </div>

      <div className="pseg-list">
        {segments.map((segment, index) => (
          <section className={`pseg-item${collapsed[segment.id] ? ' is-collapsed' : ''}`} key={segment.id}>
            <header className="pseg-head">
              <button type="button" className="pseg-fold"
                aria-label={collapsed[segment.id] ? `展开第 ${index + 1} 段` : `收起第 ${index + 1} 段`}
                aria-expanded={!collapsed[segment.id]}
                onClick={() => toggleCollapse(segment.id)}>
                {collapsed[segment.id] ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              </button>
              <span className="pseg-index" aria-hidden="true">{index + 1}</span>
              <input
                className="pseg-name"
                value={segment.name}
                aria-label={`第 ${index + 1} 段名称`}
                title="改分段名，只影响这里显示，不进入提示词"
                onChange={event => onChange(segment.id, { name: event.target.value })}
              />
              <span className="pseg-count">{countTags(segment.text)} 词条</span>
              <button type="button" className="ghost small" onClick={() => onPick(segment.id)}>从词库选</button>
              <span className="pseg-tools">
                <button type="button" className="pseg-tool" title="从光标处拆成两块" aria-label={`拆分第 ${index + 1} 段`}
                  onClick={() => onSplit(segment.id, areas.current[segment.id]?.selectionStart ?? segment.text.length)}>
                  <Split size={12} />
                </button>
                <button type="button" className="pseg-tool" title="上移" aria-label={`上移第 ${index + 1} 段`}
                  disabled={index === 0} onClick={() => onMove(segment.id, -1)}>↑</button>
                <button type="button" className="pseg-tool" title="下移" aria-label={`下移第 ${index + 1} 段`}
                  disabled={index === segments.length - 1} onClick={() => onMove(segment.id, 1)}>↓</button>
                <button type="button" className="pseg-tool danger" title="删除这一段"
                  aria-label={`删除第 ${index + 1} 段`} onClick={() => onRemove(segment.id)}>×</button>
              </span>
            </header>
            {!collapsed[segment.id] && (
              <TagSuggestTextarea
                textareaRef={el => { areas.current[segment.id] = el; }}
                ariaLabel={`${segment.name || '分段'} 内容`}
                value={segment.text}
                onChange={value => onChange(segment.id, { text: value })}
                placeholder="直接打字即可从词库联想；逗号或换行分隔，这一段的词条按顺序拼进最终提示词"
              />
            )}
          </section>
        ))}
        {!segments.length && (
          <p className="pseg-empty muted small-text">还没有分段。先加一段，再往里填提示词。</p>
        )}
      </div>

      <footer className="pseg-foot">
        <button type="button" className="mini" onClick={() => onAdd()}>＋ 添加分段</button>
        <span className="pseg-templates">
          <span className="muted small-text">常用</span>
          {SEGMENT_TEMPLATES.map(item => (
            <button type="button" className="mini" key={item.label}
              onClick={() => onAdd(item.label, item.group)}>{item.label}</button>
          ))}
        </span>
        <span className="grow" />
        {segments.length > 1 && (
          <button type="button" className="mini" onClick={() => setCollapsed(Object.fromEntries(segments.map(s => [s.id, true])))}>全部收起</button>
        )}
        {segments.length > 1 && (
          <button type="button" className="mini" onClick={() => setCollapsed({})}>全部展开</button>
        )}
        {total > 0 && <button type="button" className="linklike" onClick={onClear}>清空</button>}
        <span className="muted small-text">{segments.length} 段 · {total} 词条 · 从上到下合并</span>
      </footer>
    </div>
  );
}
