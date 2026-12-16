import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { getApi } from '../../lib/api';
import {
  dictQueryReady, dictSuggestions, librarySuggestions, mergeSuggestions, type TagSuggestion
} from '../../lib/tag-suggest';
import { normalizePromptPunctuation } from '../../lib/format';
import { useLibrary } from '../../store/library';
import type { DictItem } from '../../types';
import { TranslateInline } from './TranslateInline';

/** 随内容增高、并在当前光标处的词条片段上给出候选的输入框。
 *  候选有两个来源：自己的词库（始终开）与离线 Danbooru 词典（由调用方用 dictSuggest 开关）。
 *  词典查询按停止输入 180ms 触发并用 token 丢弃过期结果，不做持续轮询。 */
export function TagSuggestTextarea(props: {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
  className?: string;
  minHeight?: number;
  disabled?: boolean;
  textareaRef?: Ref<HTMLTextAreaElement>;
  /** 打字时是否同时联想离线词典（中英互查）。关掉就只联想自己的词库。 */
  dictSuggest?: boolean;
  /** 这个框装的是正面还是负面正文：右键「添加到词库」据此判断选中文字属于哪一段。 */
  promptField?: 'text' | 'negative';
}) {
  const { value, onChange, id, ariaLabel, placeholder, className, minHeight = 66, disabled, textareaRef, dictSuggest = false,
    promptField = 'text' } = props;
  const api = getApi();
  const { groups, sections, toast } = useLibrary();
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [caret, setCaret] = useState(value.length);
  const [active, setActive] = useState(0);
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number } | null>(null);
  const [dictHit, setDictHit] = useState<DictItem[]>([]);
  // 词典检索的世代号：只认最后一次输入的结果，过期响应直接丢掉。
  const dictToken = useRef(0);
  // 输入框内联翻译（右键「翻译这一段 / 选中内容」）：null = 普通输入框。
  const [translateRange, setTranslateRange] = useState<{ from: number; to: number } | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;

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

  // 词典查询：停手 180ms 才发，输入变短或关闭开关就撤销本次待发查询。
  useEffect(() => {
    if (!dictSuggest || !api || !dictQueryReady(token)) { setDictHit([]); return; }
    const mine = ++dictToken.current;
    const timer = window.setTimeout(() => {
      api.dictSearch(token, 8)
        .then((list: any) => { if (mine === dictToken.current) setDictHit(Array.isArray(list) ? list : []); })
        .catch(() => { if (mine === dictToken.current) setDictHit([]); });
    }, 180);
    return () => window.clearTimeout(timer);
  }, [api, dictSuggest, token]);

  // 右键菜单的「翻译」不弹浮层：在文本框上派发 prompt-translate，这里原地切成双语行。
  useEffect(() => {
    if (disabled) return;
    const el = localRef.current;
    if (!el) return;
    const onTranslate = (event: Event) => {
      const detail = (event as CustomEvent).detail || {};
      const current = String(valueRef.current || '');
      if (!current.trim()) return;
      const len = current.length;
      const from = Number.isInteger(detail.from) ? Math.max(0, Math.min(len, detail.from)) : 0;
      const to = Number.isInteger(detail.to) ? Math.max(from, Math.min(len, detail.to)) : len;
      setAnchor(null);
      setTranslateRange({ from, to });
    };
    el.addEventListener('prompt-translate', onTranslate as EventListener);
    return () => el.removeEventListener('prompt-translate', onTranslate as EventListener);
  }, [disabled, translateRange]);

  const suggestions = useMemo<TagSuggestion[]>(() => mergeSuggestions(
    librarySuggestions(groups, sections, token, 6),
    dictSuggest ? dictSuggestions(dictHit, 6) : []
  ), [groups, sections, token, dictSuggest, dictHit]);

  const place = () => {
    if (!suggestions.length || !localRef.current) { setAnchor(null); return; }
    const rect = localRef.current.getBoundingClientRect();
    const width = Math.min(Math.max(rect.width, 240), 420);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const below = rect.bottom + 4;
    const top = below + 220 > window.innerHeight ? Math.max(8, rect.top - 224) : below;
    setAnchor({ left, top, width });
  };

  // 候选变动时重新摆位；但只有本输入框还拿着焦点才允许弹出——
  // 画布窗口的标题栏拖拽会 preventDefault，焦点不会转移，光靠 blur 会出现
  // 「点了别的分段 / 别的窗口，旧面板还挂在那儿」的情况。
  useEffect(() => {
    setActive(0);
    if (typeof document !== 'undefined' && document.activeElement === localRef.current) place();
    else setAnchor(null);
  }, [suggestions]);

  // 文档级兜底：点面板和本输入框以外的任何地方都收起。
  useEffect(() => {
    if (!anchor || typeof document === 'undefined') return;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (localRef.current?.contains(target) || panelRef.current?.contains(target)) return;
      setAnchor(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [anchor]);

  const accept = (item: TagSuggestion) => {
    const before = value.slice(0, caret);
    const start = Math.max(before.lastIndexOf(','), before.lastIndexOf('，'), before.lastIndexOf('\n')) + 1;
    const head = `${value.slice(0, start)}${item.text}, `;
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
      {translateRange ? (
        <TranslateInline
          text={value}
          range={translateRange}
          disabled={disabled}
          onCommit={next => onChange(next)}
          onExit={() => setTranslateRange(null)}
          onToast={toast}
        />
      ) : (
        <textarea
          ref={assignRef}
          id={id}
          className={className}
          value={value}
          disabled={disabled}
          aria-label={ariaLabel}
          placeholder={placeholder}
          spellCheck={false}
          autoComplete="off"
          data-prompt-selection="1"
          data-prompt-field={promptField}
          rows={2}
          onChange={event => { onChange(event.target.value); setCaret(event.target.selectionStart); }}
          onSelect={event => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onFocus={place}
          onBlur={() => {
            setAnchor(null);
            // 失焦自动把中文标点转英文（1:1 字符替换，长度不变，不挪光标偏移）。
            if (disabled) return;
            const next = normalizePromptPunctuation(value);
            if (next !== value) onChange(next);
          }}
        />
      )}
      {!translateRange && anchor && typeof document !== 'undefined' && createPortal(
        <div ref={panelRef} className="tag-suggest" role="listbox" aria-label="提示词联想"
          style={{ left: anchor.left, top: anchor.top, width: anchor.width }}>
          <div className="tag-suggest-head">
            {dictSuggest ? '词库 + 词典联想' : '词库联想'}
            <span className="muted">↑↓ 选择 · Enter 带入 · Esc 关闭</span>
          </div>
          {suggestions.map((item, index) => (
            <button key={item.key} type="button" role="option" aria-selected={index === active}
              className={`tag-suggest-row ${item.tone}${item.kind === 'dict' ? ' is-dict' : ''}${index === active ? ' is-active' : ''}`}
              onMouseDown={event => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              onClick={() => accept(item)}>
              {item.title && <span className="tag-suggest-title">{item.title}</span>}
              <span className="tag-suggest-text">{item.text}</span>
              {item.note && <span className="tag-suggest-note">{item.note}</span>}
              <span className="tag-suggest-group">{item.kind === 'dict' ? (item.from || '词典') : item.from}</span>
            </button>
          ))}
        </div>,
        document.body
      )}
    </>
  );
}
