import { useEffect, useRef, useState } from 'react';
import { GripVertical } from 'lucide-react';

/** 把一项从 from 移到 to（不是两两交换：跨多行拖动时保持中间各项的相对顺序）。纯函数，各列表共用。 */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || from >= list.length || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * 行拖动重排：按住手柄拖，指针经过哪一行就把它标成落点，松开才写回顺序。
 *
 * 两条硬约束：
 * 1. 监听挂在 window 上，不用 setPointerCapture 绑手柄——重排会移动手柄所在的 DOM 节点，
 *    节点一动浏览器就发 lostpointercapture，拖到一半会被强制中断；
 * 2. 拖动途中只更新落点标记，不调用 onReorder——展开的分段里有 textarea，每经过一行就
 *    重排一次会让它反复移动、闪烁。松开时一次性写回，DOM 只动一次。
 */
export function useRowDrag<T extends HTMLElement = HTMLDivElement>(
  onReorder: (from: number, to: number) => void,
  externalListRef?: { current: T | null },
  options?: {
    /** 需要同时保留点击/输入的横向标签（分段导航）：移动超过该像素才进入拖动，0 = 按下即拖。 */
    threshold?: number;
    /** 判定进入拖动时只看哪个轴；默认横向（标签条），any = 横竖都算（会折行的标签条），纵向列表不传 threshold 时不受影响。 */
    axis?: 'x' | 'y' | 'any';
  }
) {
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [overIndex, setOverIndex] = useState<number | null>(null);
  const active = useRef<{ from: number; to: number } | null>(null);
  const ownListRef = useRef<T | null>(null);
  const listRef = (externalListRef ?? ownListRef) as React.RefObject<T>;
  const reorder = useRef(onReorder);
  reorder.current = onReorder;
  const listeners = useRef<{ move?: (e: PointerEvent) => void; stop?: () => void }>({});

  const detach = () => {
    const handlers = listeners.current;
    if (handlers.move) window.removeEventListener('pointermove', handlers.move);
    if (handlers.stop) {
      window.removeEventListener('pointerup', handlers.stop);
      window.removeEventListener('pointercancel', handlers.stop);
    }
    listeners.current = {};
    document.body.style.userSelect = '';
  };

  useEffect(() => detach, []);

  const threshold = Math.max(0, options?.threshold || 0);
  const axis = options?.axis || 'x';

  const start = (event: React.PointerEvent<Element>, index: number) => {
    if (event.button !== 0) return;
    detach();
    const origin = { x: event.clientX, y: event.clientY };
    // threshold > 0：按下先不动，等指针真的移出阈值再算拖动——标签条上的点击仍然能「回到分段」。
    let activated = threshold <= 0;
    const activate = () => {
      activated = true;
      active.current = { from: index, to: index };
      setDragIndex(index);
      setOverIndex(index);
      document.body.style.userSelect = 'none';
    };
    if (activated) {
      event.preventDefault();
      activate();
    }

    const move = (e: PointerEvent) => {
      if (!activated) {
        const dx = Math.abs(e.clientX - origin.x);
        const dy = Math.abs(e.clientY - origin.y);
        const moved = axis === 'y' ? dy : axis === 'any' ? Math.max(dx, dy) : dx;
        if (moved < threshold) return;
        activate();
      }
      e.preventDefault();
      const current = active.current;
      if (!current) return;
      const target = document.elementFromPoint(e.clientX, e.clientY);
      const row = target?.closest<HTMLElement>('[data-row-index]');
      if (!row || !listRef.current?.contains(row)) return;
      const to = Number(row.dataset.rowIndex);
      if (!Number.isInteger(to) || to === current.to) return;
      current.to = to;
      setOverIndex(to);
    };
    const stop = () => {
      const current = active.current;
      active.current = null;
      if (activated) {
        setDragIndex(null);
        setOverIndex(null);
      }
      detach();
      if (activated && current && current.to !== current.from) reorder.current(current.from, current.to);
    };
    listeners.current = { move, stop };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };

  /**
   * data-row-index 供指针命中；data-row-dragging / data-row-over 只给视觉反馈，
   * 不占 className，四处列表不必各自拼状态类。
   */
  const rowProps = (index: number) => ({
    'data-row-index': index,
    'data-row-dragging': dragIndex === index ? '' : undefined,
    'data-row-over': overIndex === index && dragIndex !== index ? '' : undefined
  });
  const isDragging = (index: number) => dragIndex === index;

  return { listRef, dragIndex, start, rowProps, isDragging };
}

/** 拖动手柄：与行内操作按钮并排；只有按住它才进入拖动，不抢输入框选字和按钮点击。 */
export function RowDragHandle(props: {
  drag: ReturnType<typeof useRowDrag<any>>;
  index: number;
  label?: string;
}) {
  const { drag, index, label = '拖动重排' } = props;
  return (
    <button type="button" className="row-drag-handle" title={label} aria-label={label}
      onPointerDown={event => drag.start(event, index)}>
      <GripVertical size={12} aria-hidden="true" />
    </button>
  );
}
