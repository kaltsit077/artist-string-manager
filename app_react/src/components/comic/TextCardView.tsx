import { useEffect, useRef, useState } from 'react';
import { Download, ImagePlus, PanelRightClose, PanelRightOpen, UserRound, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import { renderTextCard } from './render';
import { collectHistoryImages } from './history';
import { PersonField, type ComicPerson } from './PersonField';
import { ContextMenu, Modal } from '../ui/Modal';

const loadPeople = (): ComicPerson[] => {
  try {
    const saved = JSON.parse(localStorage.getItem('comic-characters') || '[]');
    return Array.isArray(saved) ? saved.filter((item: any) => item && typeof item.name === 'string') : [];
  } catch { return []; }
};

/** 横版 Text. 卡：左图右文，顶部 Text. 标签，右上角青色关闭按钮（装饰）。 */
export function TextCardView({ active = true }: { active?: boolean }) {
  const [image, setImage] = useState('');
  const [avatar, setAvatar] = useState('');
  const [username, setUsername] = useState('');
  const [body, setBody] = useState('在这里写下文字内容……');
  const [multiplier, setMultiplier] = useState<1 | 2 | 4>(2);
  const [preview, setPreview] = useState<{ src: string; blob: Blob; fileName: string; width: number; height: number } | null>(null);
  const [characters, setCharacters] = useState<ComicPerson[]>(loadPeople);
  const [history, setHistory] = useState<any[]>([]);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [historyTarget, setHistoryTarget] = useState<'main' | 'publisher'>('main');
  const [thumbMenu, setThumbMenu] = useState<{ x: number; y: number; file: string } | null>(null);
  /** 预览里就地改正文：Enter 换行、Ctrl/⌘+Enter 或失焦存回、Esc 丢弃。 */
  const [bodyDraft, setBodyDraft] = useState<string | null>(null);
  const cancelBody = useRef(false);
  const historyImages = collectHistoryImages(history);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => { localStorage.setItem('comic-characters', JSON.stringify(characters)); }, [characters]);
  useEffect(() => { void getApi()?.genHistory().then(items => setHistory(Array.isArray(items) ? items : [])).catch(() => {}); }, []);

  const readImage = (file?: File): Promise<string> => new Promise(resolve => {
    if (!file) return resolve('');
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
  const chooseHistoryImage = async (file: string) => {
    const base64 = await getApi()?.imageBase64(file).catch(() => null);
    if (!base64) return;
    const data = `data:image/png;base64,${base64}`;
    if (historyTarget === 'main') setImage(data);
    else setAvatar(data);
  };
  const applyPerson = (person: ComicPerson) => {
    setUsername(person.name); setAvatar(person.avatar);
    setCharacters(old => {
      const at = old.findIndex(item => item.name === person.name);
      return at < 0 ? [...old, person] : old.map((item, i) => i === at ? person : item);
    });
  };
  const renamePerson = (from: string, to: string) => {
    if (from === to) return;
    setUsername(name => name === from ? to : name);
    setCharacters(old => old.map(item => item.name === from ? { ...item, name: to } : item));
  };
  const removePerson = (name: string) => setCharacters(old => old.filter(item => item.name !== name));

  const blobToDataUrl = (blob: Blob) => new Promise<string>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(blob);
  });
  const openPreview = async () => {
    if (!image) return;
    const rendered = await renderTextCard({ image, avatar, username, body }, multiplier);
    setPreview({ src: await blobToDataUrl(rendered.blob), blob: rendered.blob, fileName: 'text-card.png', width: rendered.width, height: rendered.height });
  };
  const download = (url: string, fileName: string) => {
    const link = document.createElement('a'); link.href = url; link.download = fileName; link.click();
  };

  return <div className="comic-page text-card-page" style={active ? undefined : { display: 'none' }}>
    <aside className="comic-editor">
      <div className="comic-heading"><div><small>创作工具</small><h1>文字卡片</h1></div>
        <button className="primary" disabled={!image} onClick={() => void openPreview()}><Download size={15}/> 导出 PNG</button>
      </div>
      <label className="comic-upload"><input ref={fileRef} type="file" accept="image/*" onChange={async e => setImage(await readImage(e.target.files?.[0]))}/><ImagePlus size={20}/><span><b>{image ? '更换图片' : '上传图片'}</b><small>左图右文，图片按封面裁切</small></span></label>
      <button type="button" className="ghost small comic-history-trigger" onClick={() => { setHistoryTarget('main'); setHistoryOpen(true); }}>从生成历史选图片</button>

      <section className="comic-fields">
        <h2>发布者</h2>
        <div className="comic-person-block">
          <PersonField label="发布者" name={username} avatar={avatar} presets={characters}
            onApply={applyPerson} onAvatar={setAvatar}
            onRename={renamePerson} onRemove={removePerson}
            onPickHistory={() => { setHistoryTarget('publisher'); setHistoryOpen(true); }} />
        </div>
      </section>

      <section className="comic-fields">
        <h2>正文</h2>
        <label>文字内容<textarea rows={7} value={body} onChange={e => setBody(e.target.value)}/></label>
        <p className="comic-hint">正文按右栏宽度折行，文字多时卡片会跟着变高；也可直接在右侧预览里双击正文修改（Ctrl/⌘+Enter 保存）。</p>
      </section>
    </aside>

    <main className={`comic-preview-area text-card-preview${historyOpen ? ' has-history' : ''}`}>
      <div className="comic-preview-toolbar">
        <span>实时预览</span>
        <label>导出尺寸<select value={multiplier} onChange={e => setMultiplier(Number(e.target.value) as 1 | 2 | 4)}><option value={1}>1×</option><option value={2}>2×</option><option value={4}>4×</option></select></label>
        <button type="button" className="ghost small" onClick={() => setHistoryOpen(value => !value)} aria-label={historyOpen ? '收起生成历史' : '展开生成历史'} title={historyOpen ? '收起生成历史' : '展开生成历史'}>{historyOpen ? <PanelRightClose size={15}/> : <PanelRightOpen size={15}/>} 历史</button>
      </div>

      <article className="text-card">
        <div className="text-card-head"><span>Text.</span><span className="text-card-close" aria-hidden="true"><X size={18} strokeWidth={2.4}/></span></div>
        <div className="text-card-main">
          <div className={`text-card-image${!image ? ' is-empty' : ''}`} onClick={() => { if (!image) fileRef.current?.click(); }}>
            {image ? <img src={image} alt="卡片配图"/> : <button type="button"><ImagePlus size={20}/><span>选择图片，或拖入图片</span></button>}
          </div>
          <div className="text-card-side">
            <div className="text-card-author">
              {avatar ? <img className="comic-avatar" src={avatar} alt={username || '发布者'}/> : <span className="comic-avatar comic-avatar-fallback">{(username || '•').slice(0, 1)}</span>}
              <b>{username || '画师名称'}</b>
            </div>
            {bodyDraft === null
              ? <p className="text-card-body" title="双击编辑正文" onDoubleClick={() => { cancelBody.current = false; setBodyDraft(body); }}>{body}</p>
              : <textarea className="text-card-body text-card-body-inline" aria-label="编辑正文" autoFocus
                  rows={Math.min(12, Math.max(3, bodyDraft.split('\n').length + 1))}
                  value={bodyDraft}
                  onChange={event => setBodyDraft(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); setBody(bodyDraft); setBodyDraft(null); }
                    else if (event.key === 'Escape') { event.preventDefault(); cancelBody.current = true; setBodyDraft(null); }
                  }}
                  onBlur={() => {
                    if (cancelBody.current) { cancelBody.current = false; setBodyDraft(null); return; }
                    setBody(bodyDraft); setBodyDraft(null);
                  }}/>}
            <div className="text-card-like"><span className="text-card-like-circle"><UserRound size={19} strokeWidth={2.1}/></span><b>点赞</b></div>
          </div>
        </div>
      </article>

      {historyOpen && <aside className="comic-history-rail">
        <b>生成历史</b><small>点击图片用于{historyTarget === 'main' ? '卡片配图' : '发布者头像'}</small>
        <div className="comic-history-list">{historyImages.map(item => <button type="button" key={item.key} title={item.label} onClick={() => void chooseHistoryImage(item.file)}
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
