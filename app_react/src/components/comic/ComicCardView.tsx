import { useEffect, useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { ArrowDown, ArrowUp, CornerUpLeft, Download, ImagePlus, PanelRightClose, PanelRightOpen, Plus, RotateCcw, Trash2, UserRound, X, ZoomIn, ZoomOut } from 'lucide-react';
import { getApi } from '../../lib/api';
import { comicAvatarSize, comicFrameHeight, comicGap, renderComicCard, type ComicCardData, type ComicTextLayer } from './render';
import { PersonField, type ComicPerson } from './PersonField';
import { ImageTextEditor } from './ImageTextEditor';
import { TextCardView } from './TextCardView';
import { collectHistoryImages } from './history';
import { ContextMenu, Modal } from '../ui/Modal';
import './comic.css';

const initial: ComicCardData = {
  images: [], avatar: '', username: '', title: '漫画标题', body: '在这里写下动态正文……',
  fit: 'cover', scale: 1.2, x: 50, y: 50, textLayers: [], avatarSize: 40,
  frameH: 660, gap: 0,
  favoriteCount: 1287, likeCount: 368,
  comments: [
    { avatar: '', username: '', text: '太喜欢这张了！' },
    { avatar: '', username: '', text: '期待下一话 ✨' }
  ]
};
export function ComicCardView({ active = true }: { active?: boolean }) {
  const [tool, setTool] = useState<'comic' | 'text' | 'textcard'>('comic');
  return <div className="comic-studio" style={active ? undefined : { display: 'none' }}>
    <nav className="comic-subnav" aria-label="图片创作工具">
      <button className={tool === 'comic' ? 'is-active' : ''} onClick={() => setTool('comic')}>漫画动态卡片</button>
      <button className={tool === 'text' ? 'is-active' : ''} onClick={() => setTool('text')}>图片文字编辑</button>
      <button className={tool === 'textcard' ? 'is-active' : ''} onClick={() => setTool('textcard')}>文字卡片</button>
    </nav>
    {/* 三个工具都常驻、只切换可见性：切走再切回来，上传的图、文字、评论不丢。 */}
    <ComicCardEditor active={tool === 'comic'}/>
    <ImageTextEditor active={tool === 'text'}/>
    <TextCardView active={tool === 'textcard'}/>
  </div>;
}

function ComicCardEditor({ active = true }: { active?: boolean }) {
  const [card, setCard] = useState(initial);
  const [characters, setCharacters] = useState<ComicPerson[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('comic-characters') || '[]');
      return Array.isArray(saved) ? saved.filter((item: any) => item && typeof item.name === 'string') : [];
    } catch { return []; }
  });
  useEffect(() => { localStorage.setItem('comic-characters', JSON.stringify(characters)); }, [characters]);
  const [batch, setBatch] = useState<string[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [historyTarget, setHistoryTarget] = useState<{ kind: 'main' | 'publisher' | 'comment'; index?: number }>({ kind: 'main' });
  const [scale, setScale] = useState<1 | 2 | 4>(2);
  const [selectedText, setSelectedText] = useState<string | null>(null);
  const [dragTarget, setDragTarget] = useState('');
  const [preview, setPreview] = useState<{ src: string; blob: Blob; fileName: string; width: number; height: number } | null>(null);
  /** 预览里双击评论直接改文字；draft 只在本地，回车 / 失焦才写回卡片。 */
  /** 预览区就地编辑：评论按索引，标题/正文是单例；同一时间只开一个。 */
  const [inlineEdit, setInlineEdit] = useState<
    { field: 'comment'; index: number; draft: string } | { field: 'title' | 'body'; draft: string } | null
  >(null);
  const cancelEdit = useRef(false);
  /** 生成历史缩略图右键：定位到这张图所在的文件夹。 */
  const [thumbMenu, setThumbMenu] = useState<{ x: number; y: number; file: string } | null>(null);
  const drag = useRef<{ id: string; rect: DOMRect } | null>(null);
  const imageDrag = useRef<{ x: number; y: number; rect: DOMRect; startX: number; startY: number } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [stripBox, setStripBox] = useState({ wrapW: 0, wrapH: 0, stripH: 0, gap: 0 });
  const { wrapW, wrapH, stripH, gap: stripGap } = stripBox;
  // 预览里的拼接条按设计坐标铺，位移用实测高度换算：与 canvas 共用 (框高 - 内容高) × y% 这套算法。
  useLayoutEffect(() => {
    const el = stripRef.current;
    const wrap = el?.parentElement;
    if (!el || !wrap) return;
    const measure = () => {
      const gap = Math.round(comicGap(card.gap) * wrap.clientWidth / 528);
      setStripBox(prev => prev.wrapW === wrap.clientWidth && prev.wrapH === wrap.clientHeight
        && prev.stripH === el.offsetHeight && prev.gap === gap
        ? prev : { wrapW: wrap.clientWidth, wrapH: wrap.clientHeight, stripH: el.offsetHeight, gap });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(wrap);
    observer.observe(el);
    return () => observer.disconnect();
  }, [card.images, card.gap, card.scale, card.frameH]);
  const patch = (next: Partial<ComicCardData>) => setCard(value => ({ ...value, ...next }));
  useEffect(() => { void getApi()?.genHistory().then(items => setHistory(Array.isArray(items) ? items : [])).catch(() => {}); }, []);

  const readImage = (file?: File): Promise<string> => new Promise(resolve => {
    if (!file) return resolve('');
    const reader = new FileReader(); reader.onload = () => resolve(String(reader.result || '')); reader.readAsDataURL(file);
  });
  // 多图按顺序追加：先选的那张在上面，后面选的接在下面，列表里可上下移动。
  const upload = async (files: File[]) => {
    const list = (await Promise.all(files.map(readImage))).filter(Boolean);
    if (!list.length) return;
    setCard(value => {
      const images = [...value.images, ...list];
      // 从单图（或空）变多图时把缩放归到 1×：拼接宽度正好等于图片框，两侧不会被裁掉。
      return images.length > 1 && value.images.length <= 1 ? { ...value, images, scale: 1 } : { ...value, images };
    });
  };
  const moveImage = (index: number, delta: -1 | 1) => {
    setCard(value => {
      const to = index + delta;
      if (to < 0 || to >= value.images.length) return value;
      const images = [...value.images];
      [images[index], images[to]] = [images[to], images[index]];
      return { ...value, images };
    });
  };
  const removeImage = (index: number) => setCard(value => ({ ...value, images: value.images.filter((_, n) => n !== index) }));
  // 按内容定高：把预览里实测的拼接高度换算回卡片设计坐标，整条拼接一次露全。
  const fitFrame = () => {
    if (!wrapW || !stripH) return;
    patch({ frameH: comicFrameHeight(Math.round(stripH * 528 / wrapW)), y: 0 });
  };
  const dragOver = (event: ReactDragEvent<HTMLElement>, target: string) => {
    if (!Array.from(event.dataTransfer.items).some(item => item.kind === 'file')) return;
    event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'copy'; setDragTarget(target);
  };
  const dragLeave = (event: ReactDragEvent<HTMLElement>, target: string) => {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDragTarget(value => value === target ? '' : value);
  };
  const dropFiles = async (event: ReactDragEvent<HTMLElement>, target: string, receive: (files: File[]) => void | Promise<void>) => {
    event.preventDefault(); event.stopPropagation(); setDragTarget('');
    const files = Array.from(event.dataTransfer.files).filter(file => file.type.startsWith('image/'));
    if (files.length) await receive(files);
  };

  // 人物预设：发布者与评论者共用一份列表，新建、改名、删除都写回本机。
  const upsertPerson = (person: ComicPerson) => {
    const name = person.name.trim();
    if (!name) return;
    setCharacters(list => list.some(item => item.name === name)
      ? list.map(item => item.name === name ? { name, avatar: person.avatar || item.avatar } : item)
      : [...list, { name, avatar: person.avatar }]);
  };
  const renamePerson = (from: string, to: string) => {
    const name = to.trim();
    if (!name || from === name) return;
    setCharacters(list => list.map(item => item.name === from ? { ...item, name } : item));
    patch({
      username: card.username === from ? name : card.username,
      // 人物改名时，评论者和「回复 @某某」的目标一起改，引用不会断。
      comments: card.comments.map(comment => ({
        ...comment,
        username: comment.username === from ? name : comment.username,
        replyTo: comment.replyTo === from ? name : comment.replyTo
      }))
    });
  };
  const removePerson = (name: string) => setCharacters(list => list.filter(item => item.name !== name));
  const applyPublisher = (person: ComicPerson) => { patch({ username: person.name, avatar: person.avatar }); upsertPerson(person); };
  const applyCommenter = (i: number, person: ComicPerson) => {
    patchComment(i, { username: person.name, avatar: person.avatar });
    upsertPerson(person);
  };
  /** 换头像只有这一条路径：点击头像、拖入图片、从生成历史选都走这里，顺带更新人物预设。 */
  const setPublisherAvatar = (avatar: string) => {
    patch({ avatar });
    if (card.username.trim()) upsertPerson({ name: card.username.trim(), avatar });
  };
  const setCommentAvatar = (i: number, avatar: string) => {
    const name = (card.comments[i]?.username || '').trim();
    patchComment(i, { avatar });
    if (name) upsertPerson({ name, avatar });
  };
  const chooseHistoryImage = async (file: string) => {
    const base64 = await getApi()?.imageBase64(file).catch(() => null);
    if (!base64) return;
    const data = `data:image/png;base64,${base64}`;
    if (historyTarget.kind === 'main') setCard(value => ({ ...value, images: [...value.images, data] }));
    else if (historyTarget.kind === 'publisher') setPublisherAvatar(data);
    else if (historyTarget.index != null) setCommentAvatar(historyTarget.index, data);
  };
  const openHistory = (target: typeof historyTarget) => { setHistoryTarget(target); setHistoryOpen(true); };

  /** 导出内容就是卡片本身：圆角外透明，不带预览页的灰底。 */
  const buildCard = async (images = card.images) => renderComicCard({ ...card, images }, scale);
  // 预览图用 dataURL：CSP 只允许 img-src 的 self/data:/file:，blob: 会被拦成破图。
  const blobToDataUrl = (blob: Blob) => new Promise<string>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(blob);
  });
  const openPreview = async () => {
    const { blob, width, height } = await buildCard();
    setPreview({ src: await blobToDataUrl(blob), blob, fileName: 'comic-card.png', width, height });
  };
  const download = (url: string, fileName: string) => {
    const link = document.createElement('a');
    link.href = url; link.download = fileName; link.click();
  };
  const addComment = () => patch({ comments: [...card.comments, { avatar: '', username: '', text: '评论内容' }] });
  /** 回复挂在父评论下面：紧跟上一条同目标的回复，保持层级成组。 */
  const addReply = (i: number) => {
    const parent = card.comments[i];
    if (!parent) return;
    const replyTo = (parent.username || '').trim() || '读者';
    setCard(value => {
      let at = i + 1;
      while (at < value.comments.length && value.comments[at].replyTo === replyTo) at++;
      const comments = [...value.comments];
      comments.splice(at, 0, { avatar: '', username: '', text: '回复内容', replyTo });
      return { ...value, comments };
    });
  };
  /** 删评论连带删掉它下面的回复，避免留下没有对象的「回复 @某某」。 */
  const removeComment = (i: number) => setCard(value => {
    const target = value.comments[i];
    if (!target) return value;
    const name = (target.username || '').trim() || '读者';
    const comments = [...value.comments];
    comments.splice(i, 1);
    while (i < comments.length && comments[i].replyTo === name) comments.splice(i, 1);
    return { ...value, comments };
  });
  const patchComment = (i: number, next: Partial<ComicCardData['comments'][number]>) =>
    patch({ comments: card.comments.map((item, n) => n === i ? { ...item, ...next } : item) });
  /** 预览里就地编辑：回车或失焦存回，Esc 丢弃（先置取消标记，避免卸载时 blur 又存一遍）。 */
  const commitEdit = () => {
    const edit = inlineEdit;
    if (!edit) return;
    if (cancelEdit.current) { cancelEdit.current = false; setInlineEdit(null); return; }
    if (edit.field === 'comment') {
      if (card.comments[edit.index]?.text !== edit.draft) patchComment(edit.index, { text: edit.draft });
    } else if (card[edit.field] !== edit.draft) {
      patch(edit.field === 'title' ? { title: edit.draft } : { body: edit.draft });
    }
    setInlineEdit(null);
  };
  const patchText = (id: string, next: Partial<ComicTextLayer>) =>
    patch({ textLayers: card.textLayers.map(layer => layer.id === id ? { ...layer, ...next } : layer) });
  const addText = () => {
    const layer: ComicTextLayer = { id: crypto.randomUUID(), text: '输入文字', x: 8, y: 12, fontSize: 38, color: '#ff4038', outline: '#ffffff', outlineWidth: 3, bold: true, vertical: true };
    patch({ textLayers: [...card.textLayers, layer] }); setSelectedText(layer.id);
  };
  const selectedLayer = card.textLayers.find(layer => layer.id === selectedText);
  const historyImages = collectHistoryImages(history);

  return <div className="comic-page" style={active ? undefined : { display: 'none' }}>
    <aside className="comic-editor">
      <div className="comic-heading"><div><small>创作工具</small><h1>漫画动态卡片</h1></div><button className="primary" onClick={() => void openPreview()} disabled={!card.images.length}><Download size={15}/> 导出 PNG</button></div>
      <label className={`comic-upload${dragTarget === 'main' ? ' is-drag-over' : ''}`} onDragOver={e => dragOver(e, 'main')} onDragLeave={e => dragLeave(e, 'main')} onDrop={e => void dropFiles(e, 'main', files => upload(files))}><input ref={input} type="file" accept="image/*" multiple onChange={e => void upload(Array.from(e.target.files || []))}/><ImagePlus size={20}/><span><b>{card.images.length ? `已选 ${card.images.length} 张 · 点击追加` : '上传漫画图片'}</b><small>可多选，按顺序拼接；也可直接拖入预览</small></span></label>
      {card.images.length > 0 && <div className="comic-image-list">
        {card.images.map((src, i) => <div className="comic-image-item" key={`${i}-${src.slice(-24)}`}>
          <img src={src} alt={`第 ${i + 1} 张`}/>
          <span>第 {i + 1} 张</span>
          <div className="comic-image-actions">
            <button type="button" className="ghost small" aria-label={`上移第 ${i + 1} 张`} title="上移" disabled={i === 0} onClick={() => moveImage(i, -1)}><ArrowUp size={13}/></button>
            <button type="button" className="ghost small" aria-label={`下移第 ${i + 1} 张`} title="下移" disabled={i === card.images.length - 1} onClick={() => moveImage(i, 1)}><ArrowDown size={13}/></button>
            <button type="button" className="ghost small" aria-label={`删除第 ${i + 1} 张`} title="删除" onClick={() => removeImage(i)}><Trash2 size={13}/></button>
          </div>
        </div>)}
      </div>}
      <button type="button" className="ghost small" onClick={() => openHistory({ kind: 'main' })}>从生成历史追加漫画图片</button>

      <section className="comic-fields">
        <div className="comic-section-title"><h2>图片文字</h2><button className="ghost small" onClick={addText}><Plus size={14}/> 添加文字</button></div>
        {card.textLayers.map(layer => <div className={`comic-text-edit${selectedText === layer.id ? ' is-selected' : ''}`} key={layer.id}>
          <div className="comic-section-title"><b>文字图层</b>
            <button className="ghost small" aria-label="删除文字图层" onClick={() => {
              patch({ textLayers: card.textLayers.filter(item => item.id !== layer.id) });
              if (selectedText === layer.id) setSelectedText(null);
            }}><Trash2 size={14}/></button>
          </div>
          <textarea rows={3} aria-label="图片文字" value={layer.text} onFocus={() => setSelectedText(layer.id)} onChange={e => patchText(layer.id, { text: e.target.value })}/>
          <div className="comic-inline">
            <label>字号<input type="number" min="12" max="120" value={layer.fontSize} onFocus={() => setSelectedText(layer.id)} onChange={e => patchText(layer.id, { fontSize: Number(e.target.value) })}/></label>
            <label>文字颜色<input type="color" value={layer.color} onChange={e => patchText(layer.id, { color: e.target.value })}/></label>
            <label>描边颜色<input type="color" value={layer.outline} onChange={e => patchText(layer.id, { outline: e.target.value })}/></label>
          </div>
          <label>描边粗细 {layer.outlineWidth}<input type="range" min="0" max="10" value={layer.outlineWidth} onChange={e => patchText(layer.id, { outlineWidth: Number(e.target.value) })}/></label>
          <div className="comic-text-options">
            <label><input type="checkbox" checked={layer.bold} onChange={e => patchText(layer.id, { bold: e.target.checked })}/> 粗体</label>
            <label><input type="checkbox" checked={layer.vertical} onChange={e => patchText(layer.id, { vertical: e.target.checked })}/> 竖排</label>
            <small>可在预览中拖动文字</small>
          </div>
        </div>)}
        {!card.textLayers.length && <p className="comic-hint">添加文字后，可直接在图片预览上拖动定位。</p>}
      </section>

      <section className="comic-fields">
        <h2>动态内容</h2>
        <label>动态标题<input value={card.title} onChange={e => patch({ title: e.target.value })}/></label>
        <label>正文<textarea rows={3} value={card.body} onChange={e => patch({ body: e.target.value })}/></label>
        <div className="comic-person-block">
          <h3>发布者</h3>
          <PersonField label="发布者" name={card.username} avatar={card.avatar} presets={characters}
            avatarSize={comicAvatarSize(card.avatarSize)}
            onApply={applyPublisher} onAvatar={setPublisherAvatar}
            onAvatarSize={size => patch({ avatarSize: size })}
            onRename={renamePerson} onRemove={removePerson}
            onPickHistory={() => openHistory({ kind: 'publisher' })} />
        </div>
      </section>

      <section className="comic-fields">
        <h2>图片调整</h2>
        <div className="comic-inline">
          {card.images.length <= 1 && <label>适配方式<select value={card.fit} onChange={e => patch({ fit: e.target.value as ComicCardData['fit'] })}><option value="cover">填满裁切</option><option value="contain">完整显示</option></select></label>}
          <label>缩放 {card.scale.toFixed(1)}×<input type="range" min="1" max="2.5" step="0.1" value={card.scale} onChange={e => patch({ scale: Number(e.target.value) })}/></label>
        </div>
        <div className="comic-inline">
          <label>图片显示高度 {comicFrameHeight(card.frameH)} px<input type="range" min="300" max="2400" step="10" value={comicFrameHeight(card.frameH)} onChange={e => patch({ frameH: Number(e.target.value) })}/></label>
          {card.images.length > 1 && <button type="button" className="ghost small" onClick={fitFrame}>按内容定高</button>}
        </div>
        {card.images.length > 1 && <label>拼接间距 {comicGap(card.gap)} px<input type="range" min="0" max="24" step="1" value={comicGap(card.gap)} onChange={e => patch({ gap: Number(e.target.value) })}/></label>}
        <p className="comic-hint">{card.images.length > 1
          ? `按第 1 → 第 ${card.images.length} 张的顺序自上而下拼接；框高决定露出多少，垂直位置决定从哪一段看起。`
          : '图片框就是卡片上的显示窗口：长图调高框、再用垂直位置挑要露出的那一段。'}</p>
        <div className="comic-inline">
          <label>水平位置<input type="range" min="0" max="100" value={card.x} onChange={e => patch({ x: Number(e.target.value) })}/></label>
          <label>垂直位置<input type="range" min="0" max="100" value={card.y} onChange={e => patch({ y: Number(e.target.value) })}/></label>
        </div>
      </section>

      <section className="comic-fields">
        <div className="comic-section-title"><h2>互动</h2></div>
        <p className="comic-hint">卡片按参考图固定显示 3 个红心 + 一行「点赞」；下面的数字只作记录，不会画到卡片上。</p>
        <div className="comic-inline">
          <label>收藏数量<input type="number" min="0" max="9999999" value={card.favoriteCount ?? 0} onChange={e => patch({ favoriteCount: Number(e.target.value) })}/></label>
          <label>点赞数量<input type="number" min="0" max="9999999" value={card.likeCount ?? 0} onChange={e => patch({ likeCount: Number(e.target.value) })}/></label>
        </div>
      </section>

      <section className="comic-fields">
        <div className="comic-section-title"><h2>评论浮层</h2><button className="ghost small" onClick={addComment}><Plus size={14}/> 添加评论</button></div>
        {card.comments.map((comment, i) => <div className="comic-comment-edit" key={i}>
          <div className="comic-section-title"><b>评论者 {i + 1}</b>
            <div className="comic-comment-actions">
              {comment.replyTo && <span className="comic-reply-chip">回复 @{comment.replyTo}
                <button type="button" aria-label="取消回复" title="取消回复" onClick={() => patchComment(i, { replyTo: undefined })}><X size={11}/></button>
              </span>}
              <button type="button" className="ghost small" onClick={() => addReply(i)}><CornerUpLeft size={13}/> 回复</button>
              <button className="ghost small" aria-label="删除评论" onClick={() => removeComment(i)}><Trash2 size={14}/></button>
            </div>
          </div>
          <PersonField label={`评论者 ${i + 1}`} name={comment.username} avatar={comment.avatar} presets={characters}
            onApply={person => applyCommenter(i, person)} onAvatar={avatar => setCommentAvatar(i, avatar)}
            onRename={renamePerson} onRemove={removePerson}
            onPickHistory={() => openHistory({ kind: 'comment', index: i })}>
            <input placeholder="评论内容" value={comment.text} onChange={e => patchComment(i, { text: e.target.value })}/>
          </PersonField>
        </div>)}
        <p className="comic-hint">在右侧预览里双击评论文字可直接改，回车保存、Esc 取消。</p>
      </section>

      <section className="comic-fields">
        <h2>批量合成</h2>
        <label className={`comic-file-dropzone${dragTarget === 'batch' ? ' is-drag-over' : ''}`} onDragOver={e => dragOver(e, 'batch')} onDragLeave={e => dragLeave(e, 'batch')} onDrop={e => void dropFiles(e, 'batch', async files => setBatch(await Promise.all(files.map(readImage))))}><span>{batch.length ? `已选择 ${batch.length} 张 · 点击更换或拖入图片` : '点击选择多张图片，或直接拖入多张'}</span><input type="file" accept="image/*" multiple onChange={async e => setBatch(await Promise.all(Array.from(e.target.files || []).map(readImage)))}/></label>
        <p className="comic-hint">{batch.length ? `已选择 ${batch.length} 张。批量导出会逐张下载 PNG。` : '使用同一套文字和评论，为多张漫画分别导出。'}</p>
        <button className="ghost" disabled={!batch.length} onClick={async () => {
          for (let i = 0; i < batch.length; i++) {
            const { blob } = await buildCard([batch[i]]);
            const url = URL.createObjectURL(blob);
            download(url, `comic-card-${i + 1}.png`);
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            await new Promise(r => setTimeout(r, 180));
          }
        }}><Download size={15}/> 导出全部</button>
      </section>
    </aside>

    <main className={`comic-preview-area${historyOpen ? ' has-history' : ''}`}>
      <div className="comic-preview-toolbar">
        <span>实时预览</span>
        <div className="comic-image-tools">
          <button type="button" className="ghost small" aria-label="缩小图片" title="缩小图片" disabled={!card.images.length || card.scale <= 1} onClick={() => patch({ scale: Math.max(1, Number((card.scale - 0.1).toFixed(1))) })}><ZoomOut size={15}/></button>
          <span>{card.scale.toFixed(1)}×</span>
          <button type="button" className="ghost small" aria-label="放大图片" title="放大图片" disabled={!card.images.length || card.scale >= 2.5} onClick={() => patch({ scale: Math.min(2.5, Number((card.scale + 0.1).toFixed(1))) })}><ZoomIn size={15}/></button>
          <button type="button" className="ghost small" aria-label="重置图片位置和缩放" title="重置图片位置和缩放" disabled={!card.images.length} onClick={() => patch({ scale: card.images.length > 1 ? 1 : 1.2, x: 50, y: 50 })}><RotateCcw size={14}/> 重置</button>
        </div>
        <label>导出尺寸<select value={scale} onChange={e => setScale(Number(e.target.value) as 1 | 2 | 4)}><option value={1}>1×</option><option value={2}>2×</option><option value={4}>4×</option></select></label>
        <button type="button" className="ghost small" onClick={() => setHistoryOpen(value => !value)} aria-label={historyOpen ? '收起生成历史' : '展开生成历史'} title={historyOpen ? '收起生成历史' : '展开生成历史'}>{historyOpen ? <PanelRightClose size={15}/> : <PanelRightOpen size={15}/>} 历史</button>
      </div>

      <article className="comic-card" style={{ ['--comic-avatar-size' as any]: `${comicAvatarSize(card.avatarSize)}px`, ['--comic-frame-h' as any]: comicFrameHeight(card.frameH) }}>
        <div className="comic-card-top">Pic.</div>
        <div className={`comic-image-wrap${dragTarget === 'preview-main' ? ' is-drag-over' : ''}`}
          onDragOver={e => dragOver(e, 'preview-main')} onDragLeave={e => dragLeave(e, 'preview-main')}
          onDrop={e => void dropFiles(e, 'preview-main', files => upload(files))}
          onPointerMove={e => {
            const d = imageDrag.current;
            if (!d) return;
            patch({
              x: Math.max(0, Math.min(100, d.x - (e.clientX - d.startX) / d.rect.width * 220)),
              y: Math.max(0, Math.min(100, d.y - (e.clientY - d.startY) / d.rect.height * 220))
            });
          }}
          onPointerUp={() => { imageDrag.current = null; }} onPointerCancel={() => { imageDrag.current = null; }}>
          {card.images.length === 0 && <div className="comic-empty-image"><button onClick={() => input.current?.click()}><ImagePlus/><span>选择漫画图片，或拖入图片</span></button></div>}
          {card.images.length === 1 && <img className="comic-main-image" src={card.images[0]} draggable={false}
            onPointerDown={e => {
              e.preventDefault();
              imageDrag.current = { x: card.x, y: card.y, rect: e.currentTarget.parentElement!.getBoundingClientRect(), startX: e.clientX, startY: e.clientY };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            style={{ objectFit: card.fit, transform: `translate(${(50 - card.x) * (card.scale - 1)}%, ${(50 - card.y) * (card.scale - 1)}%) scale(${card.scale})`, objectPosition: '50% 50%' }} />}
          {card.images.length > 1 && <div className="comic-image-strip" ref={stripRef}
            onPointerDown={e => {
              e.preventDefault();
              imageDrag.current = { x: card.x, y: card.y, rect: e.currentTarget.parentElement!.getBoundingClientRect(), startX: e.clientX, startY: e.clientY };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            style={{
              width: `${card.scale * 100}%`,
              left: `${-(card.scale - 1) * card.x}%`,
              gap: `${stripGap}px`,
              transform: `translateY(${(wrapH - stripH) * card.y / 100}px)`
            }}>
            {card.images.map((src, i) => <img key={`${i}-${src.slice(-24)}`} src={src} alt={`第 ${i + 1} 张`} draggable={false}/>)}
          </div>}
          {card.textLayers.map(layer => <div key={layer.id}
            className={`comic-text-layer${selectedText === layer.id ? ' is-selected' : ''}`}
            style={{ left: `${layer.x}%`, top: `${layer.y}%`, color: layer.color, WebkitTextStroke: `${layer.outlineWidth}px ${layer.outline}`, fontSize: `${layer.fontSize}px`, fontWeight: layer.bold ? 700 : 500, writingMode: layer.vertical ? 'vertical-rl' : 'horizontal-tb' }}
            onPointerDown={e => {
              e.stopPropagation(); setSelectedText(layer.id);
              drag.current = { id: layer.id, rect: e.currentTarget.parentElement!.getBoundingClientRect() };
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={e => {
              if (!drag.current || drag.current.id !== layer.id) return;
              const { rect } = drag.current;
              patchText(layer.id, { x: Math.max(0, Math.min(100, (e.clientX - rect.left) / rect.width * 100)), y: Math.max(0, Math.min(100, (e.clientY - rect.top) / rect.height * 100)) });
            }}
            onPointerUp={() => { drag.current = null; }}
            onDoubleClick={() => setSelectedText(layer.id)}>{layer.text}</div>)}
          <div className={`comic-publisher${dragTarget === 'publisher-preview' ? ' is-drag-over' : ''}`}>
            <div className={`comic-avatar-drop${dragTarget === 'publisher-preview' ? ' is-drag-over' : ''}`}
              onDragOver={e => dragOver(e, 'publisher-preview')} onDragLeave={e => dragLeave(e, 'publisher-preview')}
              onDrop={e => void dropFiles(e, 'publisher-preview', async files => setPublisherAvatar(await readImage(files[0])))}>
              <Avatar src={card.avatar} name={card.username}/>
            </div>
            <b>{card.username || '画师名称'}</b>
          </div>
        </div>
        {(card.title.trim() || card.body.trim()) && <div className="comic-caption">
          {card.title.trim() && (inlineEdit?.field === 'title'
            ? <input className="comic-title-inline" aria-label="编辑标题" autoFocus value={inlineEdit.draft}
                onChange={event => setInlineEdit({ field: 'title', draft: event.target.value })}
                onKeyDown={event => {
                  if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                  else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                }}
                onBlur={commitEdit}/>
            : <strong title="双击编辑标题" onDoubleClick={() => { cancelEdit.current = false; setInlineEdit({ field: 'title', draft: card.title }); }}>{card.title}</strong>)}
          {card.body.trim() && (inlineEdit?.field === 'body'
            ? <textarea className="comic-body-inline" aria-label="编辑正文" autoFocus
                rows={Math.min(14, Math.max(3, inlineEdit.draft.split('\n').length + 1))}
                value={inlineEdit.draft}
                onChange={event => setInlineEdit({ field: 'body', draft: event.target.value })}
                onKeyDown={event => {
                  // 正文是多段的：Enter 换行，Ctrl/⌘+Enter 或失焦存回，Esc 丢弃。
                  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); commitEdit(); }
                  else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                }}
                onBlur={commitEdit}/>
            : <p title="双击编辑正文" onDoubleClick={() => { cancelEdit.current = false; setInlineEdit({ field: 'body', draft: card.body }); }}>{card.body}</p>)}
        </div>}
        <div className="comic-interaction">
          <div className="comic-like">
            <span className="comic-like-circle"><UserRound size={23} strokeWidth={2.1}/></span>
            <b>点赞</b>
          </div>
          {card.comments.length > 0 && <div className="comic-comment-float">
            {card.comments.map((c, i) => <div className={`comic-comment${c.replyTo ? ' is-reply' : ''}`} key={i}>
              <div className={`comic-avatar-drop${dragTarget === `comment-preview-${i}` ? ' is-drag-over' : ''}`}
                onDragOver={e => dragOver(e, `comment-preview-${i}`)} onDragLeave={e => dragLeave(e, `comment-preview-${i}`)}
                onDrop={e => void dropFiles(e, `comment-preview-${i}`, async files => setCommentAvatar(i, await readImage(files[0])))}>
                <Avatar src={c.avatar} name={c.username}/>
              </div>
              <div className="comic-comment-body" title="双击编辑评论"
                onDoubleClick={() => { cancelEdit.current = false; setInlineEdit({ field: 'comment', index: i, draft: c.text }); }}>
                <b>{c.username || '读者'}</b>
                {inlineEdit?.field === 'comment' && inlineEdit.index === i ? <textarea className="comic-comment-inline" rows={2} autoFocus
                  aria-label={`编辑评论 ${i + 1}`}
                  value={inlineEdit.draft}
                  onChange={event => setInlineEdit({ field: 'comment', index: i, draft: event.target.value })}
                  onKeyDown={event => {
                    // 回车保存、Esc 丢弃，两条路径都在这里收口（评论是单段文字，不收换行）。
                    if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                    else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                  }}
                  onBlur={commitEdit}
                /> : <span>{c.replyTo && <em className="comic-reply-to">回复 @{c.replyTo}：</em>}{c.text}</span>}
              </div>
            </div>)}
          </div>}
          {card.comments.length > 0 && <small>查看全部评论</small>}
        </div>
      </article>

      {historyOpen && <aside className="comic-history-rail">
        <b>生成历史</b><small>点击图片用于{historyTarget.kind === 'main' ? '漫画主图' : historyTarget.kind === 'publisher' ? '发布者头像' : '评论者头像'}</small>
        <div className="comic-history-list">{historyImages.map((item: any) => <button type="button" key={item.key} title={item.label} onClick={() => void chooseHistoryImage(item.file)}
          onContextMenu={event => { event.preventDefault(); setThumbMenu({ x: event.clientX, y: event.clientY, file: item.file }); }}><img src={item.url} alt="生成历史" loading="lazy"/><span>{item.label}</span></button>)}{!historyImages.length && <p className="comic-hint">暂无生成历史图片</p>}</div>
      </aside>}
    </main>

    <Modal open={Boolean(preview)} title="导出预览" subtitle={`只导出卡片本身 · ${preview?.width ?? 0} × ${preview?.height ?? 0} px`}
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
      {preview && <div className="comic-export-preview"><img src={preview.src} alt="导出预览"/></div>}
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

function Avatar({ src, name }: { src: string; name: string }) {
  return src ? <img className="comic-avatar" src={src}/> : <span className="comic-avatar comic-avatar-fallback">{name.slice(0, 1) || '•'}</span>;
}
