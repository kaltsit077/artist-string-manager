import { useEffect, useRef, useState } from 'react';
import { Download, ImagePlus, Plus, Trash2 } from 'lucide-react';
import { renderComicCard, type ComicCardData, type ComicTextLayer } from './render';
import { ImageTextEditor } from './ImageTextEditor';
import './comic.css';

type Character = { name: string; avatar: string };
const initial: ComicCardData = {
  image: '', avatar: '', username: '画师名称', title: '漫画标题', body: '在这里写下动态正文……',
  fit: 'cover', scale: 1, x: 50, y: 50, textLayers: [],
  comments: [
    { avatar: '', username: '读者一', text: '太喜欢这张了！' },
    { avatar: '', username: '读者二', text: '期待下一话 ✨' }
  ]
};

export function ComicCardView() {
  const [tool, setTool] = useState<'comic' | 'text'>('comic');
  return <div className="comic-studio">
    <nav className="comic-subnav" aria-label="图片创作工具">
      <button className={tool === 'comic' ? 'is-active' : ''} onClick={() => setTool('comic')}>漫画动态卡片</button>
      <button className={tool === 'text' ? 'is-active' : ''} onClick={() => setTool('text')}>图片文字编辑</button>
    </nav>
    {tool === 'comic' ? <ComicCardEditor/> : <ImageTextEditor/>}
  </div>;
}

