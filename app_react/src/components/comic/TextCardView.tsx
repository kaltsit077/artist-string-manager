import { useEffect, useRef, useState } from 'react';
import { Crop, Download, ImagePlus, PanelRightClose, PanelRightOpen, RotateCcw, X } from 'lucide-react';
import { likerNames, renderImageDoc, renderTextCard, type ComicPicture } from './render';
import { ImageCropDialog } from './ImageCropDialog';
import { CensoredText } from './CensoredText';
import { LikeGlyph } from './LikeGlyph';
import { LikerField, PersonField, type ComicPerson } from './PersonField';
import { ContextMenu, Modal } from '../ui/Modal';
import {
  useComicPeople, useComicHistory, useHistoryThumbMenu, useComicDrop,
  readImage, blobToDataUrl, historyImageDataUrl, buildPreview, downloadUrl, type ComicPreview, type ImageHandoff
} from './useComicShared';
import type { CropRect } from '../../lib/image-edit';

/** 横版 Text. 卡：左图右文，顶部 Text. 标签，右上角青色关闭按钮（装饰）。
 *  人物库 / 生成历史 / 历史选图 / 拖入 / 导出预览都走 useComicShared，与漫画动态卡片同一套行为。 */
export function TextCardView({ active = true, handoff, onHandoffDone }: {
  active?: boolean;
  handoff?: ImageHandoff | null;
  onHandoffDone?: () => void;
}) {
  /** 卡片配图：src 是画到卡片上的那张；裁剪过的图额外留住原图与矩形，重置能回整张。 */
  const [picture, setPicture] = useState<ComicPicture>({ src: '' });
  const image = picture.src;
  const [avatar, setAvatar] = useState('');
  const [username, setUsername] = useState('');
  const [body, setBody] = useState('在这里写下文字内容……');
  /** 点赞者：空 = 未点赞，有名字 = 「甲，乙，丙 点赞了此帖」。 */
  const [likedBy, setLikedBy] = useState<string[]>([]);
  const [multiplier, setMultiplier] = useState<1 | 2 | 4>(2);
  const [preview, setPreview] = useState<ComicPreview | null>(null);
  const { characters, upsertPerson, renamePerson: renameSavedPerson, removePerson } = useComicPeople();
  const { images: historyImages } = useComicHistory(active);
  const [historyOpen, setHistoryOpen] = useState(true);
  const [historyTarget, setHistoryTarget] = useState<'main' | 'publisher'>('main');
  const thumbMenu = useHistoryThumbMenu();
  const drop = useComicDrop();
  /** 预览里就地改正文：Enter 换行、Ctrl/⌘+Enter 或失焦存回、Esc 丢弃。 */
  const [bodyDraft, setBodyDraft] = useState<string | null>(null);
  const cancelBody = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // 图片工具送来的裁剪图设为卡片配图：按 at 去重，取用后清空投递。
  const consumedHandoff = useRef(0);
  useEffect(() => {
    if (!handoff || handoff.target !== 'textcard' || handoff.at === consumedHandoff.current) return;
    consumedHandoff.current = handoff.at;
    setPicture({ src: handoff.image });
    onHandoffDone?.();
  }, [handoff, onHandoffDone]);
  /** 点赞两态由这个列表决定：空 = 未点赞，有名字 = 「甲，乙，丙 点赞了此帖」。 */
  const likers = likerNames(likedBy);

  const applyFiles = async (files: File[]) => {
    const data = await readImage(files[0]);
    if (data) setPicture({ src: data });
  };
  const chooseHistoryImage = async (file: string) => {
    const data = await historyImageDataUrl(file);
    if (!data) return;
    if (historyTarget === 'main') setPicture({ src: data });
    else setAvatar(data);
  };
  const applyPerson = (person: ComicPerson) => {
    setUsername(person.name); setAvatar(person.avatar);
    upsertPerson(person);
  };
  /** 裁剪配图：图框只有 556×372，框内拖不动，所以裁剪放大到弹窗里做；确认后把新画面存进 picture。 */
  const [cropOpen, setCropOpen] = useState(false);
  const applyCrop = async (rect: CropRect) => {
    const base = picture.original ?? picture.src;
    const { blob } = await renderImageDoc(base, rect, [], 1);
    setPicture({ src: await blobToDataUrl(blob), original: base, crop: rect });
    setCropOpen(false);
  };
  const undoCrop = () => setPicture(current => (current.original ? { src: current.original } : current));
  /** 改名要同时更新卡片上的名字与点赞名单，再用共享规则改人物库。 */
  const renamePerson = (from: string, to: string) => {
    const oldName = from.trim(); const nextName = to.trim();
    if (!oldName || !nextName || oldName === nextName) return;
    setUsername(name => name === oldName ? nextName : name);
    setLikedBy(names => names.map(name => name === oldName ? nextName : name));
    renameSavedPerson(oldName, nextName);
  };

  const openPreview = async () => {
    if (!image) return;
    setPreview(await buildPreview(
      () => renderTextCard({ image, avatar, username, body, likedBy: likers }, multiplier),
      'text-card.png'
    ));
  };

  return <div className="comic-page text-card-page" style={active ? undefined : { display: 'none' }}>
    <aside className="comic-editor">
      <div className="comic-heading"><div><small>创作工具</small><h1>文字卡片</h1></div>
        <button className="primary" disabled={!image} onClick={() => void openPreview()}><Download size={15}/> 导出 PNG</button>
      </div>
      <label className={`comic-upload${drop.target === 'upload' ? ' is-drag-over' : ''}`}
        onDragOver={event => drop.over(event, 'upload')}
        onDragLeave={event => drop.leave(event, 'upload')}
        onDrop={event => drop.drop(event, 'upload', files => void applyFiles(files))}>
        <input ref={fileRef} type="file" accept="image/*" onChange={async e => { await applyFiles(Array.from(e.target.files || [])); e.target.value = ''; }}/>
        <ImagePlus size={20}/><span><b>{image ? '更换图片' : '上传图片'}</b><small>左图右文，图片按封面裁切；可拖入</small></span>
      </label>
      <button type="button" className="ghost small comic-history-trigger" onClick={() => { setHistoryTarget('main'); setHistoryOpen(true); }}>从生成历史选图片</button>

      <section className="comic-fields">
        <h2>配图</h2>
        <div className="comic-inline">
          <button type="button" className="ghost small" disabled={!image} onClick={() => setCropOpen(true)}><Crop size={14}/> 裁剪配图</button>
          {picture.original && <button type="button" className="ghost small" onClick={undoCrop}><RotateCcw size={14}/> 撤销裁剪</button>}
        </div>
        <p className="comic-hint">{picture.original
          ? '已裁剪：图框只显示裁剪后的画面，按封面填满；撤销裁剪回到整张原图。'
          : '图框固定 556×372 按封面填满，先裁剪可以决定露出哪一块，再让卡片自己铺满。'}</p>
      </section>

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
        <p className="comic-hint">正文按右栏宽度折行，文字多时卡片会跟着变高；也可直接在右侧预览里双击正文修改（Ctrl/⌘+Enter 保存）。用 ||文字|| 包住的内容会盖上一块马赛克。</p>
      </section>

      <section className="comic-fields">
        <h2>互动</h2>
        <label>点赞者（可多选）</label>
        <LikerField value={likers} presets={characters} onChange={setLikedBy} />
        <p className="comic-hint">{likers.length
          ? `卡片显示「${likers.join('，')} 点赞了此帖」：名字青色在前，末尾「点赞了此帖」加粗。`
          : '没选人时是灰色描边圆 +「点赞」；选中谁，卡片就写出谁。'}</p>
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
          <div className={`text-card-image${!image ? ' is-empty' : ''}${drop.target === 'preview' ? ' is-drag-over' : ''}`}
            onClick={() => fileRef.current?.click()}
            onDragOver={event => drop.over(event, 'preview')}
            onDragLeave={event => drop.leave(event, 'preview')}
            onDrop={event => drop.drop(event, 'preview', files => void applyFiles(files))}>
            {image ? <img src={image} alt="卡片配图"/> : <button type="button"><ImagePlus size={20}/><span>选择图片，或拖入图片</span></button>}
          </div>
          <div className="text-card-side">
            <div className="text-card-author">
              {avatar ? <img className="comic-avatar" src={avatar} alt={username || '发布者'}/> : <span className="comic-avatar comic-avatar-fallback">{(username || '•').slice(0, 1)}</span>}
              <b>{username || '画师名称'}</b>
            </div>
            {bodyDraft === null
              ? <p className="text-card-body" title="双击编辑正文" onDoubleClick={() => { cancelBody.current = false; setBodyDraft(body); }}><CensoredText text={body} size={14}/></p>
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
            <div className={`text-card-like${likers.length ? ' is-liked' : ''}`}>
              <span className="text-card-like-circle"><LikeGlyph size={36}/></span>
              {likers.length
                ? <span className="text-card-like-text"><b>{likers.join('，')}</b>{' '}<b className="text-card-like-suffix">点赞了此帖</b></span>
                : <b>点赞</b>}
            </div>
          </div>
        </div>
      </article>

      {historyOpen && <aside className="comic-history-rail">
        <b>生成历史</b><small>点击图片用于{historyTarget === 'main' ? '卡片配图' : '发布者头像'}</small>
        <div className="comic-history-list">{historyImages.map((item: any) => <button type="button" key={item.key} title={item.label} onClick={() => void chooseHistoryImage(item.file)}
          onContextMenu={event => thumbMenu.open(event, item.file)}><img src={item.url} alt="生成历史" loading="lazy"/><span>{item.label}</span></button>)}{!historyImages.length && <p className="comic-hint">暂无生成历史图片</p>}</div>
      </aside>}
    </main>

    <Modal open={Boolean(preview)} title="导出预览" subtitle={`只导出卡片本身 · ${preview?.width ?? 0} × ${preview?.height ?? 0} px`}
      onClose={() => setPreview(null)} size="md"
      footer={<>
        <button type="button" className="ghost" onClick={() => setPreview(null)}>关闭</button>
        <button type="button" className="primary" disabled={!preview} onClick={() => {
          if (!preview) return;
          const url = URL.createObjectURL(preview.blob);
          downloadUrl(url, preview.fileName);
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}><Download size={15}/> 下载 PNG</button>
      </>}>
      {preview && <div className="comic-export-preview"><img src={preview.src} alt="导出预览"/></div>}
    </Modal>

    <ImageCropDialog open={cropOpen} title="裁剪配图" subtitle="应用后图框只显示框内画面，原图会被记住以支持撤销"
      src={picture.original ?? picture.src} crop={picture.crop ?? null}
      onCancel={() => setCropOpen(false)} onApply={rect => void applyCrop(rect)}/>

    <ContextMenu open={Boolean(thumbMenu.menu)} x={thumbMenu.menu?.x || 0} y={thumbMenu.menu?.y || 0}
      items={[{ key: 'folder', label: '打开所在文件夹' }]}
      onPick={thumbMenu.pick} onClose={thumbMenu.close} />
  </div>;
}
