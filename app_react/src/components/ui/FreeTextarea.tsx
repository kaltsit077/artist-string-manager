import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type TextareaHTMLAttributes } from 'react';
import { Grip } from 'lucide-react';

/**
 * 自由文本编辑框：多行纯文本 + 右下角拖拽改框宽高。
 *
 * 尺寸只是编辑器的本地状态（可选存 localStorage），不写进任何业务数据，
 * 也不参与图片导出：宿主仍然只拿 value / onChange，数据契约保持不变。
 */
export function FreeTextarea(props: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange'> & {
  value: string;
  onChange: (value: string) => void;
  minWidth?: number;
  minHeight?: number;
  maxWidth?: number;
  maxHeight?: number;
  /** 给了就把用户拖出的尺寸记在本地，下次仍按这个尺寸展开。 */
  storageKey?: string;
}) {
  const {
    value, onChange, className = '', style,
    minWidth = 160, minHeight = 56, maxWidth = 1400, maxHeight = 1200,
    storageKey, ...rest
  } = props;

  const readSize = (): { w: number; h: number } | null => {
    if (!storageKey || typeof localStorage === 'undefined') return null;
    try {
      const raw = localStorage.getItem(storageKey);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && Number.isFinite(parsed.w) && Number.isFinite(parsed.h) ? parsed : null;
    } catch { return null; }
  };
  const [box, setBox] = useState<{ w: number; h: number } | null>(readSize);
  const boxRef = useRef(box);
  const drag = useRef<{ x: number; y: number; w: number; h: number } | null>(null);

  const applySize = (next: { w: number; h: number }) => {
    boxRef.current = next;
    setBox(next);
  };

  const startResize = (event: ReactPointerEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const area = event.currentTarget.parentElement?.querySelector('textarea');
    if (!area) return;
    const rect = area.getBoundingClientRect();
    drag.current = { x: event.clientX, y: event.clientY, w: rect.width, h: rect.height };

    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      applySize({
        w: Math.max(minWidth, Math.min(maxWidth, d.w + e.clientX - d.x)),
        h: Math.max(minHeight, Math.min(maxHeight, d.h + e.clientY - d.y))
      });
    };
    const end = () => {
      const saved = boxRef.current;
      if (saved && storageKey && typeof localStorage !== 'undefined') {
        try { localStorage.setItem(storageKey, JSON.stringify(saved)); } catch { /* 隐私模式忽略 */ }
      }
      drag.current = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  const sized: CSSProperties | undefined = box
    ? { width: `${box.w}px`, height: `${box.h}px` }
    : undefined;

  return <div className={`free-textarea${className ? ` ${className}` : ''}`}>
    <textarea {...rest} value={value} onChange={event => onChange(event.target.value)}
      style={{ ...style, ...sized }} />
    <button type="button" className="free-textarea-grip" aria-label="拖动调整文本框大小"
      title="拖动调整文本框大小" onPointerDown={startResize}><Grip size={12}/></button>
  </div>;
}
