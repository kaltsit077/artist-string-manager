import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ArrowDownToLine, ArrowRight, ArrowUpToLine, ChevronDown, ChevronRight, Languages, Library, ListTree, Lock, LockOpen, Split, X } from 'lucide-react';
import {
  SEGMENT_TEMPLATES, countSegmentsTags, countTags, dedupePromptSegments,
  type PromptSegment, type PromptSegmentPreset
} from '../../lib/format';
import { TagSuggestTextarea } from '../ui/TagSuggestTextarea';
import { NameSuggest, type NamePicker } from '../ui/NameSuggest';
import { ContextMenu } from '../ui/Modal';
import { useRowDrag } from '../ui/useRowDrag';
import { applyZhEdits, PromptZhView, type TranslateScope, type ZhApplyEdit } from './PromptZhView';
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
  /** 右侧中文对照栏：开关在提示词页签行，这里负责渲染、点词条定位与应用写回。 */
  showZh?: boolean;
  /** 中文对照范围：空值 = 整篇；「选中」= 右键翻译选中 / 某一段。 */
  zhScope?: TranslateScope | null;
  onCloseZh?: () => void;
  /** 点分段的翻译按钮：打开右侧中文对照并只翻译这一段。 */
  onZhSegment?: (id: string) => void;
  /** 作用域内回到整篇。 */
  onZhAll?: () => void;
  /** 左侧正文框选中了一部分（或取消选中）：右侧中文对照只显示选中的词条；null = 回到整篇 / 当前作用域。 */
  onZhSelection?: (scope: TranslateScope | null) => void;
  /** 画布提示词窗口：视觉上分成左右两栏（每段可选左/右栏），拼接顺序仍按分段顺序。 */
  columns?: boolean;
}) {
  const { segments, field = 'text', id, disabled, showPresets = true, presets, onChange, onAdd, onRemove, onMerge, onMove, onSplit, onPick, onClear,
    onSavePreset, onApplyPreset, onDeletePreset, onCopy, copyLabel, dictSuggest = false, namePicker, showZh = false, zhScope = null, onCloseZh, onZhSegment, onZhAll, onZhSelection, columns = false } = props;
  const total = countSegmentsTags(segments);
  const deduped = useMemo(() => dedupePromptSegments(segments, field), [segments, field]);
  const hasDuplicates = deduped.some((segment, index) => segment !== segments[index]);
  const offCount = segments.filter(item => item.enabled === false).length;
  const areas = useRef<Record<string, HTMLTextAreaElement | null>>({});
  const items = useRef<Record<string, HTMLElement | null>>({});
  const listRef = useRef<HTMLDivElement>(null);
  // 顶部拼接顺序条：既是「最终拼接顺序」的展示，也是分段导航（点击跳回该段 / 按住拖动排序 / 右键换左右栏）。
  const barRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const [barH, setBarH] = useState(0);
  // 右键菜单：当前只针对某一段的左右栏归属。
  const [colMenu, setColMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  // 刚拖完松手会补发一次 click：短时间内的点击不再触发「回到分段」，避免拖完又跳走。
  const navDraggedAt = useRef(0);
  // 拼接顺序条横竖都会折行，拖动位移按任意方向判断（axis: 'any'）：移动超过阈值才算拖，单纯点击仍是跳回该段。
  const navDrag = useRowDrag((from, to) => {
    const draggedId = segments[from]?.id;
    if (!draggedId) return;
    navDraggedAt.current = Date.now();
    const step = to > from ? 1 : -1;
    for (let at = from; at !== to; at += step) onMove(draggedId, step);
  }, flowRef, { axis: 'any', threshold: 5 });
  // 条高给 sticky 的中文对照栏当顶部偏移（否则滚起来译文栏会钻到顺序条底下）。
  useLayoutEffect(() => {
    const el = barRef.current;
    if (!el) { setBarH(0); return; }
    const measure = () => setBarH(Math.ceil(el.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [segments.length, columns]);
  const [presetName, setPresetName] = useState('');
  const [selected, setSelected] = useState('');
  // 收起只是当前会话的视觉状态：不进预设、不落盘。
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  // 中文栏点词条：等被收起的分段展开、正文框挂上后再选中对应英文词条。
  const [pendingLocate, setPendingLocate] = useState<{ id: string; start: number; end: number } | null>(null);
  // 右侧「定位」是程序化选中左侧词条，不应反过来把右侧作用域缩成一个词条：短时间内的 select 事件忽略。
  const locateAt = useRef(0);
  // 中文栏「应用」：只把改过的词条写回对应分段，其余原文一字不动。
  const applyZh = (edits: ZhApplyEdit[]) => {
    const bySegment = new Map<string, ZhApplyEdit[]>();
    for (const edit of edits) {
      const list = bySegment.get(edit.segmentId) || [];
      list.push(edit);
      bySegment.set(edit.segmentId, list);
    }
    for (const [id, list] of bySegment) {
      const segment = segments.find(item => item.id === id);
      if (!segment) continue;
      onChange(id, { [field]: applyZhEdits(segment[field] || '', list) });
    }
  };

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

  const allCollapsed = segments.length > 0 && segments.every(item => collapsed[item.id]);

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
    locateAt.current = Date.now();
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

  /** 正文框选区变化：中文对照开着时，右侧只显示选中的那部分词条；取消选中回到整篇。 */
  const reportZhSelection = (segment: PromptSegment, start: number, end: number) => {
    if (!showZh || !onZhSelection) return;
    if (Date.now() - locateAt.current < 200) return;
    const text = segment[field] || '';
    const from = Math.max(0, Math.min(start, text.length));
    const to = Math.max(0, Math.min(end, text.length));
    if (to <= from) { onZhSelection(null); return; }
    onZhSelection({ kind: 'selection', segmentId: segment.id, field, from, to, text: text.slice(from, to) });
  };

  /** 作用域指向的分段被删掉时退回整篇，而不是让右侧面板整块消失。 */
  const activeZhScope = zhScope && zhScope.kind === 'selection' && !segments.some(segment => segment.id === zhScope.segmentId)
    ? null : zhScope;

  /** 点拼接顺序条上的一段：展开（若收起）并滚到那一张卡片。 */
  const jumpToSegment = (segmentId: string) => {
    const head = items.current[segmentId]?.querySelector('.pseg-head') as HTMLElement | null;
    setCollapsed(prev => (prev[segmentId] ? { ...prev, [segmentId]: false } : prev));
    scrollBodyTo(head, Math.max(40, barH + 12));
  };

  /** 每段卡片：左右双栏与单栏共用同一份渲染（编号、拖排序、折叠、中文对照定位都按整段顺序）。 */
  const renderSegment = (segment: PromptSegment) => {
    const index = segments.indexOf(segment);
    return (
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
                {/* 词条数只报数：逐词翻译与对照统一在右侧「中文对照」，词条清单不再单独展开。 */}
                <span className="pseg-count" title="词条数；逐词中文对照点右侧翻译按钮，或打开「中文对照」">
                  <ListTree size={11} aria-hidden="true" />
                  <span>{segment.enabled === false ? '已停用' : `${countTags(segment[field] || '')} 词条`}</span>
                </span>
                <label className="pseg-enable" title="关掉后这一段不拼进提示词，内容原样保留">
                  <input type="checkbox" checked={segment.enabled !== false}
                    aria-label={`启用第 ${index + 1} 段`}
                    onChange={event => onChange(segment.id, { enabled: event.target.checked })} />
                  <span>启用</span>
                </label>
                <span className="pseg-tools">
                  <button type="button" className="pseg-tool"
                    title="在右侧中文对照里只翻译这一段" aria-label={`只翻译第 ${index + 1} 段`}
                    disabled={disabled || !segment[field]?.trim()}
                    onClick={() => onZhSegment?.(segment.id)}><Languages size={13}/></button>
                  <button type="button" className="pseg-tool" title="从词库取词" aria-label={`从词库取词到第 ${index + 1} 段`}
                    onClick={() => onPick(segment.id)}>
                    <Library size={12} />
                  </button>
                  {columns && (
                    <button type="button" className={`pseg-tool pseg-col-toggle${segment.col === 'right' ? ' is-right' : ''}`}
                      title={`当前在${segment.col === 'right' ? '右栏' : '左栏'}，点一下换到${segment.col === 'right' ? '左栏' : '右栏'}（只改显示栏位，不改拼接顺序）`}
                      aria-label={`第 ${index + 1} 段切换到${segment.col === 'right' ? '左' : '右'}栏`}
                      aria-pressed={segment.col === 'right'}
                      onClick={() => onChange(segment.id, { col: segment.col === 'right' ? 'left' : 'right' })}>
                      {segment.col === 'right' ? '右' : '左'}
                    </button>
                  )}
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
                segmentId={segment.id}
                value={segment[field] || ''}
                onChange={value => onChange(segment.id, { [field]: value })}
                onSelectRange={(start, end) => reportZhSelection(segment, start, end)}
                placeholder={dictSuggest
                  ? '直接打字：先联想自己的词库，再查离线词典（中英互查）；逗号或换行分隔'
                  : '直接打字即可从词库联想；逗号或换行分隔，这一段的词条按顺序拼进最终提示词'}
              />
            )}
          </section>
    );
  };

  const currentCol = colMenu ? segments.find(segment => segment.id === colMenu.id)?.col : undefined;
  return (
      <div className={`pseg${showZh ? ' is-split' : ''}`}
        style={{ '--pseg-bar-h': `${barH}px` } as CSSProperties}>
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

      {(columns ? segments.length > 0 : segments.length > 1) && (
        <div className="pseg-order" aria-label="最终拼接顺序（发给生图模型）" ref={barRef}>
          <div className="pseg-order-title">
            最终拼接顺序<small>（发给生图模型）</small>
            <span className="pseg-order-hint">单击跳到该段 · 拖动调整顺序{columns ? ' · 右键换左/右栏' : ''}</span>
          </div>
          <div className="pseg-order-flow" ref={flowRef}>
            {segments.map((segment, index) => (
              <span className="pseg-order-step" key={segment.id}>
                {index > 0 && <ArrowRight className="pseg-order-arrow" size={12} aria-hidden="true" />}
                <button type="button"
                  {...navDrag.rowProps(index)}
                  className={`pseg-order-item${segment.enabled === false ? ' is-off' : ''}${segment.col === 'right' ? ' is-right' : ''}`}
                  title={`第 ${index + 1} 段${columns ? ` · ${segment.col === 'right' ? '右栏' : '左栏'}` : ''}；单击跳到这一段，按住拖动调整拼接顺序${columns ? '，右键换到左栏或右栏' : ''}`}
                  onPointerDown={event => navDrag.start(event, index)}
                  onClick={() => {
                    if (Date.now() - navDraggedAt.current < 350) return;
                    jumpToSegment(segment.id);
                  }}
                  onContextMenu={columns ? event => {
                    event.preventDefault();
                    event.stopPropagation();
                    setColMenu({ id: segment.id, x: event.clientX, y: event.clientY });
                  } : undefined}>
                  <span className="pseg-index">{index + 1}</span>
                  <span>{segment.name || `分段 ${index + 1}`}</span>
                  {columns && <small>{segment.col === 'right' ? '右' : '左'}</small>}
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="pseg-columns">
      <div className="pseg-list" ref={listRef}>
        {columns && segments.length > 0 ? <>
          <div className="pseg-col">{segments.filter(item => item.col !== 'right').map(renderSegment)}</div>
          <div className="pseg-col">
            {segments.filter(item => item.col === 'right').map(renderSegment)}
            {!segments.some(item => item.col === 'right') && <p className="pseg-col-empty muted small-text">右栏还没有分段：点上面的拼接顺序条，或段头的「左 / 右」，把某一段换到右栏。</p>}
          </div>
        </> : segments.map(renderSegment)}
        {!segments.length && (
          <p className="pseg-empty muted small-text">还没有分段。先加一段，再往里填提示词。</p>
        )}
      </div>
      {showZh && (
        <PromptZhView segments={segments} field={field} scope={activeZhScope} onLocate={locateFromZh}
          onApply={applyZh} onClose={onCloseZh} onShowAll={onZhAll} />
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
      <ContextMenu open={Boolean(colMenu)} x={colMenu?.x ?? 0} y={colMenu?.y ?? 0}
        items={[
          { key: 'left', label: '放到左栏', disabled: currentCol !== 'right' },
          { key: 'right', label: '放到右栏', disabled: currentCol === 'right' }
        ]}
        onPick={key => {
          if (!colMenu) return;
          onChange(colMenu.id, { col: key === 'right' ? 'right' : 'left' });
          setColMenu(null);
        }}
        onClose={() => setColMenu(null)} />
    </div>
  );
}
