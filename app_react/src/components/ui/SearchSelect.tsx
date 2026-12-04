import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

export type SearchSelectOption = { key: string; label: string; hint?: string };

// 可搜索下拉：分组/词条这类长清单用它，点开先给输入框过滤，回车取第一条。
// 只做展示与选择，值仍由调用方持有，不引入全局状态。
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
}) {
  const {
    value, onChange, options, placeholder = '待选择…',
    searchPlaceholder = '输入关键词过滤…', emptyText = '没有匹配项', id, ariaLabel, disabled
  } = props;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const current = options.find(option => option.key === value);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  useEffect(() => { if (!open) setQuery(''); }, [open]);

  const shown = useMemo(() => {
    const key = query.trim().toLocaleLowerCase();
    if (!key) return options;
    return options.filter(option =>
      `${option.label} ${option.hint || ''} ${option.key}`.toLocaleLowerCase().includes(key));
  }, [options, query]);

  const pick = (key: string) => { onChange(key); setOpen(false); };

  return (
    <div className="search-select" ref={box}>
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
      {open && (
        <div className="ss-pop">
          <input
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
          />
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
        </div>
      )}
    </div>
  );
}
