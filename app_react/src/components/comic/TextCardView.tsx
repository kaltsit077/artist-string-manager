import { useEffect, useMemo, useRef, useState } from 'react';
import { Crop, Download, ImagePlus, RotateCcw, X } from 'lucide-react';
import { likerNames, renderTextCard, TEXT_CARD_IMAGE, textCardScene, type ComicPicture } from './render';
import { ImageCropDialog } from './ImageCropDialog';
import { CensoredText } from './CensoredText';
import { LikeGlyph } from './LikeGlyph';
import { LikerField, PersonField, type ComicPerson } from './PersonField';
import { ContextMenu, Modal } from '../ui/Modal';
import { CanvasStage } from './CanvasStage';
import { TextLayerPanel, useTextLayers } from './TextLayers';
import { BrushMarksPanel, brushWidthOf, useBrushMarks } from './MosaicBrush';
import { LiveOverlayPanel, useLiveOverlay } from './LiveOverlay';
import { PositionSliders, ScaleSlider, ScaleStepper } from './PictureControls';
import { StageZoomControls, useStageView } from './StageView';
import { ComicWorkbench } from './Workbench';
import { HistoryList } from './HistoryList';
import {
  useComicPeople, useComicHistory, useHistoryThumbMenu, useComicDrop,
  readImage, historyImageDataUrl, buildPreview, downloadUrl, type ComicPreview, type ImageHandoff
} from './useComicShared';
import type { CropRect } from '../../lib/image-edit';
import { SCALE_DEFAULT } from '../../lib/image-edit';
import { applyCrop as sharedApplyCrop, undoCrop } from './usePictureEditor';
import type { ImagePanPatch } from './scene';

/** 横版 Text. 卡：左图右文，顶部 Text. 标签，右上角青色关闭按钮（装饰）。
 *  配图区与漫画卡 / 图片工具统一：CanvasStage 预览、同一套裁剪弹窗、自由缩放、文字图层与涂抹打码，
 *  导出走 textCardScene + paintScene；人物库 / 生成历史 / 历史选图 / 拖入 / 导出预览都走 useComicShared。 */
