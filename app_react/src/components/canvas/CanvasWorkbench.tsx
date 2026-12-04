import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  CANVAS_MODULES, PRESET_LABEL, addModule, bringToFront, buildPreset, clampRect, getModuleMin, normalizeCanvas,
  removeWindow, type CanvasLayout, type CanvasModuleId, type CanvasPreset, type CanvasRect, type CanvasWindow
} from '../../lib/canvas-layout';
import { ChevronDown, ChevronUp, Minus, Maximize2, Minimize2, X, ZoomIn, ZoomOut } from 'lucide-react';

const SNAP = 7, GRID = 8;

type Bounds = { w: number; h: number };
type Props = {
  layout: CanvasLayout;
  onLayoutChange: (layout: CanvasLayout) => void;
  renderModule: (id: CanvasModuleId) => ReactNode;
};

const ICONS: Record<string, string> = {
  account: 'M10 7a3 3 0 1 0 0-6 3 3 0 0 0 0 6M4 18c0-3 2.7-5 6-5s6 2 6 5',
  model: 'M3 5h14M3 10h14M3 15h14M7 5a2 2 0 1 0 4 0M13 10a2 2 0 1 0 4 0M9 15a2 2 0 1 0 4 0',
  style: 'M4 16l4-1 8-8-3-3-8 8zM12 5l3 3',
  prompts: 'M3 4h14v12H3zM6 8h8M6 11h8M6 14h5',
  reference: 'M3 4h14v12H3zM7 9a1.2 1.2 0 1 0 0-2.4 1.2 1.2 0 0 0 0 2.4M4 14l4-4 3 3 3-3 2 2',
  resolution: 'M3 4h14v12H3zM7 4v12M3 8h14M11 12h3v3',
  seed: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14M7 8h.01M13 8h.01M7 12h.01M13 12h.01M10 10h.01',
  advanced: 'M3 6h14M3 10h14M3 14h14M6 6v-2M12 10v-2M8 14v-2',
  batch: 'M3 4h6v6H3zM11 4h6v6h-6zM3 12h6v6H3zM11 12h6v6h-6z',
  img2img: 'M3 4h9v9H3zM9 12h8v5H9zM5 9l2-2 2 2M12 15l2-2 2 2',
  gallery: 'M3 4h14v12H3zM6 8a1 1 0 1 0 2 0 1 1 0 0 0-2 0M4 15l4-4 3 3 2-2 3 3',
  output: 'M5 4h10v12H5zM7.5 8h5M7.5 11h5M7.5 14h3',
  history: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14M10 6v4l3 2',
  library: 'M4 4h4v12H4zM9 4h4v12H9zM14.5 4.5l2 .6-2.7 10.9-2-.6',
  dict: 'M6 4h9v12H6zM9 4v12M3 6h3M3 10h3M3 14h3'
};
const KINDS: Record<string, string> = {
  account: '#335943', model: '#3c5a78', style: '#6e5a82', prompts: '#b23b2e',
  reference: '#6e5a82', resolution: '#3c5a78', seed: '#4e6e63', advanced: '#6e5a82',
  batch: '#9a8438', img2img: '#4e6e63',
  gallery: '#4e6e63', preview: '#3c5a78', history: '#9a8438', library: '#6e5a82', dict: '#4e6e63'
};

function icon(id: string) {
  return <svg viewBox="0 0 20 20" aria-hidden="true"><path d={ICONS[id] || ICONS.prompts} /></svg>;
}

