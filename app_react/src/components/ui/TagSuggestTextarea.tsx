import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { catClass, formatTag, groupFullPath, matchesTag, MERGE_GROUP } from '../../lib/domain';
import { useLibrary } from '../../store/library';
import type { Entry } from '../../types';

type Suggestion = Entry & { key: string; label: string };

/** 随内容增高、并在当前光标处的词条片段上给出全库联想的输入框。 */
export function TagSuggestTextarea(props: {
  value: string;
  onChange: (value: string) => void;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  minHeight?: number;
  disabled?: boolean;
  textareaRef?: Ref<HTMLTextAreaElement>;
}) {
  const { value, onChange, ariaLabel, placeholder, className, minHeight = 66, disabled, textareaRef } = props;
  const { groups, sections } = useLibrary();
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const [caret, setCaret] = useState(value.length);
  const [active, setActive] = useState(0);
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number } | null>(null);

  useLayoutEffect(() => {
    const el = localRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(minHeight, el.scrollHeight + 2)}px`;
  }, [value, minHeight]);

  // 光标前一段（遇到逗号、中文逗号或换行就截断）即用户正在输入的词条片段。
  const token = useMemo(() => {
    const before = value.slice(0, caret);
    const start = Math.max(before.lastIndexOf(','), before.lastIndexOf('，'), before.lastIndexOf('\n')) + 1;
    return before.slice(start).trim();
  }, [value, caret]);

  const suggestions = useMemo<Suggestion[]>(() => {
    const q = token.trim().toLocaleLowerCase();
    if (q.length < 1) return [];
    const out: Suggestion[] = [];
    for (const [group, data] of Object.entries(groups)) {
      if (group === MERGE_GROUP) continue;
      for (const tag of data.tags || []) {
        if (!tag || !String(tag.text || '').trim() || !matchesTag(tag, q)) continue;
        const text = String(tag.text || '').toLocaleLowerCase();
        // 前缀命中排在说明命中前面，输入的越完整越靠前。
        if (!out.some(item => item.key === `${group}\u0000${tag.text}`)) {
          out.push({
            group, tag,
            key: `${group}\u0000${tag.text}`,
            label: formatTag(groups, group, tag),
            prefix: text.startsWith(q) ? 0 : 1
          } as Suggestion & { prefix: number });
        }
      }
    }
    return out
      .sort((a, b) => (a as any).prefix - (b as any).prefix)
      .slice(0, 8);
  }, [groups, token]);

  const place = () => {
    if (!suggestions.length || !localRef.current) { setAnchor(null); return; }
    const rect = localRef.current.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width, 240), 420);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const below = rect.bottom + 4;
    const top = below + 220 > window.innerHeight ? Math.max(8, rect.top - 224) : below;
    setAnchor({ left, top, width });
  };

  useEffect(() => { setActive(0); place(); }, [suggestions]);

  const accept = (item: Suggestion) => {
    const before = value.slice(0, caret);
    const start = Math.max(before.lastIndexOf(','), before.lastIndexOf('，'), before.lastIndexOf('\n')) + 1;
    const head = `${value.slice(0, start)}${item.label}, `;
    const next = `${head}${value.slice(caret)}`;
    const at = head.length;
    onChange(next);
    setAnchor(null);
    requestAnimationFrame(() => {
      const el = localRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(at, at);
      setCaret(at);
    });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!suggestions.length || !anchor) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(prev => (prev + 1) % suggestions.length); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(prev => (prev - 1 + suggestions.length) % suggestions.length); }
    else if (event.key === 'Enter' || event.key === 'Tab') { event.preventDefault(); accept(suggestions[active]); }
    else if (event.key === 'Escape') { event.preventDefault(); setAnchor(null); }
  };

  const assignRef = (el: HTMLTextAreaElement | null) => {
    localRef.current = el;
    if (typeof textareaRef === 'function') textareaRef(el);
    else if (textareaRef) (textareaRef as React.MutableRefObject<HTMLTextAreaElement | null>).current = el;
  };

  return (
    <>
      <textarea
        ref={assignRef}
        className={className}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        rows={2}
        onChange={event => { onChange(event.target.value); setCaret(event.target.selectionStart); }}
        onSelect={event => setCaret(event.currentTarget.selectionStart)}
        onKeyDown={onKeyDown}
        onFocus={place}
        onBlur={() => setAnchor(null)}
      />
      {anchor && typeof document !== 'undefined' && createPortal(
        <div className="tag-suggest" role="listbox" aria-label="词库联想"
          style={{ left: anchor.left, top: anchor.top, width: anchor.width }}>
          <div className="tag-suggest-head">词库联想 <span className="muted">↑↓ 选择 · Enter 带入 · Esc 关闭</span></div>
          {suggestions.map((item, index) => (
            <button key={item.key} type="button" role="option" aria-selected={index === active}
              className={`tag-suggest-row ${catClass(item.group)}${index === active ? ' is-active' : ''}`}
              onMouseDown={event => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => accept(item)}>
              <span className="tag-suggest-text">{item.label}</span>
              {item.tag.note && <span className="tag-suggest-note">{item.tag.note}</span>}
              <span className="tag-suggest-group">{groupFullPath(groups, sections, item.group)}</span>
            </button>
          ))}
        </div>,
        document.body
      )}
    </>
  );
}
