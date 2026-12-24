import { useCallback, useEffect, useRef, useState } from 'react';
import { getApi } from '../../lib/api';
import { normalizePromptPunctuation, parseTagWeight, reweightSelection, WEIGHT_PRESETS } from '../../lib/format';
import { promptUndoOf } from '../../lib/prompt-undo';
import { ContextMenu, type MenuItem } from './Modal';
import { TranslateCard } from './TranslateCard';

const TEXT_INPUTS = ['text', 'search', 'url', 'tel', 'email', 'password', 'number', ''];

// 选中词加权的档位：小于 1 是减弱，大于 1 是强调。数值写法与词库权重同一套（`1.2::tag::`）。
// 档位本身来自 lib/format 的 WEIGHT_PRESETS（0.1~2.0，步长 0.1），与右键加权菜单共用一份。

/** 选区里真正会被改写的词条数（按逗号/换行切）。 */
function countSelectionTags(text: string): number {
  return String(text || '').split(/[\n,，]+/).filter(part => part.trim()).length;
}

/** 选区里已经带权重的词条数：决定「取消权重」是否可点。 */
function countWeightedTags(text: string): number {
  return String(text || '').split(/[\n,，]+/)
    .map(part => part.trim())
    .filter(Boolean)
    .filter(part => parseTagWeight(part).weight !== 1).length;
}

// 提示词框选中内容入库：由生图页注册处理器，输入框右键菜单只负责把选中的文字和
// 它所在的正文段（正面 / 负面）一起递过去——存整串时要分得清哪段是正面、哪段是负面。
let selectionLibraryHandler: ((text: string, field: 'text' | 'negative') => void) | null = null;
export function registerSelectionLibrary(handler: ((text: string, field: 'text' | 'negative') => void) | null) {
  selectionLibraryHandler = handler;
}

// 提示词框选中画师串后抽卡：同样由生图页注册，和入库菜单项共用选区。
let selectionDrawHandler: ((text: string) => void) | null = null;
export function registerSelectionArtistDraw(handler: ((text: string) => void) | null) {
  selectionDrawHandler = handler;
}

// 输入框 / 控件 / 画布不参与全局文字复制菜单：这些地方有自己的右键语义。
const NO_TEXT_MENU = 'input, textarea, select, option, button, a[href], [role="button"], [role="menuitem"], [contenteditable="true"], img, canvas, svg, video, audio, .ctx-menu, [data-no-text-menu]';

/** 右键位置所在的可复制文字块：从目标往上找到最近的块级容器，取它的整段文字。 */
function textBlockAt(target: HTMLElement): { el: HTMLElement; text: string } | null {
  if (!target || target.nodeType !== 1) return null;
  if (target.closest(NO_TEXT_MENU)) return null;
  if ((getComputedStyle(target) as any).userSelect === 'none') return null;
  let el: HTMLElement | null = target;
  while (el && el !== document.body && el !== document.documentElement) {
    const display = getComputedStyle(el).display;
    if (display !== 'inline' && display !== 'contents') break;
    el = el.parentElement;
  }
  if (!el || el === document.body || el === document.documentElement) return null;
  if (el.closest(NO_TEXT_MENU)) return null;
  if ((getComputedStyle(el) as any).userSelect === 'none') return null;
  const text = String(el.innerText || el.textContent || '').replace(/\u00a0/g, ' ').trim();
  if (!text || text.length > 8000) return null;
  return { el, text };
}

