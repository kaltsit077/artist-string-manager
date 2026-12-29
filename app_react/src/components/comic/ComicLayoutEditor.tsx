import { useEffect, useRef, useState } from 'react';
import { COMIC_GROUP, COMIC_PRESETS, comicPresetsFromGroups, type ComicPreset, type ComicPanel, type ComicPoint } from '../../lib/comic-presets';
import { useLibrary } from '../../store/library';
import { downloadUrl, readImage, historyImageDataUrl, useComicPeople } from './useComicShared';
import { createScene, hitTest, textFrames, type TextFrame } from './scene';
import { paintScene } from './paint';
import { TextLayerPanel, useTextLayers, useTextPersonStyles } from './TextLayers';
import { PanelPreview } from './PanelPreview';
import type { WorkbenchTab } from './Workbench';

type Panel = { points: ComicPanel; image?: string; x: number; y: number; scale: number };
const W = 900, H = 1200;
const initial = (preset: ComicPreset): Panel[] => preset.panels.map(points => ({
  points: points.map(p => ({ ...p })), x: 50, y: 50, scale: 1
}));
const bounds = (points: ComicPanel) => {
  const xs = points.map(p => p.x * W / 100), ys = points.map(p => p.y * H / 100);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};
function load(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = src;
  });
}
function path(ctx: CanvasRenderingContext2D, points: ComicPanel) {
  ctx.beginPath();
  points.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](p.x * W / 100, p.y * H / 100));
  ctx.closePath();
}
function inside(p: ComicPoint, points: ComicPanel) {
  let hit = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}
async function render(canvas: HTMLCanvasElement, panels: Panel[], texts: ReturnType<typeof useTextLayers>['layers'], selected = -1, handles = false) {
  const images = await Promise.all(panels.map(p => p.image ? load(p.image).catch(() => null) : null));
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  panels.forEach((panel, i) => {
    ctx.save();
    path(ctx, panel.points);
    ctx.clip();
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    const image = images[i], b = bounds(panel.points);
    if (image) {
      const scale = Math.max(b.w / image.width, b.h / image.height) * panel.scale;
      const w = image.width * scale, h = image.height * scale;
      ctx.drawImage(image, b.x + (b.w - w) * panel.x / 100, b.y + (b.h - h) * panel.y / 100, w, h);
    }
    ctx.restore();
    path(ctx, panel.points);
    ctx.strokeStyle = '#222';
    ctx.lineWidth = 3;
    ctx.stroke();
  });
  const overlay = document.createElement('canvas');
  overlay.width = W;
  overlay.height = H;
  await paintScene(overlay.getContext('2d')!, createScene({ width: W, height: H, texts }), [], { background: 'rgba(0,0,0,0)' });
  ctx.drawImage(overlay, 0, 0);
  if (handles && panels[selected]) {
    path(ctx, panels[selected].points);
    ctx.strokeStyle = '#d54b35';
    ctx.lineWidth = 4;
    ctx.stroke();
    panels[selected].points.forEach(p => {
      ctx.beginPath();
      ctx.arc(p.x * W / 100, p.y * H / 100, 10, 0, Math.PI * 2);
      ctx.fillStyle = '#d54b35';
      ctx.fill();
    });
  }
}