export function TextCardView({ active = true, handoff, onHandoffDone }: {
  active?: boolean;
  handoff?: ImageHandoff | null;
  onHandoffDone?: () => void;
}) {
  /** 卡片配图：src 是画到卡片上的那张；裁剪过的图额外留住原图与矩形，撤销能回整张。 */
  const [picture, setPicture] = useState<ComicPicture>({ src: '' });
  const image = picture.src;
  const [avatar, setAvatar] = useState('');
  const [username, setUsername] = useState('');
  const [body, setBody] = useState('在这里写下文字内容……');
  /** 点赞者：空 = 未点赞，有名字 = 「甲，乙，丙 点赞了此帖」。 */
  const [likedBy, setLikedBy] = useState<string[]>([]);
  /** 配图的画面变换，与漫画卡 / 图片工具同一套边界（0.2×–8×、位置 0~100）。 */
  const [fit, setFit] = useState<'cover' | 'contain'>('cover');
  const [scale, setScale] = useState(SCALE_DEFAULT);
  const [position, setPosition] = useState({ x: 50, y: 50 });
  const textLayers = useTextLayers();
  const marksHook = useBrushMarks();
  const liveHook = useLiveOverlay();
  const stageView = useStageView();
  const [selectedImage, setSelectedImage] = useState(false);
  const [multiplier, setMultiplier] = useState<1 | 2 | 4>(2);
  const [preview, setPreview] = useState<ComicPreview | null>(null);
  const { characters, upsertPerson, renamePerson: renameSavedPerson, removePerson } = useComicPeople();
  const { images: historyImages } = useComicHistory(active);
  const [historyTarget, setHistoryTarget] = useState<'main' | 'publisher'>('main');
  const thumbMenu = useHistoryThumbMenu();
  const drop = useComicDrop();
  /** 预览里就地改正文：Enter 换行、Ctrl/⌘+Enter 或失焦存回、Esc 丢弃。 */
  const [bodyDraft, setBodyDraft] = useState<string | null>(null);
  const cancelBody = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);
  // 图片工具送来的裁剪图设为卡片配图：按 at 去重，取用后清空投递。
  const consumedHandoff = useRef(0);

  /** 配图画面的统一几何：预览 CanvasStage 与导出 renderTextCard 调同一个 textCardScene。 */
  const scene = useMemo(() => textCardScene({
    image, fit, scale, x: position.x, y: position.y,
    textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live
  }), [image, fit, scale, position.x, position.y, textLayers.layers, marksHook.marks, liveHook.live]);

  /** 换图：适配 / 缩放 / 位置回默认、打码清空；文字图层按百分比保留（与另两处工具一致）。 */
  const resetForImage = (next: string) => {
    setPicture({ src: next });
    setFit('cover');
    setScale(SCALE_DEFAULT);
    setPosition({ x: 50, y: 50 });
    marksHook.clear();
    textLayers.setEditingId(null);
    setSelectedImage(false);
  };
  useEffect(() => {
    if (!handoff || handoff.target !== 'textcard' || handoff.at === consumedHandoff.current) return;
    consumedHandoff.current = handoff.at;
    resetForImage(handoff.image);
    onHandoffDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handoff, onHandoffDone]);
  const applyFiles = async (files: File[]) => {
    const data = await readImage(files[0]);
    if (data) resetForImage(data);
  };
  const chooseHistoryImage = async (file: string) => {
    const data = await historyImageDataUrl(file);
    if (!data) return;
    if (historyTarget === 'main') resetForImage(data);
    else { setAvatar(data); setHistoryTarget('main'); }
  };
  const applyPerson = (person: ComicPerson) => {
    setUsername(person.name); setAvatar(person.avatar);
    upsertPerson(person);
  };
  /** 选文字 / 选图片是互斥的图层选中态。 */
  const selectText = (id: string | null) => {
    textLayers.select(id);
    if (id) setSelectedImage(false);
  };
  const selectImage = (value: boolean) => {
    setSelectedImage(value);
    if (value) textLayers.select(null);
  };
  const resetView = () => { setScale(SCALE_DEFAULT); setPosition({ x: 50, y: 50 }); };
  /** 裁剪配图：与两个工具共用的裁剪弹窗；确认后把新画面存进 picture，画框不变，文字/打码留在原位。 */
  const [cropOpen, setCropOpen] = useState(false);
  const applyCrop = async (rect: CropRect) => {
    setPicture(await sharedApplyCrop(picture, rect));
    setCropOpen(false);
    setSelectedImage(false);
  };
  const undoCropNow = () => setPicture(current => undoCrop(current));
  /** 改名要同时更新卡片上的名字与点赞名单，再用共享规则改人物库。 */
  const renamePerson = (from: string, to: string) => {
    const oldName = from.trim(); const nextName = to.trim();
    if (!oldName || !nextName || oldName === nextName) return;
    setUsername(name => name === oldName ? nextName : name);
    setLikedBy(names => names.map(name => name === oldName ? nextName : name));
    renameSavedPerson(oldName, nextName);
  };
  /** 点赞两态由这个列表决定：空 = 未点赞，有名字 = 「甲，乙，丙 点赞了此帖」。 */
  const likers = likerNames(likedBy);

  const openPreview = async () => {
    if (!image) return;
    setPreview(await buildPreview(
      () => renderTextCard({
        image, fit, scale, x: position.x, y: position.y,
        textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live,
        avatar, username, body, likedBy: likers
      }, multiplier),
      'text-card.png'
    ));
  };

  return <div className="comic-page text-card-page" style={active ? undefined : { display: 'none' }}>
    <ComicWorkbench
      assets={<>
        <label className={`comic-upload${drop.target === 'upload' ? ' is-drag-over' : ''}`}
          onDragOver={event => drop.over(event, 'upload')}
          onDragLeave={event => drop.leave(event, 'upload')}
          onDrop={event => drop.drop(event, 'upload', files => void applyFiles(files))}>
          <input ref={fileRef} type="file" accept="image/*" onChange={async e => { await applyFiles(Array.from(e.target.files || [])); e.target.value = ''; }}/>
          <ImagePlus size={20}/><span><b>{image ? '更换图片' : '上传图片'}</b><small>左图右文，图片按封面裁切；可拖入</small></span>
        </label>
        <div className="comic-assets-section is-history">
          <div className="comic-assets-head"><span>生成历史</span><small>{historyImages.length ? `${historyImages.length} 张` : ''}</small></div>
          <p className="comic-assets-note">
            点击图片用作{historyTarget === 'main' ? '卡片配图' : '发布者头像'}
            {historyTarget === 'publisher' && <button type="button" className="quiet small" onClick={() => setHistoryTarget('main')}>改为用于配图</button>}
          </p>
          <HistoryList items={historyImages} active={active}
            onPick={file => void chooseHistoryImage(file)}
            onMenu={(event, file) => thumbMenu.open(event, file)}/>
        </div>
      </>}
      toolbar={<>
        <ScaleStepper value={scale} disabled={!image} onChange={setScale} onReset={resetView}/>
        <span className="comic-bench-spacer"/>
        <StageZoomControls view={stageView.view} onChange={stageView.setView} disabled={!image}/>
      </>}
      tabs={[
        {
          key: 'picture', label: '画面', content: <>
            <section className="comic-fields">
              <div className="comic-section-title"><h2>裁剪</h2></div>
              <div className="image-crop-actions">
                <button type="button" className="primary" disabled={!image} onClick={() => setCropOpen(true)}><Crop size={15}/> 裁剪配图</button>
                {picture.original && <button type="button" className="ghost" onClick={undoCropNow}><RotateCcw size={14}/> 撤销裁剪</button>}
              </div>
              <p className="comic-hint">裁剪在弹窗里选范围；应用后图框只显示框内画面，原图会被记住以支持撤销。</p>
            </section>
            <section className="comic-fields">
              <div className="comic-section-title"><h2>图片调整</h2></div>
              <div className="comic-inline">
                <label>适配方式<select value={fit} onChange={e => setFit(e.target.value as 'cover' | 'contain')} disabled={!image}>
                  <option value="cover">填满裁切</option><option value="contain">完整显示</option>
                </select></label>
                <ScaleSlider value={scale} onChange={setScale} disabled={!image}/>
              </div>
              <div className="comic-inline">
                <PositionSliders x={position.x} y={position.y}
                  onChangeX={x => setPosition(value => ({ ...value, x }))}
                  onChangeY={y => setPosition(value => ({ ...value, y }))} disabled={!image}/>
              </div>
              <p className="comic-hint">{picture.original
                ? '已裁剪：图框只显示裁剪后的画面，适配 / 缩放 / 位置作用在裁剪后的画面上；撤销裁剪回到整张原图。'
                : '图框固定 556×372：可裁剪、自由缩放（0.2×–8×）与拖动定位；裁剪在弹窗里选范围，原图始终留住可撤销。'}</p>
            </section>
          </>
        },
        {
          key: 'text', label: '文字', content: <TextLayerPanel
            layers={textLayers.layers}
            selectedId={textLayers.selectedId}
            onSelect={selectText}
            onPatch={textLayers.patch}
            onDuplicate={textLayers.duplicate}
            onRemove={textLayers.remove}
            onAdd={() => textLayers.add(TEXT_CARD_IMAGE.w)}
            addDisabled={!image}
            emptyHint={image
              ? '还没有文字图层，点右上角「添加文字」；文字可直接在配图上拖动 / 缩放 / 旋转。'
              : '上传配图后可以添加图上文字（竖排、描边、旋转均可直接在画面上操作）。'}
            optionsHint="可直接在画面上拖动"
          />
        },
        {
          key: 'marks', label: '打码', content: <BrushMarksPanel
            marks={marksHook.marks} brush={marksHook.brush} kind={marksHook.kind} canvasWidth={TEXT_CARD_IMAGE.w}
            painting={marksHook.brushing} disabled={!image}
            onBrush={marksHook.setBrush} onKind={marksHook.setKind}
            onToggle={marksHook.toggle}
            onUndo={marksHook.undo}
            onClear={marksHook.clear}
          />
        },
        {
          key: 'live', label: '直播', content: <LiveOverlayPanel
            live={liveHook.live}
            onPatch={liveHook.patch}
          />
        },
        {
          key: 'content', label: '内容', content: <>
            <section className="comic-fields">
              <h2>发布者</h2>
              <div className="comic-person-block">
                <PersonField label="发布者" name={username} avatar={avatar} presets={characters}
                  onApply={applyPerson} onAvatar={setAvatar}
                  onRename={renamePerson} onRemove={removePerson}
                  onPickHistory={() => setHistoryTarget('publisher')} />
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
          </>
        }
      ]}
      footer={<>
        <label className="comic-bench-export">导出尺寸
          <select value={multiplier} onChange={e => setMultiplier(Number(e.target.value) as 1 | 2 | 4)}>
            <option value={1}>1× 原尺寸</option><option value={2}>2×</option><option value={4}>4×</option>
          </select>
        </label>
        <button type="button" className="primary" disabled={!image} onClick={() => void openPreview()}><Download size={15}/> 导出 PNG</button>
      </>}
    >
      <article className="text-card">
        <div className="text-card-head"><span>Text.</span><span className="text-card-close" aria-hidden="true"><X size={18} strokeWidth={2.4}/></span></div>
        <div className="text-card-main">
          <div className={`text-card-image${!image ? ' is-empty' : ''}${drop.target === 'preview' ? ' is-drag-over' : ''}`}
            onDragOver={event => drop.over(event, 'preview')}
            onDragLeave={event => drop.leave(event, 'preview')}
            onDrop={event => drop.drop(event, 'preview', files => void applyFiles(files))}>
            {image
              ? <CanvasStage className="comic-scene"
                  scene={scene}
                  view={stageView.view}
                  onViewChange={stageView.setView}
                  selectedId={textLayers.selectedId}
                  selectedImage={selectedImage}
                  painting={marksHook.brushing}
                  brushWidth={brushWidthOf(TEXT_CARD_IMAGE.w, marksHook.brush)}
                  markKind={marksHook.kind}
                  onEndPainting={marksHook.end}
                  onStroke={marksHook.add}
                  onSelectText={selectText}
                  onSelectImage={selectImage}
                  onMoveText={(id, x, y) => textLayers.patch(id, { x, y })}
                  onResizeText={(id, fontSize) => textLayers.patch(id, { fontSize })}
                  onRotateText={(id, rotate) => textLayers.patch(id, { rotate })}
                  onScaleImage={next => setScale(next)}
                  onMoveImage={(p: ImagePanPatch) => setPosition(value => ({
                    ...value,
                    ...(p.x !== undefined ? { x: p.x } : {}),
                    ...(p.y !== undefined ? { y: p.y } : {})
                  }))}
                  editingId={textLayers.editingId}
                  onEditText={id => { selectText(id); textLayers.setEditingId(id); }}
                  onTextChange={(id, text) => textLayers.patch(id, { text })}
                  onEndEdit={() => textLayers.setEditingId(null)}/>
              : <button type="button" onClick={() => fileRef.current?.click()}><ImagePlus size={20}/><span>选择图片，或拖入图片</span></button>}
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
    </ComicWorkbench>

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

    <ContextMenu open={Boolean(thumbMenu.menu)} x={thumbMenu.menu?.x ?? 0} y={thumbMenu.menu?.y ?? 0}
      items={[{ key: 'folder', label: '打开所在文件夹' }]}
      onPick={thumbMenu.pick} onClose={thumbMenu.close} />
  </div>;
}
