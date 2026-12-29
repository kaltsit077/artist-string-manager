import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { Crop, Download, ImagePlus, RotateCcw, X } from 'lucide-react';
import {
  CARD_WIDTH, FRAME_FADE_H, FRAME_H_MAX, FRAME_H_MIN, TEXT_CARD_IMAGE,
  cardScene, comicAvatarSize, comicFrameHeight, comicGap, likerNames, loadImage,
  renderComicCard, renderImageScene, renderTextCard, textCardScene,
  type ComicCardData, type ComicPicture, type ExportExclude
} from './render';
import { moveItem } from '../ui/useRowDrag';
import { TextLayerPanel, useTextLayers, useTextPersonStyles } from './TextLayers';
import { ComicComments } from './ComicComments';
import { Avatar } from './ComicAvatar';
import { BrushMarksPanel, brushWidthOf, useBrushMarks } from './MosaicBrush';
import { LiveOverlayPanel, useLiveOverlay } from './LiveOverlay';
import { CanvasStage } from './CanvasStage';
import { ImageCropDialog } from './ImageCropDialog';
import { PositionSliders, ScaleSlider, ScaleStepper } from './PictureControls';
import { StageZoomControls, useStageView } from './StageView';
import { ComicWorkbench, type WorkbenchTab } from './Workbench';
import { HistoryList } from './HistoryList';
import { SCALE_DEFAULT, fullCrop, type CropRect } from '../../lib/image-edit';
import { clampFontSize, createScene, pictureRects, pictureSourceSize, textStyleOf, type ComicTextStyle, type ImagePanPatch, type SceneText } from './scene';
import { CensoredText } from './CensoredText';
import { LikeGlyph } from './LikeGlyph';
import { LikerField, PersonField, type ComicPerson } from './PersonField';
import { cropImage, isCropped } from './usePictureEditor';
import { ContextMenu, Modal } from '../ui/Modal';
import { SearchSelect } from '../ui/SearchSelect';
import { NumberInput } from '../ui/NumberInput';
import {
  useComicPeople, useComicHistory, useHistoryThumbMenu, useComicDrop,
  readImage, blobToDataUrl, historyImageDataUrl
} from './useComicShared';
import { getApi, type ComicExportTarget } from '../../lib/api';
import { useLibrary } from '../../store/library';
import { useComicLayout } from './ComicLayoutEditor';
import { PictureStrip } from './PictureStrip';
import { freeDefaultBox, pictureBounds, transformBox, transformFromBox, type PictureTransform } from './picture-transform';
import './comic.css';

/**
 * 图片创作 = 一个工作台（左素材 · 中模板 · 右属性与导出）。
 * 三套模板（漫画动态卡片 / 图片工具 / 文字卡片）只换中间画板与各自的专属设置；
 * 已上传图片、文字图层、打码、直播、导出文件名与序号共用同一份状态，切换模板不丢。
 * 漫画动态卡片与文字卡片更是同一份内容（发布者 / 标题 / 正文 / 点赞 / 评论）的两种版式，只存一份 card。
 */

type Tool = 'comic' | 'image' | 'textcard' | 'layout';
type StitchedPicture = ComicPicture & { uid: string; historyFile?: string };
const newPicture = (src: string, historyFile?: string): StitchedPicture => ({
  src, uid: crypto.randomUUID(),
  ...(historyFile ? { historyFile } : {})
});

// 导出文件名：整个图片创作共用一份；名称与三位序号都可直接改，实际下载 PNG 后序号自动加一。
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
 * 导出版本：勾选几个版本，导出时就一次生成几张 PNG。
 * 每个版本只是给 `render.ts#ExportExclude` 不同的排除组合（画面层，不改编辑态）。
 * 单勾默认版沿用原来的「名称-序号.png」；其余情况在序号后加版本后缀，方便同批文件区分。
 */
type ExportVersionKey = 'normal' | 'noText' | 'noMarks' | 'bare';
type ExportVersion = { key: ExportVersionKey; label: string; fileTag: string; exclude: ExportExclude };
const EXPORT_VERSIONS: ExportVersion[] = [
  { key: 'normal', label: '码+文字', fileTag: '码+文字', exclude: {} },
  { key: 'noText', label: '无文字', fileTag: '无文字', exclude: { text: true } },
  { key: 'noMarks', label: '无码', fileTag: '无码', exclude: { marks: true } },
  { key: 'bare', label: '全无', fileTag: '全无', exclude: { text: true, marks: true } }
];
const EXPORT_VERSIONS_KEY = 'image-tool-export-versions';
const DEFAULT_EXPORT_VERSIONS: ExportVersionKey[] = ['normal'];
const orderExportVersions = (keys: ExportVersionKey[]) =>
  EXPORT_VERSIONS.map(item => item.key).filter(key => keys.includes(key));
function loadExportVersions(): ExportVersionKey[] {
  try {
    const raw = JSON.parse(localStorage.getItem(EXPORT_VERSIONS_KEY) || 'null');
    if (Array.isArray(raw)) {
      const keys = orderExportVersions(raw.filter((item): item is ExportVersionKey =>
        EXPORT_VERSIONS.some(version => version.key === item)));
      if (keys.length) return keys;
    }
  } catch { /* 损坏值按默认处理 */ }
  return DEFAULT_EXPORT_VERSIONS;
}
const saveExportVersions = (keys: ExportVersionKey[]) => {
  try { localStorage.setItem(EXPORT_VERSIONS_KEY, JSON.stringify(keys)); } catch { /* 存不下也不影响本次导出 */ }
};
/** 导出文件名：单勾「码+文字」保持 名称-序号.png；多选或勾了其它版本时追加「-版本」后缀。 */
const exportVersionFileName = (naming: ExportNaming, version: ExportVersion, multiple: boolean) =>
  version.key === 'normal' && !multiple
    ? exportFileNameOf(naming)
    : `${cleanExportBase(naming.base)}-${exportSeqText(naming.seq)}-${version.fileTag}.png`;

/** 导出预览里的一个版本：同一批里的文件名与序号一致，只靠版本后缀区分。 */
type ExportPreviewItem = {
  key: ExportVersionKey;
  label: string;
  src: string;
  blob: Blob;
  fileName: string;
  width: number;
  height: number;
};

/** 图片工具画布尺寸范围：宽高输入与四边拖动共用。 */
const CANVAS_MIN = 64;
const CANVAS_MAX = 16384;
const clampCanvasSize = (value: number) => Math.max(CANVAS_MIN, Math.min(CANVAS_MAX, Math.round(value)));

/** 画布四条可拖动的边。 */
type CanvasEdge = 'top' | 'right' | 'bottom' | 'left';

/** 拖动画布任一边时的临时状态：松手才写入画布，拖动中只画压暗区与吸附读数，画板不重排。
 *  dx/dy 是画布原点在旧画布坐标里的位移（拖左边 / 上边时内容整体反向平移，保持像素位置不动）。 */
type CanvasResizeDrag = {
  edge: CanvasEdge;
  startX: number; startY: number;
  startW: number; startH: number;
  scale: number;
  width: number; height: number;
  dx: number; dy: number;
  snapLabel: string;
};

type CanvasSnapEdge = { value: number; label: string };
type CanvasContentBounds = {
  left: number; top: number; right: number; bottom: number;
  edges: Record<CanvasEdge, CanvasSnapEdge[]>;
};

/** 预览里一次只开一个就地编辑：字段决定写回 card 的位置（评论的就地编辑由 ComicComments 自管）。 */
type InlineEdit =
  | { field: 'title'; draft: string }
  | { field: 'body'; draft: string }
  | { field: 'publisherName'; draft: string }
  | null;

type ComicCardState = Omit<ComicCardData, 'images' | 'textLayers' | 'marks'>;
const initialCard: ComicCardState = {
  avatar: '', username: '', title: '漫画标题', body: '在这里写下动态正文……',
  fit: 'cover', scale: SCALE_DEFAULT, x: 50, y: 50, avatarSize: 40,
  frameH: 660, gap: 0,
  favoriteCount: 1287, likeCount: 368, likedBy: [],
  comments: [
    { avatar: '', username: '', text: '太喜欢这张了！' },
    { avatar: '', username: '', text: '期待下一话 ✨' }
  ]
};