/** 单一职责：画布容器 + 窗口层 + 坞 + 缩放平移 + 对齐。 */
export function CanvasWorkbench({ layout, onLayoutChange, renderModule }: Props) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const [guides, setGuides] = useState<{ axis: 'v' | 'h'; pos: number }[]>([]);
  const [dragging, setDragging] = useState<string | null>(null);
  const [resizing, setResizing] = useState<string | null>(null);
  const [panning, setPanning] = useState(false);
  const spaceDown = useRef(false);

  const bounds = useCallback((): Bounds => {
    const el = canvasRef.current;
    return { w: (el?.clientWidth || 900) / layout.zoom, h: (el?.clientHeight || 600) / layout.zoom };
  }, [layout.zoom]);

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

  const nearest = (value: number, list: number[]) => {
    let best: number | null = null, distance = SNAP;
    for (const target of list) {
      const d = Math.abs(value - target);
      if (d < distance) { distance = d; best = target - value; }
    }
    return best;
  };

  const snapTargets = useCallback((excludeId: string) => {
    const b = bounds();
    const others = layout.windows.filter(w => w.id !== excludeId && !w.min && !w.max);
    return {
      xs: [0, b.w / 2, b.w].concat(others.flatMap(w => [w.x, w.x + w.w / 2, w.x + w.w])),
      ys: [0, b.h / 2, b.h].concat(others.flatMap(w => [w.y, w.y + w.h / 2, w.y + w.h]))
    };
  }, [bounds, layout.windows]);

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

  const startDrag = (event: React.PointerEvent, win: CanvasWindow) => {
    if (win.max || spaceDown.current || (event.target as HTMLElement).closest('button')) return;
    event.preventDefault();
    onLayoutChange(bringToFront(layout, win.id));
    const origin = worldPoint(event.clientX, event.clientY);
    const start = { x: win.x, y: win.y };
    setDragging(win.id);
    const move = (ev: PointerEvent) => {
      const p = worldPoint(ev.clientX, ev.clientY);
      const rect = applySnap(win, { ...start, x: start.x + p.x - origin.x, y: start.y + p.y - origin.y, w: win.w, h: win.h });
      const fitted = clampRect(rect, bounds());
      onLayoutChange({
        ...bringToFront(layout, win.id),
        windows: layout.windows.map(w => w.id === win.id ? { ...w, x: fitted.x, y: fitted.y } : w)
      });
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      setDragging(null); setGuides([]);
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
      const min = getModuleMin(win.module);
      let { x, y, w, h } = s;
      if (dir.includes('e')) w = s.w + dx;
      if (dir.includes('s')) h = s.h + dy;
      if (dir.includes('w')) { x = s.x + dx; w = s.w - dx; }
      if (dir.includes('n')) { y = s.y + dy; h = s.h - dy; }
      if (w < min.w) { if (dir.includes('w')) x = s.x + s.w - min.w; w = min.w; }
      if (h < min.h) { if (dir.includes('n')) y = s.y + s.h - min.h; h = min.h; }
      const fitted = clampRect(applySnap(win, { x, y, w, h }), bounds(), win.module);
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
    const fitted = clampRect({ ...win, x: win.x + dx, y: win.y + dy }, bounds(), win.module);
    patchWindow(win.id, fitted);
  };

  const act = (win: CanvasWindow, action: string) => {
    if (action === 'close') { onLayoutChange(removeWindow(layout, win.id)); return; }
    if (action === 'min') { patchWindow(win.id, { min: true }); return; }
    if (action === 'fold') {
      if (win.fold) patchWindow(win.id, { fold: false, h: win.expandedH || win.h });
      else patchWindow(win.id, { fold: true, expandedH: win.h, h: 37 });
      return;
    }
    if (action === 'max') {
      if (win.max) patchWindow(win.id, { ...(win.prev || { x: 8, y: 8, w: 600, h: 400 }), max: false, prev: null });
      else {
        const b = bounds();
        patchWindow(win.id, {
          prev: { x: win.x, y: win.y, w: win.w, h: win.h },
          ...clampRect({ x: 8, y: 8, w: b.w - 16, h: b.h - 16 }, b, win.module), max: true
        });
      }
      return;
    }
  };

  // 画布平移与缩放
  const setZoom = useCallback((next: number, clientX?: number, clientY?: number) => {
    const z = Math.max(0.5, Math.min(1.6, next));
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

  const onWheel = (e: React.WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    setZoom(layout.zoom * (e.deltaY > 0 ? 0.92 : 1.08), e.clientX, e.clientY);
  };

  const applyPreset = (preset: CanvasPreset) => {
    onLayoutChange({ ...layout, preset, windows: buildPreset(preset, bounds()) });
  };

  const topZ = layout.windows.reduce((a, w) => Math.max(a, w.z), 0);
  const minimized = layout.windows.filter(w => w.min);
  const zoomLabel = useMemo(() => `${Math.round(layout.zoom * 100)}%`, [layout.zoom]);

  return (
    <div className="cw">
      <div className="cw-toolbar">
        <button type="button" className="mini" aria-pressed={layout.snap}
          onClick={() => onLayoutChange({ ...layout, snap: !layout.snap })}>
          对齐 {layout.snap ? '开' : '关'}
        </button>
        <button type="button" className="mini" aria-pressed={layout.grid}
          onClick={() => onLayoutChange({ ...layout, grid: !layout.grid })}>
          网格 {layout.grid ? '开' : '关'}
        </button>
        <span className="cw-sep" />
        <span className="muted small-text">画布</span>
        <button type="button" className="mini" onClick={() => setZoom(layout.zoom / 1.15)} aria-label="缩小画布"><ZoomOut size={14} /></button>
        <span className="cw-zoom">{zoomLabel}</span>
        <button type="button" className="mini" onClick={() => setZoom(layout.zoom * 1.15)} aria-label="放大画布"><ZoomIn size={14} /></button>
        <button type="button" className="mini" onClick={() => onLayoutChange({ ...layout, zoom: 1, panX: 0, panY: 0 })}>适应</button>
        <span className="cw-sep" />
        <select value={layout.preset} aria-label="布局预设" onChange={e => applyPreset(e.target.value as CanvasPreset)}>
          {(Object.keys(PRESET_LABEL) as CanvasPreset[]).map(k => <option key={k} value={k}>{PRESET_LABEL[k]}</option>)}
        </select>
      </div>

      <div className="cw-shell">
        <aside className="cw-dock" aria-label="模块坞">
          <div className="cw-dock-head"><strong>模块坞</strong><span>拖到画布<br />或点击添加</span></div>
          {CANVAS_MODULES.map(meta => (
            <button type="button" key={meta.id} className={`cw-chip${layout.windows.some(w => w.module === meta.id && !w.min) ? ' is-open' : ''}`}
              draggable aria-pressed={layout.windows.some(w => w.module === meta.id && !w.min)}
              title={meta.hint}
              onClick={() => onLayoutChange(addModule(layout, meta.id, bounds()))}
              onDragStart={e => { e.dataTransfer.setData('text/plain', meta.id); e.dataTransfer.effectAllowed = 'copy'; }}>
              {icon(meta.id)}<span>{meta.title}</span>
            </button>
          ))}
        </aside>

        <div className="cw-main">
          <div ref={canvasRef} className={`cw-canvas${panning ? ' is-pannable' : ''}`}
            onPointerDown={onCanvasPointerDown} onWheel={onWheel}
            onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
            onDrop={e => {
              e.preventDefault();
              const id = e.dataTransfer.getData('text/plain') as CanvasModuleId;
              const meta = CANVAS_MODULES.find(m => m.id === id);
              if (!meta) return;
              const p = worldPoint(e.clientX, e.clientY);
              const next = addModule(layout, id, bounds());
              if (next === layout) return;
              const added = next.windows[next.windows.length - 1];
              onLayoutChange({ ...next, windows: next.windows.map(w => w.id === added.id
                ? { ...w, ...clampRect({ x: p.x - w.w / 2, y: p.y - 40, w: w.w, h: w.h }, bounds(), w.module) } : w) });
            }}>
            <span className="cw-reg tl" /><span className="cw-reg tr" /><span className="cw-reg bl" /><span className="cw-reg br" />
            <div className="cw-world" style={{ transform: `translate(${layout.panX}px, ${layout.panY}px) scale(${layout.zoom})` }}>
              {layout.windows.filter(w => !w.min).map(win => {
                const meta = CANVAS_MODULES.find(m => m.id === win.module)!;
                const min = getModuleMin(win.module);
                return (
                  <section key={win.id}
                    data-module={win.module}
                    className={`cw-window${win.z === topZ ? ' is-front' : ''}${win.fold ? ' is-collapsed' : ''}${win.w < 280 ? ' is-narrow' : ''}${win.h < 190 ? ' is-compact' : ''}${dragging === win.id ? ' is-dragging' : ''}`}
                    style={{ left: win.x, top: win.y, width: win.w, height: win.h, zIndex: win.z, ['--kind' as any]: KINDS[win.module], ['--cw-min-w' as any]: `${min.w}px`, ['--cw-min-h' as any]: `${min.h}px` }}
                    onPointerDown={() => onLayoutChange(bringToFront(layout, win.id))}>
                    <header className="cw-win-head" tabIndex={0}
                      aria-label={`${meta.title} 窗口，方向键移动，M 最小化`}
                      onPointerDown={e => startDrag(e, win)}
                      onKeyDown={e => onWindowKey(e, win)}>
                      <span className="cw-grip" aria-hidden="true" />
                      <span className="cw-win-title">{meta.title}</span>
                      <span className="cw-win-badge" title={meta.hint}>{meta.hint}</span>
                      <span className="grow" />
                      <button type="button" className="cw-act" title="折叠内容" aria-label={`折叠${meta.title}`} onClick={() => act(win, 'fold')}>
                        {win.fold ? <ChevronDown size={14} /> : <ChevronUp size={14} />}
                      </button>
                      <button type="button" className="cw-act" title="最小化" aria-label={`最小化${meta.title}`} onClick={() => act(win, 'min')}><Minus size={14} /></button>
                      <button type="button" className="cw-act" title="最大化或还原" aria-label={`最大化或还原${meta.title}`} onClick={() => act(win, 'max')}>
                        {win.max ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
                      </button>
                      <button type="button" className="cw-act" title="关闭" aria-label={`关闭${meta.title}`} onClick={() => act(win, 'close')}><X size={14} /></button>
                    </header>
                    {!win.fold && <div className="cw-win-body">{renderModule(win.module)}</div>}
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
              {minimized.map(w => <button type="button" key={w.id} className="mini"
                onClick={() => patchWindow(w.id, { min: false })}>{CANVAS_MODULES.find(m => m.id === w.module)?.title}</button>)}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
