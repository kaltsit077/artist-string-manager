import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BookmarkPlus, ChevronDown, ChevronRight, Split } from 'lucide-react';
import {
  SEGMENT_TEMPLATES, countSegmentsTags, countTags, type PromptSegment, type PromptSegmentPreset
} from '../../lib/format';
import { TagSuggestTextarea } from '../ui/TagSuggestTextarea';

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
  field?: 'text' | 'negative';
  /** 输入框的 DOM id（负向词面板给 #p-negative，供锁定态检查与标签对齐）。 */
  id?: string;
  /** 锁定态（如 Effort Medium 强制无负向词）：输入框置灰，避免写进去却不生效。 */
  disabled?: boolean;
  /** 是否显示「分段预设」一行：负面分区分自己的，不共用正面预设。 */
  showPresets?: boolean;
  presets: PromptSegmentPreset[];
  onChange: (id: string, patch: Partial<PromptSegment>) => void;
  onAdd: (name?: string, group?: string) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, delta: -1 | 1) => void;
  onSplit: (id: string, caret: number, field?: 'text' | 'negative') => void;
  onPick: (id: string) => void;
  /** 把这一段整段存进词库：弹层选目标分组。 */
  onSaveToLibrary?: (id: string) => void;
  onClear: () => void;
  onSavePreset: (name: string) => void;
  onApplyPreset: (id: string) => void;
  onDeletePreset: (id: string) => void;
  /** 复制拼好的提示词（工具条让位给参数下拉后，入口挪到分段页脚）。 */
  onCopy?: () => void;
}) {
  const { segments, field = 'text', id, disabled, showPresets = true, presets, onChange, onAdd, onRemove, onMove, onSplit, onPick, onClear,
    onSavePreset, onApplyPreset, onDeletePreset, onSaveToLibrary, onCopy } = props;
  const total = countSegmentsTags(segments);
  const offCount = segments.filter(item => item.enabled === false).length;
  const areas = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const items = useRef<Record<string, HTMLElement | null>>({});
  const listRef = useRef<HTMLDivElement>(null);
  const [presetName, setPresetName] = useState('');
  const [selected, setSelected] = useState('');
  // 收起只是当前会话的视觉状态：不进预设、不落盘。
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [stickyIds, setStickyIds] = useState<string[]>([]);

  const activeId = presets.some(item => item.id === selected) ? selected : (presets[0]?.id || '');
  const toggleCollapse = (id: string) => setCollapsed(prev => ({ ...prev, [id]: !prev[id] }));

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const root = list.closest('.cw-win-body') as HTMLElement | null;
    if (!root) return;
    const update = () => {
      const rootTop = root.getBoundingClientRect().top;
      const stickyHeight = Math.min(stickyIds.length, 6) * 28;
      const passed = segments.filter(segment => {
        const item = items.current[segment.id];
        const head = item?.querySelector('.pseg-head');
        return Boolean(head && (head as HTMLElement).getBoundingClientRect().top < rootTop + stickyHeight + 2);
      }).map(segment => segment.id);
      setStickyIds(prev => prev.length === passed.length && prev.every((id, i) => id === passed[i]) ? prev : passed);
    };
    root.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(list);
    update();
    return () => { root.removeEventListener('scroll', update); observer.disconnect(); };
  }, [segments, field, stickyIds.length]);

  return (
      <div className="pseg">
      {showPresets && (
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
      )}

      {stickyIds.length > 0 && <div className="pseg-sticky-stack" aria-label="已滚过的提示词分段">
        {stickyIds.map(id => {
          const segment = segments.find(item => item.id === id);
          if (!segment) return null;
          const index = segments.findIndex(item => item.id === id);
          return <button type="button" className="pseg-sticky-row" key={id}
            title={`回到分段 ${index + 1}`} onClick={() => items.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
            <ChevronRight size={12}/><span className="pseg-index">{index + 1}</span><span className="pseg-sticky-name">{segment.name || `分段 ${index + 1}`}</span>
          </button>;
        })}
      </div>}

      <div className="pseg-list" ref={listRef}>
        {segments.map((segment, index) => (
          <section ref={node => { items.current[segment.id] = node; }} className={`pseg-item${collapsed[segment.id] ? ' is-collapsed' : ''}${segment.enabled === false ? ' is-off' : ''}`} key={segment.id}>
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
              {/* 名称之外的部分收成一个整体：窄窗口折到第二行，而不是每件控件各占一行。 */}
              <span className="pseg-meta">
                <span className="pseg-count">{segment.enabled === false ? '已停用' : `${countTags(segment[field] || '')} 词条`}</span>
                <label className="pseg-enable" title="关掉后这一段不拼进提示词，内容原样保留">
                  <input type="checkbox" checked={segment.enabled !== false}
                    aria-label={`启用第 ${index + 1} 段`}
                    onChange={event => onChange(segment.id, { enabled: event.target.checked })} />
                  <span>启用</span>
                </label>
                <button type="button" className="ghost small" onClick={() => onPick(segment.id)}>从词库选</button>
                <span className="pseg-tools">
                  {onSaveToLibrary && (
                    <button type="button" className="pseg-tool" title="把这一段整段存入词库"
                      aria-label={`把第 ${index + 1} 段存入词库`} onClick={() => onSaveToLibrary(segment.id)}>
                      <BookmarkPlus size={12} />
                    </button>
                  )}
                  <button type="button" className="pseg-tool" title="从光标处拆成两块" aria-label={`拆分第 ${index + 1} 段`}
                    onClick={() => onSplit(segment.id, areas.current[segment.id]?.selectionStart ?? (segment[field] || '').length, field)}>
                    <Split size={12} />
                  </button>
                  <button type="button" className="pseg-tool" title="上移" aria-label={`上移第 ${index + 1} 段`}
                    disabled={index === 0} onClick={() => onMove(segment.id, -1)}>↑</button>
                  <button type="button" className="pseg-tool" title="下移" aria-label={`下移第 ${index + 1} 段`}
                    disabled={index === segments.length - 1} onClick={() => onMove(segment.id, 1)}>↓</button>
                  <button type="button" className="pseg-tool danger" title="删除这一段"
                    aria-label={`删除第 ${index + 1} 段`} onClick={() => onRemove(segment.id)}>×</button>
                </span>
              </span>
            </header>
            {!collapsed[segment.id] && (
              <TagSuggestTextarea
                textareaRef={el => { areas.current[segment.id] = el; }}
                id={id}
                disabled={disabled}
                ariaLabel={`${segment.name || '分段'} 内容`}
                value={segment[field] || ''}
                onChange={value => onChange(segment.id, { [field]: value })}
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
        {onCopy && <button type="button" className="linklike" onClick={onCopy}>复制提示词</button>}
        <span className="muted small-text">{segments.length} 段 · {total} 词条{offCount ? ` · ${offCount} 段未启用` : ''} · 从上到下合并</span>
      </footer>
    </div>
  );
}
