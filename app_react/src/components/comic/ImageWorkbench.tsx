import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Crop, Download, ImagePlus, Images, RotateCcw, Trash2 } from 'lucide-react';
import { SCALE_DEFAULT, clampPosition, clampScale, type CropRect } from '../../lib/image-edit';
import {
  blobToDataUrl, downloadUrl, historyImageDataUrl, readImage, useComicDrop, useComicHistory,
  useHistoryThumbMenu, type ComicPreview
} from './useComicShared';
import { comicGap, loadImage, renderImageScene, type ComicPicture } from './render';
import { applyCrop as sharedApplyCrop, undoCrop, isCropped } from './usePictureEditor';
import { TextLayerPanel, useTextLayers } from './TextLayers';
import { BrushMarksPanel, brushWidthOf, useBrushMarks } from './MosaicBrush';
import { LiveOverlayPanel, useLiveOverlay } from './LiveOverlay';
import { CanvasStage } from './CanvasStage';
import { createScene, type ImagePanPatch } from './scene';
import { ImageCropDialog } from './ImageCropDialog';
import { PositionSliders, ScaleSlider, ScaleStepper } from './PictureControls';
import { StageZoomControls, useStageView } from './StageView';
import { ComicWorkbench } from './Workbench';
import { HistoryList } from './HistoryList';
import { moveItem, RowDragHandle, useRowDrag } from '../ui/useRowDrag';
import { ContextMenu, Modal } from '../ui/Modal';

/** 拼接里的一张图：沿用卡片的 ComicPicture（src / original / crop），另带本地 uid 作稳定 key（同一张图可追加多次）。 */
type StitchedPicture = ComicPicture & { uid: string };
const newPicture = (src: string): StitchedPicture => ({ src, uid: crypto.randomUUID() });

/**
 * 图片工具：多张图可拼成一张（竖排 / 横排可切换），每张可先裁剪一部分再拼，三处工具共用同一套编辑能力。
 *
 * 文档 = 按顺序拼接的图片（每张各自 src / 原图 / 裁剪矩形 / 另一方向偏移）+ 缩放 / 位置 / 间距 + 文字图层 + 打码 + 直播外观；
 * 画布尺寸随拼接结果自动算出（单张 = 原图像素，多张 = 统一宽 / 高后累加），预览与导出都走同一个 paintScene。
 * 默认只有一张、不拼接：「导入图片」（选图 / 生成历史点击 / 拖入画布）始终替换当前画面；只有点「添加图片」才追加进列表，
 * 从第二张起按顺序拼接。裁剪在弹窗里选范围（每张单独裁，原图留住可撤销），拼接方向 / 间距 / 排序 / 删除都在左栏列表与右栏「画面」页签里。
 */