export function ComicCardView({ active = true }: { active?: boolean }) {
  const { toast } = useLibrary();
  // ===== 共用状态（三模板同一份） =====
  const [tool, setTool] = useState<Tool>('comic');
  /** 右栏当前页签：只有「画面」页签允许拖动 / 缩放 / 旋转图片，其余页签（文字 / 打码等）锁定画面层。 */
  const [benchTab, setBenchTab] = useState('template');
  /** 漫画分镜与其他模板共用同一个工作台外壳，只作为「模板」页签里的一个选项。 */
  const layout = useComicLayout(tool === 'layout');
  /** 图片、文字、打码与卡片内容三套模板共用同一份数据；只有图片工具是自由摆放画布。 */
  const [pictures, setPictures] = useState<StitchedPicture[]>([]);
  /** 自由摆放只属于图片工具；漫画卡 / 文字卡固定按各自图框版式排版。 */
  const freeLayout = tool === 'image';
  const [snapPictures, setSnapPictures] = useState(true);
  const [freeIndex, setFreeIndex] = useState(0);
  /** 图片工具画布尺寸：显式状态，首图 / 替换时定一次；裁剪、排序、删层都不改它。 */
  const [canvasSize, setCanvasSize] = useState<{ w: number; h: number } | null>(null);
  const textLayers = useTextLayers();
  const marksHook = useBrushMarks();
  const liveHook = useLiveOverlay();
  const stageView = useStageView();
  const [selectedImage, setSelectedImage] = useState(false);
  const [cropTarget, setCropTarget] = useState<number | null>(null);
  /** 头像替换的唯一入口：上传 / 拖入 / 从历史选都先按 1:1 圆形裁剪，再把结果落成头像。 */
  const [avatarCrop, setAvatarCrop] = useState<{
    src: string; label: string; commit: (avatar: string) => void;
  } | null>(null);
  const [multiplier, setMultiplier] = useState<1 | 2 | 4>(2);
  /** 导出时勾选的版本（可多选）：一次导出按选中的每个版本各渲染一张 PNG；只影响导出，不改编辑态。 */
  const [exportVersions, setExportVersions] = useState<ExportVersionKey[]>(loadExportVersions);
  const selectedVersions = useMemo(() => EXPORT_VERSIONS.filter(item => exportVersions.includes(item.key)), [exportVersions]);
  const toggleExportVersion = (key: ExportVersionKey) => setExportVersions(prev => {
    const next = orderExportVersions(prev.includes(key) ? prev.filter(item => item !== key) : [...prev, key]);
    saveExportVersions(next);
    return next;
  });
  /** 导出预览：选中一个或多个版本，一次预览、一次下载。 */
  const [previews, setPreviews] = useState<ExportPreviewItem[]>([]);
  const [previewKey, setPreviewKey] = useState<ExportVersionKey | null>(null);
  /** 正在渲染导出预览（多版本时逐张渲染，按钮给进度避免连点）。 */
  const [renderingExport, setRenderingExport] = useState(false);
  /** 导出预览弹窗里正在保存 / 等待系统对话框（防止连点与重复弹框）。 */
  const [savingExport, setSavingExport] = useState(false);
  /** 漫画卡批量合成正在导出（同样防止连点重复弹框）。 */
  const [batchExporting, setBatchExporting] = useState(false);
  const activePreview = previews.find(item => item.key === previewKey) ?? previews[0] ?? null;
  const [exportNaming, setExportNaming] = useState<ExportNaming>(loadExportNaming);
  /** 序号输入框正在编辑时保留原始数字串（失焦才补齐三位并写回）。 */
  const [seqDraft, setSeqDraft] = useState<string | null>(null);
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
  const commitSeqDraft = () => {
    if (seqDraft === null) return;
    const seq = Math.max(1, Math.floor(Number(seqDraft) || 1));
    setSeqDraft(null);
    patchExportNaming({ seq });
  };
  const { characters, upsertPerson, renamePerson: renameSavedPerson, removePerson } = useComicPeople();
  const { images: historyImages } = useComicHistory(active);
  // 生成历史按日期筛选：复用生图历史的 SearchSelect 日期下拉与「YYYY-MM-DD」口径。
  // 三个工具共用这一份历史区，筛选放在共用区块里，切换模板不各写一版。
  const [historyDay, setHistoryDay] = useState('');
  const historyDates = useMemo(
    () => [...new Set(historyImages.map(item => item.day))].sort().reverse(),
    [historyImages]
  );
  const activeHistoryDay = historyDay && historyDates.includes(historyDay) ? historyDay : '';
  const shownHistoryImages = useMemo(
    () => (activeHistoryDay ? historyImages.filter(item => item.day === activeHistoryDay) : historyImages),
    [historyImages, activeHistoryDay]
  );
  const historyEmptyText = activeHistoryDay ? `${activeHistoryDay} 没有生成历史图片` : '暂无生成历史图片';
  const thumbMenu = useHistoryThumbMenu();
  const drop = useComicDrop();
  const uploadRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLInputElement>(null);

  // ===== 卡片内容：漫画动态卡片与文字卡片共用的唯一一份 =====
  const [card, setCard] = useState<ComicCardState>(initialCard);
  /** 预览区就地编辑：标题 / 正文 / 发布者名，同一时间只开一个。 */
  const [inlineEdit, setInlineEdit] = useState<InlineEdit>(null);
  const cancelEdit = useRef(false);
  const [historyTarget, setHistoryTarget] = useState<{ kind: 'main' | 'publisher' | 'comment'; index?: number }>({ kind: 'main' });
  const [batch, setBatch] = useState<string[]>([]);

  // ===== 图片工具：自由画布 =====
  /** 自动排列的间距（点「自动竖排 / 自动横排」时用）。 */
  const [imageGap, setImageGap] = useState(0);
  /** 每张原图的自然尺寸（按 srcKey 重量的）；裁剪只改取景框，不改这里的原图尺寸。 */
  const [sizes, setSizes] = useState<Array<{ w: number; h: number }>>([]);
  /** 发送到卡片要现成成像，大图解码需要几百毫秒：按钮上给出进度，避免连点与「没反应」。 */
  const [sending, setSending] = useState<'comic' | 'textcard' | ''>('');
  /** 「叠加图片」显式模式：默认关——点历史图 / 导入图片都整张切换当前画面；主动打开后才把新图叠成图层，历史图再点可移出。 */
  const [addMode, setAddMode] = useState(false);

  // ===== 文字卡片：只保留横版配图的视图参数，内容全部读 card =====
  const [textFit, setTextFit] = useState<'cover' | 'contain'>('cover');
  const [textScale, setTextScale] = useState(SCALE_DEFAULT);
  const [textPos, setTextPos] = useState({ x: 50, y: 50 });

  // ===== 共用派生：三套 Scene 与历史图标 =====
  const comicScene = useMemo(() => cardScene({
    ...card, images: pictures, textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live
  }), [card, pictures, textLayers.layers, marksHook.marks, liveHook.live]);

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

  /** 图片工具画布：显式尺寸，首图 / 替换时定下，之后不跟图层顺序变。 */
  const imageCanvas = useMemo(() => {
    if (tool !== 'image' || !pictures.length) return null;
    if (canvasSize) return canvasSize;
    if (sizes.length === pictures.length && sizes[0]?.w && sizes[0]?.h) return { w: sizes[0].w, h: sizes[0].h };
    return null;
  }, [tool, pictures.length, canvasSize, sizes]);
  const imageReady = Boolean(imageCanvas);

  const imageScene = useMemo(() => imageCanvas ? createScene({
    width: imageCanvas.w,
    height: imageCanvas.h,
    freeLayout: true,
    pictures: pictures.map(picture => ({ src: picture.src, crop: picture.crop, transform: picture.transform, hidden: picture.hidden })),
    texts: textLayers.layers,
    marks: marksHook.marks,
    live: liveHook.live
  }) : null, [imageCanvas, pictures, textLayers.layers, marksHook.marks, liveHook.live]);

  // ===== 图片工具：画布底边收放（投影、吸附与拖动状态） =====
  const imageStageRef = useRef<HTMLDivElement>(null);
  const [imageStageBox, setImageStageBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = imageStageRef.current;
    if (tool !== 'image' || !el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setImageStageBox(prev => (Math.abs(prev.w - rect.width) < 0.5 && Math.abs(prev.h - rect.height) < 0.5
        ? prev : { w: rect.width, h: rect.height }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [tool]);

  /** 画布在画板里的投影：底边把手与吸附读数都按它换算，视图缩放 / 平移后仍贴着真实画布边界。 */
  const canvasProjection = useMemo(() => {
    if (tool !== 'image' || !imageCanvas || !imageStageBox.w || !imageStageBox.h) return null;
    const base = Math.min(imageStageBox.w / Math.max(1, imageCanvas.w), imageStageBox.h / Math.max(1, imageCanvas.h));
    const scale = Math.max(0.0001, base * stageView.view.zoom);
    const left = imageStageBox.w / 2 + stageView.view.panX - imageCanvas.w * scale / 2;
    const top = imageStageBox.h / 2 + stageView.view.panY - imageCanvas.h * scale / 2;
    return { scale, left, top, width: imageCanvas.w * scale, height: imageCanvas.h * scale };
  }, [tool, imageCanvas, imageStageBox, stageView.view]);

  /** 画布吸附目标：各层可见图片的外接边界（含旋转）与内容四边；拖动任意一条边与「贴合内容」共用这一份几何。 */
  const canvasContentEdges = useMemo<CanvasContentBounds | null>(() => {
    if (tool !== 'image' || !imageCanvas) return null;
    const boxes: Array<{ box: { x: number; y: number; w: number; h: number }; index: number }> = [];
    pictures.forEach((picture, index) => {
      if (!picture.transform || picture.hidden) return;
      boxes.push({ box: pictureBounds(picture.transform, imageCanvas.w, imageCanvas.h), index });
    });
    if (!boxes.length) return null;
    const left = Math.min(...boxes.map(item => item.box.x));
    const top = Math.min(...boxes.map(item => item.box.y));
    const right = Math.max(...boxes.map(item => item.box.x + item.box.w));
    const bottom = Math.max(...boxes.map(item => item.box.y + item.box.h));
    const collect = (
      values: Array<{ value: number; index: number }>,
      content: number,
      contentLabel: string,
      layerLabel: string
    ): CanvasSnapEdge[] => {
      const out: CanvasSnapEdge[] = [];
      for (const item of values) {
        const value = Math.round(item.value);
        if (out.some(edge => edge.value === value)) continue;
        const isContent = Math.abs(item.value - content) < 1;
        out.push({ value, label: isContent ? contentLabel : `第 ${item.index + 1} 层${layerLabel}` });
      }
      return out;
    };
    return {
      left, top, right, bottom,
      edges: {
        left: collect(boxes.map(item => ({ value: item.box.x, index: item.index })), left, '贴合内容左边', '左边'),
        top: collect(boxes.map(item => ({ value: item.box.y, index: item.index })), top, '贴合内容顶部', '顶边'),
        right: collect(boxes.map(item => ({ value: item.box.x + item.box.w, index: item.index })), right, '贴合内容右边', '右边'),
        bottom: collect(boxes.map(item => ({ value: item.box.y + item.box.h, index: item.index })), bottom, '贴合内容底部', '底边')
      }
    };
  }, [tool, imageCanvas, pictures]);

  const [canvasResize, setCanvasResize] = useState<CanvasResizeDrag | null>(null);
  const canvasResizeRef = useRef<CanvasResizeDrag | null>(null);
  const setCanvasResizeDrag = (next: CanvasResizeDrag | null) => {
    canvasResizeRef.current = next;
    setCanvasResize(next);
  };

  /** 进入图片工具（或从卡片切过来）时：定画布、把每层缺失的摆放框固化成显式 transform，之后排序不跳。 */
  useEffect(() => {
    if (tool !== 'image') return;
    if (!pictures.length) {
      if (canvasSize) setCanvasSize(null);
      return;
    }
    if (sizes.length !== pictures.length || sizes.some(size => !size.w || !size.h)) return;
    const canvas = canvasSize ?? { w: sizes[0].w, h: sizes[0].h };
    if (!canvasSize) setCanvasSize(canvas);
    if (pictures.some(picture => !picture.transform)) {
      setPictures(prev => prev.map((picture, index) => {
        if (picture.transform || !sizes[index]?.w || !sizes[index]?.h) return picture;
        const box = freeDefaultBox(pictureSourceSize(sizes[index], picture.crop), canvas, index);
        return { ...picture, transform: transformFromBox(box, canvas.w, canvas.h) };
      }));
    }
  }, [tool, pictures, sizes, canvasSize]);

  /**
   * 改画布尺寸只换取景范围：各层图片按像素位置重算百分比（不缩放、不拉伸）；
   * 文字图层与打码是画幅百分比，先还原成旧画布像素、减去画布原点位移，再换算到新画布，拖左 / 上边时内容原地不动。
   */
  const changeCanvasSize = (
    next: { w: number; h: number } | null,
    shift: { dx?: number; dy?: number } = {}
  ) => {
    if (!imageCanvas || !imageScene || sizes.length !== pictures.length) {
      setCanvasSize(next);
      return;
    }
    const target = next ?? (sizes[0] ? { w: sizes[0].w, h: sizes[0].h } : imageCanvas);
    const dx = shift.dx ?? 0;
    const dy = shift.dy ?? 0;
    if (target.w === imageCanvas.w && target.h === imageCanvas.h && dx === 0 && dy === 0) {
      setCanvasSize(next);
      return;
    }
    const boxes = pictureRects(imageScene, sizes);
    setPictures(prev => prev.map((picture, index) => boxes[index]
      ? { ...picture, transform: transformFromBox(
          { x: boxes[index].x - dx, y: boxes[index].y - dy, w: boxes[index].w, h: boxes[index].h },
          target.w, target.h, picture.transform?.rotate ?? 0) }
      : picture));
    textLayers.setLayers(prev => prev.length
      ? prev.map(layer => ({
          ...layer,
          x: (layer.x / 100 * imageCanvas.w - dx) / target.w * 100,
          y: (layer.y / 100 * imageCanvas.h - dy) / target.h * 100
        }))
      : prev);
    marksHook.setMarks(prev => prev.length
      ? prev.map(mark => ({
          ...mark,
          points: mark.points.map(point => ({
            x: (point.x / 100 * imageCanvas.w - dx) / target.w * 100,
            y: (point.y / 100 * imageCanvas.h - dy) / target.h * 100
          }))
        }))
      : prev);
    setCanvasSize(target);
  };
  /** 「画布 = 首图」：用首图当前的取景尺寸重置画布，各层像素位置不变。 */
  const resetCanvasToBase = () => {
    if (!sizes[0] || !pictures[0]) return;
    const base = pictureSourceSize(sizes[0], pictures[0].crop);
    if (base.w > 0 && base.h > 0) changeCanvasSize({ w: base.w, h: base.h });
  };
  /** 把某一条边贴到内容边界：空白被裁掉，内容与文字 / 打码保持原像素位置。 */
  const fitCanvasEdge = (edge: CanvasEdge) => {
    if (!imageCanvas || !canvasContentEdges) return;
    const content = canvasContentEdges;
    if (edge === 'bottom') {
      changeCanvasSize({ w: imageCanvas.w, h: clampCanvasSize(content.bottom) });
    } else if (edge === 'right') {
      changeCanvasSize({ w: clampCanvasSize(content.right), h: imageCanvas.h });
    } else if (edge === 'left') {
      const width = clampCanvasSize(imageCanvas.w - content.left);
      changeCanvasSize({ w: width, h: imageCanvas.h }, { dx: imageCanvas.w - width });
    } else {
      const height = clampCanvasSize(imageCanvas.h - content.top);
      changeCanvasSize({ w: imageCanvas.w, h: height }, { dy: imageCanvas.h - height });
    }
  };
  /** 「贴合内容边界」：把画布四边收紧到所有可见图片的外接边界，上下左右空白一次裁完。 */
  const fitCanvasToBounds = () => {
    if (!imageCanvas || !canvasContentEdges) return;
    const content = canvasContentEdges;
    changeCanvasSize(
      { w: clampCanvasSize(content.right - content.left), h: clampCanvasSize(content.bottom - content.top) },
      { dx: content.left, dy: content.top }
    );
  };
  const snapToCanvasEdge = (value: number, candidates: CanvasSnapEdge[], threshold: number): CanvasSnapEdge | null => {
    let best = threshold;
    let found: CanvasSnapEdge | null = null;
    for (const edge of candidates) {
      const distance = Math.abs(value - edge.value);
      if (distance <= best) { best = distance; found = edge; }
    }
    return found;
  };
  /** 拖动任一条边：上下边改画布高、左右边改画布宽，靠近内容 / 图层边界自动吸附；松手才真正写入画布。 */
  const startCanvasResize = (edge: CanvasEdge, event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !imageCanvas || !canvasProjection) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setCanvasResizeDrag({
      edge, startX: event.clientX, startY: event.clientY,
      startW: imageCanvas.w, startH: imageCanvas.h, scale: canvasProjection.scale,
      width: imageCanvas.w, height: imageCanvas.h, dx: 0, dy: 0, snapLabel: ''
    });
  };
  const moveCanvasResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = canvasResizeRef.current;
    if (!drag) return;
    event.preventDefault();
    const deltaX = (event.clientX - drag.startX) / Math.max(0.0001, drag.scale);
    const deltaY = (event.clientY - drag.startY) / Math.max(0.0001, drag.scale);
    const threshold = 9 / Math.max(0.0001, drag.scale);
    let width = drag.width, height = drag.height, dx = drag.dx, dy = drag.dy, snapLabel = '';
    if (drag.edge === 'right' || drag.edge === 'left') {
      if (drag.edge === 'right') {
        width = clampCanvasSize(drag.startW + deltaX);
        dx = 0;
        const snap = canvasContentEdges ? snapToCanvasEdge(width, canvasContentEdges.edges.right, threshold) : null;
        if (snap && snap.value >= CANVAS_MIN && snap.value <= CANVAS_MAX) {
          width = snap.value;
          snapLabel = snap.label;
        }
      } else {
        width = clampCanvasSize(drag.startW - deltaX);
        dx = drag.startW - width;
        const snap = canvasContentEdges ? snapToCanvasEdge(dx, canvasContentEdges.edges.left, threshold) : null;
        if (snap) {
          const nextWidth = drag.startW - snap.value;
          if (nextWidth >= CANVAS_MIN && nextWidth <= CANVAS_MAX) {
            width = nextWidth;
            dx = snap.value;
            snapLabel = snap.label;
          }
        }
      }
      height = drag.startH;
      dy = 0;
    } else {
      if (drag.edge === 'bottom') {
        height = clampCanvasSize(drag.startH + deltaY);
        dy = 0;
        const snap = canvasContentEdges ? snapToCanvasEdge(height, canvasContentEdges.edges.bottom, threshold) : null;
        if (snap && snap.value >= CANVAS_MIN && snap.value <= CANVAS_MAX) {
          height = snap.value;
          snapLabel = snap.label;
        }
      } else {
        height = clampCanvasSize(drag.startH - deltaY);
        dy = drag.startH - height;
        const snap = canvasContentEdges ? snapToCanvasEdge(dy, canvasContentEdges.edges.top, threshold) : null;
        if (snap) {
          const nextHeight = drag.startH - snap.value;
          if (nextHeight >= CANVAS_MIN && nextHeight <= CANVAS_MAX) {
            height = nextHeight;
            dy = snap.value;
            snapLabel = snap.label;
          }
        }
      }
      width = drag.startW;
      dx = 0;
    }
    setCanvasResizeDrag({ ...drag, width, height, dx, dy, snapLabel });
  };
  const endCanvasResize = (event: ReactPointerEvent<HTMLDivElement>, cancelled = false) => {
    const drag = canvasResizeRef.current;
    if (!drag) return;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setCanvasResizeDrag(null);
    if (!cancelled && imageCanvas
      && (drag.width !== imageCanvas.w || drag.height !== imageCanvas.h || drag.dx !== 0 || drag.dy !== 0)) {
      changeCanvasSize({ w: drag.width, h: drag.height }, { dx: drag.dx, dy: drag.dy });
    }
  };

  /** 自动排列：把当前图层按顺序拼成一列或一行，并把画布设成拼好的像素尺寸；之后仍可逐层自由微调。 */
  const arrangePictures = (mode: 'vertical' | 'horizontal') => {
    if (tool !== 'image' || !pictures.length || sizes.length !== pictures.length) return;
    const effs = pictures.map((picture, index) => pictureSourceSize(sizes[index], picture.crop));
    if (effs.some(size => !size.w || !size.h)) return;
    const gap = comicGap(imageGap);
    if (mode === 'vertical') {
      const width = Math.max(...effs.map(size => size.w));
      const heights = effs.map(size => width * size.h / size.w);
      const total = Math.max(1, Math.round(heights.reduce((sum, value) => sum + value, 0) + gap * (pictures.length - 1)));
      const canvas = { w: Math.max(1, Math.round(width)), h: total };
      let cursor = 0;
      const transforms = heights.map(h => {
        const next = transformFromBox({ x: 0, y: cursor, w: canvas.w, h }, canvas.w, canvas.h);
        cursor += h + gap;
        return next;
      });
      setPictures(prev => prev.map((picture, index) => transforms[index] ? { ...picture, transform: transforms[index] } : picture));
      setCanvasSize(canvas);
      setFreeIndex(0);
      return;
    }
    const height = Math.max(...effs.map(size => size.h));
    const widths = effs.map(size => height * size.w / size.h);
    const total = Math.max(1, Math.round(widths.reduce((sum, value) => sum + value, 0) + gap * (pictures.length - 1)));
    const canvas = { w: total, h: Math.max(1, Math.round(height)) };
    let cursor = 0;
    const transforms = widths.map(w => {
      const next = transformFromBox({ x: cursor, y: 0, w, h: canvas.h }, canvas.w, canvas.h);
      cursor += w + gap;
      return next;
    });
    setPictures(prev => prev.map((picture, index) => transforms[index] ? { ...picture, transform: transforms[index] } : picture));
    setCanvasSize(canvas);
    setFreeIndex(0);
  };

  /** 图片工具导出 / 发送文档：画布尺寸 + 各层原图与取景框 / 摆放框。 */
  const imageSceneData = (withLayers: boolean) => ({
    width: imageCanvas?.w ?? 0,
    height: imageCanvas?.h ?? 0,
    pictures,
    textLayers: withLayers ? textLayers.layers : [],
    marks: withLayers ? marksHook.marks : [],
    live: withLayers ? liveHook.live : null
  });

  const textPicture = pictures[0];
  const textImage = textPicture?.src ?? '';
  const textScene = useMemo(() => textCardScene({
    image: textImage, pictures, fit: textFit, scale: textScale, x: textPos.x, y: textPos.y,
    textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live
  }), [textImage, pictures, textFit, textScale, textPos.x, textPos.y, textLayers.layers, marksHook.marks, liveHook.live]);
  const croppedCount = pictures.filter(isCropped).length;
  const cropping = cropTarget == null ? null : pictures[cropTarget] ?? null;
  const exportReady = tool === 'comic' ? pictures.length > 0 : tool === 'image' ? imageReady && pictures.length > 0 : Boolean(textImage);
  /** 图片工具历史缩略图上标出已在画面里的文件（按当前图片顺序）。 */
  const addedHistoryFiles = useMemo(() => {
    const files: string[] = [];
    for (const picture of pictures) {
      if (picture.historyFile && !files.includes(picture.historyFile)) files.push(picture.historyFile);
    }
    return files;
  }, [pictures]);

  // ===== 共用：选中、裁剪与图片列表操作 =====
  const selectText = (id: string | null) => {
    textLayers.select(id);
    if (id) setSelectedImage(false);
  };
  const selectImage = (value: boolean) => {
    setSelectedImage(value);
    if (value) textLayers.select(null);
  };

  const resetTextTransform = () => {
    setTextFit('cover');
    setTextScale(SCALE_DEFAULT);
    setTextPos({ x: 50, y: 50 });
  };

  const movePicture = (index: number, delta: -1 | 1) => {
    if (tool === 'image') setFreeIndex(Math.max(0, Math.min(pictures.length - 1, index + delta)));
    setPictures(prev => {
      const to = index + delta;
      if (to < 0 || to >= prev.length) return prev;
      return moveItem(prev, index, to);
    });
  };
  const removePicture = (index: number) => {
    if (tool === 'image') {
      setFreeIndex(current => current === index ? Math.max(0, index - 1) : current > index ? current - 1 : current);
      setSelectedImage(false);
    }
    setPictures(prev => prev.filter((_, i) => i !== index));
  };
  /** 图层条「置顶」：图片工具 = 最上层（列表末尾）；卡片拼接 = 第 1 张（列表开头）。 */
  const movePictureTop = (index: number) => {
    if (index < 0 || index >= pictures.length) return;
    const to = tool === 'image' ? pictures.length - 1 : 0;
    if (to === index) return;
    setPictures(prev => moveItem(prev, index, to));
    if (tool === 'image') setFreeIndex(to);
  };
  /** 图片工具图层显示 / 隐藏：只改可见性，几何与取景保留；隐藏层不绘制也不导出。 */
  const togglePictureHidden = (index: number) => {
    setPictures(prev => prev.map((item, i) => (i === index ? { ...item, hidden: !item.hidden } : item)));
  };
  /** 图层条「重置位置」：这一层回到适配画布、居中、无旋转的默认摆放（保留取景框）。 */
  const resetPictureTransform = (index: number) => {
    if (!imageCanvas || !pictures[index]) return;
    const size = pictureSourceSize(sizes[index] ?? sizes[0], pictures[index].crop);
    if (!size.w || !size.h) return;
    const box = freeDefaultBox(size, imageCanvas, 0);
    const next = transformFromBox(box, imageCanvas.w, imageCanvas.h, 0);
    setPictures(prev => prev.map((item, i) => (i === index ? { ...item, transform: next } : item)));
  };
  /**
   * 裁剪只记这一层的取景框（原图像素），src 始终是原图：
   * - 图片工具：同时把摆放框收紧到新取景块上（按旧取景 → 旧摆放框的同一比例换算，图片等比、不拉伸），
   *   画布尺寸不动；
   * - 卡片：只换 crop，图框与拼接排版按新取景比例重算。
   */
  const applyCropAt = async (rect: CropRect) => {
    const index = cropTarget;
    if (index == null) return;
    const picture = pictures[index];
    if (!picture) return;
    let natural = sizes[index]?.w && sizes[index]?.h ? sizes[index] : null;
    if (!natural) {
      const im = await loadImage(picture.src);
      if (im) natural = { w: im.naturalWidth, h: im.naturalHeight };
    }
    setPictures(prev => {
      const current = prev[index];
      if (!current) return prev;
      if (tool === 'image' && imageCanvas && imageScene) {
        const oldRect = current.crop && current.crop.w > 0 && current.crop.h > 0
          ? current.crop
          : natural ? fullCrop(natural.w, natural.h) : null;
        if (!oldRect) return prev.map((item, i) => (i === index ? { ...item, crop: rect } : item));
        const box = current.transform
          ? transformBox(current.transform, imageCanvas.w, imageCanvas.h)
          : pictureRects(imageScene, sizes)[index] ?? freeDefaultBox({ w: oldRect.w, h: oldRect.h }, imageCanvas, index);
        const sx = box.w / oldRect.w;
        const sy = box.h / oldRect.h;
        const nextBox = {
          x: box.x + (rect.x - oldRect.x) * sx,
          y: box.y + (rect.y - oldRect.y) * sy,
          w: rect.w * sx,
          h: rect.h * sy
        };
        const rotate = current.transform?.rotate ?? 0;
        return prev.map((item, i) => (i === index
          ? { ...item, crop: rect, transform: transformFromBox(nextBox, imageCanvas.w, imageCanvas.h, rotate) }
          : item));
      }
      return prev.map((item, i) => (i === index ? { ...item, crop: rect } : item));
    });
    setCropTarget(null);
    setSelectedImage(false);
  };

  /** 恢复整张：图片工具把摆放框按同一比例扩回整张原图，卡片只清取景框。 */
  const undoAllCrop = async () => {
    if (tool !== 'image' || !imageCanvas || !imageScene) {
      setPictures(prev => prev.map(item => (item.crop ? { ...item, crop: undefined } : item)));
      return;
    }
    const canvas = imageCanvas;
    const list = pictures;
    const naturals: Array<{ w: number; h: number } | null> = await Promise.all(list.map(async (picture, index) => {
      if (!picture.crop) return null;
      if (sizes[index]?.w && sizes[index]?.h) return sizes[index];
      const im = await loadImage(picture.src);
      return im ? { w: im.naturalWidth, h: im.naturalHeight } : null;
    }));
    const baseBoxes = pictureRects(imageScene, sizes);
    setPictures(prev => prev.map((item, index) => {
      const oldRect = item.crop;
      const natural = naturals[index];
      if (!oldRect || !natural) return item;
      const box = item.transform
        ? transformBox(item.transform, canvas.w, canvas.h)
        : baseBoxes[index] ?? freeDefaultBox({ w: oldRect.w, h: oldRect.h }, canvas, index);
      const sx = box.w / oldRect.w;
      const sy = box.h / oldRect.h;
      const fullBox = {
        x: box.x - oldRect.x * sx,
        y: box.y - oldRect.y * sy,
        w: natural.w * sx,
        h: natural.h * sy
      };
      return { ...item, crop: undefined, transform: transformFromBox(fullBox, canvas.w, canvas.h, item.transform?.rotate ?? 0) };
    }));
  };

  // ===== 图片工具：放入画面的唯一入口（本地导入 / 生成历史共用） =====
  /** 默认动作：整张切换当前画面（只留这一张），画布回到这张图的原始尺寸。 */
  const replaceImagePicture = async (data: string, historyFile?: string) => {
    const im = await loadImage(data);
    if (!im) return;
    setPictures([{ ...newPicture(data, historyFile), transform: { x: 50, y: 50, w: 100, h: 100, rotate: 0 } }]);
    setCanvasSize({ w: im.naturalWidth, h: im.naturalHeight });
    setFreeIndex(0);
    setCropTarget(null);
    setSelectedImage(false);
  };
  /** 显式「叠加图片」模式：把新图作为图层叠到当前画面，立即写入自己的摆放框（之后排序不跳）。 */
  const appendImagePictures = async (items: Array<{ data: string; historyFile?: string }>) => {
    const decoded = (await Promise.all(items.map(async item => {
      const im = await loadImage(item.data);
      return im && im.naturalWidth && im.naturalHeight ? { ...item, w: im.naturalWidth, h: im.naturalHeight } : null;
    }))).filter((item): item is { data: string; historyFile?: string; w: number; h: number } => Boolean(item));
    if (!decoded.length) return;
    const basePictures = pictures;
    let canvas = canvasSize;
    if (!canvas && !basePictures.length) canvas = { w: decoded[0].w, h: decoded[0].h };
    if (!canvas && sizes[0]?.w && sizes[0]?.h) canvas = { w: sizes[0].w, h: sizes[0].h };
    if (!canvas) return;
    const added: StitchedPicture[] = [];
    for (const item of decoded) {
      if (item.historyFile && [...basePictures, ...added].some(picture => picture.historyFile === item.historyFile)) continue;
      const index = basePictures.length + added.length;
      const box = freeDefaultBox({ w: item.w, h: item.h }, canvas, index);
      added.push({ ...newPicture(item.data, item.historyFile), transform: transformFromBox(box, canvas.w, canvas.h) });
    }
    if (!added.length) return;
    setPictures(prev => {
      const existing = new Set(prev.map(picture => picture.historyFile).filter(Boolean));
      const fresh = added.filter(picture => !picture.historyFile || !existing.has(picture.historyFile));
      return fresh.length ? [...prev, ...fresh] : prev;
    });
    if (canvas !== canvasSize) setCanvasSize(canvas);
    setSelectedImage(false);
  };

  // ===== 共用：导入 / 拖入（按当前模板走各自语义） =====
  const uploadFiles = async (files: File[]) => {
    if (!files.length) return;
    if (tool === 'image') {
      if (addMode) {
        const list = (await Promise.all(files.map(readImage))).filter((data): data is string => Boolean(data));
        await appendImagePictures(list.map(data => ({ data })));
      } else {
        const data = await readImage(files[0]);
        if (data) await replaceImagePicture(data);
      }
      return;
    }
    if (tool === 'comic') {
      const list = (await Promise.all(files.map(readImage))).filter((data): data is string => Boolean(data));
      if (!list.length) return;
      const before = pictures.length;
      setPictures(prev => [...prev, ...list.map(src => newPicture(src))]);
      // 从单图（或空）变多图时把缩放归到 1×：拼接宽度正好等于图片框，两侧不会被裁掉。
      if (before <= 1 && before + list.length > 1) setCard(value => ({ ...value, scale: 1 }));
      return;
    }
    const data = await readImage(files[0]);
    if (!data) return;
    setPictures([newPicture(data)]);
    resetTextTransform();
    textLayers.setEditingId(null);
    setSelectedImage(false);
  };

  // ===== 图片工具：生成历史点击（与本地导入同一条路径） =====
  const pickImageHistory = (file: string) => {
    if (tool !== 'image') return;
    if (addMode) {
      // 叠加模式：再点已在画面里的历史图 = 移出该层；否则叠成新层。
      const existing = pictures.findIndex(picture => picture.historyFile === file);
      if (existing >= 0) { removePicture(existing); return; }
      void historyImageDataUrl(file).then(data => { if (data) void appendImagePictures([{ data, historyFile: file }]); });
      return;
    }
    // 默认动作：整张切换当前画面。
    void historyImageDataUrl(file).then(data => { if (data) void replaceImagePicture(data, file); });
  };

  const dropHistoryAvatar = async (file: string, apply: (avatar: string) => void) => {
    const data = await historyImageDataUrl(file);
    if (data) apply(data);
  };

  // ===== 卡片内容：漫画动态卡片与文字卡片共用的唯一一份 =====
  const patchCard = (next: Partial<ComicCardState>) => setCard(value => ({ ...value, ...next }));
  /** 评论统一从这里改：全部走 setCard 的函数式更新，连续操作不会互相覆盖。 */
  const patchComments = (update: (list: ComicCardData['comments']) => ComicCardData['comments']) =>
    setCard(value => ({ ...value, comments: update(value.comments) }));
  /** 换头像只有这一条路径：点击头像、拖入图片、从生成历史选都走这里，顺带更新人物预设。 */
  const setPublisherAvatar = (avatar: string) => {
    patchCard({ avatar });
    if (card.username.trim()) upsertPerson({ name: card.username.trim(), avatar });
  };
  const setCommentAvatar = (i: number, avatar: string) => {
    const name = (card.comments[i]?.username || '').trim();
    patchComments(list => list.map((item, n) => (n === i ? { ...item, avatar } : item)));
    if (name) upsertPerson({ name, avatar });
  };
  const openAvatarCrop = (raw: string, commit: (avatar: string) => void, label: string) => {
    if (raw) setAvatarCrop({ src: raw, label, commit });
  };
  const cropPublisherAvatar = (raw: string) => openAvatarCrop(raw, setPublisherAvatar, '发布者头像');
  const cropCommentAvatar = (i: number, raw: string) => openAvatarCrop(raw, avatar => setCommentAvatar(i, avatar), '评论者头像');
  const applyAvatarCrop = async (rect: CropRect) => {
    if (!avatarCrop) return;
    // 复用图片编辑唯一的裁剪渲染：按 1:1 方形裁成新图，预览与导出各自再按圆形裁切。
    const cropped = await cropImage(avatarCrop.src, rect);
    avatarCrop.commit(cropped);
    setAvatarCrop(null);
  };
  const chooseComicHistoryImage = async (file: string) => {
    const data = await historyImageDataUrl(file);
    if (!data) return;
    if (historyTarget.kind === 'main') setPictures(prev => [...prev, newPicture(data, file)]);
    else if (historyTarget.kind === 'publisher') { cropPublisherAvatar(data); setHistoryTarget({ kind: 'main' }); }
    else if (historyTarget.index != null) { cropCommentAvatar(historyTarget.index, data); setHistoryTarget({ kind: 'main' }); }
  };
  const openHistory = (target: typeof historyTarget) => setHistoryTarget(target);
  const historyTargetLabel = historyTarget.kind === 'main' ? '卡片主图' : historyTarget.kind === 'publisher' ? '发布者头像' : '评论者头像';

  /** 按内容定高：拼接总高由场景自己算（宽度 × 各图比例 + 间距），不再依赖预览里的 DOM 实测。 */
  const fitFrame = async () => {
    if (pictures.length < 2) return;
    const pictureSizes = await Promise.all(pictures.map(async picture => {
      const im = await loadImage(picture.src);
      return im ? { w: im.naturalWidth, h: im.naturalHeight } : null;
    }));
    const width = CARD_WIDTH * Math.max(0.01, card.scale || 1);
    const heights = pictureSizes.map(size => (size && size.w ? width * size.h / size.w : width * 0.75));
    const total = heights.reduce((sum, value) => sum + value, 0) + Math.max(0, comicGap(card.gap)) * (pictures.length - 1);
    patchCard({ frameH: comicFrameHeight(Math.round(total)), y: 0 });
  };
  /** 人物改名：卡片上的发布者、点赞者、评论者与「回复 @某某」一起换；
   *  人物预设本身交给共享规则（去空格、跨工具同步），这里只管卡片内的引用。 */
  const renameComicPerson = (from: string, to: string) => {
    const name = to.trim();
    if (!name || from === name) return;
    renameSavedPerson(from, name);
    textLayers.setLayers(old => old.map(layer => (layer.person === from ? { ...layer, person: name } : layer)));
    setCard(value => ({
      ...value,
      username: value.username === from ? name : value.username,
      likedBy: likerNames(value.likedBy).map(liker => (liker === from ? name : liker)),
      comments: value.comments.map(comment => ({
        ...comment,
        username: comment.username === from ? name : comment.username,
        replyTo: comment.replyTo === from ? name : comment.replyTo
      }))
    }));
  };
  const applyPublisher = (person: ComicPerson) => { patchCard({ username: person.name, avatar: person.avatar }); upsertPerson(person); };

  /** 导出内容就是卡片本身：圆角外透明，不带预览页的灰底。 */
  const buildComicCard = (images: ComicPicture[] = pictures, factor = multiplier, exclude?: ExportExclude) => renderComicCard({
    ...card, images, textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live
  }, factor, exclude);
  /** 就地编辑收口：回车或失焦存回，Esc 丢弃（先置取消标记，避免卸载时 blur 又存一遍）。 */
  const commitEdit = () => {
    const edit = inlineEdit;
    if (!edit) return;
    if (cancelEdit.current) { cancelEdit.current = false; setInlineEdit(null); return; }
    if (edit.field === 'title' || edit.field === 'body') {
      if (card[edit.field] !== edit.draft) patchCard(edit.field === 'title' ? { title: edit.draft } : { body: edit.draft });
    } else if (edit.field === 'publisherName') {
      const name = edit.draft.trim();
      if (name && name !== card.username) {
        if (card.username.trim()) renameComicPerson(card.username, name);
        applyPublisher({ name, avatar: card.avatar });
      }
    }
    setInlineEdit(null);
  };
  const startInline = (next: NonNullable<typeof inlineEdit>) => { cancelEdit.current = false; setInlineEdit(next); };
  const patchText = textLayers.patch;
  const editText = (id: string, text: string) => textLayers.patch(id, { text });

  // ===== 文字图层：样式跟随已创建人物（同一个人物下的多个文字框共用一套样式） =====
  const textCanvasWidth = tool === 'comic' ? CARD_WIDTH : tool === 'image' ? (imageCanvas?.w || 840) : TEXT_CARD_IMAGE.w;
  const textStyles = useTextPersonStyles({ texts: textLayers, canvasWidth: textCanvasWidth, people: characters, upsertPerson, removePerson });
  const patchTextStyle = textStyles.patchStyle;
  const bindTextPerson = textStyles.bindPerson;
  const createTextPerson = textStyles.createPerson;
  const removeTextPerson = textStyles.removePerson;
  const addTextBox = textStyles.addBox;
  /** 同角色内拖动改文本框顺序：按 id 把整条图层挪到目标位置（其它角色的相对顺序不变）。 */
  const reorderTextLayers = (fromId: string, toId: string) => {
    textLayers.setLayers(old => {
      const from = old.findIndex(layer => layer.id === fromId);
      const to = old.findIndex(layer => layer.id === toId);
      if (from < 0 || to < 0 || from === to) return old;
      return moveItem(old, from, to);
    });
  };
  const resizeText = textStyles.resize;
  /** 点赞两态由这个列表决定：空 = 未点赞，有名字 = 「甲，乙，丙 点赞了此帖」。 */
  const likers = likerNames(card.likedBy);
  /** 评论区唯一实现：漫画动态卡片与文字卡片都渲染这一份，读写同一 card.comments。 */
  const commentsPanel = <ComicComments
    comments={card.comments}
    presets={characters}
    drop={drop}
    liveEnabled={liveHook.live.enabled}
    onPatchComments={patchComments}
    onUpsertPerson={upsertPerson}
    onRenamePerson={renameComicPerson}
    onRemovePerson={removePerson}
    onCropAvatar={cropCommentAvatar}
    onDropHistoryAvatar={dropHistoryAvatar}
    onPickHistory={index => openHistory({ kind: 'comment', index })}
  />;

  // ===== 文字卡片：生成历史图片落点（发布者与漫画卡共用同一套头像裁剪） =====
  const chooseTextHistoryImage = async (file: string) => {
    const data = await historyImageDataUrl(file);
    if (!data) return;
    if (historyTarget.kind === 'publisher') { cropPublisherAvatar(data); setHistoryTarget({ kind: 'main' }); return; }
    setPictures(prev => (prev.length ? [newPicture(data, file), ...prev.slice(1)] : [newPicture(data, file)]));
    resetTextTransform();
    textLayers.setEditingId(null);
    setSelectedImage(false);
  };

  /** 左栏生成历史的唯一点击入口：按当前模板分派，列表常驻挂载，切模板不重置滚动位置与已加载条数。 */
  const pickHistory = (file: string) => {
    if (tool === 'comic') void chooseComicHistoryImage(file);
    else if (tool === 'image') pickImageHistory(file);
    else if (tool === 'textcard') void chooseTextHistoryImage(file);
    else void layout.uploadHistory(file, layout.selected);
  };

  // ===== 图片工具：合成与发送 =====
  const sendTo = async (target: 'comic' | 'textcard') => {
    if (!imageCanvas || !pictures.length || sending) return;
    setSending(target);
    try {
      // 把当前画布这一帧按干净画面（不含文字图层）烘成一张新图，作为目标模板的唯一主图 / 配图。
      const { blob } = await renderImageScene(imageSceneData(false), 1);
      const data = await blobToDataUrl(blob);
      setPictures([newPicture(data)]);
      setFreeIndex(0);
      if (target === 'comic') {
        patchCard({ scale: SCALE_DEFAULT, x: 50, y: 50 });
        setTool('comic');
      } else {
        resetTextTransform();
        textLayers.setEditingId(null);
        setTool('textcard');
      }
      setCropTarget(null);
      setSelectedImage(false);
    } finally {
      setSending('');
    }
  };
  // ===== 共用：导出预览与下载（三个模板同一套命名、序号与版本勾选） =====
  /** 按当前模板与排除组合渲染一张导出图：三个模板共用这一条入口，openPreview / 批量合成同源。 */
  const renderExportImage = (exclude: ExportExclude) => {
    if (tool === 'comic') return buildComicCard(pictures, multiplier, exclude);
    if (tool === 'image') return renderImageScene(imageSceneData(true), multiplier, exclude);
    return renderTextCard({
      image: textImage, pictures, fit: textFit, scale: textScale, x: textPos.x, y: textPos.y,
      textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live,
      avatar: card.avatar, username: card.username, title: card.title, body: card.body, likedBy: likers,
      comments: liveHook.live.enabled ? [] : card.comments
    }, multiplier, exclude);
  };
  /** 导出第一步：只弹一次系统保存框（单张另存为文件 / 多张选文件夹），取消返回 null。 */
  const pickExportTarget = async (names: string[]): Promise<ComicExportTarget | null> => {
    const api = getApi();
    if (!api) throw new Error('当前环境不支持导出文件');
    const started = await api.comicExportStart(names);
    return started.canceled ? null : started.target;
  };
  /** 导出第二步：把一张 PNG 写到已选定的目标位置（多张逐张写，不再重复弹框）。 */
  const writeExportFile = async (target: ComicExportTarget, name: string, blob: Blob) => {
    const api = getApi();
    if (!api) throw new Error('当前环境不支持导出文件');
    await api.comicExportWrite({ target, name, data: new Uint8Array(await blob.arrayBuffer()) });
  };
  const openPreview = async () => {
    if (!exportReady || !selectedVersions.length || renderingExport) return;
    setRenderingExport(true);
    try {
      const base = cleanExportBase(exportNaming.base);
      const seq = seqDraft !== null ? Math.max(1, Math.floor(Number(seqDraft) || 1)) : exportNaming.seq;
      if (seqDraft !== null) setSeqDraft(null);
      if (base !== exportNaming.base || seq !== exportNaming.seq) patchExportNaming({ base, seq });
      const multiple = selectedVersions.length > 1;
      const items: ExportPreviewItem[] = [];
      for (const version of selectedVersions) {
        const rendered = await renderExportImage(version.exclude);
        items.push({
          key: version.key, label: version.label, src: await blobToDataUrl(rendered.blob),
          blob: rendered.blob, fileName: exportVersionFileName({ base, seq }, version, multiple),
          width: rendered.width, height: rendered.height
        });
      }
      setPreviews(items);
      setPreviewKey(items[0]?.key ?? null);
    } finally {
      setRenderingExport(false);
    }
  };
  /** 一次保存当前选中的全部版本：只弹一次框（多张选一个文件夹），整组成功后序号加一并收起预览。 */
  const downloadPreviews = async () => {
    if (!previews.length || savingExport) return;
    setSavingExport(true);
    try {
      const target = await pickExportTarget(previews.map(item => item.fileName));
      if (!target) return;
      for (const item of previews) await writeExportFile(target, item.fileName, item.blob);
      advanceExportSeq();
      toast(previews.length > 1 ? `已导出 ${previews.length} 张 PNG` : `已导出 ${previews[0].fileName}`);
      setPreviews([]);
      setPreviewKey(null);
    } catch (e: any) {
      toast(`导出失败：${e?.message || e}`);
    } finally {
      setSavingExport(false);
    }
  };
  /** 漫画卡「批量合成」：每张图按勾选的每个版本各导出一张，只弹一次文件夹选择框，逐张写盘。 */
  const exportBatch = async () => {
    if (!batch.length || !selectedVersions.length || batchExporting) return;
    setBatchExporting(true);
    try {
      const multiple = selectedVersions.length > 1;
      const base = cleanExportBase(exportNaming.base);
      const startSeq = seqDraft !== null ? Math.max(1, Math.floor(Number(seqDraft) || 1)) : exportNaming.seq;
      setSeqDraft(null);
      if (base !== exportNaming.base) patchExportNaming({ base });
      const jobs: Array<{ src: string; version: ExportVersion; name: string }> = [];
      for (let i = 0; i < batch.length; i++) {
        const seq = startSeq + i;
        for (const version of selectedVersions) {
          jobs.push({ src: batch[i], version, name: exportVersionFileName({ base, seq }, version, multiple) });
        }
      }
      const target = await pickExportTarget(jobs.map(job => job.name));
      if (!target) return;
      for (const job of jobs) {
        const { blob } = await buildComicCard([{ src: job.src }], multiplier, job.version.exclude);
        await writeExportFile(target, job.name, blob);
      }
      const next = { base, seq: startSeq + batch.length };
      setExportNaming(next);
      saveExportNaming(next);
      toast(`已导出 ${jobs.length} 张 PNG`);
    } catch (e: any) {
      toast(`导出失败：${e?.message || e}`);
    } finally {
      setBatchExporting(false);
    }
  };

  // ===== 切换模板只换中间画板，其余共用状态与面板保持 =====
  const switchTool = (next: Tool) => {
    if (next === tool) return;
    setTool(next);
    setCropTarget(null);
    setSelectedImage(false);
    setInlineEdit(null);
    textLayers.setEditingId(null);
    // 隐藏只是图片工具的图层视图状态：换模板时清掉，卡片拼接 / 文字卡不带着隐藏层走。
    setPictures(prev => (prev.some(item => item.hidden) ? prev.map(item => ({ ...item, hidden: undefined })) : prev));
  };

  const uploadDropId = tool === 'comic' ? 'main' : 'upload';
  const uploadTitle = tool === 'comic'
    ? '上传漫画图片，可多选追加'
    : tool === 'image'
      ? (addMode ? '叠加图片：导入一张追加为图层，可多选' : '切换画面：导入一张整张替换当前画面')
      : '上传 / 更换文字卡片配图';
  const uploadMain = tool === 'comic'
    ? (pictures.length ? `已选 ${pictures.length} 张 · 点击追加` : '上传漫画图片')
    : tool === 'image'
      ? (addMode ? '叠加图片' : (pictures.length ? '切换图片' : '导入图片'))
      : (textImage ? '更换图片' : '上传图片');
  const uploadHint = tool === 'comic'
    ? '可多选，按顺序拼接；也可直接拖入预览'
    : tool === 'image'
      ? (addMode ? '新图叠成图层；已有画面保留' : (pictures.length ? '选一张图替换整张画面；要叠层请打开「叠加图片」' : '选一张图开始；也可直接拖入画布'))
      : '左图右文，图片按封面裁切；可拖入';

  const textPanel = <TextLayerPanel
    layers={textLayers.layers}
    selectedId={textLayers.selectedId}
    onSelect={selectText}
    onPatchLayer={patchText}
    onPatchStyle={patchTextStyle}
    people={characters}
    onBindPerson={bindTextPerson}
    onCreatePerson={createTextPerson}
    onRenamePerson={renameComicPerson}
    onRemovePerson={removeTextPerson}
    onAdd={addTextBox}
    onDuplicate={textLayers.duplicate}
    onRemove={textLayers.remove}
    onReorderLayers={reorderTextLayers}
    addDisabled={tool === 'comic' ? undefined : tool === 'image' ? !imageReady : !textImage}
    emptyHint={tool === 'comic'
      ? '点右上角「新建角色」创建角色与第一个文本框；文字可直接在卡片上拖动定位，拖四角缩放、拖上方圆点旋转。'
      : tool === 'image'
        ? (imageReady
            ? '还没有文字图层，点右上角「新建角色」；文字可直接在画面上拖动 / 缩放 / 旋转。'
            : '导入图片后可以新建角色加文字（竖排、描边、旋转均可直接在画面上操作）。')
        : (textImage
            ? '还没有文字图层，点右上角「新建角色」；文字可直接在配图上拖动 / 缩放 / 旋转。'
            : '上传配图后可以新建角色加图上文字（竖排、描边、旋转均可直接在画面上操作）。')}
    optionsHint={tool === 'comic' ? '可直接在卡片上拖动' : '可直接在画面上拖动'}
  />;

  const marksCanvasWidth = tool === 'comic' ? CARD_WIDTH : tool === 'image' ? (imageCanvas?.w ?? 0) : TEXT_CARD_IMAGE.w;
  const marksDisabled = tool === 'comic' ? !pictures.length : tool === 'image' ? !imageReady : !textImage;
  const marksPanel = <BrushMarksPanel
    marks={marksHook.marks}
    brush={marksHook.brush}
    kind={marksHook.kind}
    canvasWidth={marksCanvasWidth}
    painting={marksHook.brushing}
    disabled={marksDisabled}
    onBrush={marksHook.setBrush}
    onKind={marksHook.setKind}
    onToggle={marksHook.toggle}
    onUndo={marksHook.undo}
    onClear={marksHook.clear}
  />;

  const livePanel = <LiveOverlayPanel live={liveHook.live} onPatch={liveHook.patch}/>;

  const transformPicture = (index: number, transform: PictureTransform) => {
    setPictures(prev => prev.map((p, i) => i === index ? { ...p, transform } : p));
  };
  const freeStageProps = freeLayout ? {
    onTransformPicture: transformPicture, snapPictures, selectedPictureIndex: freeIndex,
    onSelectPictureIndex: setFreeIndex
  } : {};
  /** 模板页签：漫画与文字卡片合并为「卡片」入口，与图片工具、漫画分镜同排切换。 */
  const templateTab: WorkbenchTab = {
    key: 'template', label: '模板', content: <div className="comic-templates">
      <div className="comic-template-group">
        <h3>卡片</h3>
        <p className="comic-hint">同一份卡片内容，两种版式；切换不丢文字、点赞与评论。</p>
        <div className="comic-template-choices">
          <button type="button" className={tool === 'comic' ? 'primary' : 'ghost'} aria-pressed={tool === 'comic'}
            onClick={() => switchTool('comic')}>竖版漫画</button>
          <button type="button" className={tool === 'textcard' ? 'primary' : 'ghost'} aria-pressed={tool === 'textcard'}
            onClick={() => switchTool('textcard')}>横版文字</button>
        </div>
      </div>
      <div className="comic-template-group">
        <h3>创作工具</h3>
        <div className="comic-template-choices">
          <button type="button" className={tool === 'image' ? 'primary' : 'ghost'} aria-pressed={tool === 'image'}
            onClick={() => switchTool('image')}>图片工具</button>
          <button type="button" className={tool === 'layout' ? 'primary' : 'ghost'} aria-pressed={tool === 'layout'}
            onClick={() => switchTool('layout')}>漫画分镜</button>
        </div>
      </div>
    </div>
  };
  /** 画布下方的横向图层条：原左栏「已选图片」的紧凑变体，逻辑共用同一组回调。 */
  const picturesStrip = tool !== 'layout' && pictures.length > 0 ? <PictureStrip
    pictures={pictures}
    selected={Math.min(freeIndex, pictures.length - 1)}
    onSelect={i => { setFreeIndex(i); if (freeLayout) selectImage(true); }}
    onCrop={i => { setFreeIndex(i); setCropTarget(i); }}
    onMove={movePicture}
    onTop={movePictureTop}
    onRemove={removePicture}
    onToggleHidden={freeLayout ? togglePictureHidden : undefined}
    onResetTransform={freeLayout ? resetPictureTransform : undefined}
    onAddOverlay={freeLayout ? () => overlayRef.current?.click() : undefined}
    onTopEdge={freeLayout ? 'last' : 'first'}
    onReorder={(from, to) => {
      if (freeLayout) setFreeIndex(current => (current === from ? to : current === to ? from : current));
      setPictures(prev => moveItem(prev, from, to));
    }}
    onTransform={transformPicture}
    onOffset={(i, value) => setPictures(prev => prev.map((item, n) => (n === i ? { ...item, offsetX: value } : item)))}
    showTransform={freeLayout}
    showOffset={tool === 'comic' && pictures.length > 1}
  /> : null;
  const tabs: WorkbenchTab[] = tool === 'layout'
    ? [templateTab, ...layout.tabs]
    : [templateTab,
    {
      key: 'picture', label: '画面', content: tool === 'comic' ? <>
        <section className="comic-fields">
          <div className="comic-section-title">
            <h2>裁剪</h2>
            {pictures.length === 1 && <button type="button" className="ghost small" onClick={() => setCropTarget(0)}><Crop size={14}/> 裁剪画面</button>}
            {croppedCount > 0 && <button type="button" className="ghost small" onClick={undoAllCrop}><RotateCcw size={14}/> 撤销裁剪</button>}
          </div>
          <p className="comic-hint">{pictures.length > 1
            ? '多图拼接时每张图在画布下方图层条里单独裁剪；「撤销裁剪」会把所有裁过的图恢复成原图。'
            : '裁剪只记取景框（非破坏）：确认后卡片显示框内画面，原图保留可随时撤销或重裁。'}</p>
        </section>
        <section className="comic-fields">
          <div className="comic-section-title"><h2>图片调整</h2></div>
          <div className="comic-inline">
            {pictures.length <= 1 && <label>适配方式<select value={card.fit} onChange={e => patchCard({ fit: e.target.value as ComicCardData['fit'] })}><option value="cover">填满裁切</option><option value="contain">完整显示</option></select></label>}
            <ScaleSlider value={card.scale} onChange={next => patchCard({ scale: next })} disabled={!pictures.length}/>
          </div>
          <div className="comic-inline">
            <label>图片显示高度 {comicFrameHeight(card.frameH)} px<input type="range" min={FRAME_H_MIN} max={FRAME_H_MAX} step="10" value={comicFrameHeight(card.frameH)} onChange={e => patchCard({ frameH: Number(e.target.value) })}/></label>
            {pictures.length > 1 && <button type="button" className="ghost small" onClick={() => void fitFrame()}>按内容定高</button>}
          </div>
          {pictures.length > 1 && <label>拼接间距 {comicGap(card.gap)} px<input type="range" min="0" max="24" step="1" value={comicGap(card.gap)} onChange={e => patchCard({ gap: Number(e.target.value) })}/></label>}
          <p className="comic-hint">{pictures.length > 1
            ? `按第 1 → 第 ${pictures.length} 张的顺序自上而下拼接；每张的左右位置在画布下方图层条里选中后单独调，也可直接在预览上左右拖那张图。框高决定露出多少，垂直位置决定从哪一段看起。要裁单张，用图层条里那张的裁剪按钮。`
            : croppedCount
              ? '这张图已裁剪：填满裁切/完整显示、缩放与位置都作用在裁剪后的画面上，「撤销裁剪」回到整张原图。'
              : '图片框就是卡片上的显示窗口：长图调高框（最高 6000 px）、再用垂直位置挑要露出的那一段；「裁剪画面」可直接框出只保留的那一块。'}</p>
          {pictures.length <= 1 && <div className="comic-inline">
            <PositionSliders x={card.x} y={card.y}
              onChangeX={x => patchCard({ x })} onChangeY={y => patchCard({ y })} disabled={!pictures.length}/>
          </div>}
          {pictures.length > 1 && <label>垂直位置<input type="range" min="0" max="100" step="0.1" value={card.y} onChange={e => patchCard({ y: Number(e.target.value) })}/></label>}
        </section>
      </> : tool === 'image' ? <>
        <section className="comic-fields">
          <div className="comic-section-title"><h2>画布</h2></div>
          {imageCanvas ? <>
            <div className="comic-inline">
              {(['w', 'h'] as const).map(key => <label key={key}>{key === 'w' ? '画布宽' : '画布高'}
                <NumberInput min={CANVAS_MIN} max={CANVAS_MAX} value={imageCanvas[key]}
                  onChange={value => changeCanvasSize({ ...imageCanvas, [key]: Math.round(value) })}/></label>)}
              <button type="button" className="ghost small" onClick={resetCanvasToBase}>适应首图尺寸</button>
            </div>
            <div className="comic-inline">
              <button type="button" className="ghost small" disabled={!imageReady || !canvasContentEdges
                || clampCanvasSize(canvasContentEdges.bottom) === imageCanvas.h}
                title="把画布高收到最下层图片的底边，去掉下方空白；之后还能继续拖动画面底边微调"
                onClick={() => fitCanvasEdge('bottom')}>贴合内容底部</button>
              <button type="button" className="ghost small" disabled={!imageReady || !canvasContentEdges
                || clampCanvasSize(canvasContentEdges.right) === imageCanvas.w}
                title="把画布宽收到最右层图片的右边，去掉右侧空白；之后还能继续拖动画面右边微调"
                onClick={() => fitCanvasEdge('right')}>贴合内容右边</button>
            </div>
            <div className="comic-inline">
              <button type="button" className="ghost small" disabled={!imageReady || !canvasContentEdges
                || (Math.abs(canvasContentEdges.left) < 1 && Math.abs(canvasContentEdges.top) < 1
                  && clampCanvasSize(canvasContentEdges.right - canvasContentEdges.left) === imageCanvas.w
                  && clampCanvasSize(canvasContentEdges.bottom - canvasContentEdges.top) === imageCanvas.h)}
                title="把画布四边收紧到所有可见图片的外接边界，上下左右空白一次裁完"
                onClick={fitCanvasToBounds}>贴合内容边界</button>
              {canvasContentEdges && <span className="comic-canvas-content-h">
                内容底边 {clampCanvasSize(canvasContentEdges.bottom)} px · 右边 {clampCanvasSize(canvasContentEdges.right)} px
              </span>}
            </div>
            <p className="comic-hint">画布就是导出范围；直接拖动上下左右四条边可收放画布，靠近内容 / 图层边界会自动吸附，双击某条边把手等同于贴合这一边。改宽高只换取景范围，各图层、文字与打码都保持原来的像素位置与大小，不跟着拉伸。首图 / 切换图片或「自动排列」会重定画布尺寸。</p>
          </> : <p className="comic-hint">导入图片后这里显示画布尺寸。</p>}
        </section>
        <section className="comic-fields">
          <div className="comic-section-title">
            <h2>裁剪</h2>
            {pictures.length === 1 && <button type="button" className="primary" disabled={!imageReady} onClick={() => setCropTarget(0)}><Crop size={15}/> 裁剪画面</button>}
            {croppedCount > 0 && <button type="button" className="ghost" onClick={() => void undoAllCrop()}><RotateCcw size={14}/> 撤销裁剪</button>}
          </div>
          <p className="comic-hint">{pictures.length > 1
            ? '多图层时每层在画布下方图层条里单独裁剪：只改取景框，原图保留可随时重裁或撤销；摆放框按比例收紧，不拉伸。'
            : '裁剪只记取景框（非破坏）：画布尺寸不动，画面按取景比例收紧到取景块上，原图保留可随时撤销或重裁。'}</p>
        </section>
        <section className="comic-fields">
          <div className="comic-section-title"><h2>自动排列</h2></div>
          <div className="comic-inline">
            <button type="button" className="ghost small" disabled={!imageReady || pictures.length < 1} onClick={() => arrangePictures('vertical')}>自动竖排</button>
            <button type="button" className="ghost small" disabled={!imageReady || pictures.length < 1} onClick={() => arrangePictures('horizontal')}>自动横排</button>
            <label>间距 {comicGap(imageGap)} px
              <input type="range" min="0" max="24" step="1" value={comicGap(imageGap)} onChange={e => setImageGap(Number(e.target.value))}/>
            </label>
          </div>
          <p className="comic-hint">{pictures.length > 1
            ? `按图层条顺序把 ${pictures.length} 层拼成一列 / 一行，画布自动改成拼好的总尺寸；之后仍可在画布或图层条逐层微调位置、大小、旋转与裁剪。`
            : '自动排列按当前取景尺寸把各层无缝拼成一列 / 一行并重定画布；平时直接在画布上拖动 / 缩放 / 旋转每一层。'}</p>
        </section>
      </> : <>
        <section className="comic-fields">
          <div className="comic-section-title"><h2>裁剪</h2></div>
          <div className="image-crop-actions">
            <button type="button" className="primary" disabled={!textImage} onClick={() => setCropTarget(0)}><Crop size={15}/> 裁剪配图</button>
            {isCropped(textPicture) && <button type="button" className="ghost" onClick={() => void undoAllCrop()}><RotateCcw size={14}/> 撤销裁剪</button>}
          </div>
          <p className="comic-hint">裁剪只记取景框（非破坏）：图框只显示框内画面，原图保留可随时撤销或重裁。</p>
        </section>
        <section className="comic-fields">
          <div className="comic-section-title"><h2>图片调整</h2></div>
          <div className="comic-inline">
            <label>适配方式<select value={textFit} onChange={e => setTextFit(e.target.value as 'cover' | 'contain')} disabled={!textImage}>
              <option value="cover">填满裁切</option><option value="contain">完整显示</option>
            </select></label>
            <ScaleSlider value={textScale} onChange={setTextScale} disabled={!textImage}/>
          </div>
          <div className="comic-inline">
            <PositionSliders x={textPos.x} y={textPos.y}
              onChangeX={x => setTextPos(value => ({ ...value, x }))}
              onChangeY={y => setTextPos(value => ({ ...value, y }))} disabled={!textImage}/>
          </div>
          <p className="comic-hint">{isCropped(textPicture)
            ? '已裁剪：图框只显示框内取景，适配 / 缩放 / 位置作用在取景画面上；撤销裁剪回到整张原图。'
            : '图框固定 556×372：可裁剪、自由缩放（0.2×–8×）与拖动定位；裁剪只记取景框，原图始终保留。'}</p>
        </section>
      </>
    },
    { key: 'text', label: '文字', content: textPanel },
    { key: 'marks', label: '打码', content: <>{marksPanel}
      <p className="comic-hint">正文里用 ||文字|| 包住的内容会盖上一块马赛克，预览与导出同一套图样；图片上的打码用上面的笔刷直接画。</p>
    </> },
    { key: 'live', label: '直播', content: livePanel },
    ...(tool !== 'image' ? [{
      key: 'content', label: '内容', content: <>
        <section className="comic-fields">
          <h2>发布者</h2>
          <div className="comic-person-block">
            <PersonField label="发布者" name={card.username} avatar={card.avatar} presets={characters}
              avatarSize={comicAvatarSize(card.avatarSize)}
              onApply={applyPublisher} onAvatar={cropPublisherAvatar}
              onHistoryFile={file => void dropHistoryAvatar(file, cropPublisherAvatar)}
              onAvatarSize={size => patchCard({ avatarSize: size })}
              onRename={renameComicPerson} onRemove={removePerson}
              onPickHistory={() => openHistory({ kind: 'publisher' })} />
          </div>
        </section>
        <section className="comic-fields">
          <div className="comic-section-title"><h2>互动</h2></div>
          <label>点赞者（可多选）</label>
          <LikerField value={likers} presets={characters} onChange={names => patchCard({ likedBy: names })} />
          <p className="comic-hint">{likers.length
            ? `卡片显示「${likers.join('，')} 点赞了此帖」：名字青色在前，末尾「点赞了此帖」加粗。`
            : '没选人时是灰色描边圆 +「点赞」；选中谁，卡片就写出谁。'}</p>
          <div className="comic-inline">
            <label>收藏数量<NumberInput min={0} max={9999999} value={card.favoriteCount ?? 0} onChange={value => patchCard({ favoriteCount: Math.round(value) })}/></label>
            <label>点赞数量<NumberInput min={0} max={9999999} value={card.likeCount ?? 0} onChange={value => patchCard({ likeCount: Math.round(value) })}/></label>
          </div>
          <p className="comic-hint">数量只作记录，不会画到卡片上。</p>
          <p className="comic-hint">标题、正文与发布者名直接在预览卡片上点一下修改；评论在卡片里的评论区直接改：点某条评论右侧的铅笔（或它的头像），会在它下面展开一条紧凑编辑条，选人物、换头像、回复、删除都在这里；双击文字或名字仍是原位修改，底部「＋ 添加评论」写新评论。两种卡片版式共用这一份内容，切换不丢。</p>
        </section>
        {tool === 'comic' && <section className="comic-fields">
          <h2>批量合成</h2>
          <label className={`comic-file-dropzone${drop.target === 'batch' ? ' is-drag-over' : ''}`} onDragOver={e => drop.over(e, 'batch')} onDragLeave={e => drop.leave(e, 'batch')} onDrop={e => void drop.drop(e, 'batch', async files => setBatch(await Promise.all(files.map(readImage))))}><span>{batch.length ? `已选择 ${batch.length} 张 · 点击更换或拖入图片` : '点击选择多张图片，或直接拖入多张'}</span><input type="file" accept="image/*" multiple onChange={async e => setBatch(await Promise.all(Array.from(e.target.files || []).map(readImage)))}/></label>
          <p className="comic-hint">{batch.length
            ? `已选择 ${batch.length} 张${selectedVersions.length ? `，按勾选的 ${selectedVersions.length} 个导出用版本导出（共 ${batch.length * selectedVersions.length} 张 PNG）` : '；请先在底部勾选至少一个导出版本'}。`
            : '使用同一套文字和评论，为多张漫画分别导出；每张都会按底部勾选的版本分别出图。'}</p>
          <button type="button" className="ghost" disabled={!batch.length || !selectedVersions.length || batchExporting} onClick={() => void exportBatch()}><Download size={15}/> {batchExporting ? '正在导出…' : '导出全部'}</button>
        </section>}
      </> }] : [])
  ];

  /** 只有右栏「画面」页签可操作图片图层；文字 / 打码 / 内容等页签把画面锁定，避免误拖图片。 */
  const pictureLocked = benchTab !== 'picture';
  const templateToolbar = tool === 'comic' ? <>
    <ScaleStepper value={card.scale} disabled={!pictures.length || pictureLocked}
      onChange={next => patchCard({ scale: next })}
      onReset={() => {
        patchCard({ scale: SCALE_DEFAULT, x: 50, y: 50 });
        setPictures(prev => prev.map(item => ({ ...item, offsetX: 50 })));
      }}/>
    <span className="comic-bench-spacer"/>
    <StageZoomControls view={stageView.view} onChange={stageView.setView} disabled={!pictures.length}/>
  </> : tool === 'image' ? <>
    <label className="comic-snap-toggle"><input type="checkbox" checked={snapPictures}
      onChange={e => setSnapPictures(e.target.checked)}/> 吸附</label>
    <span className="comic-bench-spacer"/>
    <StageZoomControls view={stageView.view} onChange={stageView.setView} disabled={!imageReady}/>
  </> : <>
    <ScaleStepper value={textScale} disabled={!textImage || pictureLocked} onChange={setTextScale} onReset={() => { setTextScale(SCALE_DEFAULT); setTextPos({ x: 50, y: 50 }); }}/>
    <span className="comic-bench-spacer"/>
    <StageZoomControls view={stageView.view} onChange={stageView.setView} disabled={!textImage}/>
  </>;
  const toolbar = tool === 'layout' ? layout.toolbar : templateToolbar;

  return <div className="comic-studio" style={active ? undefined : { display: 'none' }}>
    {/* 「+ 叠加」专用：选图即追加为叠加层，不改左栏「切换 / 叠加图片」模式 */}
    <input ref={overlayRef} type="file" accept="image/*" multiple hidden
      onChange={async e => {
        const files = Array.from(e.target.files || []);
        e.target.value = '';
        if (!files.length) return;
        const list = (await Promise.all(files.map(readImage))).filter((data): data is string => Boolean(data));
        if (list.length) await appendImagePictures(list.map(data => ({ data })));
      }}/>
    <div className={`comic-page${tool === 'image' ? ' image-tool-page' : tool === 'textcard' ? ' text-card-page' : ''}${tool === 'layout' ? ' comic-layout-workbench' : ''}`}>
      <ComicWorkbench
        assets={<>
          {tool === 'layout' && <div className="comic-assets-section">{layout.assets}</div>}
          {tool !== 'layout' && <label className={`comic-upload${drop.target === uploadDropId ? ' is-drag-over' : ''}`} title={uploadTitle}
            onDragOver={e => drop.over(e, uploadDropId)} onDragLeave={e => drop.leave(e, uploadDropId)}
            onDrop={e => void drop.drop(e, uploadDropId, files => void uploadFiles(files))}>
            <input ref={uploadRef} type="file" accept="image/*" multiple={tool === 'comic' || (tool === 'image' && addMode)}
              onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ''; void uploadFiles(files); }}/>
            <ImagePlus size={20}/>
            <span><b>{uploadMain}</b><small>{uploadHint}</small></span>
          </label>}
          <div className="comic-assets-section is-history">
            <div className="comic-assets-head">
              <span>生成历史</span><small>{shownHistoryImages.length ? `${shownHistoryImages.length}${activeHistoryDay ? ` / ${historyImages.length}` : ''} 张` : ''}</small>
            </div>
            <div className="comic-history-filter">
              <SearchSelect className="comic-history-date" searchable={false} ariaLabel="按日期筛选生成历史"
                value={activeHistoryDay} onChange={setHistoryDay} placeholder="全部日期"
                options={[{ key: '', label: '全部日期' }, ...historyDates.map(day => ({ key: day, label: day }))]} />
            </div>
            <p className="comic-assets-note">
              {tool === 'comic' && <>点击图片用于{historyTargetLabel}
                {historyTarget.kind !== 'main' && <button type="button" className="quiet small" onClick={() => setHistoryTarget({ kind: 'main' })}>改为用于主图</button>}</>}
              {tool === 'image' && <>{addMode ? '点击图片叠成图层 / 再点移出' : '点击图片整张切换当前画面'}
                <button type="button" className={`ghost xs${addMode ? ' is-on' : ''}`} aria-pressed={addMode}
                  title={addMode ? '叠加已开：点击图片叠成图层，再点移出；点此关闭，恢复整张切换' : '默认整张切换画面：点此打开叠加，点击图片才追加为图层'}
                  onClick={() => setAddMode(value => !value)}>叠加图片</button></>}
              {tool === 'textcard' && <>点击图片用作{historyTarget.kind === 'publisher' ? '发布者头像' : '卡片配图'}
                {historyTarget.kind === 'publisher' && <button type="button" className="quiet small" onClick={() => setHistoryTarget({ kind: 'main' })}>改为用于配图</button>}</>}
              {tool === 'layout' && <>点击图片放入第 {layout.selected + 1} 格分镜</>}
            </p>
            <HistoryList items={shownHistoryImages} active={active}
              draggable={tool === 'comic' || tool === 'textcard'}
              picked={tool === 'image' ? addedHistoryFiles : undefined}
              resetKey={activeHistoryDay} emptyText={historyEmptyText}
              title={tool === 'comic' ? item => `${item.label}（点击用于${historyTargetLabel}，也可拖到头像上）` : undefined}
              onPick={pickHistory}
              onMenu={(event, file) => thumbMenu.open(event, file)}/>
          </div>
        </>}
        toolbar={toolbar}
        tabs={tabs}
        onTabChange={setBenchTab}
        stageFooter={picturesStrip}
        footer={tool === 'layout' ? layout.footer : <>
          {/* 导出前先看到完整文件名；名称与序号都可改，序号每次实际下载后加一。 */}
          <div className="comic-export-name">
            <span className="comic-export-name-label">文件名</span>
            <span className="comic-export-name-field">
              <input value={exportNaming.base} aria-label="导出文件名" placeholder={DEFAULT_EXPORT_BASE} spellCheck={false}
                onChange={e => patchExportNaming({ base: e.target.value })}
                onBlur={() => { const base = cleanExportBase(exportNaming.base); if (base !== exportNaming.base) patchExportNaming({ base }); }} />
              <span className="comic-export-name-seq">-
                <input className="comic-export-name-number" aria-label="导出序号" inputMode="numeric"
                  value={seqDraft !== null ? seqDraft : exportSeqText(exportNaming.seq)}
                  style={{ width: `${Math.max(2, (seqDraft !== null ? seqDraft : exportSeqText(exportNaming.seq)).length)}ch` }}
                  onFocus={() => { if (seqDraft === null) setSeqDraft(String(exportNaming.seq)); }}
                  onChange={e => setSeqDraft(e.target.value.replace(/\D/g, '').slice(0, 6))}
                  onBlur={commitSeqDraft}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}/>
                .png
              </span>
            </span>
          </div>
          <label className="comic-bench-export">导出尺寸
            <select value={multiplier} onChange={e => setMultiplier(Number(e.target.value) as 1 | 2 | 4)}>
              <option value={1}>1× 原尺寸</option><option value={2}>2×</option><option value={4}>4×</option>
            </select>
            {tool === 'image' && <span className="comic-bench-export-size">{imageCanvas ? `${imageCanvas.w * multiplier} × ${imageCanvas.h * multiplier} px` : '尚未载入图片'}</span>}
          </label>
          <div className="comic-export-versions" role="group" aria-label="选择要导出的版本"
            title="可多选：勾几个版本，导出时就一次生成几张 PNG（同一序号，文件名带版本后缀）；只影响导出，编辑区里的文字与打码仍保留，无码时正文 ||…|| 会露出原文">
            <span className="comic-export-versions-label">导出版本</span>
            {EXPORT_VERSIONS.map(version => <label key={version.key}
              className={`comic-export-check${exportVersions.includes(version.key) ? ' is-on' : ''}`}>
              <input type="checkbox" checked={exportVersions.includes(version.key)}
                onChange={() => toggleExportVersion(version.key)}/>
              {version.label}
            </label>)}
          </div>
          <button type="button" className="primary" disabled={!exportReady || !selectedVersions.length || renderingExport}
            onClick={() => void openPreview()}><Download size={15}/>
            {renderingExport ? '正在生成预览…' : `导出 PNG${selectedVersions.length > 1 ? ` · ${selectedVersions.length} 版` : ''}`}</button>
          {tool === 'image' && <div className="comic-bench-footer-row">
            <button type="button" className="ghost" disabled={!imageReady || Boolean(sending)} title="按当前画布把这一帧烘成一张新图，替换为卡片主图（各层取景与摆放都保留在合成结果里）"
              onClick={() => void sendTo('comic')}>{sending === 'comic' ? '正在生成…' : '用作漫画主图'}</button>
            <button type="button" className="ghost" disabled={!imageReady || Boolean(sending)} title="按当前画布把这一帧烘成一张新图，替换为文字卡片配图（各层取景与摆放都保留在合成结果里）"
              onClick={() => void sendTo('textcard')}>{sending === 'textcard' ? '正在生成…' : '用作文字卡片配图'}</button>
          </div>}
        </>}
      >
        {/* 中间只换模板：竖版漫画 / 横版文字 / 图片工具 / 漫画分镜 */}
        {tool === 'layout' && layout.stage}
        {tool === 'comic' && <article className="comic-card" style={{ ['--comic-avatar-size' as any]: `${comicAvatarSize(card.avatarSize)}px`, ['--comic-frame-h' as any]: comicFrameHeight(card.frameH) }}>
          <div className="comic-card-top">Pic.</div>
          <div className={`comic-image-wrap${drop.target === 'preview-main' ? ' is-drag-over' : ''}${marksHook.brushing ? ' is-painting' : ''}`}
            onDragOver={e => drop.over(e, 'preview-main')} onDragLeave={e => drop.leave(e, 'preview-main')}
            onDrop={e => void drop.drop(e, 'preview-main', files => void uploadFiles(files))}>
            {pictures.length === 0 && <div className="comic-empty-image"><button type="button" onClick={() => uploadRef.current?.click()}><ImagePlus/><span>选择漫画图片，或拖入图片</span></button></div>}
            <CanvasStage className="comic-scene"
              {...freeStageProps}
              scene={comicScene}
              view={stageView.view}
              onViewChange={stageView.setView}
              selectedId={textLayers.selectedId}
              selectedImage={selectedImage}
              lockPictures={pictureLocked}
              interactive={pictures.length > 0}
              painting={marksHook.brushing && pictures.length > 0}
              brushWidth={brushWidthOf(CARD_WIDTH, marksHook.brush)}
              markKind={marksHook.kind}
              onEndPainting={marksHook.end}
              onStroke={marksHook.add}
              onSelectText={selectText}
              onSelectImage={selectImage}
              onMoveText={(id, x, y) => patchText(id, { x, y })}
              onResizeText={resizeText}
              onRotateText={(id, rotate) => patchText(id, { rotate })}
              onScaleImage={pictures.length ? next => patchCard({ scale: next }) : undefined}
              editingId={textLayers.editingId}
              onEditText={id => { selectText(id); textLayers.setEditingId(id); }}
              onTextChange={editText}
              onEndEdit={() => textLayers.setEditingId(null)}
              fadeBottom={FRAME_FADE_H}
              onMoveImage={(p: ImagePanPatch) => {
                if (p.offsetIndex != null && p.offsetX != null) {
                  setPictures(prev => prev.map((item, i) => (i === p.offsetIndex ? { ...item, offsetX: p.offsetX } : item)));
                  return;
                }
                setCard(value => ({
                  ...value,
                  ...(p.x !== undefined ? { x: p.x } : {}),
                  ...(p.y !== undefined ? { y: p.y } : {})
                }));
              }}/>
            {!liveHook.live.enabled && <div className={`comic-publisher${drop.target === 'publisher-preview' ? ' is-drag-over' : ''}`}>
              <div className={`comic-avatar-drop${drop.target === 'publisher-preview' ? ' is-drag-over' : ''}`}
                title="拖入图片上传或替换头像，也可拖入生成历史图片；按圆形自由裁剪"
                onDragOver={e => drop.over(e, 'publisher-preview')} onDragLeave={e => drop.leave(e, 'publisher-preview')}
                onDrop={e => void drop.drop(e, 'publisher-preview', async files => cropPublisherAvatar(await readImage(files[0])), file => void dropHistoryAvatar(file, cropPublisherAvatar))}>
                <Avatar src={card.avatar} name={card.username}/>
              </div>
              {inlineEdit?.field === 'publisherName'
                ? <input className="comic-name-inline is-on-image" aria-label="编辑发布者名字" autoFocus value={inlineEdit.draft}
                    onChange={event => setInlineEdit({ field: 'publisherName', draft: event.target.value })}
                    onKeyDown={event => {
                      if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                      else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                    }}
                    onBlur={commitEdit} />
                : <b title="双击修改发布者名字" onDoubleClick={() => startInline({ field: 'publisherName', draft: card.username })}>{card.username || '画师名称'}</b>}
            </div>}
          </div>
          {/* 标题与正文只在卡片上就地编辑：点一下就改，空时也有占位可点，右栏不再另放一份输入框。 */}
          <div className="comic-caption">
            {inlineEdit?.field === 'title'
              ? <input className="comic-title-inline" aria-label="编辑标题" autoFocus value={inlineEdit.draft}
                  onChange={event => setInlineEdit({ field: 'title', draft: event.target.value })}
                  onKeyDown={event => {
                    if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                    else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                  }}
                  onBlur={commitEdit}/>
              : <strong title="点击编辑标题" onClick={() => startInline({ field: 'title', draft: card.title })}>
                  {card.title.trim() ? <CensoredText text={card.title} size={18}/> : <span className="comic-caption-placeholder">点击添加标题</span>}
                </strong>}
            {inlineEdit?.field === 'body'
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
              : <p title="点击编辑正文" onClick={() => startInline({ field: 'body', draft: card.body })}>
                  {card.body.trim() ? <CensoredText text={card.body} size={15}/> : <span className="comic-caption-placeholder">点击添加正文</span>}
                </p>}
          </div>
          <div className="comic-interaction">
            <div className={`comic-like${likers.length ? ' is-liked' : ''}`}>
              <span className="comic-like-circle"><LikeGlyph size={46}/></span>
              {likers.length
                ? <span className="comic-like-text"><b>{likers.join('，')}</b>{' '}<b className="comic-like-suffix">点赞了此帖</b></span>
                : <b>点赞</b>}
            </div>
            {commentsPanel}
          </div>
        </article>}

        {tool === 'image' && <div className="image-tool-stage" style={{
          width: imageCanvas
            ? `min(100%, 980px, calc(${(imageCanvas.w / imageCanvas.h).toFixed(4)} * (100vh - 220px)))`
            : 'min(100%, 360px)'
        }}>
          <div ref={imageStageRef} className={`image-stage${!pictures.length ? ' is-empty' : ''}${drop.target === 'image' ? ' is-drag-over' : ''}${canvasResize ? ' is-resizing' : ''}`}
            style={imageCanvas ? { aspectRatio: `${imageCanvas.w} / ${imageCanvas.h}` } : { aspectRatio: '3 / 4' }}
            onDragOver={e => drop.over(e, 'image')}
            onDragLeave={e => drop.leave(e, 'image')}
            onDrop={e => void drop.drop(e, 'image', files => void uploadFiles(files))}>
            {!pictures.length && <div className="comic-empty-image"><button type="button" onClick={() => uploadRef.current?.click()}><ImagePlus size={18}/><span>导入图片，或拖入图片</span></button></div>}
            {pictures.length > 0 && !imageReady && <div className="image-stage-loading">正在读取图片…</div>}
            {imageReady && imageScene && <CanvasStage className="image-tool-scene"
              {...freeStageProps}
              scene={imageScene}
              view={stageView.view}
              onViewChange={stageView.setView}
              selectedId={textLayers.selectedId}
              selectedImage={selectedImage}
              lockPictures={pictureLocked}
              painting={marksHook.brushing}
              brushWidth={brushWidthOf(imageScene.width, marksHook.brush)}
              markKind={marksHook.kind}
              onEndPainting={marksHook.end}
              onStroke={marksHook.add}
              onSelectText={selectText}
              onSelectImage={selectImage}
              onMoveText={(id, x, y) => textLayers.patch(id, { x, y })}
              onResizeText={resizeText}
              onRotateText={(id, rotate) => textLayers.patch(id, { rotate })}
              editingId={textLayers.editingId}
              onEditText={id => { selectText(id); textLayers.setEditingId(id); }}
              onTextChange={(id, text) => textLayers.patch(id, { text })}
              onEndEdit={() => textLayers.setEditingId(null)} />}
            {imageReady && imageCanvas && canvasProjection && !marksHook.brushing && !pictureLocked && (() => {
              const p = canvasProjection;
              const s = canvasResize;
              const pxLeft = p.left + (s ? s.dx : 0) * p.scale;
              const pxTop = p.top + (s ? s.dy : 0) * p.scale;
              const pxRight = p.left + (s ? s.dx + s.width : imageCanvas.w) * p.scale;
              const pxBottom = p.top + (s ? s.dy + s.height : imageCanvas.h) * p.scale;
              const handles: Array<{
                edge: CanvasEdge; orientation: 'horizontal' | 'vertical'; style: CSSProperties;
                label: string; title: string;
              }> = [
                {
                  edge: 'top', orientation: 'horizontal',
                  style: { left: pxLeft, top: pxTop, width: Math.max(24, pxRight - pxLeft) },
                  label: '拖动调整画布顶边与高度，自动吸附内容顶边',
                  title: '上下拖动调整画布顶边与画布高，靠近内容 / 图层顶边自动吸附；双击贴合内容顶部'
                },
                {
                  edge: 'bottom', orientation: 'horizontal',
                  style: { left: pxLeft, top: Math.max(0, pxBottom - 12), width: Math.max(24, pxRight - pxLeft) },
                  label: '拖动调整画布高度，自动吸附内容底边',
                  title: '上下拖动调整画布高，靠近内容 / 图层底边自动吸附；双击贴合内容底部'
                },
                {
                  edge: 'left', orientation: 'vertical',
                  style: { left: pxLeft, top: pxTop, height: Math.max(24, pxBottom - pxTop) },
                  label: '拖动调整画布左边与宽度，自动吸附内容左边',
                  title: '左右拖动调整画布左边与画布宽，靠近内容 / 图层左边自动吸附；双击贴合内容左边'
                },
                {
                  edge: 'right', orientation: 'vertical',
                  style: { left: Math.max(0, pxRight - 12), top: pxTop, height: Math.max(24, pxBottom - pxTop) },
                  label: '拖动调整画布宽度，自动吸附内容右边',
                  title: '左右拖动调整画布宽，靠近内容 / 图层右边自动吸附；双击贴合内容右边'
                }
              ];
              return <>
                {handles.map(handle => <div key={handle.edge}
                  className={`canvas-resize-handle is-${handle.edge}${s?.edge === handle.edge ? ' is-dragging' : ''}`}
                  role="separator" aria-orientation={handle.orientation} aria-label={handle.label}
                  title={handle.title} style={handle.style}
                  onPointerDown={event => startCanvasResize(handle.edge, event)}
                  onPointerMove={moveCanvasResize}
                  onPointerUp={event => endCanvasResize(event)}
                  onPointerCancel={event => endCanvasResize(event, true)}
                  onDoubleClick={() => fitCanvasEdge(handle.edge)}>
                  <span className="canvas-resize-grip" aria-hidden="true"/>
                </div>)}
                {s && (() => {
                  const horizontal = s.edge === 'top' || s.edge === 'bottom';
                  const readout = s.snapLabel
                    ? `${s.snapLabel} · ${horizontal ? s.height : s.width} px`
                    : `${horizontal ? '画布高' : '画布宽'} ${horizontal ? s.height : s.width} px`;
                  if (horizontal) {
                    const lineTop = p.top + (s.edge === 'top' ? s.dy : s.dy + s.height) * p.scale;
                    const bottom = p.top + p.height;
                    return <>
                      {s.edge === 'bottom' && lineTop < bottom && <div className="canvas-resize-shade" style={{
                        left: p.left, top: lineTop, width: p.width, height: bottom - lineTop
                      }}/>}
                      {s.edge === 'top' && lineTop > p.top && <div className="canvas-resize-shade" style={{
                        left: p.left, top: p.top, width: p.width, height: lineTop - p.top
                      }}/>}
                      <div className="canvas-resize-guide" data-snap={s.snapLabel ? 'on' : undefined}
                        style={{ left: p.left, top: lineTop, width: p.width }}>
                        <span className="canvas-resize-readout" style={{ top: lineTop < 48 ? 8 : -30 }}>{readout}</span>
                      </div>
                    </>;
                  }
                  const lineLeft = p.left + (s.edge === 'left' ? s.dx : s.dx + s.width) * p.scale;
                  const rightEdge = p.left + p.width;
                  return <>
                    {s.edge === 'right' && lineLeft < rightEdge && <div className="canvas-resize-shade" style={{
                      left: lineLeft, top: p.top, width: rightEdge - lineLeft, height: p.height
                    }}/>}
                    {s.edge === 'left' && lineLeft > p.left && <div className="canvas-resize-shade" style={{
                      left: p.left, top: p.top, width: lineLeft - p.left, height: p.height
                    }}/>}
                    <div className={`canvas-resize-guide is-v${lineLeft > rightEdge - 96 ? ' is-flip' : ''}`}
                      data-snap={s.snapLabel ? 'on' : undefined}
                      style={{ left: lineLeft, top: p.top, height: p.height }}>
                      <span className="canvas-resize-readout">{readout}</span>
                    </div>
                  </>;
                })()}
              </>;
            })()}
          </div>
        </div>}

        {tool === 'textcard' && <article className="text-card">
          <div className="text-card-head"><span>Text.</span><span className="text-card-close" aria-hidden="true"><X size={18} strokeWidth={2.4}/></span></div>
          <div className="text-card-main">
            <div className={`text-card-image${!textImage ? ' is-empty' : ''}${drop.target === 'preview' ? ' is-drag-over' : ''}`}
              onDragOver={event => drop.over(event, 'preview')}
              onDragLeave={event => drop.leave(event, 'preview')}
              onDrop={event => void drop.drop(event, 'preview', files => void uploadFiles(files))}>
              {textImage
                ? <CanvasStage className="comic-scene"
                    {...freeStageProps}
                    scene={textScene}
                    view={stageView.view}
                    onViewChange={stageView.setView}
                    selectedId={textLayers.selectedId}
                    selectedImage={selectedImage}
                    lockPictures={pictureLocked}
                    painting={marksHook.brushing}
                    brushWidth={brushWidthOf(TEXT_CARD_IMAGE.w, marksHook.brush)}
                    markKind={marksHook.kind}
                    onEndPainting={marksHook.end}
                    onStroke={marksHook.add}
                    onSelectText={selectText}
                    onSelectImage={selectImage}
                    onMoveText={(id, x, y) => textLayers.patch(id, { x, y })}
                    onResizeText={resizeText}
                    onRotateText={(id, rotate) => textLayers.patch(id, { rotate })}
                    onScaleImage={next => setTextScale(next)}
                    onMoveImage={(p: ImagePanPatch) => setTextPos(value => ({
                      ...value,
                      ...(p.x !== undefined ? { x: p.x } : {}),
                      ...(p.y !== undefined ? { y: p.y } : {})
                    }))}
                    editingId={textLayers.editingId}
                    onEditText={id => { selectText(id); textLayers.setEditingId(id); }}
                    onTextChange={(id, text) => textLayers.patch(id, { text })}
                    onEndEdit={() => textLayers.setEditingId(null)}/>
                : <button type="button" onClick={() => uploadRef.current?.click()}><ImagePlus size={20}/><span>选择图片，或拖入图片</span></button>}
            </div>
            <div className="text-card-side">
              {!liveHook.live.enabled && <div className="text-card-author">
                <div className={`comic-avatar-drop${drop.target === 'text-publisher' ? ' is-drag-over' : ''}`}
                  title="拖入图片上传或替换头像，也可拖入生成历史图片；按圆形自由裁剪"
                  onDragOver={event => drop.over(event, 'text-publisher')} onDragLeave={event => drop.leave(event, 'text-publisher')}
                  onDrop={event => void drop.drop(event, 'text-publisher',
                    async files => cropPublisherAvatar(await readImage(files[0])),
                    file => void dropHistoryAvatar(file, cropPublisherAvatar))}>
                  <Avatar src={card.avatar} name={card.username}/>
                </div>
                {inlineEdit?.field === 'publisherName'
                  ? <input className="comic-name-inline" aria-label="编辑发布者名字" autoFocus value={inlineEdit.draft}
                      onChange={event => setInlineEdit({ field: 'publisherName', draft: event.target.value })}
                      onKeyDown={event => {
                        if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                        else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                      }}
                      onBlur={commitEdit} />
                  : <b title="双击修改发布者名字" onDoubleClick={() => startInline({ field: 'publisherName', draft: card.username })}>{card.username || '画师名称'}</b>}
              </div>}
              {card.title.trim() && (inlineEdit?.field === 'title'
                ? <input className="comic-title-inline" aria-label="编辑标题" autoFocus value={inlineEdit.draft}
                    onChange={event => setInlineEdit({ field: 'title', draft: event.target.value })}
                    onKeyDown={event => {
                      if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                      else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                    }}
                    onBlur={commitEdit}/>
                : <strong className="text-card-title" title="点击编辑标题" onClick={() => startInline({ field: 'title', draft: card.title })}>
                    <CensoredText text={card.title} size={16}/>
                  </strong>)}
              {inlineEdit?.field === 'body'
                ? <textarea className="text-card-body text-card-body-inline" aria-label="编辑正文" autoFocus
                    rows={Math.min(12, Math.max(3, inlineEdit.draft.split('\n').length + 1))}
                    value={inlineEdit.draft}
                    onChange={event => setInlineEdit({ field: 'body', draft: event.target.value })}
                    onKeyDown={event => {
                      // 正文是多段的：Enter 换行，Ctrl/⌘+Enter 或失焦存回，Esc 丢弃。
                      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); commitEdit(); }
                      else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                    }}
                    onBlur={commitEdit}/>
                : <p className="text-card-body" title="点击编辑正文" onClick={() => startInline({ field: 'body', draft: card.body })}>
                    {card.body.trim() ? <CensoredText text={card.body} size={14}/> : <span className="comic-caption-placeholder">点击添加正文</span>}
                  </p>}
              <div className={`text-card-like${likers.length ? ' is-liked' : ''}`}>
                <span className="text-card-like-circle"><LikeGlyph size={36}/></span>
                {likers.length
                  ? <span className="text-card-like-text"><b>{likers.join('，')}</b>{' '}<b className="text-card-like-suffix">点赞了此帖</b></span>
                  : <b>点赞</b>}
              </div>
              {!liveHook.live.enabled && commentsPanel}
            </div>
          </div>
        </article>}
      </ComicWorkbench>
    </div>

    <Modal open={previews.length > 0} title="导出预览"
      subtitle={`${tool === 'image'
        ? `${croppedCount ? '含裁剪取景' : '完整画面'}${pictures.length > 1 ? ` · ${pictures.length} 张图层` : ''} · ${activePreview?.width ?? 0} × ${activePreview?.height ?? 0} px${activePreview ? ` · ${activePreview.label} · ${activePreview.fileName}` : ''}`
        : `只导出卡片本身 · ${activePreview?.width ?? 0} × ${activePreview?.height ?? 0} px${activePreview ? ` · ${activePreview.label} · ${activePreview.fileName}` : ''}`}${previews.length > 1 ? ` · 共 ${previews.length} 个版本` : ''}`}
      onClose={() => { setPreviews([]); setPreviewKey(null); }} size="md"
      footer={<>
        <button type="button" className="ghost" disabled={savingExport} onClick={() => { setPreviews([]); setPreviewKey(null); }}>关闭</button>
        <button type="button" className="primary" disabled={!previews.length || savingExport} onClick={() => void downloadPreviews()}><Download size={15}/>
          {savingExport ? '正在保存…' : previews.length > 1 ? `保存全部（${previews.length} 张 PNG）` : '保存 PNG'}</button>
      </>}>
      {previews.length > 1 && <div className="comic-export-tabs" role="tablist" aria-label="切换预览版本">
        {previews.map(item => <button key={item.key} type="button" role="tab" aria-selected={activePreview?.key === item.key}
          className={`comic-export-tab${activePreview?.key === item.key ? ' is-on' : ''}`}
          onClick={() => setPreviewKey(item.key)}>{item.label}</button>)}
      </div>}
      {activePreview && <div className={`comic-export-preview${tool === 'image' ? ' image-export' : ''}`}>
        <img src={activePreview.src} alt={`导出预览：${activePreview.label}`}/>
      </div>}
    </Modal>

    <ImageCropDialog open={cropTarget != null}
      title={tool === 'textcard' ? '裁剪配图' : '裁剪画面'}
      subtitle={cropTarget == null ? '' : tool === 'comic'
        ? `第 ${cropTarget + 1} 张 · 只显示框内画面，原图保留可随时撤销`
        : tool === 'image'
          ? `${pictures.length > 1 ? `第 ${cropTarget + 1} 层` : '当前画面'} · 只改取景框：原图保留可撤销，画布不动、摆放框按比例收紧不拉伸`
          : '只显示框内取景，原图保留可随时撤销'}
      src={cropping ? cropping.src : ''} crop={cropping?.crop ?? null}
      onCancel={() => setCropTarget(null)} onApply={rect => void applyCropAt(rect)}/>

    <ImageCropDialog open={Boolean(avatarCrop)} circular
      title={avatarCrop ? `裁剪${avatarCrop.label}` : '裁剪头像'}
      subtitle="拖动圆形取景框移动，拖四角缩放；头像按 1:1 裁切，预览与导出都是圆形"
      src={avatarCrop?.src || ''}
      onCancel={() => setAvatarCrop(null)} onApply={rect => void applyAvatarCrop(rect)}/>

    <ContextMenu open={Boolean(thumbMenu.menu)} x={thumbMenu.menu?.x ?? 0} y={thumbMenu.menu?.y ?? 0}
      items={[{ key: 'folder', label: '打开所在文件夹' }]}
      onPick={thumbMenu.pick} onClose={thumbMenu.close} />
  </div>;
}
