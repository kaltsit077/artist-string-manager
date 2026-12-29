import { useEffect, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { createPortal } from 'react-dom';
import { getApi } from '../../lib/api';
import {
  dictQueryReady, dictSuggestions, librarySuggestions, mergeSuggestions, type TagSuggestion
} from '../../lib/tag-suggest';
import { normalizePromptPunctuation } from '../../lib/format';
import { registerPromptUndo } from '../../lib/prompt-undo';
import { useLibrary } from '../../store/library';
import type { DictItem } from '../../types';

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
  /** 所属分段 id：右键「翻译选中」据此把译文写回正确的分段。 */
  segmentId?: string;
  /** 框内选区变化（选中 / 取消选中，起止为段内偏移）：中文对照开着时，右侧只显示选中的这部分。 */
  onSelectRange?: (start: number, end: number) => void;
}) {
  const { value, onChange, id, ariaLabel, placeholder, className, minHeight = 66, disabled, textareaRef, dictSuggest = false,
    promptField = 'text', segmentId = '', onSelectRange } = props;
  const api = getApi();
  const { groups, sections } = useLibrary();
  const localRef = useRef<HTMLTextAreaElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [caret, setCaret] = useState(value.length);
  const [active, setActive] = useState(0);
  const [anchor, setAnchor] = useState<{ left: number; top: number; width: number } | null>(null);
  const [dictHit, setDictHit] = useState<DictItem[]>([]);
  // 词典检索的世代号：只认最后一次输入的结果，过期响应直接丢掉。
  const dictToken = useRef(0);

  // ===== 撤回 / 重做 =====
  // 受控输入框的值由 React 回写：右键加权 / 翻译 / 规范化标点、失焦规范化、差异条追加、
  // 联想带入都会重置浏览器原生撤销栈，所以在这里自己记一份值快照。
  // 连续打字（600ms 内、每次只增减 1 字符）并成一步；其它改动（整段替换、带入选词）单独成步。
  const undoRef = useRef<{ past: string[]; future: string[]; last: string; lastAt: number; grouping: boolean }>({
    past: [], future: [], last: value, lastAt: 0, grouping: false
  });
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  useEffect(() => {
    const h = undoRef.current;
    if (value === h.last) return;
    const prev = h.last;
    const now = Date.now();
    const small = Math.abs(value.length - prev.length) <= 1;
    const continueGroup = h.grouping && small && now - h.lastAt < 600;
    if (!continueGroup) {
      h.past.push(prev);
      if (h.past.length > 120) h.past.shift();
      h.future = [];
    }
    h.last = value;
    h.lastAt = now;
    h.grouping = small;
  }, [value]);

  const restoreValue = (next: string) => {
    onChangeRef.current(next);
    setCaret(next.length);
    requestAnimationFrame(() => {
      const el = localRef.current;
      if (!el) return;
      el.focus();
      try { el.setSelectionRange(next.length, next.length); } catch { /* 非文本框忽略 */ }
    });
  };
  const undo = () => {
    const h = undoRef.current;
    const prev = h.past.pop();
    if (prev === undefined) return false;
    h.future.push(h.last);
    h.last = prev;
    h.lastAt = 0;
    h.grouping = false;
    restoreValue(prev);
    return true;
  };
  const redo = () => {
    const h = undoRef.current;
    const next = h.future.pop();
    if (next === undefined) return false;
    h.past.push(h.last);
    h.last = next;
    h.lastAt = 0;
    h.grouping = false;
    restoreValue(next);
    return true;
  };
  // 登记给右键菜单读取撤销 / 重做可用状态；每次渲染刷新闭包，卸载自动注销。
  useEffect(() => {
    const el = localRef.current;
    if (!el) return;
    return registerPromptUndo(el, {
      undo, redo,
      canUndo: () => undoRef.current.past.length > 0,
      canRedo: () => undoRef.current.future.length > 0
    });
  });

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
    // 撤回 / 重做优先于联想面板：Ctrl+Z 撤销，Ctrl+Shift+Z 或 Ctrl+Y 重做。
    const mod = (event.ctrlKey || event.metaKey) && !event.altKey;
    if (mod && !disabled) {
      const key = event.key.toLowerCase();
      if (key === 'z' || key === 'y') {
        event.preventDefault();
        if (key === 'y' || event.shiftKey) redo();
        else undo();
        return;
      }
    }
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
        data-segment-id={segmentId}
        rows={2}
        onChange={event => { onChange(event.target.value); setCaret(event.target.selectionStart); }}
        onSelect={event => {
          setCaret(event.currentTarget.selectionStart);
          onSelectRange?.(event.currentTarget.selectionStart, event.currentTarget.selectionEnd);
        }}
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
      {anchor && typeof document !== 'undefined' && createPortal(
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
