import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Crop, Download, ImagePlus, RotateCcw, Trash2 } from 'lucide-react';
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
import { createScene, clampOverlayWidth, DEFAULT_OVERLAY, type ImagePanPatch, type PictureOverlay } from './scene';
import { ImageCropDialog } from './ImageCropDialog';
import { PositionSliders, ScaleSlider, ScaleStepper } from './PictureControls';
import { StageZoomControls, useStageView } from './StageView';
import { ComicWorkbench } from './Workbench';
import { HistoryList } from './HistoryList';
import { moveItem, RowDragHandle, useRowDrag } from '../ui/useRowDrag';
import { ContextMenu, Modal } from '../ui/Modal';

/** 合成里的一张图：沿用卡片的 ComicPicture（src / original / crop / overlay），另带本地 uid 作稳定 key（同一张图可追加多次）。 */
type StitchedPicture = ComicPicture & { uid: string };
const newPicture = (src: string, overlay?: PictureOverlay): StitchedPicture =>
  ({ src, uid: crypto.randomUUID(), ...(overlay ? { overlay } : {}) });

// 导出文件名：可编辑的名称 + 三位序号（每次实际下载后加一），存本机 localStorage 跨会话沿用。
const EXPORT_NAME_KEY = 'image-tool-export-naming';
const DEFAULT_EXPORT_BASE = '图片创作';
type ExportNaming = { base: string; seq: number };
const cleanExportBase = (value: string) => value.replace(/[\\/:*?"<>|]+/g, '').trim() || DEFAULT_EXPORT_BASE;
const exportSeqText = (seq: number) => String(Math.max(1, Math.floor(seq))).padStart(3, '0');
const exportFileNameOf = (naming: ExportNaming) => `${cleanExportBase(naming.base)}-${exportSeqText(naming.seq)}.png`;
const saveExportNaming = (naming: ExportNaming) => {
  try { localStorage.setItem(EXPORT_NAME_KEY, JSON.stringify(naming)); } catch { /* 存不下也不影响本次导出 */ }
};
function loadExportNaming(): ExportNaming {
  try {
    const raw = JSON.parse(localStorage.getItem(EXPORT_NAME_KEY) || 'null');
    if (raw && typeof raw.base === 'string') {
      return { base: raw.base, seq: Math.max(1, Math.floor(Number(raw.seq) || 1)) };
    }
  } catch { /* 损坏值按默认处理 */ }
  return { base: DEFAULT_EXPORT_BASE, seq: 1 };
}

/**
 * 图片工具：多张图可合成一张（覆盖叠加 / 并排拼接可切换），每张可先裁剪一部分再合成，三处工具共用同一套编辑能力。
 *
 * 文档 = 按顺序排列的图片（每张各自 src / 原图 / 裁剪矩形 / 覆盖层落点或拼接偏移）+ 缩放 / 位置 / 间距 + 文字图层 + 打码 + 直播外观；
 * 默认只有一张、不拼接：导入图片（按钮选文件 / 拖入画布）始终替换当前画面；左栏「生成历史」里的图片点击只切换点选、再点取消，
 * 按「添加」后才进入画面（追加后按「合成方式」处理——默认覆盖叠加（第 1 张铺底，新图截取一部分盖在底图上，可拖动位置、调大小），也可切换为并排拼接（竖排 / 横排））。
 * 画布尺寸随合成结果自动算出（单张或覆盖叠加 = 底图像素，并排拼接 = 统一宽 / 高后累加），预览与导出都走同一个 paintScene。
 */
export function ImageWorkbench({ active = true, onSend }: {
  active?: boolean;
  /** 把当前画面交给卡片工具：只传图，不烘焙文字，卡片里仍可继续编辑。 */
  onSend?: (payload: { image: string; width: number; height: number }, target: 'comic' | 'textcard') => void;
}) {
  const [pictures, setPictures] = useState<StitchedPicture[]>([]);
  /** 生成历史里点选待添加的文件（按点选先后，再点一次取消）；只有按「添加」才进画面，点击本身不叠图。 */
  const [pickedHistory, setPickedHistory] = useState<string[]>([]);
  /** 每张图当前的像素尺寸（按 srcKey 重量的），用来算拼好后的画布大小。 */
  const [sizes, setSizes] = useState<Array<{ w: number; h: number }>>([]);
  const [scale, setScaleState] = useState(SCALE_DEFAULT);
  const [position, setPositionState] = useState({ x: 50, y: 50 });
  const [direction, setDirection] = useState<'vertical' | 'horizontal'>('vertical');
  /** 多图合成方式：默认覆盖叠加（第 1 张铺底，其余截取一部分盖上去）；可切回并排拼接（竖排 / 横排）。 */
  const [compose, setCompose] = useState<'overlay' | 'stitch'>('overlay');
  const [gap, setGap] = useState(0);
  const textLayers = useTextLayers();
  const marksHook = useBrushMarks();
  const liveHook = useLiveOverlay();
  const stageView = useStageView();
  const [selectedImage, setSelectedImage] = useState(false);
  const [cropTarget, setCropTarget] = useState<number | null>(null);
  const [multiplier, setMultiplier] = useState<1 | 2 | 4>(2);
  const [preview, setPreview] = useState<ComicPreview | null>(null);
  const [exportNaming, setExportNaming] = useState<ExportNaming>(loadExportNaming);
  const patchExportNaming = (patch: Partial<ExportNaming>) => setExportNaming(prev => {
    const next = { ...prev, ...patch };
    saveExportNaming(next);
    return next;
  });
  const advanceExportSeq = () => setExportNaming(prev => {
    const next = { ...prev, seq: Math.max(1, Math.floor(prev.seq)) + 1 };
    saveExportNaming(next);
    return next;
  });
  /** 发送到卡片要现成成像，大图解码需要几百毫秒：按钮上给出进度，避免连点与「没反应」。 */
  const [sending, setSending] = useState<'comic' | 'textcard' | ''>('');
  const { images: historyImages } = useComicHistory(active);
  const thumbMenu = useHistoryThumbMenu();
  const drop = useComicDrop();
  const uploadRef = useRef<HTMLInputElement>(null);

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

  /** 合成后的画布尺寸：单张或覆盖叠加 = 底图像素；并排拼接时竖排统一宽、横排统一高，再累加间距。 */
  const canvas = useMemo(() => {
    if (!pictures.length || sizes.length !== pictures.length) return null;
    if (sizes.some(size => !size.w || !size.h)) return null;
    if (pictures.length === 1 || compose === 'overlay') return { w: sizes[0].w, h: sizes[0].h };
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
  }, [pictures.length, sizes, direction, gap, compose]);
  const ready = Boolean(canvas);

  /** 预览与导出共用的一份 Scene：图片合成、文字、打码、直播外观都在里面，CanvasStage 与 renderImageScene 同一套几何。 */
  const scene = useMemo(() => canvas ? createScene({
    width: canvas.w,
    height: canvas.h,
    pictures: pictures.map(picture => ({ src: picture.src, offsetX: picture.offsetX, offsetY: picture.offsetY, overlay: picture.overlay })),
    texts: textLayers.layers,
    marks: marksHook.marks,
    live: liveHook.live,
    fit: 'cover', scale, x: position.x, y: position.y,
    gap: comicGap(gap), direction, compose
  }) : null, [canvas, pictures, textLayers.layers, marksHook.marks, liveHook.live, scale, position.x, position.y, gap, direction, compose]);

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

  /** 导入 = 换掉当前画面：只保留这一张，不拼接（选多张也只取第一张）；合成方式回到默认的覆盖叠加。 */
  const importImages = (list: string[]) => {
    const first = list.find(Boolean);
    if (!first) return;
    setPictures([newPicture(first)]);
    setCompose('overlay');
    setCropTarget(null);
    setSelectedImage(false);
    resetScalePosition();
  };
  const importFiles = async (files: File[]) => {
    importImages([await readImage(files[0])]);
  };
  /** 点生成历史里的图片只切换点选（不入画布）；再点一次取消。 */
  const toggleHistoryPick = (file: string) => {
    setPickedHistory(prev => (prev.includes(file) ? prev.filter(item => item !== file) : [...prev, file]));
  };
  /** 按「添加」才把已选图片加入画面：空画布时第一张作底图，其余按合成方式成为覆盖层 / 拼接项；覆盖叠加时叠在底图上，并排拼接时接在末尾。 */
  const addPickedHistory = async () => {
    if (!pickedHistory.length) return;
    const datas = (await Promise.all(pickedHistory.map(file => historyImageDataUrl(file))))
      .filter((data): data is string => Boolean(data));
    if (!datas.length) return;
    setPictures(prev => {
      const [first, ...rest] = datas;
      if (!prev.length) {
        if (compose === 'stitch') return [newPicture(first), ...rest.map(data => newPicture(data))];
        return [
          newPicture(first),
          ...rest.map((data, i) => {
            const step = Math.min((i + 1) * 4, 24);
            return newPicture(data, { x: 50 + step, y: 50 + step, w: DEFAULT_OVERLAY.w });
          })
        ];
      }
      if (compose === 'stitch') return [...prev, ...datas.map(data => newPicture(data))];
      return [
        ...prev,
        ...datas.map((data, i) => {
          const step = Math.min((prev.length + i) * 4, 24);
          return newPicture(data, { x: 50 + step, y: 50 + step, w: DEFAULT_OVERLAY.w });
        })
      ];
    });
    setPickedHistory([]);
    resetScalePosition();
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
    // 保留该图原有的 uid / 覆盖层落点 / 拼接偏移，只换 src、original、crop。
    setPictures(prev => prev.map((item, i) => (i === index ? { ...item, ...next, uid: item.uid } : item)));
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

  /** 导出数据：合成结果 + 变换 + 图层 + 直播；预览与导出用同一份。 */
  const sceneData = (withLayers: boolean) => ({
    width: canvas?.w ?? 0,
    height: canvas?.h ?? 0,
    pictures: pictures.map(picture => ({ src: picture.src, offsetX: picture.offsetX, offsetY: picture.offsetY, overlay: picture.overlay })),
    scale, x: position.x, y: position.y, gap, direction, compose,
    textLayers: withLayers ? textLayers.layers : [],
    marks: withLayers ? marksHook.marks : [],
    live: withLayers ? liveHook.live : null
  });

  const openPreview = async () => {
    if (!canvas || !pictures.length) return;
    const { blob, width, height } = await renderImageScene(sceneData(true), multiplier);
    const base = cleanExportBase(exportNaming.base);
    if (base !== exportNaming.base) patchExportNaming({ base });
    setPreview({ src: await blobToDataUrl(blob), blob, fileName: exportFileNameOf({ base, seq: exportNaming.seq }), width, height });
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
        {/* 导入只换当前这一张（选文件 / 拖入画布）；要多图合成，点左栏「生成历史」里的图片切换点选，按「添加」才加入（默认覆盖叠加）。 */}
        <label className="comic-upload" title="导入一张图片，替换当前画面（不拼接）">
          <input ref={uploadRef} type="file" accept="image/*" onChange={e => { void importFiles(Array.from(e.target.files || [])); e.target.value = ''; }}/>
          <ImagePlus size={20}/>
          <span><b>导入图片</b><small>{pictures.length ? '替换当前画面（不拼接）' : '选一张图，或直接拖入画布'}</small></span>
        </label>
        {pictures.length > 0 && <div className="comic-assets-section">
          <div className="comic-assets-head"><span>已选图片</span><small>{pictures.length} 张</small></div>
          <div className="comic-image-list" ref={imageDrag.listRef}>
            {pictures.map((picture, i) => {
              const overlayMode = compose === 'overlay' && pictures.length > 1;
              const roleLabel = overlayMode ? (i === 0 ? '底图' : `覆盖层 ${i}`) : `第 ${i + 1} 张`;
              return <div className="comic-image-item" {...imageDrag.rowProps(i)} key={picture.uid}>
                <img src={picture.src} alt={roleLabel}/>
                <span>{roleLabel}{picture.original && <small className="comic-image-tag">已裁剪</small>}</span>
                <div className="comic-image-actions">
                  <RowDragHandle drag={imageDrag} index={i} label={`拖动${roleLabel}调整顺序`} />
                  <button type="button" className="ghost small" aria-label={`裁剪${roleLabel}`} title={overlayMode && i > 0 ? '截取这张的一部分，只覆盖框内部分' : '裁剪这张，只拼裁出的部分'} onClick={() => setCropTarget(i)}><Crop size={13}/></button>
                  <button type="button" className="ghost small" aria-label={`上移${roleLabel}`} title="上移" disabled={i === 0} onClick={() => moveImage(i, -1)}><ArrowUp size={13}/></button>
                  <button type="button" className="ghost small" aria-label={`下移${roleLabel}`} title="下移" disabled={i === pictures.length - 1} onClick={() => moveImage(i, 1)}><ArrowDown size={13}/></button>
                  <button type="button" className="ghost small" aria-label={`删除${roleLabel}`} title="删除" onClick={() => removeImage(i)}><Trash2 size={13}/></button>
                </div>
                {/* 覆盖层：调宽度百分比（高度按图片比例自动算），位置直接在画布上拖。 */}
                {overlayMode && i > 0 && <label className="comic-image-offset">大小 {Math.round(picture.overlay?.w ?? DEFAULT_OVERLAY.w)}%
                  <input type="range" min="5" max="200" step="1" value={clampOverlayWidth(picture.overlay?.w ?? DEFAULT_OVERLAY.w)}
                    onChange={e => {
                      const w = clampOverlayWidth(Number(e.target.value));
                      setPictures(prev => prev.map((item, n) => (n === i
                        ? { ...item, overlay: { ...(item.overlay ?? DEFAULT_OVERLAY), w } }
                        : item)));
                    }}/>
                </label>}
                {/* 拼接时每张图各自沿另一方向挪：竖排调左右、横排调上下，只改这一张，不影响别的图。 */}
                {pictures.length > 1 && compose === 'stitch' && <label className="comic-image-offset">{axisLabel} {axisValue(picture)}%
                  <input type="range" min="0" max="100" step="1" value={axisValue(picture)}
                    onChange={e => {
                      const value = Number(e.target.value);
                      setPictures(prev => prev.map((item, n) => (n === i
                        ? (direction === 'horizontal' ? { ...item, offsetY: value } : { ...item, offsetX: value })
                        : item)));
                    }}/>
                </label>}
              </div>;
            })}
          </div>
        </div>}
        <div className="comic-assets-section is-history">
          <div className="comic-assets-head">
            <span>生成历史</span><small>{historyImages.length ? `${historyImages.length} 张` : ''}</small>
          </div>
          <p className="comic-assets-note">{pickedHistory.length
            ? `已选 ${pickedHistory.length} 张（按点选顺序编号）`
            : (pictures.length
                ? (compose === 'overlay' ? '点击图片切换选择，按「添加」后作为覆盖层叠加上来' : '点击图片切换选择，按「添加」后追加到拼接列表末尾')
                : '点击图片切换选择，按「添加」后导入画面')}
            <button type="button" className="primary xs" disabled={!pickedHistory.length} onClick={() => void addPickedHistory()}>添加{pickedHistory.length ? ` ${pickedHistory.length}` : ''}</button>
          </p>
          <HistoryList items={historyImages} active={active} picked={pickedHistory}
            onPick={file => toggleHistoryPick(file)}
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
                ? (compose === 'overlay'
                    ? '覆盖叠加时每张在左栏「已选图片」里单独裁剪：覆盖层只显示框内部分盖在底图上，原图留住可随时重裁或撤销；「撤销裁剪」会把所有裁过的图恢复成原图。'
                    : '多图拼接时每张在左栏「已选图片」里单独裁剪：只拼裁出的那一块，原图留住可随时重裁或撤销；「撤销裁剪」会把所有裁过的图恢复成原图。')
                : '裁剪在弹窗里选范围（自由比例或预设比例）；确认后画布变为框内画面，原图始终留住可随时撤销，已有的文字 / 打码按画面比例跟着裁。'}</p>
            </section>
            <section className="comic-fields">
              <div className="comic-section-title"><h2>图片调整</h2></div>
              {pictures.length > 1 && <div className="comic-inline">
                <label>合成方式
                  <select value={compose} onChange={e => {
                    setCompose(e.target.value === 'stitch' ? 'stitch' : 'overlay');
                    resetScalePosition();
                  }}>
                    <option value="overlay">覆盖叠加（一张盖在另一张上）</option>
                    <option value="stitch">并排拼接（竖排 / 横排）</option>
                  </select>
                </label>
              </div>}
              {pictures.length > 1 && compose === 'stitch' && <div className="comic-inline">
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
                {pictures.length <= 1 || compose === 'overlay'
                  ? <PositionSliders x={position.x} y={position.y}
                      onChangeX={x => setPosition({ x })} onChangeY={y => setPosition({ y })} disabled={!ready}/>
                  : direction === 'vertical'
                    ? <label>垂直位置 {Math.round(position.y)}%<input type="range" min="0" max="100" step="0.1" value={position.y} onChange={e => setPosition({ y: Number(e.target.value) })}/></label>
                    : <label>水平位置 {Math.round(position.x)}%<input type="range" min="0" max="100" step="0.1" value={position.x} onChange={e => setPosition({ x: Number(e.target.value) })}/></label>}
              </div>
              <p className="comic-hint">{pictures.length > 1
                ? (compose === 'overlay'
                    ? `第 1 张是底图铺满画布，其余 ${pictures.length - 1} 张作为「覆盖层」叠在上面：每张可在左栏单独裁剪（只截取框内部分覆盖上来）、调「大小」滑杆，在画布上直接拖覆盖层改位置；缩放与位置滑杆作用于底图；导出与预览同一份。「导入图片」会替换全部已选，只留一张。`
                    : `第 1 → 第 ${pictures.length} 张按顺序${direction === 'horizontal' ? '自左向右' : '自上而下'}拼接：画布随拼接结果自动变大；每张可在左栏单独裁剪、排序、删除与调${axisLabel}位置（也可直接在画布上拖那一张）；缩放与${direction === 'horizontal' ? '水平' : '垂直'}位置作用于整张拼接结果，导出与预览用同一份。「导入图片」会替换全部已选，只留一张。`)
                : '缩放不锁档位（0.2×–8×）：滑杆、滚轮或拖画面四角连续缩放；拖动图片调整位置；导出与预览用同一份缩放和位置。默认只编辑这一张、不拼接；点左栏「生成历史」里的图片切换点选、按「添加」后才加入画面（默认叠成覆盖层，可截取一部分盖上来，也可在「合成方式」切成并排拼接）。'}</p>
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
            marks={marksHook.marks} brush={marksHook.brush} kind={marksHook.kind} canvasWidth={canvas?.w ?? 0}
            painting={marksHook.brushing} disabled={!ready}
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
        }
      ]}
      footer={<>
        {/* 导出前先看到完整文件名；名称可改，序号每次实际下载后加一。 */}
        <div className="comic-export-name">
          <span className="comic-export-name-label">文件名</span>
          <span className="comic-export-name-field">
            <input value={exportNaming.base} aria-label="导出文件名" placeholder={DEFAULT_EXPORT_BASE} spellCheck={false}
              onChange={e => patchExportNaming({ base: e.target.value })}
              onBlur={() => { const base = cleanExportBase(exportNaming.base); if (base !== exportNaming.base) patchExportNaming({ base }); }} />
            <span className="comic-export-name-seq">-{exportSeqText(exportNaming.seq)}.png</span>
          </span>
        </div>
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
            markKind={marksHook.kind}
            onEndPainting={marksHook.end}
            onStroke={marksHook.add}
            onSelectText={selectText}
            onSelectImage={selectImage}
            onMoveText={(id, x, y) => textLayers.patch(id, { x, y })}
            onResizeText={(id, fontSize) => textLayers.patch(id, { fontSize })}
            onRotateText={(id, rotate) => textLayers.patch(id, { rotate })}
            onScaleImage={next => setScale(next)}
            onMoveImage={(patch: ImagePanPatch) => {
              // 覆盖叠加：拖的是覆盖层，只改该张 overlay 的中心 x / y。
              if (patch.offsetIndex != null && (patch.overlayX != null || patch.overlayY != null)) {
                setPictures(prev => prev.map((item, i) => i === patch.offsetIndex
                  ? {
                    ...item,
                    overlay: {
                      ...(item.overlay ?? DEFAULT_OVERLAY),
                      ...(patch.overlayX != null ? { x: patch.overlayX } : {}),
                      ...(patch.overlayY != null ? { y: patch.overlayY } : {})
                    }
                  }
                  : item));
                return;
              }
              // 多图拼接：拖哪张挪哪张，只改该张另一方向的偏移；单图（及覆盖叠加的底图）改场景 x / y。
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

    <Modal open={Boolean(preview)} title="导出预览" subtitle={`${croppedCount ? '裁剪后成像' : '完整画面'}${pictures.length > 1 ? (compose === 'overlay' ? ` · ${pictures.length - 1} 张覆盖叠加` : ` · ${pictures.length} 张${direction === 'horizontal' ? '横排' : '竖排'}拼接`) : ''} · ${preview?.width ?? 0} × ${preview?.height ?? 0} px${preview?.fileName ? ` · ${preview.fileName}` : ''}`}
      onClose={() => setPreview(null)} size="md"
      footer={<>
        <button type="button" className="ghost" onClick={() => setPreview(null)}>关闭</button>
        <button type="button" className="primary" disabled={!preview} onClick={() => {
          if (!preview) return;
          const url = URL.createObjectURL(preview.blob);
          downloadUrl(url, preview.fileName);
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          advanceExportSeq();
        }}><Download size={15}/> 下载 PNG</button>
      </>}>
      {preview && <div className="comic-export-preview image-export"><img src={preview.src} alt="导出预览"/></div>}
    </Modal>

    <ImageCropDialog open={cropTarget != null} title="裁剪画面"
      subtitle={cropTarget == null ? '' : `${compose === 'overlay' && pictures.length > 1 ? (cropTarget === 0 ? '底图' : `覆盖层 ${cropTarget}`) : `第 ${cropTarget + 1} 张`} · 应用后${compose === 'overlay' && cropTarget > 0 ? '只覆盖框内部分' : '这张只拼框内部分'}，原图会被记住以支持撤销`}
      src={cropping ? cropping.original ?? cropping.src : ''} crop={cropping?.crop ?? null}
      onCancel={() => setCropTarget(null)} onApply={rect => void applyCropAt(rect)}/>

    <ContextMenu open={Boolean(thumbMenu.menu)} x={thumbMenu.menu?.x ?? 0} y={thumbMenu.menu?.y ?? 0}
      items={[{ key: 'folder', label: '打开所在文件夹' }]}
      onPick={thumbMenu.pick} onClose={thumbMenu.close} />
  </div>;
}
