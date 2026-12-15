import { useCallback, useMemo, useRef, useState } from 'react';
import { Crop, Download, ImagePlus, PanelRightClose, PanelRightOpen, RotateCcw } from 'lucide-react';
import { remapPercent, type CropRect } from '../../lib/image-edit';
import {
  blobToDataUrl, downloadUrl, historyImageDataUrl, readImage, useComicDrop, useComicHistory,
  useHistoryThumbMenu, type ComicPreview
} from './useComicShared';
import { loadImage, renderImageDoc } from './render';
import { usePictureEditor } from './usePictureEditor';
import { TextLayerPanel, useTextLayers } from './TextLayers';
import { BrushMarksPanel, brushWidthOf, useBrushMarks } from './MosaicBrush';
import { CanvasStage } from './CanvasStage';
import { createScene } from './scene';
import { ImageCropDialog } from './ImageCropDialog';
import { PositionSliders, ScaleSlider, ScaleStepper } from './PictureControls';
import { StageZoomControls, useStageView } from './StageView';
import { ContextMenu, Modal } from '../ui/Modal';

/**
 * 图片工具：一张图、一块画布、同一套编辑能力（与漫画卡、文字卡统一）。
 *
 * 文档 = 当前画面（裁过就是新图）+ 缩放/位置 + 文字图层 + 涂抹打码；
 * 裁剪在弹窗里选范围（与两个卡片同一个 ImageCropDialog），确认后把取景烘焙成新画面并记住原图，可撤销；
 * 文字 / 打码 / 缩放都在同一块 CanvasStage 上，预览与导出共用 paintScene 一条渲染链路。
 */
