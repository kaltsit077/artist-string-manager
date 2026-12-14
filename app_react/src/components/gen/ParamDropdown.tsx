import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';

const PANEL_W = 300;
const MARGIN = 8;

/**
 * 工具条上的参数下拉：按钮显示当前值，面板浮在按钮下方（空间不够时翻到上方）。
 * 面板 portal 到 body，避免被画布或工具条的 transform / overflow 影响定位。
 * flashKey 变一次就播一次脉冲，用来提示「这里刚变了」。
 */
export function ParamDropdown(props: {
  label: string;
  value: string;
  title: string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  flashKey: number;
  /** 窄窗口会收起文字标签；纯数字的值（如种子）必须保留标签，否则看不出是什么。 */
  keepLabel?: boolean;
  children: ReactNode;
}) {
  const { label, value, title, open, onToggle, onClose, flashKey, keepLabel, children } = props;
  const btnRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  const place = useCallback(() => {
    const btn = btnRef.current, panel = panelRef.current;
    if (!btn || !panel) return;
    const r = btn.getBoundingClientRect();
    const w = panel.offsetWidth || PANEL_W;
    const h = panel.offsetHeight;
    const left = Math.min(Math.max(MARGIN, r.left), Math.max(MARGIN, window.innerWidth - w - MARGIN));
    const below = r.bottom + 6;
    const above = r.top - 6 - h;
    const top = below + h > window.innerHeight - MARGIN && above >= MARGIN ? above : below;
    setPos({ left: Math.round(left), top: Math.round(Math.min(Math.max(MARGIN, top), Math.max(MARGIN, window.innerHeight - h - MARGIN))) });
  }, []);

  useLayoutEffect(() => { if (open) place(); }, [open, place]);

  useEffect(() => {
    if (!open) { setPos(null); return; }
    const onDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement;
      // 输入框右键菜单（复制/粘贴/全选）挂到 body 上，点它不算「点到浮层外」。
      // 若在这里关掉浮层，输入框会在异步读剪贴板返回前卸载，React 的 onChange 再也触发不了，
      // 粘贴就白点了（种子这类浮层里的 number 框最明显）。
      if (target.closest?.('.ctx-menu')) return;
      // 右键按下只用于弹菜单，不关浮层。
      if (event.button !== 0) return;
      if (panelRef.current?.contains(target) || btnRef.current?.contains(target)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', place);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', place);
    };
  }, [open, onClose, place]);

  return (
    <>
      <button ref={btnRef} type="button" className={`param-quick${open ? ' is-open' : ''}${keepLabel ? ' is-keep-label' : ''}`}
        aria-expanded={open} aria-haspopup="dialog" title={title} onClick={onToggle}>
        {flashKey > 0 && <span key={flashKey} className="param-quick-pulse" aria-hidden="true" />}
        <span className="param-quick-label">{label}</span>
        <span className="param-quick-value">{value}</span>
        <ChevronDown size={13} className="param-quick-caret" aria-hidden="true" />
      </button>
      {open && createPortal(
        <div ref={panelRef} className="param-popover" role="dialog" aria-label={title}
          style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width: PANEL_W }}>
          <header className="param-popover-head">
            <strong>{title}</strong>
            <span className="muted small-text">改动立即生效</span>
          </header>
          <div className="param-popover-body">{children}</div>
        </div>,
        document.body
      )}
    </>
  );
}
