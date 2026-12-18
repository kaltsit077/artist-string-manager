import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';

export type SearchSelectOption = { key: string; label: string; hint?: string };

// 可搜索下拉：分组/词条这类长清单用它，点开先给输入框过滤，回车取第一条。
// 只做展示与选择，值仍由调用方持有，不引入全局状态。
//
// 浮层挂到 body（fixed + 实测坐标）：这个控件也会出现在滚动容器里（导入确认表 `.review-list`
// 有 overflow:auto）、以及 future 的 transform 容器里，绝对定位会被裁掉或跟着偏移。
// 浮层本身层级取 --z-popover，不再写死数字。
export function SearchSelect(props: {
  value: string;
  onChange: (key: string) => void;
  options: SearchSelectOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  id?: string;
  ariaLabel?: string;
  disabled?: boolean;
  /** 选项很少时关掉搜索框，只留列表；仍走同一套浮层与定位逻辑。 */
  searchable?: boolean;
  /** 套在触发器外层，供调用方给紧凑场景（筛选行 / 卡片脚）定尺寸。 */
  className?: string;
}) {
  const {
    value, onChange, options, placeholder = '待选择…',
    searchPlaceholder = '输入关键词过滤…', emptyText = '没有匹配项', id, ariaLabel, disabled,
    searchable = true, className = ''
  } = props;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  // 浮层位置：打开时按触发按钮实测一次，滚动/改窗口再测；放不下就翻到按钮上方。
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const current = options.find(option => option.key === value);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (box.current?.contains(target) || pop.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) { setAnchor(null); return; }
    // 浮层高度按实测（首帧用估值），保证「下面放不下就翻上去」的判断不会被裁。
    const measure = () => {
      const trigger = box.current?.querySelector('.ss-trigger') as HTMLElement | null;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const height = Math.min(pop.current?.offsetHeight || 264, 300);
      const below = window.innerHeight - rect.bottom - 12;
      const up = below < height && rect.top > below;
      const width = Math.max(rect.width, searchable ? 200 : 120);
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
  }, [open, searchable]);

  useEffect(() => { if (!open) setQuery(''); }, [open]);

  const shown = useMemo(() => {
    const key = query.trim().toLocaleLowerCase();
    if (!key) return options;
    return options.filter(option =>
      `${option.label} ${option.hint || ''} ${option.key}`.toLocaleLowerCase().includes(key));
  }, [options, query]);

  const pick = (key: string) => { onChange(key); setOpen(false); };

  return (
    <div className={`search-select${className ? ` ${className}` : ''}`} ref={box}>
      <button
        type="button"
        id={id}
        className={`ss-trigger${open ? ' is-open' : ''}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen(prev => !prev)}
      >
        <span className={`ss-value${current ? '' : ' is-empty'}`}>{current?.label || placeholder}</span>
        <span className="ss-caret" aria-hidden><ChevronDown size={14} /></span>
      </button>
      {open && createPortal(
        <div
          className={`ss-pop is-floating${anchor?.up ? ' is-up' : ''}`}
          ref={pop}
          style={anchor ? {
            left: anchor.left, top: anchor.top, width: anchor.width,
            transform: anchor.up ? 'translateY(-100%)' : undefined
          } : { left: 0, top: 0, width: 0, visibility: 'hidden' }}
        >
          {searchable && <input
            className="ss-search"
            type="search"
            value={query}
            autoFocus
            spellCheck={false}
            placeholder={searchPlaceholder}
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && shown.length) { event.preventDefault(); pick(shown[0].key); }
            }}
          />}
          <div className="ss-list" role="listbox">
            {shown.map(option => (
              <button
                key={option.key}
                type="button"
                role="option"
                aria-selected={option.key === value}
                className={`ss-opt${option.key === value ? ' is-active' : ''}`}
                onClick={() => pick(option.key)}
              >
                <span className="ss-opt-label">{option.label}</span>
                {option.hint && <span className="ss-opt-hint">{option.hint}</span>}
              </button>
            ))}
            {!shown.length && <p className="ss-empty">{emptyText}</p>}
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}