export function ImageWorkbench({ active = true, onSend }: {
  active?: boolean;
  /** 把当前画面交给卡片工具：只传图，不烘焙文字，卡片里仍可继续编辑。 */
  onSend?: (payload: { image: string; width: number; height: number }, target: 'comic' | 'textcard') => void;
}) {
  const editor = usePictureEditor();
  const { picture, natural, scale, position } = editor;
  const src = picture.src;
  const textLayers = useTextLayers();
  const marksHook = useBrushMarks();
  const stageView = useStageView();
  const [selectedImage, setSelectedImage] = useState(false);
  const [cropOpen, setCropOpen] = useState(false);
  const [multiplier, setMultiplier] = useState<1 | 2 | 4>(2);
  const [preview, setPreview] = useState<ComicPreview | null>(null);
  const [historyOpen, setHistoryOpen] = useState(true);
  /** 发送到卡片要现成成像，大图解码需要几百毫秒：按钮上给出进度，避免连点与「没反应」。 */
  const [sending, setSending] = useState<'comic' | 'textcard' | ''>('');
  const { images: historyImages } = useComicHistory(active);
  const thumbMenu = useHistoryThumbMenu();
  const drop = useComicDrop();
  const uploadRef = useRef<HTMLInputElement>(null);

  /** 换图：尺寸、裁剪、缩放、位置、打码一起重置；文字图层按画布宽度等比缩放，仍落在相同的相对位置。 */
  const applyImage = useCallback((next: string) => {
    if (!next) return;
    marksHook.clear();
    textLayers.setEditingId(null);
    const probe = new Image();
    probe.onload = () => {
      const w = probe.naturalWidth, h = probe.naturalHeight;
      const ratio = natural.w > 0 ? w / natural.w : 1;
      if (ratio !== 1) {
        textLayers.setLayers(old => old.map(layer => ({
          ...layer,
          fontSize: Math.max(8, Math.round(layer.fontSize * ratio * 10) / 10),
          outlineWidth: Math.round(layer.outlineWidth * ratio * 10) / 10
        })));
      }
      editor.setImage(next, w, h);
      setSelectedImage(false);
      setCropOpen(false);
    };
    probe.src = next;
  }, [editor, marksHook, natural.w, textLayers]);
  const openFile = (file?: File) => { if (file) void readImage(file).then(applyImage); };
  const chooseHistoryImage = async (file: string) => {
    const data = await historyImageDataUrl(file);
    if (data) applyImage(data);
  };

  const ready = natural.w > 0 && natural.h > 0;
  const view = useMemo(() => (ready ? { x: 0, y: 0, w: natural.w, h: natural.h } : null), [ready, natural.w, natural.h]);
  const transform = { fit: 'cover' as const, scale, x: position.x, y: position.y };
  /** 文字模式的画布 = 整张当前画面；文字按画面百分比落位，字号是画面像素，预览与导出同一个 paintScene。 */
  const imageScene = useMemo(() => view
    ? createScene({
      width: view.w,
      height: view.h,
      pictures: [{ src }],
      texts: textLayers.layers,
      marks: marksHook.marks,
      fit: 'cover', scale, x: position.x, y: position.y
    })
    : null, [view, src, textLayers.layers, marksHook.marks, scale, position.x, position.y]);

  /** 选中文字 / 图片是互斥的图层选中态。 */
  const selectText = (id: string | null) => {
    textLayers.select(id);
    if (id) setSelectedImage(false);
  };
  const selectImage = (value: boolean) => {
    setSelectedImage(value);
    if (value) textLayers.select(null);
  };

  /** 确认裁剪：把取景框烘焙成新画面；文字 / 打码按画幅变化重映射（位置、字号与笔宽一起缩放，粘在画面内容上），原图留住可撤销。 */
  const applyCrop = async (rect: CropRect) => {
    if (!src || !natural.w) return;
    const oldRect: CropRect = picture.crop ?? { x: 0, y: 0, w: natural.w, h: natural.h };
    const widthRatio = rect.w / Math.max(1, oldRect.w);
    await editor.crop(rect);
    textLayers.setLayers(old => old.map(layer => ({
      ...layer,
      ...remapPercent({ x: layer.x, y: layer.y }, oldRect, rect),
      fontSize: Math.max(8, Math.round(layer.fontSize * widthRatio * 10) / 10),
      outlineWidth: Math.round(layer.outlineWidth * widthRatio * 10) / 10
    })));
    marksHook.setMarks(old => old.map(mark => ({
      ...mark,
      width: mark.width * widthRatio,
      points: mark.points.map(point => remapPercent(point, oldRect, rect))
    })));
    setSelectedImage(false);
    setCropOpen(false);
  };

  /** 撤销裁剪：回到整张原图，文字 / 打码按画幅从裁剪窗口映射回原图（位置、字号、笔宽一起还原）。 */
  const undoCropNow = async () => {
    if (!picture.original) return;
    const original = await loadImage(picture.original);
    if (!original) return;
    const to: CropRect = { x: 0, y: 0, w: original.naturalWidth, h: original.naturalHeight };
    const from: CropRect = picture.crop ?? to;
    const widthRatio = to.w / Math.max(1, from.w);
    const ok = await editor.undoImageCrop();
    if (!ok) return;
    textLayers.setLayers(old => old.map(layer => ({
      ...layer,
      ...remapPercent({ x: layer.x, y: layer.y }, from, to),
      fontSize: Math.max(8, Math.round(layer.fontSize * widthRatio * 10) / 10),
      outlineWidth: Math.round(layer.outlineWidth * widthRatio * 10) / 10
    })));
    marksHook.setMarks(old => old.map(mark => ({
      ...mark,
      width: mark.width * widthRatio,
      points: mark.points.map(point => remapPercent(point, from, to))
    })));
    setSelectedImage(false);
  };

  const openPreview = async () => {
    if (!src || !view) return;
    // 当前画面已含裁剪结果，整张导出；transform 与预览同一份，保证所见即所得。
    const { blob, width, height } = await renderImageDoc(src, null, textLayers.layers, multiplier, marksHook.marks, transform);
    setPreview({ src: await blobToDataUrl(blob), blob, fileName: 'image-tool.png', width, height });
  };

  const sendTo = async (target: 'comic' | 'textcard') => {
    if (!src || !view || !onSend || sending) return;
    setSending(target);
    try {
      // 只发当前画面：图层留在这边，进卡片后由同一套编辑器再加，避免文字被烤成像素。
      const { blob, width, height } = await renderImageDoc(src, null, [], 1, [], transform);
      onSend({ image: await blobToDataUrl(blob), width, height }, target);
    } finally {
      setSending('');
    }
  };

  return <div className="comic-page image-tool-page" style={active ? undefined : { display: 'none' }}>
    <aside className="comic-editor">
      <div className="comic-heading">
        <div><small>图片创作 / 图片工具</small><h1>图片工具</h1></div>
        <button className="primary" disabled={!src || !view} onClick={() => void openPreview()}><Download size={15}/> 导出 PNG</button>
      </div>
      <label className="comic-upload">
        <input ref={uploadRef} type="file" accept="image/*" onChange={e => openFile(e.target.files?.[0])}/>
        <ImagePlus size={20}/>
        <span><b>{src ? '更换图片' : '上传图片'}</b><small>点击选择，或直接拖到右侧画布</small></span>
      </label>
      <button type="button" className="ghost small comic-history-trigger" onClick={() => setHistoryOpen(true)}>从生成历史选图片</button>

      <section className="comic-fields">
        <div className="comic-section-title"><h2>裁剪</h2></div>
        <div className="image-crop-actions">
          <button type="button" className="primary" disabled={!src} onClick={() => setCropOpen(true)}><Crop size={15}/> 裁剪画面</button>
          {editor.cropped && <button type="button" className="ghost" onClick={() => void undoCropNow()}><RotateCcw size={14}/> 撤销裁剪</button>}
        </div>
        <p className="comic-hint">裁剪在弹窗里选范围（自由比例或预设比例）；确认后画布变为框内画面，原图始终留住可随时撤销，已有的文字 / 打码按画面比例跟着裁。</p>
      </section>

      <section className="comic-fields">
        <div className="comic-section-title"><h2>图片调整</h2></div>
        <div className="comic-inline">
          <ScaleSlider value={scale} onChange={editor.setScale} disabled={!src}/>
        </div>
        <div className="comic-inline">
          <PositionSliders x={position.x} y={position.y}
            onChangeX={x => editor.setPosition({ x })} onChangeY={y => editor.setPosition({ y })} disabled={!src}/>
        </div>
        <p className="comic-hint">缩放不锁档位（0.2×–8×）：滑杆、滚轮或拖画面四角连续缩放；拖动图片调整位置；导出与预览用同一份缩放和位置。</p>
      </section>

      {onSend && <section className="comic-fields">
        <h2>用到卡片</h2>
        <div className="image-send-row">
          <button type="button" className="ghost" disabled={!src || !view || Boolean(sending)} onClick={() => void sendTo('comic')}>
            {sending === 'comic' ? '正在生成…' : '用作漫画主图'}
          </button>
          <button type="button" className="ghost" disabled={!src || !view || Boolean(sending)} onClick={() => void sendTo('textcard')}>
            {sending === 'textcard' ? '正在生成…' : '用作文字卡片配图'}
          </button>
        </div>
        <p className="comic-hint">传当前画面（含裁剪与缩放）；文字图层不烘焙，进卡片后仍可用同一套编辑器继续加。</p>
      </section>}

      <section className="comic-fields">
        <h2>导出</h2>
        <div className="comic-inline">
          <label>尺寸档位<select value={multiplier} onChange={e => setMultiplier(Number(e.target.value) as 1 | 2 | 4)}>
            <option value={1}>1× 原尺寸</option><option value={2}>2×</option><option value={4}>4×</option>
          </select></label>
          <label>输出像素<input readOnly value={view ? `${Math.round(view.w) * multiplier} × ${Math.round(view.h) * multiplier}` : '—'}/></label>
        </div>
        <p className="comic-hint">{editor.cropped ? '导出裁剪后的画面（含缩放与位置）；撤销裁剪可回到整张原图。' : '导出当前画面（未裁剪时就是整张图）。'}</p>
      </section>
    </aside>

    <main className={`comic-preview-area image-tool-preview${historyOpen ? ' has-history' : ''}`}>
      {/* 文字图层与打码从左侧栏挪到画布两侧的留白区：文字在左、打码在右，画布列居中并略向左偏。 */}
      <div className="image-tool-workspace">
        <aside className="image-tool-dock is-text" aria-label="文字图层">
          <TextLayerPanel
            layers={textLayers.layers} selectedId={textLayers.selectedId}
            onSelect={selectText}
            onPatch={textLayers.patch}
            onDuplicate={textLayers.duplicate}
            onRemove={textLayers.remove}
            onAdd={() => textLayers.add(natural.w || 840)} addDisabled={!src}
            emptyHint={src
              ? '还没有文字图层，点右上角「添加文字」；文字可直接在画面上拖动 / 缩放 / 旋转。'
              : '上传图片后可以添加文字（竖排、描边、旋转均可直接在画面上操作）。'}
            optionsHint="可直接在画面上拖动"
          />
        </aside>

        {/* 工具栏与舞台共用一列：宽度由同一份比例算式给出，按钮不会飘到舞台之外。 */}
        <div className="image-tool-column" style={{
          width: `min(100%, 980px, calc(${((view?.w ?? 3) / (view?.h ?? 4)).toFixed(4)} * (100vh - 236px)))`
        }}>
        <div className="comic-preview-toolbar">
          <span>{selectedImage ? '拖画框四角缩放画面，拖图片调整位置' : '拖文字定位；选中后拖四角缩放、拖上方圆点旋转；双击原位编辑'}</span>
          <button type="button" className="ghost small" disabled={!src} onClick={() => setCropOpen(true)}><Crop size={13}/> 裁剪画面</button>
          <span className="grow" />
          <ScaleStepper value={scale} disabled={!src} onChange={editor.setScale} onReset={editor.resetView}/>
          <StageZoomControls view={stageView.view} onChange={stageView.setView} disabled={!src}/>
          <button type="button" className="ghost small" onClick={() => setHistoryOpen(value => !value)}
            aria-label={historyOpen ? '收起生成历史' : '展开生成历史'} title={historyOpen ? '收起生成历史' : '展开生成历史'}>
            {historyOpen ? <PanelRightClose size={15}/> : <PanelRightOpen size={15}/>} 历史
          </button>
        </div>

        <div className={`image-stage${drop.target === 'image' ? ' is-drag-over' : ''}`}
          style={view ? { aspectRatio: `${view.w} / ${view.h}` } : { aspectRatio: '3 / 4' }}
          onDragOver={e => drop.over(e, 'image')}
          onDragLeave={e => drop.leave(e, 'image')}
          onDrop={e => drop.drop(e, 'image', files => openFile(files[0]))}>
        {!src && <div className="comic-empty-image"><button type="button" onClick={() => uploadRef.current?.click()}><ImagePlus size={18}/><span>选择图片，或拖入图片</span></button></div>}
        {src && !ready && <div className="image-stage-loading">正在读取图片…</div>}
        {src && imageScene && <CanvasStage className="image-tool-scene"
          scene={imageScene}
          view={stageView.view}
          onViewChange={stageView.setView}
          selectedId={textLayers.selectedId}
          selectedImage={selectedImage}
          painting={marksHook.brushing}
          brushWidth={brushWidthOf(imageScene.width, marksHook.brush)}
          onStroke={marksHook.add}
          onSelectText={selectText}
          onSelectImage={selectImage}
          onMoveText={(id, x, y) => textLayers.patch(id, { x, y })}
          onResizeText={(id, fontSize) => textLayers.patch(id, { fontSize })}
          onRotateText={(id, rotate) => textLayers.patch(id, { rotate })}
          onScaleImage={next => editor.setScale(next)}
          onMoveImage={patch => editor.setPosition({
            ...(patch.x !== undefined ? { x: patch.x } : {}),
            ...(patch.y !== undefined ? { y: patch.y } : {})
          })}
          editingId={textLayers.editingId}
          onEditText={id => { selectText(id); textLayers.setEditingId(id); }}
          onTextChange={(id, text) => textLayers.patch(id, { text })}
          onEndEdit={() => textLayers.setEditingId(null)} />}
        </div>
        </div>

        <aside className="image-tool-dock is-marks" aria-label="涂抹打码">
          <BrushMarksPanel
            marks={marksHook.marks} brush={marksHook.brush} canvasWidth={view?.w ?? 0}
            painting={marksHook.brushing} disabled={!src}
            onBrush={marksHook.setBrush}
            onToggle={marksHook.toggle}
            onUndo={marksHook.undo}
            onClear={marksHook.clear}
          />
        </aside>
      </div>

      {historyOpen && <aside className="comic-history-rail">
        <b>生成历史</b><small>点击图片用作待编辑底图</small>
        <div className="comic-history-list">{historyImages.map(item => <button type="button" key={item.key} title={item.label}
          onClick={() => void chooseHistoryImage(item.file)}
          onContextMenu={event => thumbMenu.open(event, item.file)}>
          <img src={item.url} alt="生成历史" loading="lazy"/><span>{item.label}</span>
        </button>)}{!historyImages.length && <p className="comic-hint">暂无生成历史图片</p>}</div>
      </aside>}
    </main>

    <Modal open={Boolean(preview)} title="导出预览" subtitle={`${editor.cropped ? '裁剪后成像' : '完整画面'} · ${preview?.width ?? 0} × ${preview?.height ?? 0} px`}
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
      {preview && <div className="comic-export-preview image-export"><img src={preview.src} alt="导出预览"/></div>}
    </Modal>

    {src && <ImageCropDialog open={cropOpen} title="裁剪画面"
      subtitle="应用后画布变为框内画面，原图会被记住以支持撤销；文字与打码随画面比例跟随"
      src={picture.original ?? picture.src} crop={picture.crop ?? null}
      onCancel={() => setCropOpen(false)} onApply={rect => void applyCrop(rect)}/>}

    <ContextMenu open={Boolean(thumbMenu.menu)} x={thumbMenu.menu?.x ?? 0} y={thumbMenu.menu?.y ?? 0}
      items={[{ key: 'folder', label: '打开所在文件夹' }]}
      onPick={thumbMenu.pick} onClose={thumbMenu.close} />
  </div>;
}