export function ImageWorkbench({ active = true, onSend }: {
  active?: boolean;
  /** 把当前画面交给卡片工具：只传图，不烘焙文字，卡片里仍可继续编辑。 */
  onSend?: (payload: { image: string; width: number; height: number }, target: 'comic' | 'textcard') => void;
}) {
  const [pictures, setPictures] = useState<StitchedPicture[]>([]);
  /** 每张图当前的像素尺寸（按 srcKey 重量的），用来算拼好后的画布大小。 */
  const [sizes, setSizes] = useState<Array<{ w: number; h: number }>>([]);
  const [scale, setScaleState] = useState(SCALE_DEFAULT);
  const [position, setPositionState] = useState({ x: 50, y: 50 });
  const [direction, setDirection] = useState<'vertical' | 'horizontal'>('vertical');
  const [gap, setGap] = useState(0);
  const textLayers = useTextLayers();
  const marksHook = useBrushMarks();
  const liveHook = useLiveOverlay();
  const stageView = useStageView();
  const [selectedImage, setSelectedImage] = useState(false);
  const [cropTarget, setCropTarget] = useState<number | null>(null);
  const [multiplier, setMultiplier] = useState<1 | 2 | 4>(2);
  const [preview, setPreview] = useState<ComicPreview | null>(null);
  /** 发送到卡片要现成成像，大图解码需要几百毫秒：按钮上给出进度，避免连点与「没反应」。 */
  const [sending, setSending] = useState<'comic' | 'textcard' | ''>('');
  const { images: historyImages } = useComicHistory(active);
  const thumbMenu = useHistoryThumbMenu();
  const drop = useComicDrop();
  const uploadRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLInputElement>(null);

  /** 图片 src 可能很长：按长度 + 尾部做短签名，偏移滑杆拖动时不触发重新解码。 */
  const srcKey = pictures.map(picture => `${picture.src.length}:${picture.src.slice(-40)}`).join('|');
  useEffect(() => {
    let alive = true;
    if (!pictures.length) { setSizes([]); return; }
    void Promise.all(pictures.map(async picture => {
      const im = await loadImage(picture.src);
      return im ? { w: im.naturalWidth, h: im.naturalHeight } : { w: 0, h: 0 };
    })).then(next => { if (alive) setSizes(next); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcKey]);

  /** 拼好后的画布尺寸：单张 = 原图像素；多张竖排统一宽、横排统一高，再累加间距。 */
  const canvas = useMemo(() => {
    if (!pictures.length || sizes.length !== pictures.length) return null;
    if (sizes.some(size => !size.w || !size.h)) return null;
    if (pictures.length === 1) return { w: sizes[0].w, h: sizes[0].h };
    const g = comicGap(gap);
    if (direction === 'horizontal') {
      const height = Math.max(...sizes.map(size => size.h));
      const widths = sizes.map(size => height * size.w / size.h);
      const total = widths.reduce((sum, value) => sum + value, 0) + g * (sizes.length - 1);
      return { w: Math.max(1, Math.round(total)), h: height };
    }
    const width = Math.max(...sizes.map(size => size.w));
    const heights = sizes.map(size => width * size.h / size.w);
    const total = heights.reduce((sum, value) => sum + value, 0) + g * (sizes.length - 1);
    return { w: width, h: Math.max(1, Math.round(total)) };
  }, [pictures.length, sizes, direction, gap]);
  const ready = Boolean(canvas);

  /** 预览与导出共用的一份 Scene：图片拼接、文字、打码、直播外观都在里面，CanvasStage 与 renderImageScene 同一套几何。 */
  const scene = useMemo(() => canvas ? createScene({
    width: canvas.w,
    height: canvas.h,
    pictures: pictures.map(picture => ({ src: picture.src, offsetX: picture.offsetX, offsetY: picture.offsetY })),
    texts: textLayers.layers,
    marks: marksHook.marks,
    live: liveHook.live,
    fit: 'cover', scale, x: position.x, y: position.y,
    gap: comicGap(gap), direction
  }) : null, [canvas, pictures, textLayers.layers, marksHook.marks, liveHook.live, scale, position.x, position.y, gap, direction]);

  const setScale = (value: number) => setScaleState(clampScale(value));
  const setPosition = (patch: Partial<{ x: number; y: number }>) => {
    setPositionState(value => ({
      x: clampPosition(patch.x ?? value.x),
      y: clampPosition(patch.y ?? value.y)
    }));
  };
  const resetScalePosition = () => {
    setScaleState(SCALE_DEFAULT);
    setPositionState({ x: 50, y: 50 });
  };
  const resetView = () => {
    resetScalePosition();
    setPictures(prev => prev.map(item => ({ ...item, offsetX: 50, offsetY: 50 })));
  };

  /** 导入 = 换掉当前画面：只保留这一张，不拼接（选多张也只取第一张）。 */
  const importImages = (list: string[]) => {
    const first = list.find(Boolean);
    if (!first) return;
    setPictures([newPicture(first)]);
    setCropTarget(null);
    setSelectedImage(false);
    resetScalePosition();
  };
  const importFiles = async (files: File[]) => {
    importImages([await readImage(files[0])]);
  };
  /** 添加 = 追加到列表末尾：从第二张起按顺序拼接，先选的在前；只有「添加图片」入口会走这里。 */
  const addImages = (list: string[]) => {
    if (!list.length) return;
    setPictures(prev => [...prev, ...list.map(newPicture)]);
    resetScalePosition();
  };
  const addFiles = async (files: File[]) => {
    const list = (await Promise.all(files.map(readImage))).filter((data): data is string => Boolean(data));
    addImages(list);
  };
  const chooseHistoryImage = async (file: string) => {
    const data = await historyImageDataUrl(file);
    if (data) importImages([data]);
  };
  const moveImage = (index: number, delta: -1 | 1) => {
    setPictures(prev => {
      const to = index + delta;
      if (to < 0 || to >= prev.length) return prev;
      return moveItem(prev, index, to);
    });
    resetScalePosition();
  };
  const removeImage = (index: number) => {
    setPictures(prev => prev.filter((_, i) => i !== index));
    resetScalePosition();
    setSelectedImage(false);
  };
  const imageDrag = useRowDrag((from, to) => {
    setPictures(prev => moveItem(prev, from, to));
    resetScalePosition();
  });
  const croppedCount = pictures.filter(isCropped).length;

  /** 每张单独裁剪：走共享的裁成新图逻辑，原图留在 original，「撤销裁剪」随时能回来。 */
  const cropping = cropTarget == null ? null : pictures[cropTarget] ?? null;
  const applyCropAt = async (rect: CropRect) => {
    const index = cropTarget;
    if (index == null) return;
    const picture = pictures[index];
    if (!picture) return;
    const next = await sharedApplyCrop(picture, rect);
    setPictures(prev => prev.map((item, i) => (i === index ? { ...next, uid: item.uid } : item)));
    setCropTarget(null);
    setSelectedImage(false);
    resetScalePosition();
  };
  const undoAllCrop = () => {
    setPictures(prev => prev.map(item => (isCropped(item) ? { ...undoCrop(item), uid: item.uid } : item)));
    resetScalePosition();
  };

  /** 选中文字 / 图片是互斥的图层选中态。 */
  const selectText = (id: string | null) => {
    textLayers.select(id);
    if (id) setSelectedImage(false);
  };
  const selectImage = (value: boolean) => {
    setSelectedImage(value);
    if (value) textLayers.select(null);
  };

  /** 导出数据：拼接结果 + 变换 + 图层 + 直播；预览与导出用同一份。 */
  const sceneData = (withLayers: boolean) => ({
    width: canvas?.w ?? 0,
    height: canvas?.h ?? 0,
    pictures: pictures.map(picture => ({ src: picture.src, offsetX: picture.offsetX, offsetY: picture.offsetY })),
    scale, x: position.x, y: position.y, gap, direction,
    textLayers: withLayers ? textLayers.layers : [],
    marks: withLayers ? marksHook.marks : [],
    live: withLayers ? liveHook.live : null
  });

  const openPreview = async () => {
    if (!canvas || !pictures.length) return;
    const { blob, width, height } = await renderImageScene(sceneData(true), multiplier);
    setPreview({ src: await blobToDataUrl(blob), blob, fileName: 'image-tool.png', width, height });
  };

  const sendTo = async (target: 'comic' | 'textcard') => {
    if (!canvas || !pictures.length || !onSend || sending) return;
    setSending(target);
    try {
      // 只发当前画面：图层留在这边，进卡片后由同一套编辑器再加，避免文字被烤成像素。
      const { blob, width, height } = await renderImageScene(sceneData(false), 1);
      onSend({ image: await blobToDataUrl(blob), width, height }, target);
    } finally {
      setSending('');
    }
  };

  const axisLabel = direction === 'horizontal' ? '上下' : '左右';
  const axisValue = (picture: StitchedPicture) => Math.round((direction === 'horizontal' ? picture.offsetY : picture.offsetX) ?? 50);

  return <div className="comic-page image-tool-page" style={active ? undefined : { display: 'none' }}>
    <ComicWorkbench
      assets={<>
        {/* 导入与添加分开：导入始终只换当前这一张，不拼接；点「添加图片」追加第二张起才按顺序拼接。 */}
        <div className="comic-import-row">
          <label className="comic-upload" title="导入一张图片，替换当前画面（不拼接）">
            <input ref={uploadRef} type="file" accept="image/*" onChange={e => { void importFiles(Array.from(e.target.files || [])); e.target.value = ''; }}/>
            <ImagePlus size={18}/>
            <b>导入图片</b>
            <small>{pictures.length ? '替换当前画面' : '也可直接拖入画布'}</small>
          </label>
          <button type="button" className="comic-upload" disabled={!pictures.length}
            title={pictures.length ? '追加一张或多张图片，按顺序拼接' : '先导入一张图片'}
            onClick={() => addRef.current?.click()}>
            <Images size={18}/>
            <b>添加图片</b>
            <small>追加拼接</small>
          </button>
          <input ref={addRef} type="file" accept="image/*" multiple hidden
            onChange={e => { void addFiles(Array.from(e.target.files || [])); e.target.value = ''; }}/>
        </div>
        {pictures.length > 0 && <div className="comic-assets-section">
          <div className="comic-assets-head"><span>已选图片</span><small>{pictures.length} 张</small></div>
          <div className="comic-image-list" ref={imageDrag.listRef}>
            {pictures.map((picture, i) => <div className="comic-image-item" {...imageDrag.rowProps(i)} key={picture.uid}>
              <img src={picture.src} alt={`第 ${i + 1} 张`}/>
              <span>第 {i + 1} 张{picture.original && <small className="comic-image-tag">已裁剪</small>}</span>
              <div className="comic-image-actions">
                <RowDragHandle drag={imageDrag} index={i} label={`拖动第 ${i + 1} 张调整顺序`} />
                <button type="button" className="ghost small" aria-label={`裁剪第 ${i + 1} 张`} title="裁剪这张，只拼裁出的部分" onClick={() => setCropTarget(i)}><Crop size={13}/></button>
                <button type="button" className="ghost small" aria-label={`上移第 ${i + 1} 张`} title="上移" disabled={i === 0} onClick={() => moveImage(i, -1)}><ArrowUp size={13}/></button>
                <button type="button" className="ghost small" aria-label={`下移第 ${i + 1} 张`} title="下移" disabled={i === pictures.length - 1} onClick={() => moveImage(i, 1)}><ArrowDown size={13}/></button>
                <button type="button" className="ghost small" aria-label={`删除第 ${i + 1} 张`} title="删除" onClick={() => removeImage(i)}><Trash2 size={13}/></button>
              </div>
              {/* 拼接时每张图各自沿另一方向挪：竖排调左右、横排调上下，只改这一张，不影响别的图。 */}
              {pictures.length > 1 && <label className="comic-image-offset">{axisLabel} {axisValue(picture)}%
                <input type="range" min="0" max="100" step="1" value={axisValue(picture)}
                  onChange={e => {
                    const value = Number(e.target.value);
                    setPictures(prev => prev.map((item, n) => (n === i
                      ? (direction === 'horizontal' ? { ...item, offsetY: value } : { ...item, offsetX: value })
                      : item)));
                  }}/>
              </label>}
            </div>)}
          </div>
        </div>}
        <div className="comic-assets-section is-history">
          <div className="comic-assets-head">
            <span>生成历史</span><small>{historyImages.length ? `${historyImages.length} 张` : ''}</small>
          </div>
          <p className="comic-assets-note">点击图片导入，替换当前画面（要拼接请点「添加图片」）</p>
          <HistoryList items={historyImages} active={active}
            onPick={file => void chooseHistoryImage(file)}
            onMenu={(event, file) => thumbMenu.open(event, file)}/>
        </div>
      </>}
      toolbar={<>
        <ScaleStepper value={scale} disabled={!ready} onChange={setScale} onReset={resetView}/>
        <span className="comic-bench-spacer"/>
        <StageZoomControls view={stageView.view} onChange={stageView.setView} disabled={!ready}/>
      </>}
      tabs={[
        {
          key: 'picture', label: '画面', content: <>
            <section className="comic-fields">
              <div className="comic-section-title">
                <h2>裁剪</h2>
                {pictures.length === 1 && <button type="button" className="primary" disabled={!ready} onClick={() => setCropTarget(0)}><Crop size={15}/> 裁剪画面</button>}
                {croppedCount > 0 && <button type="button" className="ghost" onClick={undoAllCrop}><RotateCcw size={14}/> 撤销裁剪</button>}
              </div>
              <p className="comic-hint">{pictures.length > 1
                ? '多图拼接时每张在左栏「已选图片」里单独裁剪：只拼裁出的那一块，原图留住可随时重裁或撤销；「撤销裁剪」会把所有裁过的图恢复成原图。'
                : '裁剪在弹窗里选范围（自由比例或预设比例）；确认后画布变为框内画面，原图始终留住可随时撤销，已有的文字 / 打码按画面比例跟着裁。'}</p>
            </section>
            <section className="comic-fields">
              <div className="comic-section-title"><h2>图片调整</h2></div>
              {pictures.length > 1 && <div className="comic-inline">
                <label>拼接方向
                  <select value={direction} onChange={e => {
                    setDirection(e.target.value === 'horizontal' ? 'horizontal' : 'vertical');
                    resetScalePosition();
                  }}>
                    <option value="vertical">竖排（自上而下）</option>
                    <option value="horizontal">横排（自左向右）</option>
                  </select>
                </label>
                <label>拼接间距 {comicGap(gap)} px
                  <input type="range" min="0" max="24" step="1" value={comicGap(gap)} onChange={e => setGap(Number(e.target.value))}/>
                </label>
              </div>}
              <div className="comic-inline">
                <ScaleSlider value={scale} onChange={setScale} disabled={!ready}/>
              </div>
              <div className="comic-inline">
                {pictures.length <= 1
                  ? <PositionSliders x={position.x} y={position.y}
                      onChangeX={x => setPosition({ x })} onChangeY={y => setPosition({ y })} disabled={!ready}/>
                  : direction === 'vertical'
                    ? <label>垂直位置 {Math.round(position.y)}%<input type="range" min="0" max="100" step="0.1" value={position.y} onChange={e => setPosition({ y: Number(e.target.value) })}/></label>
                    : <label>水平位置 {Math.round(position.x)}%<input type="range" min="0" max="100" step="0.1" value={position.x} onChange={e => setPosition({ x: Number(e.target.value) })}/></label>}
              </div>
              <p className="comic-hint">{pictures.length > 1
                ? `第 1 → 第 ${pictures.length} 张按顺序${direction === 'horizontal' ? '自左向右' : '自上而下'}拼接：画布随拼接结果自动变大；每张可在左栏单独裁剪、排序、删除与调${axisLabel}位置（也可直接在画布上拖那一张）；缩放与${direction === 'horizontal' ? '水平' : '垂直'}位置作用于整张拼接结果，导出与预览用同一份。「导入图片」会替换全部已选，只留一张。`
                : '缩放不锁档位（0.2×–8×）：滑杆、滚轮或拖画面四角连续缩放；拖动图片调整位置；导出与预览用同一份缩放和位置。默认只编辑这一张、不拼接；点左栏「添加图片」追加第二张后，才会按顺序拼成一张。'}</p>
            </section>
          </>
        },
        {
          key: 'text', label: '文字', content: <TextLayerPanel
            layers={textLayers.layers} selectedId={textLayers.selectedId}
            onSelect={selectText}
            onPatch={textLayers.patch}
            onDuplicate={textLayers.duplicate}
            onRemove={textLayers.remove}
            onAdd={() => textLayers.add(canvas?.w || 840)} addDisabled={!ready}
            emptyHint={ready
              ? '还没有文字图层，点右上角「添加文字」；文字可直接在画面上拖动 / 缩放 / 旋转。'
              : '导入图片后可以添加文字（竖排、描边、旋转均可直接在画面上操作）。'}
            optionsHint="可直接在画面上拖动"
          />
        },
        {
          key: 'marks', label: '打码', content: <BrushMarksPanel
            marks={marksHook.marks} brush={marksHook.brush} canvasWidth={canvas?.w ?? 0}
            painting={marksHook.brushing} disabled={!ready}
            onBrush={marksHook.setBrush}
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
        }
      ]}
      footer={<>
        <label className="comic-bench-export">导出尺寸
          <select value={multiplier} onChange={e => setMultiplier(Number(e.target.value) as 1 | 2 | 4)}>
            <option value={1}>1× 原尺寸</option><option value={2}>2×</option><option value={4}>4×</option>
          </select>
          <span className="comic-bench-export-size">{canvas ? `${canvas.w * multiplier} × ${canvas.h * multiplier} px` : '尚未载入图片'}</span>
        </label>
        <button type="button" className="primary" disabled={!ready} onClick={() => void openPreview()}><Download size={15}/> 导出 PNG</button>
        {onSend && <div className="comic-bench-footer-row">
          <button type="button" className="ghost" disabled={!ready || Boolean(sending)} title="传当前画面（含拼接、裁剪与缩放）；文字图层不烘焙，进卡片后仍可继续编辑"
            onClick={() => void sendTo('comic')}>{sending === 'comic' ? '正在生成…' : '用作漫画主图'}</button>
          <button type="button" className="ghost" disabled={!ready || Boolean(sending)} title="传当前画面（含拼接、裁剪与缩放）；文字图层不烘焙，进卡片后仍可继续编辑"
            onClick={() => void sendTo('textcard')}>{sending === 'textcard' ? '正在生成…' : '用作文字卡片配图'}</button>
        </div>}
      </>}
    >
      {/* 画板 = 工具条下方整块底色区：画布按拼好后的比例居中，外层宽度按可用高度与画布比例算。 */}
      <div className="image-tool-stage" style={{
        width: canvas
          ? `min(100%, 980px, calc(${(canvas.w / canvas.h).toFixed(4)} * (100vh - 220px)))`
          : 'min(100%, 360px)'
      }}>
        <div className={`image-stage${!pictures.length ? ' is-empty' : ''}${drop.target === 'image' ? ' is-drag-over' : ''}`}
          style={canvas ? { aspectRatio: `${canvas.w} / ${canvas.h}` } : { aspectRatio: '3 / 4' }}
          onDragOver={e => drop.over(e, 'image')}
          onDragLeave={e => drop.leave(e, 'image')}
          onDrop={e => drop.drop(e, 'image', files => void importFiles(files))}>
          {!pictures.length && <div className="comic-empty-image"><button type="button" onClick={() => uploadRef.current?.click()}><ImagePlus size={18}/><span>导入图片，或拖入图片</span></button></div>}
          {pictures.length > 0 && !ready && <div className="image-stage-loading">正在读取图片…</div>}
          {ready && scene && <CanvasStage className="image-tool-scene"
            scene={scene}
            view={stageView.view}
            onViewChange={stageView.setView}
            selectedId={textLayers.selectedId}
            selectedImage={selectedImage}
            painting={marksHook.brushing}
            brushWidth={brushWidthOf(scene.width, marksHook.brush)}
            onStroke={marksHook.add}
            onSelectText={selectText}
            onSelectImage={selectImage}
            onMoveText={(id, x, y) => textLayers.patch(id, { x, y })}
            onResizeText={(id, fontSize) => textLayers.patch(id, { fontSize })}
            onRotateText={(id, rotate) => textLayers.patch(id, { rotate })}
            onScaleImage={next => setScale(next)}
            onMoveImage={(patch: ImagePanPatch) => {
              // 多图拼接：拖哪张挪哪张，只改该张另一方向的偏移；单图改场景 x / y。
              if (patch.offsetIndex != null && (patch.offsetX != null || patch.offsetY != null)) {
                setPictures(prev => prev.map((item, i) => i === patch.offsetIndex
                  ? {
                    ...item,
                    ...(patch.offsetX != null ? { offsetX: patch.offsetX } : {}),
                    ...(patch.offsetY != null ? { offsetY: patch.offsetY } : {})
                  }
                  : item));
                return;
              }
              setPosition({
                ...(patch.x !== undefined ? { x: patch.x } : {}),
                ...(patch.y !== undefined ? { y: patch.y } : {})
              });
            }}
            editingId={textLayers.editingId}
            onEditText={id => { selectText(id); textLayers.setEditingId(id); }}
            onTextChange={(id, text) => textLayers.patch(id, { text })}
            onEndEdit={() => textLayers.setEditingId(null)} />}
        </div>
      </div>
    </ComicWorkbench>

    <Modal open={Boolean(preview)} title="导出预览" subtitle={`${croppedCount ? '裁剪后成像' : '完整画面'}${pictures.length > 1 ? ` · ${pictures.length} 张${direction === 'horizontal' ? '横排' : '竖排'}拼接` : ''} · ${preview?.width ?? 0} × ${preview?.height ?? 0} px`}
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

    <ImageCropDialog open={cropTarget != null} title="裁剪画面"
      subtitle={cropTarget == null ? '' : `第 ${cropTarget + 1} 张 · 应用后这张只拼框内部分，原图会被记住以支持撤销`}
      src={cropping ? cropping.original ?? cropping.src : ''} crop={cropping?.crop ?? null}
      onCancel={() => setCropTarget(null)} onApply={rect => void applyCropAt(rect)}/>

    <ContextMenu open={Boolean(thumbMenu.menu)} x={thumbMenu.menu?.x ?? 0} y={thumbMenu.menu?.y ?? 0}
      items={[{ key: 'folder', label: '打开所在文件夹' }]}
      onPick={thumbMenu.pick} onClose={thumbMenu.close} />
  </div>;
}