// 输入框右键菜单：Electron 在 Windows 上没有应用菜单时，原生右键只剩「检查」，
// 这里补一份「撤销/剪切/复制/粘贴/全选」，粘贴走主进程剪贴板，不依赖 execCommand。
export function useInputContextMenu(onToast: (message: string) => void) {
  const api = getApi();
  const [state, setState] = useState<{ open: boolean; x: number; y: number; items: MenuItem[]; actions: Record<string, () => void> }>({
    open: false, x: 0, y: 0, items: [], actions: {}
  });
  // 翻译浮层：有选中就翻选中，没选中就翻这一框；浮层里改好的文本点「应用」才写回，
  // 写回范围在触发时就定死（选区，或整框 0..长度），不随光标位置漂移。
  const [translate, setTranslate] = useState<{
    text: string;
    at: { x: number; y: number };
    input: HTMLInputElement | HTMLTextAreaElement;
    from: number;
    to: number;
    readOnly: boolean;
  } | null>(null);
  const translationRange = useRef<{ from: number; to: number } | null>(null);
  const replaceRange = useCallback((el: HTMLInputElement | HTMLTextAreaElement, text: string, from: number, to: number, focus = true) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    const next = String(el.value).slice(0, from) + text + String(el.value).slice(to);
    // React 受控组件必须走原生 setter + input 事件，直接赋 el.value 会被 React 忽略。
    if (setter) setter.call(el, next);
    else el.value = next;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    const caret = from + text.length;
    if (focus) {
      try { el.setSelectionRange(caret, caret); } catch { /* number 类型不支持选区 */ }
      el.focus();
    }
  }, []);

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      const el = event.target as HTMLElement | null;
      if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return;
      const input = el as HTMLInputElement;
      if (input.tagName === 'INPUT' && !TEXT_INPUTS.includes((input.type || '').toLowerCase())) return;
      event.preventDefault();
      event.stopPropagation();

      const value = String(input.value ?? '');
      // number 框拿不到文本选区（selectionStart 为 null），且访问它可能抛 InvalidStateError。
      // 这类框右键粘贴/剪切按「整段」处理，否则新值会被拼到旧值末尾（种子尤其明显）。
      const isNumber = input.tagName === 'INPUT' && (input.type || '').toLowerCase() === 'number';
      const start = isNumber ? 0 : (Number.isInteger(input.selectionStart) ? input.selectionStart! : value.length);
      const end = isNumber ? value.length : (Number.isInteger(input.selectionEnd) ? input.selectionEnd! : value.length);
      const hasSelection = end > start;
      const readOnly = Boolean(input.readOnly || input.disabled);
      const isPromptSelection = (el as HTMLElement).dataset.promptSelection === '1';
      // 提示词框的撤回 / 重做由 TagSuggestTextarea 自己记快照（受控回写会清空浏览器原生撤销栈）。
      const promptUndo = isPromptSelection && el.tagName === 'TEXTAREA'
        ? promptUndoOf(el as HTMLTextAreaElement) : null;
      const canUndo = Boolean(promptUndo?.canUndo());
      const canRedo = Boolean(promptUndo?.canRedo());
      const canSaveSelection = hasSelection && Boolean(selectionLibraryHandler) && isPromptSelection;
      const canDrawSelection = hasSelection && Boolean(selectionDrawHandler) && isPromptSelection;
      const selectedText = value.slice(start, end);
      // 加权只作用于提示词分段框，且要能写回去（只读的框不给改）。
      const canWeightSelection = hasSelection && isPromptSelection && !readOnly;
      const weightedCount = canWeightSelection ? countWeightedTags(selectedText) : 0;
      const selectedTagCount = canWeightSelection ? countSelectionTags(selectedText) : 0;
      // 翻译 / 标点规范化只给提示词框：有选区处理选区，没选区处理整框（范围在触发时定死，不随光标漂移）。
      // 翻译结果在浮层里可编辑，只在用户点「应用」时才把浮层里改好的英文行写回正文（逗号分隔）。
      const promptText = hasSelection ? selectedText : value;
      const rangeFrom = hasSelection ? start : 0;
      const rangeTo = hasSelection ? end : value.length;
      const canEditPrompt = isPromptSelection && !readOnly && Boolean(String(promptText || '').trim());
      const canTranslate = canEditPrompt;
      const canNormalize = canEditPrompt && normalizePromptPunctuation(promptText) !== promptText;
      const copyText = () => {
        const text = hasSelection ? value.slice(start, end) : value;
        api?.copy(text);
        onToast('已复制');
      };
      const applyWeight = (weight: number) => {
        // 加权前先把中文标点转英文（1:1 替换不改偏移），改写后的分隔符也统一成英文逗号。
        const next = reweightSelection(normalizePromptPunctuation(selectedText), weight);
        replaceRange(input, next, start, end);
        // 改完保持同一段仍被选中，方便连着调档位；React 受控值已经同步过，这里直接改选区不会被覆盖。
        try { input.setSelectionRange(start, start + next.length); } catch { /* 支持不到就退化为光标在尾部 */ }
        onToast(weight === 1 ? `已取消 ${selectedTagCount} 条权重` : `已加权 ${selectedTagCount} 条 → ${weight}`);
      };

      const actions: Record<string, () => void> = {
        undo: () => { if (promptUndo?.undo()) onToast('已撤回'); },
        redo: () => { if (promptUndo?.redo()) onToast('已重做'); },
        cut: () => {
          copyText();
          if (!readOnly) replaceRange(input, '', hasSelection ? start : 0, hasSelection ? end : value.length);
        },
        copy: copyText,
        paste: () => {
          if (readOnly) return;
          void api?.readClipboard().then(text => {
            if (text) replaceRange(input, String(text), start, end);
          });
        },
        selectAll: () => { input.focus(); input.select(); },
        translate: () => {
          translationRange.current = { from: rangeFrom, to: rangeTo };
          setTranslate({ text: promptText, at: { x: event.clientX, y: event.clientY },
            input, from: rangeFrom, to: rangeTo, readOnly });
        },
        normalizePunctuation: () => {
          const next = normalizePromptPunctuation(promptText);
          if (next === promptText) { onToast('这段标点已是英文写法'); return; }
          replaceRange(input, next, rangeFrom, rangeTo);
          onToast('已把中文标点转为英文');
        },
        saveSelection: () => selectionLibraryHandler?.(selectedText,
          (el as HTMLElement).dataset.promptField === 'negative' ? 'negative' : 'text'),
        drawSelection: () => selectionDrawHandler?.(selectedText)
      };
      if (canWeightSelection) {
        for (const weight of WEIGHT_PRESETS) actions[`weight:${weight}`] = () => applyWeight(weight);
        actions['weight:reset'] = () => applyWeight(1);
      }

      setState({
        open: true,
        x: event.clientX,
        y: event.clientY,
        actions,
        items: [
          ...(promptUndo
            ? [
              { key: 'undo', label: '撤销', disabled: !canUndo },
              { key: 'redo', label: '重做', disabled: !canRedo },
              { key: 'sep-undo', label: '', separator: true }
            ]
            : []),
          { key: 'cut', label: '剪切', disabled: readOnly || !hasSelection },
          { key: 'copy', label: '复制' },
          { key: 'paste', label: '粘贴', disabled: readOnly },
          { key: 'selectAll', label: '全选', disabled: !value },
          ...(canWeightSelection || canSaveSelection || canDrawSelection || canTranslate
            ? [{ key: 'sep', label: '', separator: true },
              ...(canWeightSelection
                ? [{
                  key: 'weight',
                  label: '加权选中词',
                  children: [
                    ...WEIGHT_PRESETS.filter(weight => weight !== 1).map(weight => ({ key: `weight:${weight}`, label: String(weight) })),
                    { key: 'weight-sep', label: '', separator: true },
                    { key: 'weight:reset', label: '取消权重', disabled: weightedCount === 0 }
                  ]
                }]
                : []),
              ...(canTranslate ? [{ key: 'translate', label: hasSelection ? '翻译选中内容' : '翻译这一段' }] : []),
              ...(isPromptSelection && !readOnly && Boolean(String(promptText || '').trim())
                ? [{ key: 'normalizePunctuation', label: hasSelection ? '规范化选中标点（中文 → 英文）' : '规范化标点（中文 → 英文）', disabled: !canNormalize }]
                : []),
              ...(canSaveSelection ? [{ key: 'saveSelection', label: '将选中内容添加到词库' }] : []),
              ...(canDrawSelection ? [{ key: 'drawSelection', label: '画师串抽卡' }] : [])]
            : [])
        ]
      });
    };

    document.addEventListener('contextmenu', onContextMenu, true);
    return () => document.removeEventListener('contextmenu', onContextMenu, true);
  }, [api, onToast, replaceRange]);

  // 全局文字复制兜底：输入框之外的普通文字（法典提示词、参数说明、差异词条、日志等）
  // 在冒泡阶段接管——组件自己的右键菜单会先 preventDefault，这里看到 defaultPrevented 就放行。
  // 有选中文字就复制选区；没有就复制右键位置所在文字块，并可全选该块。
  // 选中状态记在 selectionchange 里：右键按下时浏览器可能已把选区折叠，靠这份副本仍能复制。
  useEffect(() => {
    let lastRange: Range | null = null;
    let lastText = '';
    const rememberSelection = () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || sel.isCollapsed) return;
      const text = sel.toString();
      if (!text.trim()) return;
      try {
        lastRange = sel.getRangeAt(0).cloneRange();
        lastText = text;
      } catch { /* 选区失效时忽略 */ }
    };
    const onTextContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (!target || target.nodeType !== 1) return;
      if (target.closest('.ctx-menu, input, textarea, select, option, [contenteditable="true"]')) return;
      const sel = window.getSelection();
      let selected = sel && !sel.isCollapsed ? sel.toString() : '';
      if (!selected.trim() && lastRange && lastText) {
        try { if (lastRange.intersectsNode(target)) selected = lastText; } catch { /* 忽略 */ }
      }
      const hasSelection = Boolean(selected.trim());
      const block = textBlockAt(target);
      if (!hasSelection && !block) return;
      event.preventDefault();
      const copySource = hasSelection ? selected : block!.text;
      const actions: Record<string, () => void> = {
        copy: () => { api?.copy(copySource); onToast('已复制'); }
      };
      const items: MenuItem[] = [
        { key: 'copy', label: hasSelection ? '复制' : '复制这段文字' }
      ];
      if (block && hasSelection && block.text !== selected) {
        actions.copyBlock = () => { api?.copy(block.text); onToast('已复制'); };
        items.push({ key: 'copyBlock', label: '复制整段文字' });
      }
      if (block) {
        const blockEl = block.el;
        actions.selectBlock = () => {
          const range = document.createRange();
          range.selectNodeContents(blockEl);
          const current = window.getSelection();
          if (!current) return;
          current.removeAllRanges();
          current.addRange(range);
        };
        items.push({ key: 'selectBlock', label: '全选这段' });
      }
      setState({ open: true, x: event.clientX, y: event.clientY, items, actions });
    };
    document.addEventListener('selectionchange', rememberSelection);
    document.addEventListener('contextmenu', onTextContextMenu);
    return () => {
      document.removeEventListener('selectionchange', rememberSelection);
      document.removeEventListener('contextmenu', onTextContextMenu);
    };
  }, [api, onToast]);

  const menu = (
    <>
      <ContextMenu
        open={state.open}
        x={state.x}
        y={state.y}
        items={state.items}
        onClose={() => setState(prev => ({ ...prev, open: false }))}
        onPick={key => state.actions[key]?.()}
      />
      <TranslateCard
        open={Boolean(translate)}
        text={translate?.text || ''}
        at={translate?.at || null}
        onClose={() => setTranslate(null)}
        onToast={onToast}
        onUpdate={translate ? next => {
          const range = translationRange.current;
          if (!range || translate.readOnly || !translate.input.isConnected) return;
          replaceRange(translate.input, next, range.from, range.to, false);
          range.to = range.from + next.length;
        } : undefined}
        onApply={translate ? next => {
          // 覆盖触发翻译时的那段原文（选中范围或整框），走同一套受控写入。
          const range = translationRange.current;
          if (!translate.readOnly && range) replaceRange(translate.input, next, range.from, range.to, false);
          setTranslate(null);
        } : undefined}
      />
    </>
  );

  return menu;
}