function ComicCardEditor() {
  const [card, setCard] = useState(initial);
  const [characters, setCharacters] = useState<Character[]>(() => {
    try { return JSON.parse(localStorage.getItem('comic-characters') || '[]'); } catch { return []; }
  });
  useEffect(() => { localStorage.setItem('comic-characters', JSON.stringify(characters)); }, [characters]);
  const [batch, setBatch] = useState<string[]>([]);
  const [scale, setScale] = useState<1 | 2 | 4>(2);
  const [selectedText, setSelectedText] = useState<string | null>(null);
  const drag = useRef<{ id: string; rect: DOMRect } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const patch = (next: Partial<ComicCardData>) => setCard(value => ({ ...value, ...next }));
  const readImage = (file?: File): Promise<string> => new Promise(resolve => {
    if (!file) return resolve('');
    const reader = new FileReader(); reader.onload = () => resolve(String(reader.result || '')); reader.readAsDataURL(file);
  });
  const upload = async (file?: File) => patch({ image: await readImage(file) });
  const saveCharacter = (name: string, avatar: string) => {
    if (!avatar) return;
    setCharacters(list => list.some(c => c.name === name)
      ? list.map(c => c.name === name ? { name, avatar } : c)
      : [...list, { name, avatar }]);
  };
  const applyPublisher = (name: string) => {
    const person = characters.find(c => c.name === name);
    if (person) patch({ username: person.name, avatar: person.avatar });
  };
  const applyCommenter = (i: number, name: string) => {
    const person = characters.find(c => c.name === name);
    if (person) patchComment(i, { username: person.name, avatar: person.avatar });
  };
  const exportCard = async (image = card.image, index?: number) => {
    const blob = await renderComicCard({ ...card, image }, scale);
    const url = URL.createObjectURL(blob); const link = document.createElement('a');
    link.href = url; link.download = `comic-card${index === undefined ? '' : `-${index + 1}`}.png`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const addComment = () => patch({ comments: [...card.comments, { avatar: '', username: '新评论者', text: '评论内容' }] });
  const patchComment = (i: number, next: Partial<ComicCardData['comments'][number]>) => patch({ comments: card.comments.map((item, n) => n === i ? { ...item, ...next } : item) });
  const patchText = (id: string, next: Partial<ComicTextLayer>) => patch({ textLayers: card.textLayers.map(layer => layer.id === id ? { ...layer, ...next } : layer) });
  const addText = () => {
    const layer: ComicTextLayer = { id: crypto.randomUUID(), text: '输入文字', x: 8, y: 12, fontSize: 38, color: '#ff4038', outline: '#ffffff', outlineWidth: 3, bold: true, vertical: true };
    patch({ textLayers: [...card.textLayers, layer] }); setSelectedText(layer.id);
  };
  const selectedLayer = card.textLayers.find(layer => layer.id === selectedText);
  return <div className="comic-page">
    <aside className="comic-editor">
      <div className="comic-heading"><div><small>创作工具</small><h1>漫画动态卡片</h1></div><button className="primary" onClick={() => void exportCard()} disabled={!card.image}><Download size={15}/> 导出 PNG</button></div>
      <label className="comic-upload"><input ref={input} type="file" accept="image/*" onChange={e => void upload(e.target.files?.[0])}/><ImagePlus size={20}/><span><b>{card.image ? '更换漫画图片' : '上传漫画图片'}</b><small>PNG、JPG 或 WebP</small></span></label>
      <section className="comic-fields"><div className="comic-section-title"><h2>图片文字</h2><button className="ghost small" onClick={addText}><Plus size={14}/> 添加文字</button></div>
        {card.textLayers.map(layer => <div className={`comic-text-edit${selectedText === layer.id ? ' is-selected' : ''}`} key={layer.id}>
          <div className="comic-section-title"><b>文字图层</b><button className="ghost small" aria-label="删除文字图层" onClick={() => { patch({ textLayers: card.textLayers.filter(item => item.id !== layer.id) }); if (selectedText === layer.id) setSelectedText(null); }}><Trash2 size={14}/></button></div>
          <textarea rows={3} aria-label="图片文字" value={layer.text} onFocus={() => setSelectedText(layer.id)} onChange={e => patchText(layer.id, { text: e.target.value })}/>
          <div className="comic-inline"><label>字号<input type="number" min="12" max="120" value={layer.fontSize} onFocus={() => setSelectedText(layer.id)} onChange={e => patchText(layer.id, { fontSize: Number(e.target.value) })}/></label><label>文字颜色<input type="color" value={layer.color} onChange={e => patchText(layer.id, { color: e.target.value })}/></label><label>描边颜色<input type="color" value={layer.outline} onChange={e => patchText(layer.id, { outline: e.target.value })}/></label></div>
          <label>描边粗细 {layer.outlineWidth}<input type="range" min="0" max="10" value={layer.outlineWidth} onChange={e => patchText(layer.id, { outlineWidth: Number(e.target.value) })}/></label>
          <div className="comic-text-options"><label><input type="checkbox" checked={layer.bold} onChange={e => patchText(layer.id, { bold: e.target.checked })}/> 粗体</label><label><input type="checkbox" checked={layer.vertical} onChange={e => patchText(layer.id, { vertical: e.target.checked })}/> 竖排</label><small>可在预览中拖动文字</small></div>
        </div>)}
        {!card.textLayers.length && <p className="comic-hint">添加文字后，可直接在图片预览上拖动定位。</p>}
      </section>
      <section className="comic-fields"><h2>动态内容</h2>
        <label>发布者名称<input value={card.username} onChange={e => patch({ username: e.target.value })}/></label>
        <label>动态标题<input value={card.title} onChange={e => patch({ title: e.target.value })}/></label>
        <label>正文<textarea rows={3} value={card.body} onChange={e => patch({ body: e.target.value })}/></label>
        <label>发布者头像预设<select value="" onChange={e => applyPublisher(e.target.value)}><option value="">选择已保存人物</option>{characters.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}</select></label>
        <label>上传头像<input type="file" accept="image/*" onChange={async e => patch({ avatar: await readImage(e.target.files?.[0]) })}/></label>
        <button className="ghost small" disabled={!card.avatar || !card.username.trim()} onClick={() => saveCharacter(card.username.trim(), card.avatar)}>保存发布者为人物预设</button>
      </section>
      <section className="comic-fields"><h2>图片调整</h2><div className="comic-inline"><label>适配方式<select value={card.fit} onChange={e => patch({ fit: e.target.value as ComicCardData['fit'] })}><option value="cover">填满裁切</option><option value="contain">完整显示</option></select></label><label>缩放 {card.scale.toFixed(1)}×<input type="range" min="0.5" max="2.5" step="0.1" value={card.scale} onChange={e => patch({ scale: Number(e.target.value) })}/></label></div><div className="comic-inline"><label>水平位置<input type="range" min="0" max="100" value={card.x} onChange={e => patch({ x: Number(e.target.value) })}/></label><label>垂直位置<input type="range" min="0" max="100" value={card.y} onChange={e => patch({ y: Number(e.target.value) })}/></label></div></section>
      <section className="comic-fields"><div className="comic-section-title"><h2>评论浮层</h2><button className="ghost small" onClick={addComment}><Plus size={14}/> 添加评论</button></div>
        {card.comments.map((comment, i) => <div className="comic-comment-edit" key={i}><div className="comic-inline"><input aria-label="评论者" value={comment.username} onChange={e => patchComment(i, { username: e.target.value })}/><button className="ghost small" aria-label="删除评论" onClick={() => patch({ comments: card.comments.filter((_, n) => n !== i) })}><Trash2 size={14}/></button></div><select aria-label="选择已保存人物" value="" onChange={e => applyCommenter(i, e.target.value)}><option value="">套用人物头像预设</option>{characters.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}</select><input placeholder="评论内容" value={comment.text} onChange={e => patchComment(i, { text: e.target.value })}/><input type="file" accept="image/*" aria-label="评论者头像" onChange={async e => patchComment(i, { avatar: await readImage(e.target.files?.[0]) })}/><button className="ghost small" disabled={!comment.avatar || !comment.username.trim()} onClick={() => saveCharacter(comment.username.trim(), comment.avatar)}>保存此人物头像</button></div>)}
      </section>
      <section className="comic-fields"><h2>批量合成</h2><label>选择多张图片<input type="file" accept="image/*" multiple onChange={async e => setBatch(await Promise.all(Array.from(e.target.files || []).map(readImage)))}/></label><p className="comic-hint">{batch.length ? `已选择 ${batch.length} 张。批量导出会逐张下载 PNG。` : '使用同一套文字和评论，为多张漫画分别导出。'}</p><button className="ghost" disabled={!batch.length} onClick={async () => { for (let i = 0; i < batch.length; i++) { await exportCard(batch[i], i); await new Promise(r => setTimeout(r, 180)); } }}><Download size={15}/> 导出全部</button></section>
    </aside>
    <main className="comic-preview-area"><div className="comic-preview-toolbar"><span>实时预览</span><label>导出尺寸<select value={scale} onChange={e => setScale(Number(e.target.value) as 1|2|4)}><option value={1}>1×</option><option value={2}>2×</option><option value={4}>4×</option></select></label></div>
      <article className="comic-card"><div className="comic-card-top">Pic.</div><div className="comic-image-wrap">{card.image ? <img className="comic-main-image" src={card.image} style={{ objectFit: card.fit, transform: `scale(${card.scale})`, objectPosition: `${card.x}% ${card.y}%` }} /> : <div className="comic-empty-image"><button onClick={() => input.current?.click()}><ImagePlus/><span>上传漫画图片</span></button></div>}{card.textLayers.map(layer => <div key={layer.id} className={`comic-text-layer${selectedText === layer.id ? ' is-selected' : ''}`} style={{ left: `${layer.x}%`, top: `${layer.y}%`, color: layer.color, WebkitTextStroke: `${layer.outlineWidth}px ${layer.outline}`, fontSize: `${layer.fontSize}px`, fontWeight: layer.bold ? 700 : 500, writingMode: layer.vertical ? 'vertical-rl' : 'horizontal-tb' }} onPointerDown={e => { e.stopPropagation(); setSelectedText(layer.id); drag.current = { id: layer.id, rect: e.currentTarget.parentElement!.getBoundingClientRect() }; e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { if (!drag.current || drag.current.id !== layer.id) return; const { rect } = drag.current; patchText(layer.id, { x: Math.max(0, Math.min(100, (e.clientX - rect.left) / rect.width * 100)), y: Math.max(0, Math.min(100, (e.clientY - rect.top) / rect.height * 100)) }); }} onPointerUp={() => { drag.current = null; }} onDoubleClick={() => setSelectedText(layer.id)}>{layer.text}</div>)}<div className="comic-publisher"><Avatar src={card.avatar} name={card.username}/><b>{card.username || '画师名称'}</b></div></div><div className="comic-caption"><strong>{card.title || '漫画标题'}</strong><p>{card.body}</p></div><div className="comic-interaction"><div className="comic-icons">♡　◯　➤ <span>•••</span></div><div className="comic-comment-float">{card.comments.map((c,i)=><div className="comic-comment" key={i}><Avatar src={c.avatar} name={c.username}/><div><b>{c.username || '读者'}</b><span>{c.text}</span></div></div>)}</div><small>查看全部评论</small></div></article>
    </main>
  </div>;
}
function Avatar({ src, name }: {src: string; name: string}) { return src ? <img className="comic-avatar" src={src}/> : <span className="comic-avatar comic-avatar-fallback">{name.slice(0,1) || '•'}</span>; }
