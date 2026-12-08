import { useCallback, useEffect, useState } from 'react';
import { getApi } from '../../lib/api';
import { ContextMenu, type MenuItem } from './Modal';

const TEXT_INPUTS = ['text', 'search', 'url', 'tel', 'email', 'password', 'number', ''];

// 提示词框选中内容入库：由生图页注册处理器，输入框右键菜单只负责把选中的文字递过去。
let selectionLibraryHandler: ((text: string) => void) | null = null;
export function registerSelectionLibrary(handler: ((text: string) => void) | null) {
  selectionLibraryHandler = handler;
}

// 输入框右键菜单：Electron 在 Windows 上没有应用菜单时，原生右键只剩「检查」，
// 这里补一份「撤销/剪切/复制/粘贴/全选」，粘贴走主进程剪贴板，不依赖 execCommand。
export function useInputContextMenu(onToast: (message: string) => void) {
  const api = getApi();
  const [state, setState] = useState<{ open: boolean; x: number; y: number; items: MenuItem[]; actions: Record<string, () => void> }>({
    open: false, x: 0, y: 0, items: [], actions: {}
  });

  const replaceRange = useCallback((el: HTMLInputElement | HTMLTextAreaElement, text: string, from: number, to: number) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    const next = String(el.value).slice(0, from) + text + String(el.value).slice(to);
    // React 受控组件必须走原生 setter + input 事件，直接赋 el.value 会被 React 忽略。
    if (setter) setter.call(el, next);
    else el.value = next;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    const caret = from + text.length;
    try { el.setSelectionRange(caret, caret); } catch { /* number 类型不支持选区 */ }
    el.focus();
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
      const start = Number.isInteger(input.selectionStart) ? input.selectionStart! : value.length;
      const end = Number.isInteger(input.selectionEnd) ? input.selectionEnd! : value.length;
      const hasSelection = end > start;
      const readOnly = Boolean(input.readOnly || input.disabled);
      const canSaveSelection = hasSelection && Boolean(selectionLibraryHandler)
        && (el as HTMLElement).dataset.promptSelection === '1';
      const selectedText = value.slice(start, end);
      const copyText = () => {
        const text = hasSelection ? value.slice(start, end) : value;
        api?.copy(text);
        onToast('已复制');
      };

      // 撤销不进右键菜单（快捷键 Ctrl+Z 仍是浏览器原生行为，不受影响）。
      const actions: Record<string, () => void> = {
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
        saveSelection: () => selectionLibraryHandler?.(selectedText)
      };

      setState({
        open: true,
        x: event.clientX,
        y: event.clientY,
        actions,
        items: [
          { key: 'cut', label: '剪切', disabled: readOnly || !hasSelection },
          { key: 'copy', label: '复制' },
          { key: 'paste', label: '粘贴', disabled: readOnly },
          { key: 'selectAll', label: '全选', disabled: !value },
          ...(canSaveSelection
            ? [{ key: 'sep', label: '', separator: true },
              { key: 'saveSelection', label: '将选中内容添加到词库' }]
            : [])
        ]
      });
    };

    document.addEventListener('contextmenu', onContextMenu, true);
    return () => document.removeEventListener('contextmenu', onContextMenu, true);
  }, [api, onToast, replaceRange]);

  const menu = (
    <ContextMenu
      open={state.open}
      x={state.x}
      y={state.y}
      items={state.items}
      onClose={() => setState(prev => ({ ...prev, open: false }))}
      onPick={key => state.actions[key]?.()}
    />
  );

  return menu;
}
