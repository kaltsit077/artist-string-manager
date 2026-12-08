import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Download, ImagePlus, PanelRightClose, PanelRightOpen, Plus, Trash2 } from 'lucide-react';
import { getApi } from '../../lib/api';
import { renderTextImage, type ComicTextLayer } from './render';
import { collectHistoryImages } from './history';
import { ContextMenu, Modal } from '../ui/Modal';

// 预览图用 dataURL：CSP 只允许 img-src 的 self/data:/file:，blob: 会被拦成破图。
const blobToDataUrl = (blob: Blob) => new Promise<string>(resolve => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ''));
  reader.readAsDataURL(blob);
});

export function ImageTextEditor({ active = true }: { active?: boolean }) {
  const [image, setImage] = useState('');
  const [layers, setLayers] = useState<ComicTextLayer[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [multiplier, setMultiplier] = useState<1 | 2 | 4>(2);
  /** 原图像素尺寸：画布比例、字号换算、导出尺寸都以它为准，预览和导出才看得到同一个大小。 */
  const [natural, setNatural] = useState({ w: 3, h: 4 });
  const [canvasW, setCanvasW] = useState(0);
  const [preview, setPreview] = useState<{ src: string; blob: Blob; fileName: string; width: number; height: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const [history, setHistory] = useState<any[]>([]);
  const [historyOpen, setHistoryOpen] = useState(true);
  /** 生成历史缩略图右键：定位到这张图所在的文件夹。 */
  const [thumbMenu, setThumbMenu] = useState<{ x: number; y: number; file: string } | null>(null);
  const historyImages = collectHistoryImages(history);
  const uploadRef = useRef<HTMLInputElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: string; rect: DOMRect } | null>(null);
  const patchLayer = (id: string, patch: Partial<ComicTextLayer>) => setLayers(old => old.map(layer => layer.id === id ? { ...layer, ...patch } : layer));
  useEffect(() => { void getApi()?.genHistory().then(items => setHistory(Array.isArray(items) ? items : [])).catch(() => {}); }, []);
  // 画布宽度实测：字号按 原图像素 × 显示缩放 折算，预览里看到的字号比例和导出完全一致。
  // 组件常驻、非激活时 display:none（宽度为 0），所以要在切回来、换图之后重新量一次。
  useLayoutEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const measure = () => setCanvasW(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, natural]);
  const shownScale = natural.w && canvasW ? canvasW / natural.w : 1;
  const addText = () => {
    // 字号按原图像素存，默认取图宽的 5%：换大图、小图都不会一上来就过大或看不见。
    const fontSize = Math.max(12, Math.min(600, Math.round((natural.w > 8 ? natural.w : 840) * 0.05)));
    const layer: ComicTextLayer = { id: crypto.randomUUID(), text: '输入文字', x: 8, y: 12, fontSize, color: '#ff4038', outline: '#ffffff', outlineWidth: 3, bold: true, vertical: true };
    setLayers(old => [...old, layer]); setSelected(layer.id);
  };
  // 上传与「从生成历史选」共用这一条：换图后画布比例跟着原图走，文字百分比坐标不用重算。
  const applyImage = (src: string) => {
    if (!src) return;
    setImage(src);
    const probe = new Image();
    probe.onload = () => setNatural({ w: probe.naturalWidth, h: probe.naturalHeight });
    probe.src = src;
  };
  const openImage = (file?: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => applyImage(String(reader.result || ''));
    reader.readAsDataURL(file);
  };
  /** 历史图走 base64 读回：导出 canvas 要同源图片，直接引 file:// 会把画布污染成不可导出。 */
  const chooseHistoryImage = async (file: string) => {
    const base64 = await getApi()?.imageBase64(file).catch(() => null);
    if (base64) applyImage(`data:image/png;base64,${base64}`);
  };
  // 导出和漫画卡片一样先弹预览：确认尺寸与文字位置，再下载。
  const openPreview = async () => {
    if (!image) return;
    const blob = await renderTextImage(image, layers, multiplier);
    const src = await blobToDataUrl(blob);
    setPreview({ src, blob, fileName: 'image-with-text.png', width: natural.w * multiplier, height: natural.h * multiplier });
  };
  const download = (url: string, fileName: string) => {
    const link = document.createElement('a');
    link.href = url; link.download = fileName; link.click();
  };

  return <div className="comic-page image-text-page" style={active ? undefined : { display: 'none' }}>
    <aside className="comic-editor">
      <div className="comic-heading"><div><small>图片创作 / 图片文字编辑</small><h1>图片文字编辑</h1></div><button className="primary" disabled={!image} onClick={() => void openPreview()}><Download size={15}/> 导出 PNG</button></div>
      <label className="comic-upload"><input ref={uploadRef} type="file" accept="image/*" onChange={e => openImage(e.target.files?.[0])}/><ImagePlus size={20}/><span><b>{image ? '更换图片' : '上传图片'}</b><small>点击选择，或直接拖到右侧预览</small></span></label>
      <button type="button" className="ghost small comic-history-trigger" onClick={() => setHistoryOpen(true)}>从生成历史选图片</button>
      <section className="comic-fields">
        <div className="comic-section-title"><h2>文字图层</h2><button className="ghost small" onClick={addText}><Plus size={14}/> 添加文字</button></div>
        {!layers.length && <p className="comic-hint">先上传图片，再添加文字。支持竖排、描边和拖动定位。</p>}
        {layers.map(layer => <div className={`comic-text-edit${selected === layer.id ? ' is-selected' : ''}`} key={layer.id}>
          <div className="comic-section-title"><b>文字 {layers.indexOf(layer) + 1}</b><button className="ghost small" aria-label="删除文字图层" onClick={() => { setLayers(old => old.filter(item => item.id !== layer.id)); if (selected === layer.id) setSelected(null); }}><Trash2 size={14}/></button></div>
          <textarea rows={3} value={layer.text} aria-label="图片文字" onFocus={() => setSelected(layer.id)} onChange={e => patchLayer(layer.id, { text: e.target.value })}/>
          <div className="comic-inline"><label>字号<input type="number" min="12" max="600" value={layer.fontSize} onChange={e => patchLayer(layer.id, { fontSize: Number(e.target.value) })}/></label><label>文字色<input type="color" value={layer.color} onChange={e => patchLayer(layer.id, { color: e.target.value })}/></label><label>描边色<input type="color" value={layer.outline} onChange={e => patchLayer(layer.id, { outline: e.target.value })}/></label></div>
          <label>描边粗细 {layer.outlineWidth}<input type="range" min="0" max="16" value={layer.outlineWidth} onChange={e => patchLayer(layer.id, { outlineWidth: Number(e.target.value) })}/></label>
          <div className="comic-text-options"><label><input type="checkbox" checked={layer.bold} onChange={e => patchLayer(layer.id, { bold: e.target.checked })}/> 粗体</label><label><input type="checkbox" checked={layer.vertical} onChange={e => patchLayer(layer.id, { vertical: e.target.checked })}/> 竖排</label></div>
        </div>)}
      </section>
    </aside>
    <main className={`comic-preview-area image-text-preview${historyOpen ? ' has-history' : ''}`}><div className="comic-preview-toolbar"><span>图片文字预览 · 拖动文字调整位置</span><button type="button" className="ghost small" onClick={() => setHistoryOpen(value => !value)} aria-label={historyOpen ? '收起生成历史' : '展开生成历史'} title={historyOpen ? '收起生成历史' : '展开生成历史'}>{historyOpen ? <PanelRightClose size={15}/> : <PanelRightOpen size={15}/>} 历史</button><label>导出尺寸<select value={multiplier} onChange={e => setMultiplier(Number(e.target.value) as 1|2|4)}><option value={1}>1×</option><option value={2}>2×</option><option value={4}>4×</option></select></label></div>
      <div ref={canvasRef} className={`image-text-canvas${dragging ? ' is-drag-over' : ''}`} style={{ aspectRatio: `${natural.w} / ${natural.h}`, width: `min(100%, 980px, calc(${(natural.w / natural.h).toFixed(4)} * (100vh - 210px)))` }} onDragOver={e => { if (!Array.from(e.dataTransfer.items).some(item => item.kind === 'file')) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; setDragging(true); }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }} onDrop={e => { e.preventDefault(); e.stopPropagation(); setDragging(false); openImage(Array.from(e.dataTransfer.files).find(file => file.type.startsWith('image/'))); }}>{image ? <img src={image} alt="待编辑图片"/> : <div className="comic-empty-image"><button onClick={() => uploadRef.current?.click()}><ImagePlus/><span>选择图片，或拖入图片</span></button></div>}
        {layers.map(layer => <div key={layer.id} className={`comic-text-layer${selected === layer.id ? ' is-selected' : ''}`} style={{ left: `${layer.x}%`, top: `${layer.y}%`, color: layer.color, WebkitTextStroke: `${layer.outlineWidth * shownScale}px ${layer.outline}`, fontSize: `${layer.fontSize * shownScale}px`, lineHeight: 1.12, fontWeight: layer.bold ? 700 : 500, writingMode: layer.vertical ? 'vertical-rl' : 'horizontal-tb' }} onPointerDown={e => { e.stopPropagation(); setSelected(layer.id); drag.current = { id: layer.id, rect: e.currentTarget.parentElement!.getBoundingClientRect() }; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { if (!drag.current || drag.current.id !== layer.id) return; const { rect } = drag.current; patchLayer(layer.id, { x: Math.max(0, Math.min(100, (e.clientX - rect.left) / rect.width * 100)), y: Math.max(0, Math.min(100, (e.clientY - rect.top) / rect.height * 100)) }); }} onPointerUp={() => { drag.current = null; }}>{layer.text}</div>)}
      </div>
      {historyOpen && <aside className="comic-history-rail">
        <b>生成历史</b><small>点击图片用作待编辑底图</small>
        <div className="comic-history-list">{historyImages.map(item => <button type="button" key={item.key} title={item.label} onClick={() => void chooseHistoryImage(item.file)}
          onContextMenu={event => { event.preventDefault(); setThumbMenu({ x: event.clientX, y: event.clientY, file: item.file }); }}><img src={item.url} alt="生成历史" loading="lazy"/><span>{item.label}</span></button>)}{!historyImages.length && <p className="comic-hint">暂无生成历史图片</p>}</div>
      </aside>}
    </main>

    <Modal open={Boolean(preview)} title="导出预览" subtitle={`只导出图片本身 · ${preview?.width ?? 0} × ${preview?.height ?? 0} px`}
      onClose={() => setPreview(null)} size="md"
      footer={<>
        <button type="button" className="ghost" onClick={() => setPreview(null)}>关闭</button>
        <button type="button" className="primary" disabled={!preview} onClick={() => {
          if (!preview) return;
          const url = URL.createObjectURL(preview.blob);
          download(url, preview.fileName);
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}><Download size={15}/> 下载 PNG</button>
      </>}>
      {preview && <div className="comic-export-preview image-text-export"><img src={preview.src} alt="导出预览"/></div>}
    </Modal>

    <ContextMenu open={Boolean(thumbMenu)} x={thumbMenu?.x ?? 0} y={thumbMenu?.y ?? 0}
      items={[{ key: 'folder', label: '打开所在文件夹' }]}
      onPick={key => {
        const file = thumbMenu?.file;
        setThumbMenu(null);
        if (key === 'folder' && file) void getApi()?.genShowInFolder(file);
      }}
      onClose={() => setThumbMenu(null)} />
  </div>;
}
