import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpToLine, ChevronDown, ChevronRight, Languages, Library, ListTree, Lock, LockOpen, Split, X } from 'lucide-react';
import {
  SEGMENT_TEMPLATES, countSegmentsTags, countTags, dedupePromptSegments, dedupeTag, groupPromptTags, movePromptTagGroup, removeTag, reweightTag,
  type PromptSegment, type PromptSegmentPreset
} from '../../lib/format';
import { TagSuggestTextarea } from '../ui/TagSuggestTextarea';
import { NameSuggest, type NamePicker } from '../ui/NameSuggest';
import { useRowDrag } from '../ui/useRowDrag';
import { PromptTagList } from './PromptTagList';
import { PromptZhView } from './PromptZhView';
import { TranslateCard } from '../ui/TranslateCard';
import '../../styles/prompt-workspace.css';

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
  onMerge: (id: string, direction: 'up' | 'down') => void;
  onMove: (id: string, delta: -1 | 1) => void;
  onSplit: (id: string, caret: number, field?: 'text' | 'negative') => void;
  onPick: (id: string) => void;
  onClear: () => void;
  onSavePreset: (name: string) => void;
  /** 选中预设即应用；返回 false 表示取消或预设失效，下拉框回退到原选中值。 */
  onApplyPreset: (id: string) => boolean | Promise<boolean>;
  onDeletePreset: (id: string) => void;
  /** 复制拼好的提示词（工具条让位给参数下拉后，入口挪到分段页脚）。 */
  onCopy?: () => void;
  /** 页脚复制按钮的文案：正面叫「复制正面」，负面叫「复制负向词」，两段对称。 */
  copyLabel?: string;
  /** 打字时是否同时联想离线词典（中英互查）：模块级开关，正面与负面共用同一份设置。 */
  dictSuggest?: boolean;
  /** 分段名下拉：已有段名 / 名称预设 / 模板名，并可在下拉里存删名称预设；正面与负面共用一份。 */
  namePicker?: NamePicker;
  /** 右侧中文对照栏：开关在提示词页签行，这里负责渲染与点词条定位。 */
  showZh?: boolean;
  onCloseZh?: () => void;
}) {
  const { segments, field = 'text', id, disabled, showPresets = true, presets, onChange, onAdd, onRemove, onMerge, onMove, onSplit, onPick, onClear,
    onSavePreset, onApplyPreset, onDeletePreset, onCopy, copyLabel, dictSuggest = false, namePicker, showZh = false, onCloseZh } = props;
  const total = countSegmentsTags(segments);
  const deduped = useMemo(() => dedupePromptSegments(segments, field), [segments, field]);
  const hasDuplicates = deduped.some((segment, index) => segment !== segments[index]);
  const offCount = segments.filter(item => item.enabled === false).length;
  const areas = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const items = useRef<Record<string, HTMLElement | null>>({});
  const listRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLDivElement>(null);
  // 刚拖完标签松手会补发一次 click：短时间内的点击不再触发「回到分段」，避免拖完又跳走。
  const navDraggedAt = useRef(0);
  // 顶部导航标签左右拖排序（浏览器标签式）：移动超过阈值才算拖，单纯点击仍是跳回该段。
  const navDrag = useRowDrag((from, to) => {
    const draggedId = segments[from]?.id;
    if (!draggedId) return;
    navDraggedAt.current = Date.now();
    const step = to > from ? 1 : -1;
    for (let at = from; at !== to; at += step) onMove(draggedId, step);
  }, navRef, { axis: 'x', threshold: 5 });
  const [presetName, setPresetName] = useState('');
  const [selected, setSelected] = useState('');
  // 收起只是当前会话的视觉状态：不进预设、不落盘。
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  // 中文栏点词条：等被收起的分段展开、正文框挂上后再选中对应英文词条。
  const [pendingLocate, setPendingLocate] = useState<{ id: string; start: number; end: number } | null>(null);
  // 词条清单的展开态同样只在当前会话：默认收起，避免 90 多条把窗口撑满。
  const [openTags, setOpenTags] = useState<Record<string, boolean>>({});
  const [translation, setTranslation] = useState<{ id: string; text: string; at: { x: number; y: number } } | null>(null);

  // 下拉只负责「选哪个」；真正替换分段要点右边的「应用」。
  // 选中态不跟着内容变：保存新预设、应用完都保持当前选择，想再应用一次直接再点「应用」。
  const selectedId = presets.some(item => item.id === selected) ? selected : '';
  // 删除仍对第一个预设可用（不必先「应用」它才能删）。
  const deleteId = selectedId || presets[0]?.id || '';
  const deleteName = presets.find(item => item.id === deleteId)?.name || '';
  const [applying, setApplying] = useState(false);
  const toggleCollapse = (id: string) => setCollapsed(prev => ({ ...prev, [id]: !prev[id] }));
  /** 应用选中的预设：把分段改成预设的段数与段名，现有文字按顺序放进这些格子。
   *  预设已被删掉时返回 false —— 保持当前内容与选择不动。 */
  const applySelected = async () => {
    if (!selectedId || applying) return;
    setApplying(true);
    const ok = await onApplyPreset(selectedId);
    setApplying(false);
    if (ok === false) setSelected(prev => (presets.some(item => item.id === prev) ? prev : ''));
  };

  // 跨段重复索引：同一个词条出现在哪些启用段里。清单据此标「另 N 段」——
  // 只在当前这块正文里找重复会漏掉「质量词里已经写过」这类真正会重复发送的情况。
  const tagIndex = useMemo(() => {
    const map = new Map<string, Array<{ id: string; name: string }>>();
    segments.forEach((item, index) => {
      if (item.enabled === false) return;
      const seen = new Set<string>();
      for (const group of groupPromptTags(item[field] || '')) {
        if (seen.has(group.key)) continue;
        seen.add(group.key);
        const list = map.get(group.key) || [];
        if (!list.some(entry => entry.id === item.id)) list.push({ id: item.id, name: item.name || `分段 ${index + 1}` });
        map.set(group.key, list);
      }
    });
    return map;
  }, [segments, field]);

  const allCollapsed = segments.length > 0 && segments.every(item => collapsed[item.id]);

  /** 清单里的操作只改写同一段正文：不产生第二份数据，也不绕过 textarea。 */
  const editTags = (id: string, next: string) => onChange(id, { [field]: next });

  /** 窗口体是本模块唯一该滚的东西：窗口外的祖先（壳 / 画布）只要被动滚一下，
   *  看起来就是「整块画布重定位」，所以这里一律手算 scrollTop，不用 scrollIntoView。 */
  const bodyEl = () => listRef.current?.closest('.cw-win-body') as HTMLElement | null;
  /** 把某个元素滚进窗口体；offset 是它上方要留出的高度（sticky 行会压住顶部）。
   *  直接写 scrollTop：smooth 动画会被随后的 focus 滚动打断，看起来就是「点了没反应」。 */
  const scrollBodyTo = (el: HTMLElement | null, offset = 8) => {
    const root = bodyEl();
    if (!el || !root) return;
    const top = el.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop - offset;
    root.scrollTop = Math.max(0, top);
  };
  /** 只在真的看不见时才滚（相当于 block: 'nearest'），避免点一下就把已经可见的段顶上去。 */
  const revealInBody = (el: HTMLElement) => {
    const root = bodyEl();
    if (!root) return;
    const rect = el.getBoundingClientRect(), box = root.getBoundingClientRect();
    const pad = 8;
    if (rect.top < box.top + pad) root.scrollTop = Math.max(0, root.scrollTop - (box.top + pad - rect.top));
    else if (rect.bottom > box.bottom - pad) root.scrollTop = root.scrollTop + (rect.bottom - box.bottom) + pad;
  };

  /** 跳到正文里的那一条并选中。文本框会折行，用同款样式的影子元素量出那一行的高度再滚过去。 */
  const locateTag = (id: string, start: number, end: number) => {
    const el = areas.current[id];
    if (!el) return;
    el.focus();
    el.setSelectionRange(start, end);
    const cs = window.getComputedStyle(el);
    const mirror = document.createElement('div');
    mirror.style.font = cs.font;
    mirror.style.letterSpacing = cs.letterSpacing;
    mirror.style.padding = cs.padding;
    mirror.style.border = cs.border;
    mirror.style.width = `${el.clientWidth}px`;
    mirror.style.whiteSpace = 'pre-wrap';
    mirror.style.wordWrap = 'break-word';
    mirror.style.position = 'fixed';
    mirror.style.left = '-9999px';
    mirror.style.top = '0';
    mirror.textContent = `${el.value.slice(0, start)}\u200b`;
    document.body.appendChild(mirror);
    const lineHeight = parseFloat(cs.lineHeight) || 20;
    const caretY = Math.max(0, mirror.offsetHeight - lineHeight);
    mirror.remove();
    el.scrollTop = Math.max(0, caretY - el.clientHeight / 2);
    revealInBody(el);
  };

  /** 中文栏点词条：先展开对应分段（若收起），等正文框挂上后再选中英文词条并滚到视野内。 */
  const locateFromZh = (segmentId: string, start: number, end: number) => {
    setCollapsed(prev => (prev[segmentId] ? { ...prev, [segmentId]: false } : prev));
    setPendingLocate({ id: segmentId, start, end });
  };
  useEffect(() => {
    if (!pendingLocate) return;
    const el = areas.current[pendingLocate.id];
    if (!el) return;
    locateTag(pendingLocate.id, pendingLocate.start, pendingLocate.end);
    setPendingLocate(null);
  }, [pendingLocate, collapsed]);

  return (
      <div className={`pseg${showZh ? ' is-split' : ''}`}>
      {showPresets && (
        <details className="pseg-settings"><summary>分段预设</summary>
        <div className="pseg-presets">
          <span className="muted small-text">分段预设</span>
          <input className="pseg-preset-name" value={presetName} aria-label="新预设名称"
            placeholder="给当前分块起个名" onChange={event => setPresetName(event.target.value)}
            onKeyDown={event => {
              if (event.key !== 'Enter' || !presetName.trim()) return;
              event.preventDefault();
              onSavePreset(presetName.trim()); setPresetName('');
            }} />
          <button type="button" className="mini" disabled={!presetName.trim()}
            title="把当前的段数与段名存成预设；应用时按这套格子放现有内容"
            onClick={() => { onSavePreset(presetName.trim()); setPresetName(''); }}>存为预设</button>
          {/* 选预设 + 应用是两步：下拉只负责挑，右边「应用」才把分段改成预设的段数与段名。
              应用不覆盖内容——现有文字按顺序放进这些格子，多出来的并进最后一格。 */}
          <select className="pseg-preset-list" value={selectedId} aria-label="选择分段预设"
            title={presets.length ? '先选预设，再点「应用」换成它的段数与段名（内容保留）' : undefined}
            onChange={event => setSelected(event.target.value)}>
            <option value="">选择预设…</option>
            {presets.map(item => <option key={item.id} value={item.id}>{item.name} · {item.segments.length} 段</option>)}
          </select>
          <button type="button" className="mini" disabled={!selectedId || applying}
            title={selectedId
              ? `应用「${presets.find(item => item.id === selectedId)?.name || ''}」：${presets.find(item => item.id === selectedId)?.segments.length || 0} 段，现有内容按顺序放入，多出的并入最后一段`
              : '先从左边选一个预设'}
            onClick={() => void applySelected()}>应用</button>
          <button type="button" className="mini danger" disabled={!deleteId}
            title={deleteId ? `删除预设「${deleteName}」` : '没有可删除的预设'}
            onClick={() => deleteId && onDeletePreset(deleteId)}>删除</button>
        </div></details>
      )}

      {segments.length > 1 && <div className="pseg-navigation" aria-label="分段导航" ref={navRef}>
        {segments.map((segment, index) => {
          const id = segment.id;
          return <button type="button" className={segment.enabled === false ? 'is-off' : ''} key={id}
            {...navDrag.rowProps(index)}
            title={`回到分段 ${index + 1}（按住左右拖动可调整分段顺序）`}
            onPointerDown={event => navDrag.start(event, index)}
            onClick={() => {
              if (Date.now() - navDraggedAt.current < 350) return;
              // 目标落在 sticky 行下面，别刚滚过去就被自己挡住。
              const head = items.current[id]?.querySelector('.pseg-head') as HTMLElement | null;
              setCollapsed(prev => ({ ...prev, [id]: false }));
              scrollBodyTo(head, 40);
            }}>
            <span className="pseg-index">{index + 1}</span><span>{segment.name || `分段 ${index + 1}`}</span>
          </button>;
        })}
      </div>}

      <div className="pseg-columns">
      <div className="pseg-list" ref={listRef}>
        {segments.map((segment, index) => (
          <section ref={node => { items.current[segment.id] = node; }}
            className={`pseg-item${collapsed[segment.id] ? ' is-collapsed' : ''}${segment.enabled === false ? ' is-off' : ''}${segment.locked ? ' is-locked' : ''}`} key={segment.id}>
            <header className="pseg-head">
              <button type="button" className="pseg-fold"
                aria-label={collapsed[segment.id] ? `展开第 ${index + 1} 段` : `收起第 ${index + 1} 段`}
                aria-expanded={!collapsed[segment.id]}
                onClick={() => toggleCollapse(segment.id)}>
                {collapsed[segment.id] ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              </button>
              <span className="pseg-index" aria-hidden="true">{index + 1}</span>
              <NameSuggest
                wrapClassName="pseg-name-wrap"
                className="pseg-name"
                value={segment.name}
                ariaLabel={`第 ${index + 1} 段名称`}
                placeholder={`分段 ${index + 1}`}
                title="改分段名，只影响这里显示，不进入提示词；点开可从已有段名 / 名称预设里选"
                options={namePicker?.options || []}
                onSaveOption={namePicker?.onSave}
                onDeleteOption={namePicker?.onDelete}
                saveLabel={name => `存为分段名预设「${name}」`}
                onChange={value => onChange(segment.id, { name: value })}
              />
              {/* 名称之外的部分收成一个整体：窄窗口折到第二行，而不是每件控件各占一行。 */}
              <span className="pseg-meta">
                {/* 词条数同时是词条清单的入口：一个位置既报数又能展开，不再单独加一个按钮。 */}
                <button type="button" className={`pseg-count${openTags[segment.id] && !collapsed[segment.id] ? ' is-open' : ''}`}
                  aria-expanded={Boolean(openTags[segment.id] && !collapsed[segment.id])}
                  aria-label={`${openTags[segment.id] ? '收起' : '展开'}第 ${index + 1} 段的词条清单`}
                  title="词条清单：一行一条、同项归组、重复高亮"
                  onClick={() => {
                    setOpenTags(prev => ({ ...prev, [segment.id]: !prev[segment.id] }));
                    // 分身收起时点清单要能直接看到：顺手把这一段展开，避免「点了没反应」。
                    if (collapsed[segment.id]) setCollapsed(prev => ({ ...prev, [segment.id]: false }));
                  }}>
                  <ListTree size={11} aria-hidden="true" />
                  <span>{segment.enabled === false ? '已停用' : `${countTags(segment[field] || '')} 词条`}</span>
                </button>
                <label className="pseg-enable" title="关掉后这一段不拼进提示词，内容原样保留">
                  <input type="checkbox" checked={segment.enabled !== false}
                    aria-label={`启用第 ${index + 1} 段`}
                    onChange={event => onChange(segment.id, { enabled: event.target.checked })} />
                  <span>启用</span>
                </label>
                <span className="pseg-tools">
                  <button type="button" className="pseg-tool" title="逐词翻译与编辑" aria-label={`翻译第 ${index + 1} 段`}
                    disabled={disabled || !segment[field]?.trim()} onClick={event => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      setTranslation({ id: segment.id, text: segment[field] || '', at: { x: rect.left, y: rect.bottom } });
                    }}><Languages size={13}/></button>
                  <button type="button" className="pseg-tool" title="从词库取词" aria-label={`从词库取词到第 ${index + 1} 段`}
                    onClick={() => onPick(segment.id)}>
                    <Library size={12} />
                  </button>
                  <button type="button" className={`pseg-tool${segment.locked ? ' is-locked' : ''}`}
                    title={segment.locked ? '已锁定：回填时保持这一段不变，点击解锁' : '锁定：回填时不覆盖这一段'}
                    aria-label={`${segment.locked ? '解锁' : '锁定'}第 ${index + 1} 段`}
                    aria-pressed={Boolean(segment.locked)}
                    onClick={() => onChange(segment.id, { locked: !segment.locked })}>
                    {segment.locked ? <Lock size={12} /> : <LockOpen size={12} />}
                  </button>
                  <button type="button" className="pseg-tool" title="从光标处拆成两块" aria-label={`拆分第 ${index + 1} 段`}
                    onClick={() => onSplit(segment.id, areas.current[segment.id]?.selectionStart ?? (segment[field] || '').length, field)}>
                    <Split size={12} />
                  </button>
                  <button type="button" className="pseg-tool"
                    title="并入上一段：本段内容接在上一段后面（保留上一段名）"
                    aria-label={`把第 ${index + 1} 段并入上一段`}
                    disabled={index === 0} onClick={() => onMerge(segment.id, 'up')}>
                    <ArrowUpToLine size={12} aria-hidden="true" />
                  </button>
                  <button type="button" className="pseg-tool"
                    title="并入下一段：本段内容排在下一段前面（保留下一段名）"
                    aria-label={`把第 ${index + 1} 段并入下一段`}
                    disabled={index === segments.length - 1} onClick={() => onMerge(segment.id, 'down')}>
                    <ArrowDownToLine size={12} aria-hidden="true" />
                  </button>
                  <button type="button" className="pseg-tool danger"
                    title="删除此段及其内容"
                    aria-label={`删除第 ${index + 1} 段`} onClick={() => onRemove(segment.id)}>
                    <X size={12} aria-hidden="true" />
                  </button>
                </span>
              </span>
            </header>
            {!collapsed[segment.id] && (
              <TagSuggestTextarea
                textareaRef={el => { areas.current[segment.id] = el; }}
                id={id}
                disabled={disabled}
                dictSuggest={dictSuggest}
                promptField={field}
                ariaLabel={`${segment.name || '分段'} 内容`}
                value={segment[field] || ''}
                onChange={value => onChange(segment.id, { [field]: value })}
                placeholder={dictSuggest
                  ? '直接打字：先联想自己的词库，再查离线词典（中英互查）；逗号或换行分隔'
                  : '直接打字即可从词库联想；逗号或换行分隔，这一段的词条按顺序拼进最终提示词'}
              />
            )}
            {!collapsed[segment.id] && openTags[segment.id] && (
              <PromptTagList text={segment[field] || ''} disabled={disabled}
                shared={tagIndex} selfId={segment.id}
                onLocate={(start, end) => locateTag(segment.id, start, end)}
                onWeight={(key, weight) => editTags(segment.id, reweightTag(segment[field] || '', key, weight))}
                onDedupe={key => editTags(segment.id, dedupeTag(segment[field] || '', key))}
                onRemove={key => editTags(segment.id, removeTag(segment[field] || '', key))}
                onReorder={(key, targetKey) => editTags(segment.id, movePromptTagGroup(segment[field] || '', key, targetKey))} />
            )}
          </section>
        ))}
        {!segments.length && (
          <p className="pseg-empty muted small-text">还没有分段。先加一段，再往里填提示词。</p>
        )}
      </div>
      {showZh && <PromptZhView segments={segments} field={field} onLocate={locateFromZh} onClose={onCloseZh} />}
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
        <button type="button" className="mini" disabled={disabled || !hasDuplicates}
          title="按逗号和换行去重，保留启用分段中第一次出现的词及权重"
          onClick={() => deduped.forEach((segment, index) => {
            if (segment !== segments[index]) onChange(segment.id, { [field]: segment[field] });
          })}>去重</button>
        {segments.length > 1 && (
          <button type="button" className="mini"
            onClick={() => setCollapsed(allCollapsed ? {} : Object.fromEntries(segments.map(s => [s.id, true])))}>
            {allCollapsed ? '全部展开' : '全部收起'}
          </button>
        )}
        {total > 0 && <button type="button" className="linklike" onClick={onClear}>清空</button>}
        {onCopy && <button type="button" className="linklike" onClick={onCopy}>{copyLabel || '复制提示词'}</button>}
        <span className="muted small-text">{segments.length} 段 · {total} 词条{offCount ? ` · ${offCount} 段未启用` : ''} · 从上到下合并</span>
      </footer>
      <TranslateCard open={Boolean(translation)} text={translation?.text || ''} at={translation?.at || null}
        onClose={() => setTranslation(null)} onToast={() => {}}
        onUpdate={translation ? text => onChange(translation.id, { [field]: text }) : undefined}
        onApply={translation ? text => { onChange(translation.id, { [field]: text }); setTranslation(null); } : undefined}/>
    </div>
  );
}
