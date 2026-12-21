import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BookmarkPlus, ChevronDown, X } from 'lucide-react';

export type NameSuggestion = {
  key: string;
  label: string;
  hint?: string;
  /** 持久保存的名称预设：下拉行右侧给删除按钮；当前分段里临时出现过的名字不带这个标记。 */
  removable?: boolean;
};

/** 名称选择所需的一份数据：选项 + 存/删预设（分段名在输入框里直接维护预设）。 */
export type NamePicker = {
  options: NameSuggestion[];
  onSave?: (name: string) => void;
  onDelete?: (key: string) => void;
};

/**
 * 名称输入 + 可搜索下拉：焦点进来先给完整清单，打字后按名字过滤；
 * 点选项或回车（需先用 ↑↓ 高亮）取用，Esc / Tab / 点外面收起。
 *
 * 与 SearchSelect 共用 `.ss-pop` / `.ss-list` / `.ss-opt` 的浮层外观与定位规则（浮层挂 body、
 * fixed 实测坐标、叠层取 --z-popover），但这里输入框本身可打字，因此不复用触发器结构。
 */
export function NameSuggest(props: {
  value: string;
  onChange: (value: string) => void;
  /** 选中选项的额外动作（如角色预设要连同正文一起带入）；不传则只把值改成选项名。 */
  onPick?: (option: NameSuggestion) => void;
  options: NameSuggestion[];
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  wrapClassName?: string;
  title?: string;
  disabled?: boolean;
  /** 把当前输入的文本存成名称预设；传了才在下拉底部出现这行。 */
  onSaveOption?: (name: string) => void;
  /** 删除可移除的预设项（option.removable）。 */
  onDeleteOption?: (key: string) => void;
  saveLabel?: (name: string) => string;
  emptyText?: string;
}) {
  const {
    value, onChange, onPick, options, id, ariaLabel, placeholder, className, wrapClassName, title,
    disabled, onSaveOption, onDeleteOption, saveLabel, emptyText = '没有匹配的名称'
  } = props;
  const wrap = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  // 聚焦 / 刚选完时下拉先给全量清单；只有用户真的打字才按输入过滤，避免「默认名 分段 5」把清单滤空。
  const [typed, setTyped] = useState(false);
  const [active, setActive] = useState(-1);
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);

  const trimmed = value.trim();
  const query = typed ? trimmed.toLocaleLowerCase() : '';
  const shown = useMemo(() => {
    if (!query) return options;
    return options.filter(option => option.label.toLocaleLowerCase().includes(query));
  }, [options, query]);
  // 已存过的预设不再重复提示保存；当前分段里临时出现的名字仍可再存一份成持久预设。
  const canSave = Boolean(onSaveOption && trimmed)
    && !options.some(option => option.removable && option.label === trimmed);
  const hasContent = shown.length > 0 || canSave;
  const expanded = open && hasContent;

  const close = () => { setOpen(false); setTyped(false); setActive(-1); };
  const pick = (option: NameSuggestion) => {
    if (onPick) onPick(option);
    else onChange(option.label);
    close();
  };

  useEffect(() => {
    if (!open) return;
    const onDocDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (wrap.current?.contains(target) || pop.current?.contains(target)) return;
      close();
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [open]);

  useEffect(() => {
    if (!expanded) { setAnchor(null); return; }
    const measure = () => {
      const rect = wrap.current?.getBoundingClientRect();
      if (!rect) return;
      const width = Math.max(rect.width, 200);
      const height = Math.min(pop.current?.offsetHeight || 240, 300);
      const below = window.innerHeight - rect.bottom - 12;
      const up = below < height && rect.top > below;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      setAnchor({ left, top: up ? rect.top - 4 : rect.bottom + 4, width, up });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [expanded, shown.length, canSave]);

  const labelOfSave = (name: string) => (saveLabel ? saveLabel(name) : `存为名称预设「${name}」`);

  return (
    <div className={`name-suggest${expanded ? ' is-open' : ''}${wrapClassName ? ` ${wrapClassName}` : ''}`} ref={wrap}>
      <input
        id={id}
        type="text"
        className={className}
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        title={title}
        aria-label={ariaLabel}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        autoComplete="off"
        spellCheck={false}
        onChange={event => {
          setTyped(true);
          setActive(-1);
          onChange(event.target.value);
          if (!open) setOpen(true);
        }}
        onFocus={() => { setTyped(false); setActive(-1); setOpen(true); }}
        onClick={() => { if (!open) { setTyped(false); setActive(-1); setOpen(true); } }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') { if (expanded) { event.preventDefault(); close(); } return; }
          if (event.key === 'Tab') { if (open) close(); return; }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (!open) { setTyped(false); setActive(-1); setOpen(true); return; }
            if (!shown.length) return;
            event.preventDefault();
            setActive(prev => {
              if (event.key === 'ArrowDown') return prev < 0 ? 0 : Math.min(shown.length - 1, prev + 1);
              return prev < 0 ? shown.length - 1 : Math.max(0, prev - 1);
            });
            return;
          }
          if (event.key === 'Enter' && expanded) {
            if (active >= 0 && shown[active]) { event.preventDefault(); pick(shown[active]); }
            else { setOpen(false); setTyped(false); setActive(-1); }
          }
        }}
      />
      <ChevronDown className="name-suggest-caret" size={11} aria-hidden="true" />
      {expanded && createPortal(
        <div
          className={`ss-pop is-floating name-suggest-pop${anchor?.up ? ' is-up' : ''}`}
          ref={pop}
          style={anchor ? {
            left: anchor.left, top: anchor.top, width: anchor.width,
            transform: anchor.up ? 'translateY(-100%)' : undefined
          } : { left: 0, top: 0, width: 0, visibility: 'hidden' }}
        >
          <div className="ss-list" role="listbox" aria-label={ariaLabel ? `${ariaLabel}可选名称` : '可选名称'}>
            {shown.map((option, index) => (
              <div key={option.key} className={`ss-opt name-suggest-row${index === active ? ' is-active' : ''}`}>
                <button type="button" role="option" aria-selected={index === active}
                  className="name-suggest-pick"
                  title={option.hint ? `${option.label} · ${option.hint}` : option.label}
                  onMouseDown={event => event.preventDefault()}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => pick(option)}>
                  <span className="ss-opt-label">{option.label}</span>
                  {option.hint && <span className="ss-opt-hint">{option.hint}</span>}
                </button>
                {option.removable && onDeleteOption && (
                  <button type="button" className="name-suggest-del"
                    title={`删除名称预设「${option.label}」`} aria-label={`删除名称预设 ${option.label}`}
                    onMouseDown={event => event.preventDefault()}
                    onClick={() => onDeleteOption(option.key)}>
                    <X size={11} aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
            {canSave && (
              <button type="button" className="ss-opt name-suggest-save"
                title="保存后下次可直接从下拉里点选，不用再打字"
                onMouseDown={event => event.preventDefault()}
                onClick={() => { onSaveOption?.(trimmed); close(); }}>
                <BookmarkPlus size={12} aria-hidden="true" />
                <span>{labelOfSave(trimmed)}</span>
              </button>
            )}
            {!shown.length && !canSave && <p className="ss-empty">{emptyText}</p>}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