/** 漫画分镜的面板内容：外壳（左素材 / 中画布 / 右页签 / 导出底栏）由 ComicCardView 统一提供。 */
export function useComicLayout(active = false) {
  const { groups, mutate, toast } = useLibrary();
  const presets = comicPresetsFromGroups(groups);
  const [preset, setPreset] = useState(0);
  const [panels, setPanels] = useState<Panel[]>(() => initial(COMIC_PRESETS[0]));
  const [presetName, setPresetName] = useState('');
  const [selected, setSelected] = useState(0);
  const [mode, setMode] = useState<'image' | 'frame'>('image');
  const [error, setError] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ index: number; vertex: number; start: ComicPoint; panel: Panel } | null>(null);
  const textDrag = useRef<{ id: string; start: ComicPoint; origin: ComicPoint } | null>(null);
  const frames = useRef<TextFrame[]>([]);
  const texts = useTextLayers();
  const { characters, upsertPerson, renamePerson, removePerson } = useComicPeople();
  const textStyles = useTextPersonStyles({ texts, canvasWidth: W, people: characters, upsertPerson, removePerson });
  const renameTextPerson = (from: string, to: string) => {
    renamePerson(from, to);
    texts.setLayers(old => old.map(layer => (layer.person === from ? { ...layer, person: to } : layer)));
  };
  const patch = (index: number, next: Partial<Panel>) => setPanels(old => old.map((p, i) => i === index ? { ...p, ...next } : p));
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const buffer = document.createElement('canvas');
    buffer.width = W;
    buffer.height = H;
    void render(buffer, panels, texts.layers, selected, true).then(() => {
      if (!cancelled && canvas.current) {
        const ctx = canvas.current.getContext('2d');
        if (ctx) {
          frames.current = textFrames(ctx, createScene({ width: W, height: H, texts: texts.layers }));
          ctx.drawImage(buffer, 0, 0);
        }
      }
    }).catch(() => { if (!cancelled) setError('画布绘制失败'); });
    return () => { cancelled = true; };
  }, [active, panels, texts.layers, selected]);
  const point = (e: { currentTarget: HTMLCanvasElement; clientX: number; clientY: number }) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: (e.clientX - r.left) / r.width * 100, y: (e.clientY - r.top) / r.height * 100 };
  };
  const upload = async (file: File | undefined, index: number) => {
    if (!file) return;
    try {
      const image = await readImage(file);
      patch(index, { image, x: 50, y: 50, scale: 1 });
      setError('');
    } catch { setError('图片读取失败'); }
  };
  /** 生成历史点图与本地放入分镜格走同一条写入。 */
  const uploadHistory = async (rel: string, index: number) => {
    const data = await historyImageDataUrl(rel);
    if (data) patch(index, { image: data, x: 50, y: 50, scale: 1 });
  };
  const save = async () => {
    try {
      const output = document.createElement('canvas');
      output.width = W;
      output.height = H;
      await render(output, panels, texts.layers);
      downloadUrl(output.toDataURL('image/png'), '漫画分镜.png');
    } catch { setError('导出失败'); }
  };
  const assets = <>
      <h3>分镜预设</h3>
      <div className="comic-layout-presets">{presets.map((item, index) =>
        <button type="button" key={item.name} className={preset === index ? 'primary' : 'ghost'}
          onClick={() => {
            setPreset(index);
            setPanels(old => initial(item).map((panel, i) => ({
              ...panel, image: old[i]?.image, x: old[i]?.x ?? 50, y: old[i]?.y ?? 50, scale: old[i]?.scale ?? 1
            })));
            setSelected(0);
          }}>
          <PanelPreview panels={item.panels}/>
          {item.name}
        </button>)}</div>
      <input value={presetName} onChange={e => setPresetName(e.target.value)} placeholder="新布局名称"/>
      <button type="button" className="ghost" disabled={!presetName.trim()} onClick={() => {
        const name = presetName.trim();
        if ((groups[COMIC_GROUP]?.tags || []).some(tag => (tag.display_name || tag.text) === name)) {
          setError('该预设名称已存在'); return;
        }
        void mutate(draft => {
          if (!draft[COMIC_GROUP]) draft[COMIC_GROUP] = { layout: 'cards', tags: [] };
          const group = draft[COMIC_GROUP];
          group.tags = [...(group.tags || []), { display_name: name,
            text: `comic, manga, ${panels.length} panels`,
            note: JSON.stringify({ panels: panels.map(p => p.points) }) }];
        }).then(() => { setPresetName(''); setError(''); toast('已保存漫画预设'); });
      }}>保存分镜布局</button>
      <h3>图层</h3>
      {panels.map((p, i) => <div className="comic-layout-layer" key={i}
        onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); void upload(e.dataTransfer.files[0], i); }}>
        <button type="button" className={selected === i ? 'primary' : 'ghost'} onClick={() => setSelected(i)}>第 {i + 1} 格</button>
        {p.image && <img src={p.image} alt="" />}
        <label className="ghost">放入图片<input type="file" accept="image/*" hidden onChange={e => {
          void upload(e.target.files?.[0], i); e.target.value = '';
        }}/></label>
        {p.image && <button type="button" className="ghost" onClick={() => patch(i, { image: undefined })}>移除</button>}
      </div>)}
      <small>白色画纸</small>
      <button type="button" className="ghost" onClick={() => {
        setPanels(old => [...old, { points: [{ x: 20, y: 20 }, { x: 80, y: 20 }, { x: 80, y: 80 }, { x: 20, y: 80 }], x: 50, y: 50, scale: 1 }]);
        setSelected(panels.length); setMode('frame');
      }}>添加分镜框</button>
    </>;
  const toolbar = <div className="comic-layout-toolbar">
        <button type="button" className={mode === 'image' ? 'primary' : 'ghost'} onClick={() => setMode('image')}>移动图片</button>
        <button type="button" className={mode === 'frame' ? 'primary' : 'ghost'} onClick={() => setMode('frame')}>调整分镜</button>
        <button type="button" className="ghost" onClick={() => setSelected(-1)}>隐藏把手</button>
        <button type="button" className="primary" onClick={() => void save()}>导出 PNG</button>
      </div>;
  const stage = <canvas ref={canvas} width={W} height={H} onDragOver={e => e.preventDefault()}
        onDrop={e => { e.preventDefault(); const i = panels.findIndex(p => inside(point(e), p.points)); if (i >= 0) void upload(e.dataTransfer.files[0], i); }}
        onPointerDown={e => {
          const p = point(e);
          const textId = hitTest(frames.current, { x: p.x * W / 100, y: p.y * H / 100 });
          const text = texts.layers.find(t => t.id === textId);
          if (text) {
            texts.select(text.id);
            textDrag.current = { id: text.id, start: p, origin: { x: text.x, y: text.y } };
            e.currentTarget.setPointerCapture(e.pointerId);
            return;
          }
          const vertex = mode === 'frame' && panels[selected]
            ? panels[selected].points.findIndex(v => Math.hypot(v.x - p.x, v.y - p.y) < 3) : -1;
          const index = vertex >= 0 ? selected : panels.findIndex(v => inside(p, v.points));
          if (index < 0) return;
          setSelected(index);
          drag.current = { index, vertex, start: p, panel: panels[index] };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => {
          if (textDrag.current) {
            const d = textDrag.current, p = point(e);
            texts.patch(d.id, { x: Math.max(0, Math.min(100, d.origin.x + p.x - d.start.x)),
              y: Math.max(0, Math.min(100, d.origin.y + p.y - d.start.y)) });
            return;
          }
          const d = drag.current;
          if (!d) return;
          const p = point(e), dx = p.x - d.start.x, dy = p.y - d.start.y;
          const clamp = (n: number) => Math.max(0, Math.min(100, n));
          if (mode === 'frame') patch(d.index, { points: d.panel.points.map((v, i) =>
            d.vertex < 0 || i === d.vertex ? { x: clamp(v.x + dx), y: clamp(v.y + dy) } : v) });
          else {
            const b = bounds(d.panel.points);
            patch(d.index, { x: clamp(d.panel.x - dx * W / Math.max(1, b.w) * 100), y: clamp(d.panel.y - dy * H / Math.max(1, b.h) * 100) });
          }
        }} onPointerUp={() => { drag.current = null; textDrag.current = null; }}
        onPointerCancel={() => { drag.current = null; textDrag.current = null; }} />;
  const properties = <>
      <h3>第 {selected + 1} 格</h3>
      {panels[selected] && <label>图片缩放 {Math.round(panels[selected].scale * 100)}%
        <input type="range" min="0.1" max="5" step="0.01" value={panels[selected].scale}
          onChange={e => patch(selected, { scale: Number(e.target.value) })}/></label>}
      {panels[selected] && <>
        <button type="button" className="ghost" onClick={() => {
          const p = panels[selected].points;
          const lengths = p.map((v, i) => Math.hypot(v.x - p[(i + 1) % p.length].x, v.y - p[(i + 1) % p.length].y));
          const i = lengths.indexOf(Math.max(...lengths)), a = p[i], b = p[(i + 1) % p.length];
          const next = [...p]; next.splice(i + 1, 0, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
          patch(selected, { points: next }); setMode('frame');
        }}>增加顶点</button>
        <button type="button" className="ghost" disabled={panels[selected].points.length <= 3} onClick={() => {
          patch(selected, { points: panels[selected].points.slice(0, -1) }); setMode('frame');
        }}>移除末尾顶点</button>
        <button type="button" className="ghost" disabled={panels.length <= 1} onClick={() => {
          setPanels(old => old.filter((_, i) => i !== selected)); setSelected(0);
        }}>删除分镜框</button>
      </>}
      <p className="comic-hint">调整分镜时拖动顶点或框内区域。移动图片时拖动画面，框外自动遮蔽。</p>
      {error && <p role="alert">{error}</p>}
    </>;
  const tabs: WorkbenchTab[] = [
    { key: 'frames', label: '分镜', content: properties },
    { key: 'text', label: '文字', content: <TextLayerPanel layers={texts.layers} selectedId={texts.selectedId} onSelect={texts.select}
      onPatchLayer={texts.patch} onPatchStyle={textStyles.patchStyle} people={characters}
      onBindPerson={textStyles.bindPerson} onCreatePerson={textStyles.createPerson}
      onRenamePerson={renameTextPerson} onRemovePerson={textStyles.removePerson}
      onRemove={texts.remove} onDuplicate={texts.duplicate} onAdd={textStyles.addBox}
      onReorderLayers={(fromId, toId) => texts.setLayers(old => {
        const from = old.findIndex(layer => layer.id === fromId);
        const to = old.findIndex(layer => layer.id === toId);
        if (from < 0 || to < 0 || from === to) return old;
        const next = [...old];
        const [item] = next.splice(from, 1);
        next.splice(to, 0, item);
        return next;
      })}/> }
  ];
  return { assets, toolbar, tabs, stage, selected, uploadHistory,
    footer: <button type="button" className="primary" onClick={() => void save()}>导出 PNG</button> };
}
