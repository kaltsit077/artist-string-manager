import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CANVAS_FOLD_H, CANVAS_MAX_ZOOM, CANVAS_MIN_H, CANVAS_MIN_W, CANVAS_MIN_ZOOM, CANVAS_MODULES, PRESET_LABEL,
  addModule, bringToFront, buildPreset, clampWorldPos, clampWorldRect, closeTab, detachTab, findWindowByModule,
  fitViewToContent, focusModule, getModuleMin, mergeTab, mergeWindows, moveTab, removeWindow, windowHasModule, windowTabs,
  type CanvasLayout, type CanvasModuleId, type CanvasPreset, type CanvasRect, type CanvasWindow
} from '../../lib/canvas-layout';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, LayoutGrid, Minus, Maximize2, Minimize2, X, ZoomIn, ZoomOut } from 'lucide-react';

const SNAP = 7, GRID = 8;
/** 滚轮平移灵敏度：原生滚动一格约 100px，这里一格只平移 35px，避免一下滚太远。 */
const WHEEL_PAN_STEP = 0.35;

/** 指针所在的可滚动祖先（到画布为止）在当前方向还能继续滚，就交给它自己滚；滚到头再让画布接手。 */
function scrollsInner(target: EventTarget | null, root: HTMLElement, deltaY: number) {
  let node = target instanceof Element ? target : null;
  while (node && node !== root) {
    if (node instanceof HTMLElement) {
      const overflow = getComputedStyle(node).overflowY;
      if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight + 1) {
        const max = node.scrollHeight - node.clientHeight;
        if (deltaY > 0 ? node.scrollTop < max - 1 : node.scrollTop > 1) return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

type Bounds = { w: number; h: number };
type Props = {
  layout: CanvasLayout;
  onLayoutChange: (layout: CanvasLayout) => void;
  /** helpers.openModule 让模块内容自己把另一个模块叫出来（词库右键 → 词典）。 */
  renderModule: (id: CanvasModuleId, helpers: { openModule: (module: CanvasModuleId) => void }) => ReactNode;
  /** 模块自带的标题栏动作（排在折叠/最小化之前）：如提示词窗口的「角色提示词」小三角。 */
  titleActions?: (id: CanvasModuleId) => ReactNode;
  /** 右侧抽拉面板（角色提示词抽屉）：放在外壳内缘，与画布区同高，不压工具条。 */
  rightPanel?: ReactNode;
  /** 坞里的「词库」项：词库已不在画布上开窗口，点它打开置顶的词库小窗（同一个 LibraryModule）。 */
  onOpenQuickLibrary: () => void;
};

const ICONS: Record<string, string> = {
  account: 'M10 7a3 3 0 1 0 0-6 3 3 0 0 0 0 6M4 18c0-3 2.7-5 6-5s6 2 6 5',
  model: 'M3 5h14M3 10h14M3 15h14M7 5a2 2 0 1 0 4 0M13 10a2 2 0 1 0 4 0M9 15a2 2 0 1 0 4 0',
  style: 'M4 16l4-1 8-8-3-3-8 8zM12 5l3 3',
  prompts: 'M3 4h14v12H3zM6 8h8M6 11h8M6 14h5',
  vibe: 'M10 3c2.5 2.8 4 5 4 7a4 4 0 0 1-8 0c0-2 1.5-4.2 4-7zM8 14c0-1.2.8-2 2-2s2 .8 2 2',
  precise: 'M3 4h14v12H3zM7 9a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4M4 14l4-4 3 3 3-3 2 2M14 5l1.5 1.5L18 4',
  advanced: 'M3 6h14M3 10h14M3 14h14M6 6v-2M12 10v-2M8 14v-2',
  batch: 'M3 4h6v6H3zM11 4h6v6h-6zM3 12h6v6H3zM11 12h6v6h-6z',
  img2img: 'M3 4h9v9H3zM9 12h8v5H9zM5 9l2-2 2 2M12 15l2-2 2 2',
  preview: 'M3 4h14v12H3zM6 8a1 1 0 1 0 2 0 1 1 0 0 0-2 0M4 15l4-4 3 3 2-2 3 3',
  artistDraw: 'M4 4h12v12H4zM7 7h1M12 7h1M7 12h1M12 12h1M9 9h2v2H9z',
  output: 'M5 4h10v12H5zM7.5 8h5M7.5 11h5M7.5 14h3',
  history: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14M10 6v4l3 2',
  library: 'M4 4h4v12H4zM9 4h4v12H9zM14.5 4.5l2 .6-2.7 10.9-2-.6'
};
const KINDS: Record<string, string> = {
  account: '#335943', model: '#3c5a78', style: '#6e5a82', prompts: '#b23b2e',
  vibe: '#6e5a82', precise: '#6e5a82', advanced: '#6e5a82',
  batch: '#9a8438', img2img: '#4e6e63',
  preview: '#3c5a78', history: '#9a8438', artistDraw: '#6e5a82', library: '#6e5a82'
};

function icon(id: string) {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d={ICONS[id] || ICONS.prompts} /></svg>;
}

/** 窗口的最小尺寸按标签条里最严的那个模块算，切到哪一页都不会缩到装不下。 */
function windowMin(win: CanvasWindow): { w: number; h: number } {
  return windowTabs(win).reduce((acc, id) => {
    const m = getModuleMin(id);
    return { w: Math.max(acc.w, m.w), h: Math.max(acc.h, m.h) };
  }, { w: 0, h: 0 });
}

/** 单一职责：画布容器 + 窗口层 + 坞 + 缩放平移 + 对齐。 */
export function CanvasWorkbench({ layout, onLayoutChange, renderModule, titleActions, rightPanel, onOpenQuickLibrary }: Props) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [guides, setGuides] = useState<{ axis: 'v' | 'h'; pos: number }[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [resizing, setResizing] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);
  // 标签组合：整窗拖动/拖标签时悬停的目标窗（高亮待合并）、以及跟随指针的标签幽灵。
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // 标签幽灵只记录起点与模块（拖动中直接改 DOM 的 left/top，不跟着每一步重渲染整个画布）。
  const [tabDrag, setTabDrag] = useState<{ from: string; module: CanvasModuleId; x: number; y: number } | null>(null);
  const tabGhostRef = useRef<HTMLDivElement>(null);
  const tabMoved = useRef(false);
  // 坞和工具条是看图辅助区，折起后把空间还给画布；状态只影响当前会话，不写进布局数据。
  const [dockFold, setDockFold] = useState(false);
  // 工具条默认收起成居中胶囊（触发器 + 缩放常驻），点开才横向展开整条。
  const [toolbarFold, setToolbarFold] = useState(true);
  const spaceDown = useRef(false);

  const bounds = useCallback((): Bounds => {
    const el = canvasRef.current;
    return { w: (el?.clientWidth || 900) / layout.zoom, h: (el?.clientHeight || 600) / layout.zoom };
  }, [layout.zoom]);

  /** 视口在 world 坐标里的矩形：最大化、「适应」和平移都以它为基准。 */
  const viewRect = useCallback((): CanvasRect => {
    const b = bounds();
    return { x: -layout.panX / layout.zoom, y: -layout.panY / layout.zoom, w: b.w, h: b.h };
  }, [bounds, layout.panX, layout.panY, layout.zoom]);

  const worldPoint = useCallback((clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return {
      x: ((clientX - (rect?.left || 0)) - layout.panX) / layout.zoom,
      y: ((clientY - (rect?.top || 0)) - layout.panY) / layout.zoom
    };
  }, [layout.zoom, layout.panX, layout.panY]);

  const patchWindow = useCallback((id: string, patch: Partial<CanvasWindow>) => {
    onLayoutChange({ ...layout, windows: layout.windows.map(w => w.id === id ? { ...w, ...patch } : w) });
  }, [layout, onLayoutChange]);

  /**
   * 把窗口的标题栏带回可见区。无限画布允许窗口停在视口外，但标题栏（折叠/最小化/关闭）一旦
   * 出了视口，人就没法移动也没法关掉。点模块坞时用它把窗口「叫回来」，比让人去找「适应」按钮可靠。
   */
  const revealWindow = useCallback((win: CanvasWindow, base: CanvasLayout): CanvasLayout | null => {
    const v = viewRect();
    const head = 34;
    const margin = 12;
    const right = win.x + win.w, bottom = win.y + head;
    const outside = win.x < v.x + margin || right > v.x + v.w - margin
      || win.y < v.y + margin || bottom > v.y + v.h - margin;
    if (!outside) return null;
    const dx = win.x < v.x + margin ? v.x + margin - win.x
      : right > v.x + v.w - margin ? v.x + v.w - margin - right : 0;
    const dy = win.y < v.y + margin ? v.y + margin - win.y
      : bottom > v.y + v.h - margin ? v.y + v.h - margin - bottom : 0;
    return { ...base, panX: base.panX - dx * base.zoom, panY: base.panY - dy * base.zoom };
  }, [viewRect]);

  /** 点击模块坞 / 拖放：新窗口落在当前视口内，视图平移到别处时也不会加在看不见的位置。 */
  const openModule = (module: CanvasModuleId, at?: { x: number; y: number }) => {
    // 该模块已有窗口（也可能只是某组里的后台标签）：切到那个标签并置顶；标题栏不在视口里时
    // 顺带把视图平移回去。最小化的窗口不渲染，否则点了模块坞会一点反应都没有。
    const existing = findWindowByModule(layout, module);
    if (existing) {
      const front = focusModule(layout, module);
      if (!existing.min) {
        const target = front.windows.find(w => w.id === existing.id) || existing;
        const revealed = revealWindow(target, front);
        if (revealed) onLayoutChange(revealed);
        else if (front !== layout) onLayoutChange(front);
        return;
      }
      const pos = at ? clampWorldPos({ ...existing, x: at.x - existing.w / 2, y: at.y - 40 }) : { x: existing.x, y: existing.y };
      const restored = { ...front, windows: front.windows.map(w => w.id === existing.id ? { ...w, x: pos.x, y: pos.y, min: false } : w) };
      onLayoutChange(revealWindow({ ...existing, x: pos.x, y: pos.y, min: false }, restored) || restored);
      return;
    }
    const view = viewRect();
    const next = addModule(layout, module, bounds(), { x: view.x, y: view.y });
    if (next === layout) return;
    const added = next.windows[next.windows.length - 1];
    const pos = at
      ? clampWorldPos({ ...added, x: at.x - added.w / 2, y: at.y - 40 })
      : { x: added.x, y: added.y };
    onLayoutChange({ ...next, windows: next.windows.map(w => w.id === added.id ? { ...w, x: pos.x, y: pos.y, min: false } : w) });
  };

  /** 坞图标是切换键：已打开就关掉它所在的标签（还有别的标签时只摘掉这一页，最后一个才关整窗），
      没开才用 openModule。只作用于坞点击；拖放与模块内部互相调起仍走 openModule，不被误伤成关闭。 */
  const toggleDockModule = (module: CanvasModuleId) => {
    const opened = findWindowByModule(layout, module);
    if (opened && !opened.min) onLayoutChange(closeTab(layout, opened.id, module));
    else openModule(module);
  };

  const nearest = (value: number, list: number[]) => {
    let best: number | null = null, distance = SNAP;
    for (const target of list) {
      const d = Math.abs(value - target);
      if (d < distance) { distance = d; best = target - value; }
    }
    return best;
  };

  const snapTargets = useCallback((excludeId: string) => {
    const v = viewRect();
    const others = layout.windows.filter(w => w.id !== excludeId && !w.min && !w.max);
    return {
      xs: [v.x, v.x + v.w / 2, v.x + v.w].concat(others.flatMap(w => [w.x, w.x + w.w / 2, w.x + w.w])),
      ys: [v.y, v.y + v.h / 2, v.y + v.h].concat(others.flatMap(w => [w.y, w.y + w.h / 2, w.y + w.h]))
    };
  }, [viewRect, layout.windows]);

  const applySnap = (win: CanvasWindow, rect: CanvasRect) => {
    let { x, y, w, h } = rect;
    const next: { axis: 'v' | 'h'; pos: number }[] = [];
    const t = snapTargets(win.id);
    if (layout.snap) {
      const candidates = [
        { d: nearest(x, t.xs), edge: x, axis: 'v' as const },
        { d: nearest(x + w / 2, t.xs), edge: x + w / 2, axis: 'v' as const },
        { d: nearest(x + w, t.xs), edge: x + w, axis: 'v' as const }
      ].filter(c => c.d !== null).sort((a, b) => Math.abs(a.d!) - Math.abs(b.d!))[0];
      if (candidates) { x += candidates.d!; next.push({ axis: 'v', pos: candidates.edge + candidates.d! }); }
      const vc = [
        { d: nearest(y, t.ys), edge: y, axis: 'h' as const },
        { d: nearest(y + h / 2, t.ys), edge: y + h / 2, axis: 'h' as const },
        { d: nearest(y + h, t.ys), edge: y + h, axis: 'h' as const }
      ].filter(c => c.d !== null).sort((a, b) => Math.abs(a.d!) - Math.abs(b.d!))[0];
      if (vc) { y += vc.d!; next.push({ axis: 'h', pos: vc.edge + vc.d! }); }
    }
    if (layout.grid) {
      if (!next.some(g => g.axis === 'v')) x = Math.round(x / GRID) * GRID;
      if (!next.some(g => g.axis === 'h')) y = Math.round(y / GRID) * GRID;
    }
    setGuides(next);
    return { x, y, w, h };
  };

  const startDrag = (event: React.PointerEvent, win: CanvasWindow, fromHeader = false) => {
    const target = event.target as HTMLElement;
    if (win.max || spaceDown.current || target.closest('button')) return;
    // 从窗口外框/内容空白处拖动时，不抢输入框、图片、链接和缩放把手的交互。
    if (!fromHeader && target.closest('input, textarea, select, a, img, canvas, label, [contenteditable], .cw-rs')) return;
    event.preventDefault();
    onLayoutChange(bringToFront(layout, win.id));
    const origin = worldPoint(event.clientX, event.clientY);
    const start = { x: win.x, y: win.y };
    let latest = layout;
    let over: string | null = null;
    setDragging(win.id);
    const move = (ev: PointerEvent) => {
      const p = worldPoint(ev.clientX, ev.clientY);
      const rect = applySnap(win, { ...start, x: start.x + p.x - origin.x, y: start.y + p.y - origin.y, w: win.w, h: win.h });
      const fitted = clampWorldPos(rect);
      latest = {
        ...bringToFront(layout, win.id),
        windows: layout.windows.map(w => w.id === win.id ? { ...w, x: fitted.x, y: fitted.y } : w)
      };
      onLayoutChange(latest);
      // 拖动中的窗已 pointer-events: none，elementFromPoint 能穿透到下面的窗口：
      // 悬停在另一个窗口上就高亮它，松手把整窗（连同所有标签）并进去，和浏览器合窗口一致。
      const hit = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
      const overEl = hit?.closest('.cw-window') as HTMLElement | null;
      const id = overEl?.dataset.windowId || null;
      const nextOver = id && id !== win.id ? id : null;
      if (nextOver !== over) { over = nextOver; setDropTarget(nextOver); }
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      setDragging(null); setGuides([]); setDropTarget(null);
      if (over) onLayoutChange(mergeWindows(latest, win.id, over));
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };

  /**
   * 标签拖拽：单标签窗口直接按整窗拖动（拖到别的窗口上会合并整窗）；多标签窗口里拖的是单个标签——
   * 拖到别的窗口上合并、拖出窗口松手拆成独立窗口、在本窗标签条内左右拖调整顺序。
   */
  const startTabDrag = (event: React.PointerEvent, win: CanvasWindow, module: CanvasModuleId) => {
    if (win.max || spaceDown.current) return;
    if ((event.target as HTMLElement).closest('.cw-tab-close')) return;
    const tabs = windowTabs(win);
    if (tabs.length <= 1) { startDrag(event, win, true); return; }
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const front = bringToFront(layout, win.id);
    if (front !== layout) onLayoutChange(front);
    const winEl = (event.currentTarget as HTMLElement).closest('.cw-window') as HTMLElement | null;
    const startX = event.clientX, startY = event.clientY;
    const latest = front;
    let over: string | null = null;
    let outside = false;
    tabMoved.current = false;
    setTabDrag({ from: win.id, module, x: startX, y: startY });
    const move = (ev: PointerEvent) => {
      if (!tabMoved.current && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
      tabMoved.current = true;
      const ghost = tabGhostRef.current;
      if (ghost) { ghost.style.left = `${ev.clientX + 12}px`; ghost.style.top = `${ev.clientY + 14}px`; }
      const rect = winEl?.getBoundingClientRect();
      outside = !rect || ev.clientX < rect.left || ev.clientX > rect.right || ev.clientY < rect.top || ev.clientY > rect.bottom;
      let nextOver: string | null = null;
      if (outside) {
        const hit = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
        const overEl = hit?.closest('.cw-window') as HTMLElement | null;
        const id = overEl?.dataset.windowId || null;
        nextOver = id && id !== win.id ? id : null;
      }
      if (nextOver !== over) { over = nextOver; setDropTarget(nextOver); }
    };
    const up = (ev: PointerEvent) => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      setDropTarget(null);
      setTabDrag(null);
      if (!tabMoved.current) return;
      if (over) {
        onLayoutChange(mergeTab(latest, win.id, module, over));
        return;
      }
      if (outside) {
        // 拖出窗口松手：按模块默认尺寸在松手处落成独立窗口（夹在画布工作区范围内）。
        const meta = CANVAS_MODULES.find(m => m.id === module)!;
        const b = bounds();
        const w = Math.min(meta.w, Math.max(CANVAS_MIN_W, Math.round(b.w) - 16));
        const h = Math.min(meta.h, Math.max(CANVAS_MIN_H, Math.round(b.h) - 16));
        const p = worldPoint(ev.clientX, ev.clientY);
        onLayoutChange(detachTab(latest, win.id, module, { x: p.x - w / 2, y: p.y - 14, w, h }, b));
        return;
      }
      // 还在本窗标签条里：指针越过几个标签的中线就插到第几个位置。
      if (!winEl) return;
      const els = Array.from(winEl.querySelectorAll<HTMLElement>('.cw-tab'));
      let insert = 0;
      for (const el of els) { const r = el.getBoundingClientRect(); if (ev.clientX > r.left + r.width / 2) insert += 1; }
      const from = tabs.indexOf(module);
      const reordered = moveTab(latest, win.id, module, insert > from ? insert - 1 : insert);
      if (reordered !== latest) onLayoutChange(reordered);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };

  const startResize = (event: React.PointerEvent, win: CanvasWindow, dir: string) => {
    if (win.max) return;
    event.preventDefault(); event.stopPropagation();
    onLayoutChange(bringToFront(layout, win.id));
    const origin = worldPoint(event.clientX, event.clientY);
    const s = { x: win.x, y: win.y, w: win.w, h: win.h };
    setResizing(win.id);
    const move = (ev: PointerEvent) => {
      const p = worldPoint(ev.clientX, ev.clientY);
      const dx = p.x - origin.x, dy = p.y - origin.y;
      const min = windowMin(win);
      let { x, y, w, h } = s;
      if (dir.includes('e')) w = s.w + dx;
      if (dir.includes('s')) h = s.h + dy;
      if (dir.includes('w')) { x = s.x + dx; w = s.w - dx; }
      if (dir.includes('n')) { y = s.y + dy; h = s.h - dy; }
      if (w < min.w) { if (dir.includes('w')) x = s.x + s.w - min.w; w = min.w; }
      if (h < min.h) { if (dir.includes('n')) y = s.y + s.h - min.h; h = min.h; }
      const fitted = clampWorldRect(applySnap(win, { x, y, w, h }), bounds(), win.module);
      onLayoutChange({
        ...bringToFront(layout, win.id),
        windows: layout.windows.map(item => item.id === win.id ? { ...item, ...fitted } : item)
      });
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      setResizing(null); setGuides([]);
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };

  const onWindowKey = (event: React.KeyboardEvent, win: CanvasWindow) => {
    const step = event.shiftKey ? 64 : 16;
    let dx = 0, dy = 0;
    if (event.key === 'ArrowLeft') dx = -step;
    else if (event.key === 'ArrowRight') dx = step;
    else if (event.key === 'ArrowUp') dy = -step;
    else if (event.key === 'ArrowDown') dy = step;
    else if (event.key.toLowerCase() === 'm') { patchWindow(win.id, { min: true }); return; }
    else return;
    event.preventDefault();
    const fitted = clampWorldPos({ ...win, x: win.x + dx, y: win.y + dy });
    patchWindow(win.id, fitted);
  };

  const act = (win: CanvasWindow, action: string) => {
    if (action === 'close') { onLayoutChange(removeWindow(layout, win.id)); return; }
    if (action === 'min') { patchWindow(win.id, { min: true }); return; }
    if (action === 'fold') {
      if (win.fold) patchWindow(win.id, { fold: false, h: win.expandedH || win.h });
      else patchWindow(win.id, { fold: true, expandedH: win.h, h: CANVAS_FOLD_H });
      return;
    }
    if (action === 'max') {
      if (win.max) patchWindow(win.id, { ...(win.prev || { x: 8, y: 8, w: 600, h: 400 }), max: false, prev: null });
      else {
        const v = viewRect(), min = windowMin(win);
        patchWindow(win.id, {
          prev: { x: win.x, y: win.y, w: win.w, h: win.h },
          x: Math.round(v.x + 8), y: Math.round(v.y + 8),
          w: Math.max(min.w, Math.round(v.w - 16)), h: Math.max(min.h, Math.round(v.h - 16)),
          max: true
        });
      }
      return;
    }
  };

  // 画布平移与缩放
  const setZoom = useCallback((next: number, clientX?: number, clientY?: number) => {
    const z = Math.max(CANVAS_MIN_ZOOM, Math.min(CANVAS_MAX_ZOOM, next));
    const rect = canvasRef.current?.getBoundingClientRect();
    const px = (clientX ?? (rect?.left || 0) + (rect?.width || 0) / 2) - (rect?.left || 0);
    const py = (clientY ?? (rect?.top || 0) + (rect?.height || 0) / 2) - (rect?.top || 0);
    const wx = (px - layout.panX) / layout.zoom, wy = (py - layout.panY) / layout.zoom;
    onLayoutChange({ ...layout, zoom: z, panX: px - wx * z, panY: py - wy * z });
  }, [layout, onLayoutChange]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      const target = e.target as HTMLElement;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
      spaceDown.current = true; setPanning(true); e.preventDefault();
    };
    const up = (e: KeyboardEvent) => { if (e.code === 'Space') { spaceDown.current = false; setPanning(false); } };
    document.addEventListener('keydown', down);
    document.addEventListener('keyup', up);
    return () => { document.removeEventListener('keydown', down); document.removeEventListener('keyup', up); };
  }, []);

  const onCanvasPointerDown = (e: React.PointerEvent) => {
    if (!(spaceDown.current || e.button === 1)) return;
    e.preventDefault();
    const start = { px: e.clientX, py: e.clientY, x: layout.panX, y: layout.panY };
    const move = (ev: PointerEvent) => onLayoutChange({
      ...layout, panX: start.x + ev.clientX - start.px, panY: start.y + ev.clientY - start.py
    });
    const up = () => { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };

  // 滚轮：普通滚轮上下平移画布（低灵敏度），Ctrl/⌘ + 滚轮围绕指针缩放。
  // 指针落在还能继续滚动的窗口内容上时让给窗口自己滚；用原生监听 + passive:false，
  // 避免浏览器把滚轮当默认滚动抢走 preventDefault。
  const wheelState = useRef({ layout, onLayoutChange, setZoom });
  wheelState.current = { layout, onLayoutChange, setZoom };

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      const state = wheelState.current;
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const zoomed = state.layout.zoom * (event.deltaY > 0 ? 0.92 : 1.08);
        state.setZoom(zoomed, event.clientX, event.clientY);
        return;
      }
      if (!event.deltaY || scrollsInner(event.target, el, event.deltaY)) return;
      // 窄屏堆叠布局不靠 panY 平移（cw-world 不套 transform），不拦默认行为。
      if (window.matchMedia('(max-width: 900px)').matches) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? el.clientHeight : 1;
      const dy = Math.max(-120, Math.min(120, event.deltaY * unit)) * WHEEL_PAN_STEP;
      const next = { ...state.layout, panY: state.layout.panY - dy };
      // 同一帧内连续滚轮事件还没重渲染时，基于刚算出的 panY 继续累加，避免丢步。
      wheelState.current = { ...state, layout: next };
      state.onLayoutChange(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const applyPreset = (preset: CanvasPreset) => {
    const el = canvasRef.current;
    // 预设按 100% 的视口排布，同时把视图复位，避免平移后切换预设落在看不见的位置。
    const view = { w: el?.clientWidth || 900, h: el?.clientHeight || 600 };
    onLayoutChange({ ...layout, preset, windows: buildPreset(preset, view), zoom: 1, panX: 0, panY: 0 });
  };

  const fitToContent = () => {
    const el = canvasRef.current;
    const view = { w: el?.clientWidth || 900, h: el?.clientHeight || 600 };
    onLayoutChange({ ...layout, ...fitViewToContent(layout.windows.filter(w => !w.min), view) });
  };

  const topZ = layout.windows.reduce((a, w) => Math.max(a, w.z), 0);
  const minimized = layout.windows.filter(w => w.min);
  const zoomLabel = useMemo(() => `${Math.round(layout.zoom * 100)}%`, [layout.zoom]);

  return (
    <div className="cw">
      {/* 居中胶囊：触发器 + 缩放常驻，点触发器横向展开其余工具（同一份逻辑，不另建组件）。 */}
      <div className={`cw-toolbar${toolbarFold ? ' is-folded' : ''}`}>
        <div className="cw-toolbar-pill">
          <button type="button" className="cw-toolbar-trigger" aria-expanded={!toolbarFold}
            aria-label={toolbarFold ? '展开画布工具条' : '折叠画布工具条'}
            title={toolbarFold ? '展开画布工具' : '折叠画布工具'}
            onClick={() => setToolbarFold(value => !value)}>
            <LayoutGrid size={14} />
            <ChevronRight size={12} className="cw-toolbar-arrow" />
          </button>
          <span className="cw-pill-sep" />
          <button type="button" className="mini" onClick={() => setZoom(layout.zoom / 1.15)} aria-label="缩小画布"><ZoomOut size={14} /></button>
          <span className="cw-zoom">{zoomLabel}</span>
          <button type="button" className="mini" onClick={() => setZoom(layout.zoom * 1.15)} aria-label="放大画布"><ZoomIn size={14} /></button>
          <div className="cw-toolbar-drawer" aria-hidden={toolbarFold}>
            <span className="cw-pill-sep" />
            <button type="button" className="mini" onClick={fitToContent} title="缩放到全部窗口">适应</button>
            <button type="button" className="mini" aria-pressed={layout.snap}
              onClick={() => onLayoutChange({ ...layout, snap: !layout.snap })}>
              <span className={`cw-dot${layout.snap ? ' is-on' : ''}`} />对齐
            </button>
            <button type="button" className="mini" aria-pressed={layout.grid}
              onClick={() => onLayoutChange({ ...layout, grid: !layout.grid })}>
              <span className={`cw-dot${layout.grid ? ' is-on' : ''}`} />网格
            </button>
            <span className="cw-pill-sep" />
            <select value={layout.preset} aria-label="布局预设" onChange={e => applyPreset(e.target.value as CanvasPreset)}>
              {(Object.keys(PRESET_LABEL) as CanvasPreset[]).map(k => <option key={k} value={k}>{PRESET_LABEL[k]}</option>)}
            </select>
          </div>
        </div>
      </div>

      <div className="cw-shell">
        {/* 坞收起只留小图标（title 兜住名称），展开才显示文字；同一组 chip，只切版式。 */}
        <aside className={`cw-dock${dockFold ? ' is-folded' : ''}`} aria-label="模块坞">
          <div className="cw-dock-head">
            {!dockFold && <><strong>模块坞</strong><span>拖到画布<br />或点击添加</span></>}
            <button type="button" className="cw-dock-toggle" aria-label={dockFold ? '展开模块坞' : '折叠模块坞'}
              title={dockFold ? '展开模块坞' : '折叠模块坞'}
              onClick={() => setDockFold(value => !value)}>
              {dockFold ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
            </button>
          </div>
          {CANVAS_MODULES.map(meta => (
            <button type="button" key={meta.id} className={`cw-chip${layout.windows.some(w => windowHasModule(w, meta.id) && !w.min) ? ' is-open' : ''}`}
              draggable aria-pressed={layout.windows.some(w => windowHasModule(w, meta.id) && !w.min)}
              title={dockFold ? meta.title : meta.hint}
              onClick={() => toggleDockModule(meta.id)}
              onDragStart={e => { e.dataTransfer.setData('text/plain', meta.id); e.dataTransfer.effectAllowed = 'copy'; }}>
              {icon(meta.id)}<span>{meta.title}</span>
            </button>
          ))}
          {/* 词库不是画布窗口：它是置顶的词库小窗（与主窗同一份 LibraryModule）。 */}
          <button type="button" className="cw-chip" title={dockFold ? '词库' : '词库小窗 · 置顶浮窗（词条检索 · 导入 · 词典）'}
            onClick={onOpenQuickLibrary}>
            {icon('library')}<span>词库</span>
          </button>
        </aside>

        <div className="cw-main">
          <div ref={canvasRef} className={`cw-canvas${panning ? ' is-pannable' : ''}`}
            onPointerDown={onCanvasPointerDown}
            onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
            onDrop={e => {
              e.preventDefault();
              const id = e.dataTransfer.getData('text/plain') as CanvasModuleId;
              const meta = CANVAS_MODULES.find(m => m.id === id);
              if (!meta) return;
              openModule(id, worldPoint(e.clientX, e.clientY));
            }}>
            <span className="cw-reg tl" /><span className="cw-reg tr" /><span className="cw-reg bl" /><span className="cw-reg br" />
            <div className="cw-world" style={{ transform: `translate(${layout.panX}px, ${layout.panY}px) scale(${layout.zoom})` }}>
              {layout.windows.filter(w => !w.min).map(win => {
                const meta = CANVAS_MODULES.find(m => m.id === win.module)!;
                const tabs = windowTabs(win);
                const multi = tabs.length > 1;
                const min = windowMin(win);
                return (
                  <section key={win.id}
                    data-window-id={win.id}
                    data-module={win.module}
                    className={`cw-window${win.z === topZ ? ' is-front' : ''}${win.fold ? ' is-collapsed' : ''}${win.w < 280 ? ' is-narrow' : ''}${win.h < 190 ? ' is-compact' : ''}${dragging === win.id ? ' is-dragging' : ''}${dropTarget === win.id ? ' is-drop-target' : ''}${multi ? ' has-tabs' : ''}`}
                    style={{ left: win.x, top: win.y, width: win.w, height: win.h, zIndex: win.z, ['--kind' as any]: KINDS[win.module], ['--cw-min-w' as any]: `${min.w}px`, ['--cw-min-h' as any]: `${min.h}px` }}
                    onPointerDown={e => {
                      const next = bringToFront(layout, win.id);
                      if (next !== layout) onLayoutChange(next);
                      const target = e.target as HTMLElement;
                      if (target === e.currentTarget || target.classList.contains('cw-win-body')) startDrag(e, win);
                    }}>
                    <header className={`cw-win-head${multi ? ' has-tabs' : ''}`} tabIndex={0}
                      aria-label={`${meta.title} 窗口，方向键移动，M 最小化`}
                      onPointerDown={e => startDrag(e, win, true)}
                      onKeyDown={e => onWindowKey(e, win)}>
                      <span className="cw-grip" aria-hidden="true" />
                      {multi ? (
                        <div className="cw-tab-strip" role="tablist" aria-label={`${meta.title} 窗口标签`}>
                          {tabs.map(tabId => {
                            const tabMeta = CANVAS_MODULES.find(m => m.id === tabId)!;
                            const active = tabId === win.module;
                            const draggingTab = tabDrag?.from === win.id && tabDrag.module === tabId;
                            return (
                              <div key={tabId} role="tab" aria-selected={active} tabIndex={0}
                                className={`cw-tab${active ? ' is-active' : ''}${draggingTab ? ' is-dragging' : ''}`}
                                style={{ ['--kind' as any]: KINDS[tabId] }}
                                title={`${tabMeta.title} · 拖到别的窗口合并，拖出拆成独立窗口`}
                                onPointerDown={e => startTabDrag(e, win, tabId)}
                                onClick={() => { if (!tabMoved.current && !active) onLayoutChange(focusModule(layout, tabId)); }}
                                onKeyDown={e => {
                                  if (e.key !== 'Enter' && e.key !== ' ') return;
                                  e.preventDefault(); e.stopPropagation();
                                  if (!active) onLayoutChange(focusModule(layout, tabId));
                                }}>
                                <span className="cw-tab-dot" aria-hidden="true" />
                                <span className="cw-tab-title">{tabMeta.title}</span>
                                <button type="button" className="cw-tab-close" title={`关闭${tabMeta.title}`} aria-label={`关闭${tabMeta.title}`}
                                  onPointerDown={e => e.stopPropagation()}
                                  onClick={e => { e.stopPropagation(); onLayoutChange(closeTab(layout, win.id, tabId)); }}>
                                  <X size={12} />
                                </button>
                              </div>
                            );
                          })}
                        </div>
                      ) : (
                        <span className="cw-win-title">{meta.title}</span>
                      )}
                      {!multi && <span className="grow" />}
                      {titleActions?.(win.module)}
                      <button type="button" className="cw-act" title="折叠内容" aria-label={`折叠${meta.title}`} onClick={() => act(win, 'fold')}>
                        {win.fold ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                      </button>
                      <button type="button" className="cw-act" title="最小化" aria-label={`最小化${meta.title}`} onClick={() => act(win, 'min')}><Minus size={14} /></button>
                      <button type="button" className="cw-act" title="最大化或还原" aria-label={`最大化或还原${meta.title}`} onClick={() => act(win, 'max')}>
                        {win.max ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                      </button>
                      <button type="button" className="cw-act" title="关闭整个窗口" aria-label={`关闭${meta.title}窗口`} onClick={() => act(win, 'close')}><X size={14} /></button>
                    </header>
                    {/* 一个窗口里的各标签都挂载、只隐藏非当前页：和壳层页签同一规则，切走再切回草稿与滚动位置都在。 */}
                    {!win.fold && tabs.map(tabId => (
                      <div key={tabId} className="cw-win-body" hidden={tabId !== win.module}>
                        {renderModule(tabId, { openModule })}
                      </div>
                    ))}
                    {['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'].map(dir =>
                      <span key={dir} className={`cw-rs rs-${dir}`} onPointerDown={e => startResize(e, win, dir)} />)}
                  </section>
                );
              })}
              {guides.map((g, i) => <span key={i} className={`cw-guide ${g.axis}`} style={g.axis === 'v' ? { left: g.pos } : { top: g.pos }} />)}
            </div>
            {!layout.windows.length && (
              <div className="cw-empty"><strong>画布空着</strong><span>从模块坞点一个组件进来，或选一个布局预设</span></div>
            )}
          </div>
          {minimized.length > 0 && (
            <div className="cw-tray">
              <span className="muted small-text">最小化</span>
              {minimized.map(w => {
                const tabs = windowTabs(w);
                const title = CANVAS_MODULES.find(m => m.id === w.module)?.title || '';
                return <button type="button" key={w.id} className="mini"
                  onClick={() => patchWindow(w.id, { min: false })}>{tabs.length > 1 ? `${title} +${tabs.length - 1}` : title}</button>;
              })}
            </div>
          )}
        </div>

        {rightPanel}
      </div>
      {tabDrag && (
        <div ref={tabGhostRef} className="cw-tab-ghost" style={{ left: tabDrag.x + 12, top: tabDrag.y + 14 }}>
          <span className="cw-tab-dot" style={{ ['--kind' as any]: KINDS[tabDrag.module] }} aria-hidden="true" />
          {CANVAS_MODULES.find(m => m.id === tabDrag.module)?.title}
        </div>
      )}
    </div>
  );
}
