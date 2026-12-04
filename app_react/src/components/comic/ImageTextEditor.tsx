import { useRef, useState } from 'react';
import { Download, ImagePlus, Plus, Trash2 } from 'lucide-react';
import { renderTextImage, type ComicTextLayer } from './render';

export function ImageTextEditor() {
  const [image, setImage] = useState('');
  const [layers, setLayers] = useState<ComicTextLayer[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [multiplier, setMultiplier] = useState<1 | 2 | 4>(2);
  const [aspect, setAspect] = useState('3 / 4');
  const uploadRef = useRef<HTMLInputElement>(null);
  const drag = useRef<{ id: string; rect: DOMRect } | null>(null);
  const patchLayer = (id: string, patch: Partial<ComicTextLayer>) => setLayers(old => old.map(layer => layer.id === id ? { ...layer, ...patch } : layer));
  const addText = () => {
    const layer: ComicTextLayer = { id: crypto.randomUUID(), text: '输入文字', x: 8, y: 12, fontSize: 42, color: '#ff4038', outline: '#ffffff', outlineWidth: 3, bold: true, vertical: true };
    setLayers(old => [...old, layer]); setSelected(layer.id);
  };
  const openImage = (file?: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setImage(String(reader.result || ''));
      const probe = new Image();
      probe.onload = () => setAspect(`${probe.naturalWidth} / ${probe.naturalHeight}`);
      probe.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  };
  const exportImage = async () => {
    if (!image) return;
    const blob = await renderTextImage(image, layers, multiplier);
    const href = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = href; a.download = 'image-with-text.png'; a.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  };

  return <div className="comic-page image-text-page">
    <aside className="comic-editor">
      <div className="comic-heading"><div><small>图片创作 / 图片文字编辑</small><h1>图片文字编辑</h1></div><button className="primary" disabled={!image} onClick={() => void exportImage()}><Download size={15}/> 导出 PNG</button></div>
      <label className="comic-upload"><input ref={uploadRef} type="file" accept="image/*" onChange={e => openImage(e.target.files?.[0])}/><ImagePlus size={20}/><span><b>{image ? '更换图片' : '上传图片'}</b><small>文字会直接合成到导出图片上</small></span></label>
      <section className="comic-fields">
        <div className="comic-section-title"><h2>文字图层</h2><button className="ghost small" onClick={addText}><Plus size={14}/> 添加文字</button></div>
        {!layers.length && <p className="comic-hint">先上传图片，再添加文字。支持竖排、描边和拖动定位。</p>}
        {layers.map(layer => <div className={`comic-text-edit${selected === layer.id ? ' is-selected' : ''}`} key={layer.id}>
          <div className="comic-section-title"><b>文字 {layers.indexOf(layer) + 1}</b><button className="ghost small" aria-label="删除文字图层" onClick={() => { setLayers(old => old.filter(item => item.id !== layer.id)); if (selected === layer.id) setSelected(null); }}><Trash2 size={14}/></button></div>
          <textarea rows={3} value={layer.text} aria-label="图片文字" onFocus={() => setSelected(layer.id)} onChange={e => patchLayer(layer.id, { text: e.target.value })}/>
          <div className="comic-inline"><label>字号<input type="number" min="12" max="240" value={layer.fontSize} onChange={e => patchLayer(layer.id, { fontSize: Number(e.target.value) })}/></label><label>文字色<input type="color" value={layer.color} onChange={e => patchLayer(layer.id, { color: e.target.value })}/></label><label>描边色<input type="color" value={layer.outline} onChange={e => patchLayer(layer.id, { outline: e.target.value })}/></label></div>
          <label>描边粗细 {layer.outlineWidth}<input type="range" min="0" max="16" value={layer.outlineWidth} onChange={e => patchLayer(layer.id, { outlineWidth: Number(e.target.value) })}/></label>
          <div className="comic-text-options"><label><input type="checkbox" checked={layer.bold} onChange={e => patchLayer(layer.id, { bold: e.target.checked })}/> 粗体</label><label><input type="checkbox" checked={layer.vertical} onChange={e => patchLayer(layer.id, { vertical: e.target.checked })}/> 竖排</label></div>
        </div>)}
      </section>
    </aside>
    <main className="comic-preview-area image-text-preview"><div className="comic-preview-toolbar"><span>图片文字预览 · 拖动文字调整位置</span><label>导出尺寸<select value={multiplier} onChange={e => setMultiplier(Number(e.target.value) as 1|2|4)}><option value={1}>1×</option><option value={2}>2×</option><option value={4}>4×</option></select></label></div>
      <div className="image-text-canvas" style={{ aspectRatio: aspect }}>{image ? <img src={image} alt="待编辑图片"/> : <div className="comic-empty-image"><button onClick={() => uploadRef.current?.click()}><ImagePlus/><span>上传图片</span></button></div>}
        {layers.map(layer => <div key={layer.id} className={`comic-text-layer${selected === layer.id ? ' is-selected' : ''}`} style={{ left: `${layer.x}%`, top: `${layer.y}%`, color: layer.color, WebkitTextStroke: `${layer.outlineWidth}px ${layer.outline}`, fontSize: `${layer.fontSize}px`, fontWeight: layer.bold ? 700 : 500, writingMode: layer.vertical ? 'vertical-rl' : 'horizontal-tb' }} onPointerDown={e => { e.stopPropagation(); setSelected(layer.id); drag.current = { id: layer.id, rect: e.currentTarget.parentElement!.getBoundingClientRect() }; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { if (!drag.current || drag.current.id !== layer.id) return; const { rect } = drag.current; patchLayer(layer.id, { x: Math.max(0, Math.min(100, (e.clientX - rect.left) / rect.width * 100)), y: Math.max(0, Math.min(100, (e.clientY - rect.top) / rect.height * 100)) }); }} onPointerUp={() => { drag.current = null; }}>{layer.text}</div>)}
      </div>
    </main>
  </div>;
}
