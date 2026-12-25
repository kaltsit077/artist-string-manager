import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Crop, Download, ImagePlus, Pencil, RotateCcw, Trash2, X } from 'lucide-react';
import {
  CARD_WIDTH, FRAME_FADE_H, FRAME_H_MAX, FRAME_H_MIN, TEXT_CARD_IMAGE,
  cardScene, comicAvatarSize, comicFrameHeight, comicGap, likerNames, loadImage,
  renderComicCard, renderImageScene, renderTextCard, textCardScene,
  type ComicCardData, type ComicPicture, type ExportExclude
} from './render';
import { moveItem, RowDragHandle, useRowDrag } from '../ui/useRowDrag';
import { TextLayerPanel, useTextLayers } from './TextLayers';
import { CommentInlineEditor } from './CommentEditor';
import { BrushMarksPanel, brushWidthOf, useBrushMarks } from './MosaicBrush';
import { LiveOverlayPanel, useLiveOverlay } from './LiveOverlay';
import { CanvasStage } from './CanvasStage';
import { ImageCropDialog } from './ImageCropDialog';
import { PositionSliders, ScaleSlider, ScaleStepper } from './PictureControls';
import { StageZoomControls, useStageView } from './StageView';
import { ComicWorkbench, type WorkbenchTab } from './Workbench';
import { HistoryList } from './HistoryList';
import { SCALE_DEFAULT, clampPosition, clampScale, type CropRect } from '../../lib/image-edit';
import { createScene, pictureRects, clampOverlayWidth, DEFAULT_OVERLAY, type ImagePanPatch, type PictureOverlay } from './scene';
import { CensoredText } from './CensoredText';
import { LikeGlyph } from './LikeGlyph';
import { LikerField, PersonField, type ComicPerson } from './PersonField';
import { applyCrop as sharedApplyCrop, undoCrop, isCropped } from './usePictureEditor';
import { ContextMenu, Modal } from '../ui/Modal';
import { SearchSelect } from '../ui/SearchSelect';
import { NumberInput } from '../ui/NumberInput';
import {
  useComicPeople, useComicHistory, useHistoryThumbMenu, useComicDrop,
  readImage, blobToDataUrl, downloadUrl, historyImageDataUrl
} from './useComicShared';
import type { ComicPreview } from './useComicShared';
import { ComicLayoutEditor } from './ComicLayoutEditor';
import { transformFromBox, type PictureTransform } from './picture-transform';
import './comic.css';

/**
 * 图片创作 = 一个工作台（左素材 · 中模板 · 右属性与导出）。
 * 三套模板（漫画动态卡片 / 图片工具 / 文字卡片）只换中间画板与各自的专属设置；
 * 已上传图片、文字图层、打码、直播、导出文件名与序号共用同一份状态，切换模板不丢。
 */

type Tool = 'comic' | 'image' | 'textcard';
type StitchedPicture = ComicPicture & { uid: string; historyFile?: string };
const newPicture = (src: string, overlay?: PictureOverlay, historyFile?: string): StitchedPicture => ({
  src, uid: crypto.randomUUID(),
  ...(overlay ? { overlay } : {}),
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

/** 预览里一次只开一个就地编辑：字段决定写回位置，评论相关的带下标。 */
type InlineEdit =
  | { field: 'title'; draft: string }
  | { field: 'body'; draft: string }
  | { field: 'publisherName'; draft: string }
  | { field: 'commentName'; index: number; draft: string }
  | { field: 'commentText'; index: number; draft: string }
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
  // ===== 共用状态（三模板同一份） =====
  const [tool, setTool] = useState<Tool>('comic');
  const [layoutEditor, setLayoutEditor] = useState(false);
  /** 普通模板共用一份图层，自由拼接另持一份独立图层：开关只切换操作哪一份，互不写入、互不覆盖。 */
  const [pictures, setPictures] = useState<StitchedPicture[]>([]);
  const [freePictures, setFreePictures] = useState<StitchedPicture[]>([]);
  const [freeLayout, setFreeLayout] = useState(true);
  const [snapPictures, setSnapPictures] = useState(true);
  const [freeIndex, setFreeIndex] = useState(0);
  const activePictures = freeLayout ? freePictures : pictures;
  const setActivePictures = freeLayout ? setFreePictures : setPictures;
  const [freeCanvasSize, setFreeCanvasSize] = useState<{ w: number; h: number } | null>(null);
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
  /** 导出时可多选排除图片上的文字图层与打码；只影响导出渲染，不改动编辑态。 */
  const [exportExclude, setExportExclude] = useState<ExportExclude>({ text: false, marks: false });
  const toggleExportExclude = (key: 'text' | 'marks') =>
    setExportExclude(prev => ({ ...prev, [key]: !prev[key] }));
  const exportExcludeLabel = [exportExclude.text ? '不带文字' : '', exportExclude.marks ? '不带打码' : ''].filter(Boolean).join('、');
  const [preview, setPreview] = useState<ComicPreview | null>(null);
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

  // ===== 漫画动态卡片：模板专属状态 =====
  const [card, setCard] = useState<ComicCardState>(initialCard);
  /** 预览区就地编辑：标题 / 正文 / 发布者名 / 评论者名 / 评论文字，同一时间只开一个。 */
  const [inlineEdit, setInlineEdit] = useState<InlineEdit>(null);
  const cancelEdit = useRef(false);
  /** 预览底部直接写新评论：null 表示收起，字符串表示正在输入。 */
  const [commentDraft, setCommentDraft] = useState<string | null>(null);
  const cancelComment = useRef(false);
  /** 卡片评论的就地编辑条：哪一条展开着（null = 收起）。 */
  const [commentEdit, setCommentEdit] = useState<number | null>(null);
  const [historyTarget, setHistoryTarget] = useState<{ kind: 'main' | 'publisher' | 'comment'; index?: number }>({ kind: 'main' });
  const [batch, setBatch] = useState<string[]>([]);

  // ===== 图片工具：模板专属状态 =====
  const [imageScale, setImageScale] = useState(SCALE_DEFAULT);
  const [imagePos, setImagePos] = useState({ x: 50, y: 50 });
  const [direction, setDirection] = useState<'vertical' | 'horizontal'>('vertical');
  /** 多图合成方式：默认覆盖叠加（第 1 张铺底，其余截取一部分盖上去）；可切回并排拼接（竖排 / 横排）。 */
  const [compose, setCompose] = useState<'overlay' | 'stitch'>('overlay');
  const [imageGap, setImageGap] = useState(0);
  /** 每张图当前的像素尺寸（按 srcKey 重量的），用来算拼好后的画布大小。 */
  const [sizes, setSizes] = useState<Array<{ w: number; h: number }>>([]);
  /** 发送到卡片要现成成像，大图解码需要几百毫秒：按钮上给出进度，避免连点与「没反应」。 */
  const [sending, setSending] = useState<'comic' | 'textcard' | ''>('');
  /** 图片工具「添加」状态：默认关——点历史图 / 导入图片都整张替换；按下「添加」后才追加（叠加 / 拼接），历史图再点可移出。 */
  const [addMode, setAddMode] = useState(false);

  // ===== 文字卡片：模板专属状态 =====
  const [textAvatar, setTextAvatar] = useState('');
  const [textUsername, setTextUsername] = useState('');
  const [textBody, setTextBody] = useState('在这里写下文字内容……');
  /** 点赞者：空 = 未点赞，有名字 = 「甲，乙，丙 点赞了此帖」。 */
  const [textLikedBy, setTextLikedBy] = useState<string[]>([]);
  const [textFit, setTextFit] = useState<'cover' | 'contain'>('cover');
  const [textScale, setTextScale] = useState(SCALE_DEFAULT);
  const [textPos, setTextPos] = useState({ x: 50, y: 50 });
  const [textHistoryTarget, setTextHistoryTarget] = useState<'main' | 'publisher'>('main');
  /** 预览里就地改正文：Enter 换行、Ctrl/⌘+Enter 或失焦存回、Esc 丢弃。 */
  const [bodyDraft, setBodyDraft] = useState<string | null>(null);
  const cancelBody = useRef(false);

  // ===== 共用派生：三套 Scene 与历史图标 =====
  const comicScene = useMemo(() => cardScene({
    ...card, freeLayout, images: activePictures, textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live
  }), [card, activePictures, freeLayout, textLayers.layers, marksHook.marks, liveHook.live]);

  /** 图片 src 可能很长：按长度 + 尾部做短签名，偏移滑杆拖动时不触发重新解码。 */
  const srcKey = activePictures.map(picture => `${picture.src.length}:${picture.src.slice(-40)}`).join('|');
  useEffect(() => {
    let alive = true;
    if (!activePictures.length) { setSizes([]); return; }
    void Promise.all(activePictures.map(async picture => {
      const im = await loadImage(picture.src);
      return im ? { w: im.naturalWidth, h: im.naturalHeight } : { w: 0, h: 0 };
    })).then(next => { if (alive) setSizes(next); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcKey]);

  /** 图片工具画布尺寸：单张或覆盖叠加 = 底图像素；并排拼接时竖排统一宽、横排统一高，再累加间距。 */
  const imageCanvas = useMemo(() => {
    if (!activePictures.length || sizes.length !== activePictures.length) return null;
    if (sizes.some(size => !size.w || !size.h)) return null;
    if (freeLayout) return freeCanvasSize || { w: sizes[0].w, h: sizes[0].h };
    if (activePictures.length === 1 || compose === 'overlay') return { w: sizes[0].w, h: sizes[0].h };
    const g = comicGap(imageGap);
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
  }, [activePictures.length, sizes, direction, imageGap, compose, freeLayout, freeCanvasSize]);
  const imageReady = Boolean(imageCanvas);

  const imageScene = useMemo(() => imageCanvas ? createScene({
    width: imageCanvas.w,
    height: imageCanvas.h,
    freeLayout,
    pictures: activePictures.map(picture => ({ src: picture.src, offsetX: picture.offsetX, offsetY: picture.offsetY, overlay: picture.overlay, transform: picture.transform })),
    texts: textLayers.layers,
    marks: marksHook.marks,
    live: liveHook.live,
    fit: 'cover', scale: imageScale, x: imagePos.x, y: imagePos.y,
    gap: comicGap(imageGap), direction, compose
  }) : null, [imageCanvas, activePictures, freeLayout, textLayers.layers, marksHook.marks, liveHook.live, imageScale, imagePos.x, imagePos.y, imageGap, direction, compose]);

  /** 改画布尺寸时只改取景范围：先把各图层当前像素框按新画布重算百分比，图片不跟着缩放或拉伸。 */
  const changeFreeCanvas = (next: { w: number; h: number } | null) => {
    if (!imageCanvas || !imageScene || !sizes[0]) return;
    const target = next ?? { w: sizes[0].w, h: sizes[0].h };
    if (target.w === imageCanvas.w && target.h === imageCanvas.h) {
      setFreeCanvasSize(next);
      return;
    }
    const boxes = pictureRects(imageScene, sizes);
    setActivePictures(prev => prev.map((picture, index) => boxes[index]
      ? { ...picture, transform: transformFromBox(boxes[index], target.w, target.h, picture.transform?.rotate ?? 0) }
      : picture));
    setFreeCanvasSize(next);
  };

  const imageSceneData = (withLayers: boolean) => ({
    width: imageCanvas?.w ?? 0,
    height: imageCanvas?.h ?? 0,
    freeLayout,
    pictures: activePictures.map(picture => ({ src: picture.src, offsetX: picture.offsetX, offsetY: picture.offsetY, overlay: picture.overlay, transform: picture.transform })),
    scale: imageScale, x: imagePos.x, y: imagePos.y, gap: imageGap, direction, compose,
    textLayers: withLayers ? textLayers.layers : [],
    marks: withLayers ? marksHook.marks : [],
    live: withLayers ? liveHook.live : null
  });

  const textPicture = activePictures[0];
  const textImage = textPicture?.src ?? '';
  const textScene = useMemo(() => textCardScene({
    image: textImage, pictures: activePictures, freeLayout, fit: textFit, scale: textScale, x: textPos.x, y: textPos.y,
    textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live
  }), [textImage, activePictures, freeLayout, textFit, textScale, textPos.x, textPos.y, textLayers.layers, marksHook.marks, liveHook.live]);
  const textLikers = likerNames(textLikedBy);

  const croppedCount = activePictures.filter(isCropped).length;
  const cropping = cropTarget == null ? null : activePictures[cropTarget] ?? null;
  const exportReady = tool === 'comic' ? activePictures.length > 0 : tool === 'image' ? imageReady && activePictures.length > 0 : Boolean(textImage);
  /** 图片工具历史缩略图上标出已在画面里的文件（按当前图片顺序）。 */
  const addedHistoryFiles = useMemo(() => {
    const files: string[] = [];
    for (const picture of activePictures) {
      if (picture.historyFile && !files.includes(picture.historyFile)) files.push(picture.historyFile);
    }
    return files;
  }, [activePictures]);

  // ===== 共用：选中、裁剪与图片列表操作 =====
  const selectText = (id: string | null) => {
    textLayers.select(id);
    if (id) setSelectedImage(false);
  };
  const selectImage = (value: boolean) => {
    setSelectedImage(value);
    if (value) textLayers.select(null);
  };

  const resetImageTransform = () => {
    setImageScale(SCALE_DEFAULT);
    setImagePos({ x: 50, y: 50 });
  };
  const setImageScaleValue = (value: number) => setImageScale(clampScale(value));
  const setImagePosition = (patch: Partial<{ x: number; y: number }>) => {
    setImagePos(value => ({
      x: clampPosition(patch.x ?? value.x),
      y: clampPosition(patch.y ?? value.y)
    }));
  };
  const resetImageView = () => {
    resetImageTransform();
    setActivePictures(prev => prev.map(item => ({ ...item, offsetX: 50, offsetY: 50 })));
  };
  const resetTextTransform = () => {
    setTextFit('cover');
    setTextScale(SCALE_DEFAULT);
    setTextPos({ x: 50, y: 50 });
  };

  const movePicture = (index: number, delta: -1 | 1) => {
    if (freeLayout) setFreeIndex(Math.max(0, Math.min(activePictures.length - 1, index + delta)));
    setActivePictures(prev => {
      const to = index + delta;
      if (to < 0 || to >= prev.length) return prev;
      return moveItem(prev, index, to);
    });
    if (tool === 'image') resetImageTransform();
  };
  const removePicture = (index: number) => {
    if (freeLayout) setFreeIndex(current => current === index ? Math.max(0, index - 1) : current > index ? current - 1 : current);
    setActivePictures(prev => prev.filter((_, i) => i !== index));
    if (tool === 'image') {
      resetImageTransform();
      setSelectedImage(false);
    }
  };
  const imageDrag = useRowDrag((from, to) => {
    setActivePictures(prev => moveItem(prev, from, to));
    if (tool === 'image') resetImageTransform();
  });

  const applyCropAt = async (rect: CropRect) => {
    const index = cropTarget;
    if (index == null) return;
    const picture = activePictures[index];
    if (!picture) return;
    const next = await sharedApplyCrop(picture, rect);
    // 保留该图原有的 uid / 覆盖层落点 / 拼接偏移，只换 src、original、crop。
    setActivePictures(prev => prev.map((item, i) => (i === index ? { ...item, ...next, uid: item.uid } : item)));
    setCropTarget(null);
    setSelectedImage(false);
    if (tool === 'image') resetImageTransform();
  };
  const undoAllCrop = () => {
    setActivePictures(prev => prev.map(item => (isCropped(item) ? { ...undoCrop(item), uid: item.uid } : item)));
    if (tool === 'image') resetImageTransform();
  };

  // ===== 图片工具：放入画面的唯一入口（本地导入 / 生成历史共用） =====
  /** 整张替换：只留这一张，合成方式归位到覆盖叠加。默认行为。 */
  const replaceImagePicture = (data: string, historyFile?: string) => {
    setActivePictures([newPicture(data, undefined, historyFile)]);
    setCompose('overlay');
    setCropTarget(null);
    setSelectedImage(false);
    resetImageTransform();
  };
  /** 追加到画面：按当前合成方式叠加或拼接；已在画面里的历史图不重复加。 */
  const appendImagePicture = (data: string, historyFile?: string) => {
    setActivePictures(prev => {
      if (!prev.length) return [newPicture(data, undefined, historyFile)];
      if (historyFile && prev.some(picture => picture.historyFile === historyFile)) return prev;
      if (compose === 'stitch') return [...prev, newPicture(data, undefined, historyFile)];
      const step = Math.min(prev.length * 4, 24);
      return [...prev, newPicture(data, { x: 50 + step, y: 50 + step, w: DEFAULT_OVERLAY.w }, historyFile)];
    });
    setSelectedImage(false);
    resetImageTransform();
  };
  /** 按「添加」开关决定替换还是追加；本地导入与生成历史两个入口都走这里，行为一致。 */
  const placeImagePicture = (data: string, historyFile?: string) => {
    if (addMode) appendImagePicture(data, historyFile);
    else replaceImagePicture(data, historyFile);
  };

  // ===== 共用：导入 / 拖入（按当前模板走各自语义） =====
  const uploadFiles = async (files: File[]) => {
    if (!files.length) return;
    if (freeLayout) {
      const list = (await Promise.all(files.map(readImage))).filter(Boolean);
      setActivePictures(prev => [...prev, ...list.map(src => newPicture(src))]);
      return;
    }
    if (tool === 'comic') {
      const list = (await Promise.all(files.map(readImage))).filter((data): data is string => Boolean(data));
      if (!list.length) return;
      const before = activePictures.length;
      setActivePictures(prev => [...prev, ...list.map(src => newPicture(src))]);
      // 从单图（或空）变多图时把缩放归到 1×：拼接宽度正好等于图片框，两侧不会被裁掉。
      if (before <= 1 && before + list.length > 1) setCard(value => ({ ...value, scale: 1 }));
      return;
    }
    const data = await readImage(files[0]);
    if (!data) return;
    if (tool === 'image') {
      placeImagePicture(data);
      return;
    }
    setActivePictures([newPicture(data)]);
    resetTextTransform();
    marksHook.clear();
    textLayers.setEditingId(null);
    setSelectedImage(false);
  };

  // ===== 图片工具：生成历史点击（与本地导入共用 placeImagePicture） =====
  const pickImageHistory = (file: string) => {
    if (freeLayout) {
      if (activePictures.some(p => p.historyFile === file)) {
        setActivePictures(prev => prev.filter(p => p.historyFile !== file));
      } else {
        void historyImageDataUrl(file).then(data => { if (data) setActivePictures(prev => [...prev, newPicture(data, undefined, file)]); });
      }
      return;
    }
    // 添加开启时，再点已在画面里的历史图 = 移出；未开启时点图一律整张替换，不做移出。
    if (addMode && activePictures.some(picture => picture.historyFile === file)) {
      setActivePictures(prev => prev.filter(picture => picture.historyFile !== file));
      return;
    }
    void (async () => {
      const data = await historyImageDataUrl(file);
      if (data) placeImagePicture(data, file);
    })();
  };

  const dropHistoryAvatar = async (file: string, apply: (avatar: string) => void) => {
    const data = await historyImageDataUrl(file);
    if (data) apply(data);
  };

  // ===== 漫画动态卡片：数据与动作 =====
  const patchCard = (next: Partial<ComicCardState>) => setCard(value => ({ ...value, ...next }));

  const applyCommenter = (i: number, person: ComicPerson) => {
    const name = person.name.trim();
    if (!name) return;
    patchComments(list => {
      const from = (list[i]?.username || '').trim();
      return list.map((item, n) => {
        const next = n === i ? { ...item, username: name, avatar: person.avatar } : item;
        return from && from !== name && next.replyTo === from ? { ...next, replyTo: name } : next;
      });
    });
    upsertPerson(person);
  };
  /** 换头像只有这一条路径：点击头像、拖入图片、从生成历史选都走这里，顺带更新人物预设。 */
  const setPublisherAvatar = (avatar: string) => {
    patchCard({ avatar });
    if (card.username.trim()) upsertPerson({ name: card.username.trim(), avatar });
  };
  const setCommentAvatar = (i: number, avatar: string) => {
    const name = (card.comments[i]?.username || '').trim();
    patchComment(i, { avatar });
    if (name) upsertPerson({ name, avatar });
  };
  const openAvatarCrop = (raw: string, commit: (avatar: string) => void, label: string) => {
    if (raw) setAvatarCrop({ src: raw, label, commit });
  };
  const cropPublisherAvatar = (raw: string) => openAvatarCrop(raw, setPublisherAvatar, '发布者头像');
  const cropCommentAvatar = (i: number, raw: string) => openAvatarCrop(raw, avatar => setCommentAvatar(i, avatar), '评论者头像');
  const cropTextAvatar = (raw: string) => openAvatarCrop(raw, setTextAvatar, '发布者头像');
  const applyAvatarCrop = async (rect: CropRect) => {
    if (!avatarCrop) return;
    // 复用图片编辑唯一的裁剪渲染：按 1:1 方形裁成新图，预览与导出各自再按圆形裁切。
    const cropped = await sharedApplyCrop({ src: avatarCrop.src }, rect);
    avatarCrop.commit(cropped.src);
    setAvatarCrop(null);
  };
  const chooseComicHistoryImage = async (file: string) => {
    const data = await historyImageDataUrl(file);
    if (!data) return;
    if (historyTarget.kind === 'main') setActivePictures(prev => [...prev, newPicture(data, undefined, file)]);
    else if (historyTarget.kind === 'publisher') { cropPublisherAvatar(data); setHistoryTarget({ kind: 'main' }); }
    else if (historyTarget.index != null) { cropCommentAvatar(historyTarget.index, data); setHistoryTarget({ kind: 'main' }); }
  };
  const openHistory = (target: typeof historyTarget) => setHistoryTarget(target);
  const historyTargetLabel = historyTarget.kind === 'main' ? '漫画主图' : historyTarget.kind === 'publisher' ? '发布者头像' : '评论者头像';

  /** 按内容定高：拼接总高由场景自己算（宽度 × 各图比例 + 间距），不再依赖预览里的 DOM 实测。 */
  const fitFrame = async () => {
    if (activePictures.length < 2) return;
    const pictureSizes = await Promise.all(activePictures.map(async picture => {
      const im = await loadImage(picture.src);
      return im ? { w: im.naturalWidth, h: im.naturalHeight } : null;
    }));
    const width = CARD_WIDTH * Math.max(0.01, card.scale || 1);
    const heights = pictureSizes.map(size => (size && size.w ? width * size.h / size.w : width * 0.75));
    const total = heights.reduce((sum, value) => sum + value, 0) + Math.max(0, comicGap(card.gap)) * (activePictures.length - 1);
    patchCard({ frameH: comicFrameHeight(Math.round(total)), y: 0 });
  };
  /** 人物改名：卡片上的发布者、点赞者、评论者与「回复 @某某」一起换；
   *  人物预设本身交给共享规则（去空格、跨工具同步），这里只管卡片内的引用。 */
  const renameComicPerson = (from: string, to: string) => {
    const name = to.trim();
    if (!name || from === name) return;
    renameSavedPerson(from, name);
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
  const buildComicCard = (images: ComicPicture[] = activePictures, factor = multiplier, exclude = exportExclude) => renderComicCard({
    ...card, freeLayout, images, textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live
  }, factor, exclude);
  /** 评论统一从这里改：全部走 setCard 的函数式更新，连续操作不会互相覆盖。 */
  const patchComments = (update: (list: ComicCardData['comments']) => ComicCardData['comments']) =>
    setCard(value => ({ ...value, comments: update(value.comments) }));
  /** 评论者显示名：没填名字时统一按「读者」处理，回复引用也用同一个名字。 */
  const commenterName = (comment?: ComicCardData['comments'][number]) => (comment?.username || '').trim() || '读者';

  const addComment = (text?: string) =>
    patchComments(list => [...list, { avatar: '', username: '', text: (text ?? '').trim() || '评论内容' }]);
  /** 回复会插在父评论后面、同组回复的末尾；这里先算出落点，插入后直接把编辑条挪到新回复上。 */
  const replyTarget = (i: number) => {
    const parent = card.comments[i];
    if (!parent) return i + 1;
    const replyTo = commenterName(parent);
    let at = i + 1;
    while (at < card.comments.length && card.comments[at].replyTo === replyTo) at++;
    return at;
  };
  /** 回复挂在父评论下面：紧跟上一条同目标的回复，保持层级成组。 */
  const addReply = (i: number) => patchComments(list => {
    const parent = list[i];
    if (!parent) return list;
    const replyTo = commenterName(parent);
    let at = i + 1;
    while (at < list.length && list[at].replyTo === replyTo) at++;
    const comments = [...list];
    comments.splice(at, 0, { avatar: '', username: '', text: '回复内容', replyTo });
    return comments;
  });
  /** 删评论连带删掉它下面的回复，避免留下没有对象的「回复 @某某」。 */
  const removeComment = (i: number) => patchComments(list => {
    if (!list[i]) return list;
    const name = commenterName(list[i]);
    const comments = [...list];
    comments.splice(i, 1);
    while (i < comments.length && comments[i].replyTo === name) comments.splice(i, 1);
    return comments;
  });
  const patchComment = (i: number, next: Partial<ComicCardData['comments'][number]>) =>
    patchComments(list => list.map((item, n) => (n === i ? { ...item, ...next } : item)));
  /** 展开某条评论的就地编辑条：同一条若正在原位改文字，先收掉，避免两个输入框同时改一个字段。 */
  const openCommentEdit = (i: number) => {
    if (inlineEdit && 'index' in inlineEdit && inlineEdit.index === i) setInlineEdit(null);
    setCommentEdit(i);
  };

  /** 就地改评论者名字：所有「回复 @旧名」一起改，回复不会指向一个已经不存在的名字。 */
  const renameCommenter = (index: number, name: string) => {
    const next = name.trim();
    const from = commenterName(card.comments[index]);
    if (!next || next === from) return;
    patchComments(list => list.map((item, n) => {
      const patched = n === index ? { ...item, username: next } : item;
      return patched.replyTo === from ? { ...patched, replyTo: next } : patched;
    }));
    upsertPerson({ name: next, avatar: card.comments[index]?.avatar || '' });
  };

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
    } else if (edit.field === 'commentName') {
      renameCommenter(edit.index, edit.draft);
    } else if (card.comments[edit.index]?.text !== edit.draft) {
      patchComment(edit.index, { text: edit.draft });
    }
    setInlineEdit(null);
  };
  /** 底部新评论：回车保存，失焦也保存，Esc 丢弃；空白内容不落卡片。 */
  const commitComment = () => {
    const text = (commentDraft || '').trim();
    setCommentDraft(null);
    if (text) addComment(text);
  };
  const startInline = (next: NonNullable<typeof inlineEdit>) => { cancelEdit.current = false; setInlineEdit(next); };
  const patchText = textLayers.patch;
  const editText = (id: string, text: string) => textLayers.patch(id, { text });
  /** 点赞两态由这个列表决定：空 = 未点赞，有名字 = 「甲，乙，丙 点赞了此帖」。 */
  const likers = likerNames(card.likedBy);

  // ===== 文字卡片：数据与动作 =====
  const chooseTextHistoryImage = async (file: string) => {
    const data = await historyImageDataUrl(file);
    if (!data) return;
    if (textHistoryTarget === 'main') {
      if (freeLayout) {
        setActivePictures(prev => prev.some(p => p.historyFile === file)
          ? prev.filter(p => p.historyFile !== file) : [...prev, newPicture(data, undefined, file)]);
        return;
      }
      setActivePictures(prev => (prev.length ? [newPicture(data, undefined, file), ...prev.slice(1)] : [newPicture(data, undefined, file)]));
      resetTextTransform();
      marksHook.clear();
      textLayers.setEditingId(null);
      setSelectedImage(false);
    } else {
      cropTextAvatar(data);
      setTextHistoryTarget('main');
    }
  };
  const applyTextPerson = (person: ComicPerson) => {
    setTextUsername(person.name);
    setTextAvatar(person.avatar);
    upsertPerson(person);
  };
  /** 改名要同时更新卡片上的名字与点赞名单，再用共享规则改人物库。 */
  const renameTextPerson = (from: string, to: string) => {
    const oldName = from.trim();
    const nextName = to.trim();
    if (!oldName || !nextName || oldName === nextName) return;
    setTextUsername(name => (name === oldName ? nextName : name));
    setTextLikedBy(names => names.map(name => (name === oldName ? nextName : name)));
    renameSavedPerson(oldName, nextName);
  };

  // ===== 图片工具：合成与发送 =====
  const sendTo = async (target: 'comic' | 'textcard') => {
    if (!imageCanvas || !activePictures.length || sending) return;
    if (freeLayout) {
      setTool(target);
      setCropTarget(null);
      setSelectedImage(false);
      return;
    }
    setSending(target);
    try {
      // 只发当前画面：图层留在这边，进卡片后由同一套编辑器再加，避免文字被烤成像素。
      const { blob } = await renderImageScene(imageSceneData(false), 1);
      const data = await blobToDataUrl(blob);
      if (target === 'comic') {
        const before = activePictures.length;
        setActivePictures(prev => [...prev, newPicture(data)]);
        if (before <= 1) setCard(value => ({ ...value, scale: 1 }));
        setTool('comic');
      } else {
        setActivePictures([newPicture(data)]);
        resetTextTransform();
        marksHook.clear();
        textLayers.setEditingId(null);
        setSelectedImage(false);
        setTool('textcard');
      }
      setCropTarget(null);
    } finally {
      setSending('');
    }
  };
  const axisLabel = direction === 'horizontal' ? '上下' : '左右';
  const axisValue = (picture: StitchedPicture) => Math.round((direction === 'horizontal' ? picture.offsetY : picture.offsetX) ?? 50);

  // ===== 共用：导出预览与下载（三个模板同一套命名与序号） =====
  const openPreview = async () => {
    if (!exportReady) return;
    const base = cleanExportBase(exportNaming.base);
    const seq = seqDraft !== null ? Math.max(1, Math.floor(Number(seqDraft) || 1)) : exportNaming.seq;
    if (seqDraft !== null) setSeqDraft(null);
    if (base !== exportNaming.base || seq !== exportNaming.seq) patchExportNaming({ base, seq });
    const fileName = exportFileNameOf({ base, seq });
    let rendered: { blob: Blob; width: number; height: number };
    if (tool === 'comic') {
      rendered = await buildComicCard(activePictures, multiplier, exportExclude);
    } else if (tool === 'image') {
      rendered = await renderImageScene(imageSceneData(true), multiplier, exportExclude);
    } else {
      rendered = await renderTextCard({
        image: textImage, pictures: activePictures, freeLayout, fit: textFit, scale: textScale, x: textPos.x, y: textPos.y,
        textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live,
        avatar: textAvatar, username: textUsername, body: textBody, likedBy: textLikers
      }, multiplier, exportExclude);
    }
    setPreview({ src: await blobToDataUrl(rendered.blob), blob: rendered.blob, fileName, width: rendered.width, height: rendered.height });
  };
  const downloadPreview = () => {
    if (!preview) return;
    const url = URL.createObjectURL(preview.blob);
    downloadUrl(url, preview.fileName);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    advanceExportSeq();
  };
  /** 漫画卡「批量合成」：逐张按当前文件名与序号导出，每张实际下载后序号加一。 */
  const exportBatch = async () => {
    if (!batch.length) return;
    const base = cleanExportBase(exportNaming.base);
    let seq = seqDraft !== null ? Math.max(1, Math.floor(Number(seqDraft) || 1)) : exportNaming.seq;
    setSeqDraft(null);
    if (base !== exportNaming.base) patchExportNaming({ base });
    for (let i = 0; i < batch.length; i++) {
      const { blob } = await buildComicCard([{ src: batch[i] }], multiplier, exportExclude);
      const url = URL.createObjectURL(blob);
      downloadUrl(url, exportFileNameOf({ base, seq }));
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      seq += 1;
      setExportNaming({ base, seq });
      saveExportNaming({ base, seq });
      await new Promise(resolve => setTimeout(resolve, 180));
    }
  };

  // ===== 切换模板只换中间画板，其余共用状态与面板保持 =====
  const switchTool = (next: Tool) => {
    setLayoutEditor(false);
    if (next === tool) return;
    setTool(next);
    setCropTarget(null);
    setSelectedImage(false);
    textLayers.setEditingId(null);
  };

  const uploadDropId = tool === 'comic' ? 'main' : 'upload';
  const uploadTitle = freeLayout ? '导入图片图层，可多选追加' : tool === 'comic'
    ? '上传漫画图片，可多选追加'
    : tool === 'image'
      ? (addMode ? '导入一张图片，追加到当前画面（叠加 / 拼接）' : '导入一张图片，整张替换当前画面')
      : '上传 / 更换文字卡片配图';
  const uploadMain = freeLayout ? '添加图片图层' : tool === 'comic'
    ? (activePictures.length ? `已选 ${activePictures.length} 张 · 点击追加` : '上传漫画图片')
    : tool === 'image'
      ? '导入图片'
      : (textImage ? '更换图片' : '上传图片');
  const uploadHint = freeLayout ? '可多选，也可拖入画布；每张图片独立调整' : tool === 'comic'
    ? '可多选，按顺序拼接；也可直接拖入预览'
    : tool === 'image'
      ? (addMode ? '追加到当前画面（叠加 / 拼接）' : (activePictures.length ? '整张替换当前画面' : '选一张图，或直接拖入画布'))
      : '左图右文，图片按封面裁切；可拖入';

  const textPanel = <TextLayerPanel
    layers={textLayers.layers}
    selectedId={textLayers.selectedId}
    onSelect={selectText}
    onPatch={tool === 'comic' ? patchText : textLayers.patch}
    onDuplicate={textLayers.duplicate}
    onRemove={textLayers.remove}
    onAdd={tool === 'comic'
      ? () => textLayers.add(CARD_WIDTH)
      : tool === 'image'
        ? () => textLayers.add(imageCanvas?.w || 840)
        : () => textLayers.add(TEXT_CARD_IMAGE.w)}
    addDisabled={tool === 'comic' ? undefined : tool === 'image' ? !imageReady : !textImage}
    emptyHint={tool === 'comic'
      ? '添加文字后，可直接在卡片上拖动定位，拖四角缩放、拖上方圆点旋转。'
      : tool === 'image'
        ? (imageReady
            ? '还没有文字图层，点右上角「添加文字」；文字可直接在画面上拖动 / 缩放 / 旋转。'
            : '导入图片后可以添加文字（竖排、描边、旋转均可直接在画面上操作）。')
        : (textImage
            ? '还没有文字图层，点右上角「添加文字」；文字可直接在配图上拖动 / 缩放 / 旋转。'
            : '上传配图后可以添加图上文字（竖排、描边、旋转均可直接在画面上操作）。')}
    optionsHint={tool === 'comic' ? '可直接在卡片上拖动' : '可直接在画面上拖动'}
  />;

  const marksCanvasWidth = tool === 'comic' ? CARD_WIDTH : tool === 'image' ? (imageCanvas?.w ?? 0) : TEXT_CARD_IMAGE.w;
  const marksDisabled = tool === 'comic' ? !activePictures.length : tool === 'image' ? !imageReady : !textImage;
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

  const activeScene = tool === 'comic' ? comicScene : tool === 'textcard' ? textScene : imageScene;
  // 自由拼接的变换初值从同一份几何算，左栏数值与画布拖动共用一套换算。
  const freeBoxes = useMemo(() => freeLayout && activeScene
    ? pictureRects(activeScene, sizes) : [], [freeLayout, activeScene, sizes]);
  const transformPicture = (index: number, transform: PictureTransform) => {
    setActivePictures(prev => prev.map((p, i) => i === index ? { ...p, transform } : p));
  };
  const freeStageProps = freeLayout ? {
    onTransformPicture: transformPicture, snapPictures, selectedPictureIndex: freeIndex,
    onSelectPictureIndex: setFreeIndex
  } : {};
  const tabs: WorkbenchTab[] = [
    {
      key: 'picture', label: '画面', content: tool === 'comic' ? <>
        <section className="comic-fields">
          <div className="comic-section-title">
            <h2>裁剪</h2>
            {activePictures.length === 1 && <button type="button" className="ghost small" onClick={() => setCropTarget(0)}><Crop size={14}/> 裁剪画面</button>}
            {croppedCount > 0 && <button type="button" className="ghost small" onClick={undoAllCrop}><RotateCcw size={14}/> 撤销裁剪</button>}
          </div>
          <p className="comic-hint">{activePictures.length > 1
            ? '多图拼接时每张图在左栏「已选图片」里单独裁剪；「撤销裁剪」会把所有裁过的图恢复成原图。'
            : '裁剪在弹窗里选范围；确认后卡片只保留框内画面，原图留住可随时撤销。'}</p>
        </section>
        <section className="comic-fields">
          <div className="comic-section-title"><h2>图片调整</h2></div>
          <div className="comic-inline">
            {activePictures.length <= 1 && <label>适配方式<select value={card.fit} onChange={e => patchCard({ fit: e.target.value as ComicCardData['fit'] })}><option value="cover">填满裁切</option><option value="contain">完整显示</option></select></label>}
            <ScaleSlider value={card.scale} onChange={next => patchCard({ scale: next })} disabled={!activePictures.length}/>
          </div>
          <div className="comic-inline">
            <label>图片显示高度 {comicFrameHeight(card.frameH)} px<input type="range" min={FRAME_H_MIN} max={FRAME_H_MAX} step="10" value={comicFrameHeight(card.frameH)} onChange={e => patchCard({ frameH: Number(e.target.value) })}/></label>
            {activePictures.length > 1 && <button type="button" className="ghost small" onClick={() => void fitFrame()}>按内容定高</button>}
          </div>
          {activePictures.length > 1 && <label>拼接间距 {comicGap(card.gap)} px<input type="range" min="0" max="24" step="1" value={comicGap(card.gap)} onChange={e => patchCard({ gap: Number(e.target.value) })}/></label>}
          <p className="comic-hint">{activePictures.length > 1
            ? `按第 1 → 第 ${activePictures.length} 张的顺序自上而下拼接；每张的左右位置在左栏图片列表里单独调，也可直接在预览上左右拖那张图。框高决定露出多少，垂直位置决定从哪一段看起。要裁单张，用列表里那张的裁剪按钮。`
            : croppedCount
              ? '这张图已裁剪：填满裁切/完整显示、缩放与位置都作用在裁剪后的画面上，「撤销裁剪」回到整张原图。'
              : '图片框就是卡片上的显示窗口：长图调高框（最高 6000 px）、再用垂直位置挑要露出的那一段；「裁剪画面」可直接框出只保留的那一块。'}</p>
          {activePictures.length <= 1 && <div className="comic-inline">
            <PositionSliders x={card.x} y={card.y}
              onChangeX={x => patchCard({ x })} onChangeY={y => patchCard({ y })} disabled={!activePictures.length}/>
          </div>}
          {activePictures.length > 1 && <label>垂直位置<input type="range" min="0" max="100" step="0.1" value={card.y} onChange={e => patchCard({ y: Number(e.target.value) })}/></label>}
        </section>
      </> : tool === 'image' ? <>
        <section className="comic-fields">
          <div className="comic-section-title">
            <h2>裁剪</h2>
            {activePictures.length === 1 && <button type="button" className="primary" disabled={!imageReady} onClick={() => setCropTarget(0)}><Crop size={15}/> 裁剪画面</button>}
            {croppedCount > 0 && <button type="button" className="ghost" onClick={undoAllCrop}><RotateCcw size={14}/> 撤销裁剪</button>}
          </div>
          <p className="comic-hint">{activePictures.length > 1
            ? '覆盖叠加时每张在左栏「已选图片」里单独裁剪：覆盖层只显示框内部分盖在底图上，原图留住可随时重裁或撤销；「撤销裁剪」会把所有裁过的图恢复成原图。'
            : '裁剪在弹窗里选范围（自由比例或预设比例）；确认后画布变为框内画面，原图始终留住可随时撤销，已有的文字 / 打码按画面比例跟着裁。'}</p>
        </section>
        <section className="comic-fields">
          <div className="comic-section-title"><h2>图片调整</h2></div>
          {freeLayout && imageCanvas && <div className="comic-inline">
            {(['w', 'h'] as const).map(key => <label key={key}>{key === 'w' ? '画布宽' : '画布高'}
              <NumberInput min={64} max={8192} value={imageCanvas[key]}
                onChange={value => changeFreeCanvas({ ...imageCanvas, [key]: Math.round(value) })}/></label>)}
            <button type="button" className="ghost small" onClick={() => changeFreeCanvas(null)}>恢复原图尺寸</button>
          </div>}
          {activePictures.length > 1 && <div className="comic-inline">
            <label>合成方式
              <select value={compose} onChange={e => {
                setCompose(e.target.value === 'stitch' ? 'stitch' : 'overlay');
                resetImageTransform();
              }}>
                <option value="overlay">覆盖叠加（一张盖在另一张上）</option>
                <option value="stitch">并排拼接（竖排 / 横排）</option>
              </select>
            </label>
          </div>}
          {activePictures.length > 1 && compose === 'stitch' && <div className="comic-inline">
            <label>拼接方向
              <select value={direction} onChange={e => {
                setDirection(e.target.value === 'horizontal' ? 'horizontal' : 'vertical');
                resetImageTransform();
              }}>
                <option value="vertical">竖排（自上而下）</option>
                <option value="horizontal">横排（自左向右）</option>
              </select>
            </label>
            <label>拼接间距 {comicGap(imageGap)} px
              <input type="range" min="0" max="24" step="1" value={comicGap(imageGap)} onChange={e => setImageGap(Number(e.target.value))}/>
            </label>
          </div>}
          <div className="comic-inline">
            <ScaleSlider value={imageScale} onChange={setImageScaleValue} disabled={!imageReady}/>
          </div>
          <div className="comic-inline">
            {activePictures.length <= 1 || compose === 'overlay'
              ? <PositionSliders x={imagePos.x} y={imagePos.y}
                  onChangeX={x => setImagePosition({ x })} onChangeY={y => setImagePosition({ y })} disabled={!imageReady}/>
              : direction === 'vertical'
                ? <label>垂直位置 {Math.round(imagePos.y)}%<input type="range" min="0" max="100" step="0.1" value={imagePos.y} onChange={e => setImagePosition({ y: Number(e.target.value) })}/></label>
                : <label>水平位置 {Math.round(imagePos.x)}%<input type="range" min="0" max="100" step="0.1" value={imagePos.x} onChange={e => setImagePosition({ x: Number(e.target.value) })}/></label>}
          </div>
          <p className="comic-hint">{activePictures.length > 1
            ? (compose === 'overlay'
                ? `第 1 张是底图铺满画布，其余 ${activePictures.length - 1} 张作为「覆盖层」叠在上面：每张可在左栏单独裁剪（只截取框内部分覆盖上来）、调「大小」滑杆，在画布上直接拖覆盖层改位置；缩放与位置滑杆作用于底图；导出与预览同一份。${addMode ? '「添加」已开：导入图片 / 点历史图会追加到画面' : '导入图片 / 点历史图会整张替换，只留一张'}。`
                : `第 1 → 第 ${activePictures.length} 张按顺序${direction === 'horizontal' ? '自左向右' : '自上而下'}拼接：画布随拼接结果自动变大；每张可在左栏单独裁剪、排序、删除与调${axisLabel}位置（也可直接在画布上拖那一张）；缩放与${direction === 'horizontal' ? '水平' : '垂直'}位置作用于整张拼接结果，导出与预览用同一份。${addMode ? '「添加」已开：导入图片 / 点历史图会追加到画面' : '导入图片 / 点历史图会整张替换，只留一张'}。`)
            : '缩放不锁档位（0.2×–8×）：滑杆、滚轮或拖画面四角连续缩放；拖动图片调整位置；导出与预览用同一份缩放和位置。默认只编辑这一张；导入图片 / 点左栏「生成历史」里的图片会整张替换当前画面，要叠加 / 拼接请打开「添加」。'}</p>
        </section>
      </> : <>
        <section className="comic-fields">
          <div className="comic-section-title"><h2>裁剪</h2></div>
          <div className="image-crop-actions">
            <button type="button" className="primary" disabled={!textImage} onClick={() => setCropTarget(0)}><Crop size={15}/> 裁剪配图</button>
            {textPicture?.original && <button type="button" className="ghost" onClick={undoAllCrop}><RotateCcw size={14}/> 撤销裁剪</button>}
          </div>
          <p className="comic-hint">裁剪在弹窗里选范围；应用后图框只显示框内画面，原图会被记住以支持撤销。</p>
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
          <p className="comic-hint">{textPicture?.original
            ? '已裁剪：图框只显示裁剪后的画面，适配 / 缩放 / 位置作用在裁剪后的画面上；撤销裁剪回到整张原图。'
            : '图框固定 556×372：可裁剪、自由缩放（0.2×–8×）与拖动定位；裁剪在弹窗里选范围，原图始终留住可撤销。'}</p>
        </section>
      </>
    },
    { key: 'text', label: '文字', content: textPanel },
    { key: 'marks', label: '打码', content: marksPanel },
    { key: 'live', label: '直播', content: livePanel },
    ...(tool !== 'image' ? [{
      key: 'content', label: '内容', content: tool === 'comic' ? <>
        <section className="comic-fields">
          <h2>动态内容</h2>
          <label>动态标题<input value={card.title} onChange={e => patchCard({ title: e.target.value })}/></label>
          <label>正文<textarea rows={3} value={card.body} onChange={e => patchCard({ body: e.target.value })}/></label>
          <p className="comic-hint">正文里用 ||文字|| 包住的内容会盖上一块马赛克，预览与导出同一套图样；图片上的打码用「打码」页签直接画。</p>
          <div className="comic-person-block">
            <h3>发布者</h3>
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
          <p className="comic-hint">评论在卡片里的评论区直接改：点某条评论右侧的铅笔（或它的头像），会在它下面展开一条紧凑编辑条，选人物、换头像、回复、删除都在这里；双击文字或名字仍是原位修改，底部「＋ 添加评论」写新评论。</p>
        </section>
        <section className="comic-fields">
          <h2>批量合成</h2>
          <label className={`comic-file-dropzone${drop.target === 'batch' ? ' is-drag-over' : ''}`} onDragOver={e => drop.over(e, 'batch')} onDragLeave={e => drop.leave(e, 'batch')} onDrop={e => void drop.drop(e, 'batch', async files => setBatch(await Promise.all(files.map(readImage))))}><span>{batch.length ? `已选择 ${batch.length} 张 · 点击更换或拖入图片` : '点击选择多张图片，或直接拖入多张'}</span><input type="file" accept="image/*" multiple onChange={async e => setBatch(await Promise.all(Array.from(e.target.files || []).map(readImage)))}/></label>
          <p className="comic-hint">{batch.length ? `已选择 ${batch.length} 张。批量导出会逐张下载 PNG。` : '使用同一套文字和评论，为多张漫画分别导出。'}</p>
          <button type="button" className="ghost" disabled={!batch.length} onClick={() => void exportBatch()}><Download size={15}/> 导出全部</button>
        </section>
      </> : <>
        <section className="comic-fields">
          <h2>发布者</h2>
          <div className="comic-person-block">
            <PersonField label="发布者" name={textUsername} avatar={textAvatar} presets={characters}
              onApply={applyTextPerson} onAvatar={cropTextAvatar}
              onHistoryFile={file => void dropHistoryAvatar(file, cropTextAvatar)}
              onRename={renameTextPerson} onRemove={removePerson}
              onPickHistory={() => setTextHistoryTarget('publisher')} />
          </div>
        </section>
        <section className="comic-fields">
          <h2>正文</h2>
          <label>文字内容<textarea rows={7} value={textBody} onChange={e => setTextBody(e.target.value)}/></label>
          <p className="comic-hint">正文按右栏宽度折行，文字多时卡片会跟着变高；也可直接在右侧预览里双击正文修改（Ctrl/⌘+Enter 保存）。用 ||文字|| 包住的内容会盖上一块马赛克。</p>
        </section>
        <section className="comic-fields">
          <h2>互动</h2>
          <label>点赞者（可多选）</label>
          <LikerField value={textLikers} presets={characters} onChange={setTextLikedBy} />
          <p className="comic-hint">{textLikers.length
            ? `卡片显示「${textLikers.join('，')} 点赞了此帖」：名字青色在前，末尾「点赞了此帖」加粗。`
            : '没选人时是灰色描边圆 +「点赞」；选中谁，卡片就写出谁。'}</p>
        </section>
      </> }] : [])
  ];

  const visibleTabs = tabs.filter(tab => !freeLayout || tab.key !== 'picture');
  const templateToolbar = tool === 'comic' ? <>
    <ScaleStepper value={card.scale} disabled={!activePictures.length}
      onChange={next => patchCard({ scale: next })}
      onReset={() => {
        patchCard({ scale: SCALE_DEFAULT, x: 50, y: 50 });
        setActivePictures(prev => prev.map(item => ({ ...item, offsetX: 50 })));
      }}/>
    <span className="comic-bench-spacer"/>
    <StageZoomControls view={stageView.view} onChange={stageView.setView} disabled={!activePictures.length}/>
  </> : tool === 'image' ? <>
    <ScaleStepper value={imageScale} disabled={!imageReady} onChange={setImageScaleValue} onReset={resetImageView}/>
    <span className="comic-bench-spacer"/>
    <StageZoomControls view={stageView.view} onChange={stageView.setView} disabled={!imageReady}/>
  </> : <>
    <ScaleStepper value={textScale} disabled={!textImage} onChange={setTextScale} onReset={() => { setTextScale(SCALE_DEFAULT); setTextPos({ x: 50, y: 50 }); }}/>
    <span className="comic-bench-spacer"/>
    <StageZoomControls view={stageView.view} onChange={stageView.setView} disabled={!textImage}/>
  </>;
  const toolbar = <>
    <button type="button" className={freeLayout ? 'primary small' : 'ghost small'}
      aria-pressed={freeLayout} onClick={() => { setFreeLayout(v => !v); setSelectedImage(false); setCropTarget(null); }}>自由拼接</button>
    {freeLayout && <label className="comic-snap-toggle"><input type="checkbox" checked={snapPictures}
      onChange={e => setSnapPictures(e.target.checked)}/> 吸附</label>}
    {freeLayout
      ? <><span className="comic-bench-spacer"/><StageZoomControls view={stageView.view} onChange={stageView.setView} disabled={!activePictures.length}/></>
      : templateToolbar}
  </>;

  return <div className="comic-studio" style={active ? undefined : { display: 'none' }}>
    <nav className="comic-subnav" aria-label="图片创作模板">
      <button type="button" className={layoutEditor ? 'is-active' : ''} aria-pressed={layoutEditor} onClick={() => setLayoutEditor(true)}>漫画分镜</button>
      <button type="button" className={!layoutEditor && tool === 'comic' ? 'is-active' : ''} aria-pressed={!layoutEditor && tool === 'comic'} onClick={() => switchTool('comic')}>漫画动态卡片</button>
      <button type="button" className={!layoutEditor && tool === 'image' ? 'is-active' : ''} aria-pressed={!layoutEditor && tool === 'image'} onClick={() => switchTool('image')}>图片工具</button>
      <button type="button" className={!layoutEditor && tool === 'textcard' ? 'is-active' : ''} aria-pressed={!layoutEditor && tool === 'textcard'} onClick={() => switchTool('textcard')}>文字卡片</button>
    </nav>
    <div hidden={!layoutEditor}><ComicLayoutEditor /></div>
    <div hidden={layoutEditor} className={`comic-page${tool === 'image' ? ' image-tool-page' : tool === 'textcard' ? ' text-card-page' : ''}`}>
      <ComicWorkbench
        assets={<>
          <label className={`comic-upload${drop.target === uploadDropId ? ' is-drag-over' : ''}`} title={uploadTitle}
            onDragOver={e => drop.over(e, uploadDropId)} onDragLeave={e => drop.leave(e, uploadDropId)}
            onDrop={e => void drop.drop(e, uploadDropId, files => void uploadFiles(files))}>
            <input ref={uploadRef} type="file" accept="image/*" multiple={freeLayout || tool === 'comic'}
              onChange={e => { const files = Array.from(e.target.files || []); e.target.value = ''; void uploadFiles(files); }}/>
            <ImagePlus size={20}/>
            <span><b>{uploadMain}</b><small>{uploadHint}</small></span>
          </label>
          {(freeLayout || tool !== 'textcard') && (freeLayout ? activePictures.length > 0 : activePictures.length > 1) && <div className="comic-assets-section">
            <div className="comic-assets-head"><span>已选图片</span><small>{activePictures.length} 张</small></div>
            <div className="comic-image-list" ref={imageDrag.listRef}>
              {freeLayout ? activePictures.map((picture, i) => {
                const transform = picture.transform || (freeBoxes[i] && activeScene
                  ? transformFromBox(freeBoxes[i], activeScene.width, activeScene.height)
                  : null);
                return <div className={`comic-image-item${freeIndex === i ? ' is-selected' : ''}`} {...imageDrag.rowProps(i)} key={picture.uid}>
                  <button type="button" className="comic-image-thumb" title={`选中第 ${i + 1} 层`}
                    onClick={() => { setFreeIndex(i); selectImage(true); }}>
                    <img src={picture.src} alt={`第 ${i + 1} 层`}/>
                  </button>
                  <span>第 {i + 1} 层{picture.original && <small className="comic-image-tag">已裁剪</small>}</span>
                  <div className="comic-image-actions">
                    <RowDragHandle drag={imageDrag} index={i} label={`拖动第 ${i + 1} 层调整顺序`} />
                    <button type="button" className="ghost small" aria-label={`裁剪第 ${i + 1} 层`} title="裁剪这一层画面"
                      onClick={() => { setFreeIndex(i); setCropTarget(i); }}><Crop size={13}/></button>
                    <button type="button" className="ghost small" aria-label={`上移第 ${i + 1} 层`} title="上移顺序" disabled={i === 0}
                      onClick={() => movePicture(i, -1)}><ArrowUp size={13}/></button>
                    <button type="button" className="ghost small" aria-label={`下移第 ${i + 1} 层`} title="下移顺序" disabled={i === activePictures.length - 1}
                      onClick={() => movePicture(i, 1)}><ArrowDown size={13}/></button>
                    <button type="button" className="ghost small" aria-label={`移除第 ${i + 1} 层`} title="移除"
                      onClick={() => removePicture(i)}><Trash2 size={13}/></button>
                  </div>
                  {transform && <div className="comic-image-transform">
                    {([['x', '中心 X'], ['y', '中心 Y'], ['w', '宽度'], ['h', '高度'], ['rotate', '旋转 °']] as const).map(([key, label]) =>
                      <label key={key}>{label}<NumberInput step="0.1" min={key === 'w' || key === 'h' ? 0.5 : undefined}
                        value={Math.round(transform[key] * 10) / 10}
                        onChange={value => transformPicture(i, { ...transform, [key]: value })}/></label>)}
                  </div>}
                </div>;
              }) : tool === 'comic' ? activePictures.map((picture, i) => <div className="comic-image-item" {...imageDrag.rowProps(i)} key={picture.uid}>
                <img src={picture.src} alt={`第 ${i + 1} 张`}/>
                <span>第 {i + 1} 张{picture.original && <small className="comic-image-tag">已裁剪</small>}</span>
                <div className="comic-image-actions">
                  <RowDragHandle drag={imageDrag} index={i} label={`拖动第 ${i + 1} 张调整顺序`} />
                  <button type="button" className="ghost small" aria-label={`裁剪第 ${i + 1} 张`} title="裁剪这张画面" onClick={() => setCropTarget(i)}><Crop size={13}/></button>
                  <button type="button" className="ghost small" aria-label={`上移第 ${i + 1} 张`} title="上移" disabled={i === 0} onClick={() => movePicture(i, -1)}><ArrowUp size={13}/></button>
                  <button type="button" className="ghost small" aria-label={`下移第 ${i + 1} 张`} title="下移" disabled={i === activePictures.length - 1} onClick={() => movePicture(i, 1)}><ArrowDown size={13}/></button>
                  <button type="button" className="ghost small" aria-label={`删除第 ${i + 1} 张`} title="删除" onClick={() => removePicture(i)}><Trash2 size={13}/></button>
                </div>
                {/* 拼接时每张图各自左右挪：只改这一张的 offsetX，不影响别的图。 */}
                {activePictures.length > 1 && <label className="comic-image-offset">左右 {Math.round(picture.offsetX ?? 50)}%
                  <input type="range" min="0" max="100" step="1" value={picture.offsetX ?? 50}
                    onChange={e => {
                      const value = Number(e.target.value);
                      setActivePictures(prev => prev.map((item, n) => (n === i ? { ...item, offsetX: value } : item)));
                    }}/>
                </label>}
              </div>) : activePictures.map((picture, i) => {
                const overlayMode = compose === 'overlay' && activePictures.length > 1;
                const roleLabel = overlayMode ? (i === 0 ? '底图' : `覆盖层 ${i}`) : `第 ${i + 1} 张`;
                return <div className="comic-image-item" {...imageDrag.rowProps(i)} key={picture.uid}>
                  <img src={picture.src} alt={roleLabel}/>
                  <span>{roleLabel}{picture.original && <small className="comic-image-tag">已裁剪</small>}</span>
                  <div className="comic-image-actions">
                    <RowDragHandle drag={imageDrag} index={i} label={`拖动${roleLabel}调整顺序`} />
                    <button type="button" className="ghost small" aria-label={`裁剪${roleLabel}`} title={overlayMode && i > 0 ? '截取这张的一部分，只覆盖框内部分' : '裁剪这张，只拼裁出的部分'} onClick={() => setCropTarget(i)}><Crop size={13}/></button>
                    <button type="button" className="ghost small" aria-label={`上移${roleLabel}`} title="上移" disabled={i === 0} onClick={() => movePicture(i, -1)}><ArrowUp size={13}/></button>
                    <button type="button" className="ghost small" aria-label={`下移${roleLabel}`} title="下移" disabled={i === activePictures.length - 1} onClick={() => movePicture(i, 1)}><ArrowDown size={13}/></button>
                    <button type="button" className="ghost small" aria-label={`删除${roleLabel}`} title="删除" onClick={() => removePicture(i)}><Trash2 size={13}/></button>
                  </div>
                  {/* 覆盖层：调宽度百分比（高度按图片比例自动算），位置直接在画布上拖。 */}
                  {overlayMode && i > 0 && <label className="comic-image-offset">大小 {Math.round(picture.overlay?.w ?? DEFAULT_OVERLAY.w)}%
                    <input type="range" min="5" max="200" step="1" value={clampOverlayWidth(picture.overlay?.w ?? DEFAULT_OVERLAY.w)}
                      onChange={e => {
                        const w = clampOverlayWidth(Number(e.target.value));
                        setActivePictures(prev => prev.map((item, n) => (n === i
                          ? { ...item, overlay: { ...(item.overlay ?? DEFAULT_OVERLAY), w } }
                          : item)));
                      }}/>
                  </label>}
                  {/* 拼接时每张图各自沿另一方向挪：竖排调左右、横排调上下，只改这一张，不影响别的图。 */}
                  {activePictures.length > 1 && compose === 'stitch' && <label className="comic-image-offset">{axisLabel} {axisValue(picture)}%
                    <input type="range" min="0" max="100" step="1" value={axisValue(picture)}
                      onChange={e => {
                        const value = Number(e.target.value);
                        setActivePictures(prev => prev.map((item, n) => (n === i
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
              <span>生成历史</span><small>{shownHistoryImages.length ? `${shownHistoryImages.length}${activeHistoryDay ? ` / ${historyImages.length}` : ''} 张` : ''}</small>
            </div>
            <div className="comic-history-filter">
              <SearchSelect className="comic-history-date" searchable={false} ariaLabel="按日期筛选生成历史"
                value={activeHistoryDay} onChange={setHistoryDay} placeholder="全部日期"
                options={[{ key: '', label: '全部日期' }, ...historyDates.map(day => ({ key: day, label: day }))]} />
            </div>
            {tool === 'comic' && <>
              <p className="comic-assets-note">
                点击图片用于{historyTargetLabel}
                {historyTarget.kind !== 'main' && <button type="button" className="quiet small" onClick={() => setHistoryTarget({ kind: 'main' })}>改为用于主图</button>}
              </p>
              <HistoryList items={shownHistoryImages} draggable active={active}
                resetKey={activeHistoryDay} emptyText={historyEmptyText}
                title={item => `${item.label}（点击用于${historyTargetLabel}，也可拖到头像上）`}
                onPick={file => void chooseComicHistoryImage(file)}
                onMenu={(event, file) => thumbMenu.open(event, file)}/>
            </>}
            {tool === 'image' && <>
              <p className="comic-assets-note">
                {freeLayout ? '点击加入图层，再点移出' : addMode
                  ? '点击图片加入画面 / 再点移出（按当前合成方式叠加或拼接）'
                  : '点击图片整张替换当前画面'}
                {!freeLayout && <button type="button" className={`ghost xs${addMode ? ' is-on' : ''}`} aria-pressed={addMode}
                  title={addMode ? '添加已开：点击图片叠加 / 拼接，再点移出；点此关闭，恢复整张替换' : '默认整张替换：点此打开添加，点击图片才叠加 / 拼接'}
                  onClick={() => setAddMode(value => !value)}>添加</button>}
              </p>
              <HistoryList items={shownHistoryImages} active={active} picked={addedHistoryFiles}
                resetKey={activeHistoryDay} emptyText={historyEmptyText}
                onPick={pickImageHistory}
                onMenu={(event, file) => thumbMenu.open(event, file)}/>
            </>}
            {tool === 'textcard' && <>
              <p className="comic-assets-note">
                {freeLayout && textHistoryTarget === 'main' ? '点击加入图层，再点移出' : `点击图片用作${textHistoryTarget === 'main' ? '卡片配图' : '发布者头像'}`}
                {textHistoryTarget === 'publisher' && <button type="button" className="quiet small" onClick={() => setTextHistoryTarget('main')}>改为用于配图</button>}
              </p>
              <HistoryList items={shownHistoryImages} draggable active={active} picked={freeLayout && textHistoryTarget === 'main' ? addedHistoryFiles : undefined}
                resetKey={activeHistoryDay} emptyText={historyEmptyText}
                onPick={file => void chooseTextHistoryImage(file)}
                onMenu={(event, file) => thumbMenu.open(event, file)}/>
            </>}
          </div>
        </>}
        toolbar={toolbar}
        tabs={visibleTabs}
        footer={<>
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
          <div className="comic-export-exclude" role="group" aria-label="导出时排除的画面内容"
            title="可多选，只影响本次导出的画面；编辑区里的文字与打码仍保留。勾选「不带打码」时正文 ||…|| 会露出原文">
            <span className="comic-export-exclude-label">导出排除</span>
            <label className={`comic-export-check${exportExclude.text ? ' is-on' : ''}`}>
              <input type="checkbox" checked={exportExclude.text} onChange={() => toggleExportExclude('text')}/>
              不带文字
            </label>
            <label className={`comic-export-check${exportExclude.marks ? ' is-on' : ''}`}>
              <input type="checkbox" checked={exportExclude.marks} onChange={() => toggleExportExclude('marks')}/>
              不带打码
            </label>
          </div>
          <button type="button" className="primary" disabled={!exportReady} onClick={() => void openPreview()}><Download size={15}/> 导出 PNG</button>
          {tool === 'image' && <div className="comic-bench-footer-row">
            <button type="button" className="ghost" disabled={!imageReady || Boolean(sending)} title="传当前画面（含拼接、裁剪与缩放）；文字图层不烘焙，进卡片后仍可继续编辑"
              onClick={() => void sendTo('comic')}>{sending === 'comic' ? '正在生成…' : '用作漫画主图'}</button>
            <button type="button" className="ghost" disabled={!imageReady || Boolean(sending)} title="传当前画面（含拼接、裁剪与缩放）；文字图层不烘焙，进卡片后仍可继续编辑"
              onClick={() => void sendTo('textcard')}>{sending === 'textcard' ? '正在生成…' : '用作文字卡片配图'}</button>
          </div>}
        </>}
      >
        {/* 中间只换模板：漫画动态卡片 / 图片工具 / 文字卡片 */}
        {tool === 'comic' && <article className="comic-card" style={{ ['--comic-avatar-size' as any]: `${comicAvatarSize(card.avatarSize)}px`, ['--comic-frame-h' as any]: comicFrameHeight(card.frameH) }}>
          <div className="comic-card-top">Pic.</div>
          <div className={`comic-image-wrap${drop.target === 'preview-main' ? ' is-drag-over' : ''}${marksHook.brushing ? ' is-painting' : ''}`}
            onDragOver={e => drop.over(e, 'preview-main')} onDragLeave={e => drop.leave(e, 'preview-main')}
            onDrop={e => void drop.drop(e, 'preview-main', files => void uploadFiles(files))}>
            {activePictures.length === 0 && <div className="comic-empty-image"><button type="button" onClick={() => uploadRef.current?.click()}><ImagePlus/><span>选择漫画图片，或拖入图片</span></button></div>}
            <CanvasStage className="comic-scene"
              {...freeStageProps}
              scene={comicScene}
              view={stageView.view}
              onViewChange={stageView.setView}
              selectedId={textLayers.selectedId}
              selectedImage={selectedImage}
              interactive={activePictures.length > 0}
              painting={marksHook.brushing && activePictures.length > 0}
              brushWidth={brushWidthOf(CARD_WIDTH, marksHook.brush)}
              markKind={marksHook.kind}
              onEndPainting={marksHook.end}
              onStroke={marksHook.add}
              onSelectText={selectText}
              onSelectImage={selectImage}
              onMoveText={(id, x, y) => patchText(id, { x, y })}
              onResizeText={(id, fontSize, vertical) => patchText(id, { fontSize, vertical })}
              onRotateText={(id, rotate) => patchText(id, { rotate })}
              onScaleImage={activePictures.length ? next => patchCard({ scale: next }) : undefined}
              editingId={textLayers.editingId}
              onEditText={id => { selectText(id); textLayers.setEditingId(id); }}
              onTextChange={editText}
              onEndEdit={() => textLayers.setEditingId(null)}
              fadeBottom={FRAME_FADE_H}
              onMoveImage={(p: ImagePanPatch) => {
                if (p.offsetIndex != null && p.offsetX != null) {
                  setActivePictures(prev => prev.map((item, i) => (i === p.offsetIndex ? { ...item, offsetX: p.offsetX } : item)));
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
          {(card.title.trim() || card.body.trim()) && <div className="comic-caption">
            {card.title.trim() && (inlineEdit?.field === 'title'
              ? <input className="comic-title-inline" aria-label="编辑标题" autoFocus value={inlineEdit.draft}
                  onChange={event => setInlineEdit({ field: 'title', draft: event.target.value })}
                  onKeyDown={event => {
                    if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                    else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                  }}
                  onBlur={commitEdit}/>
              : <strong title="双击编辑标题" onDoubleClick={() => startInline({ field: 'title', draft: card.title })}><CensoredText text={card.title} size={18}/></strong>)}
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
              : <p title="双击编辑正文" onDoubleClick={() => startInline({ field: 'body', draft: card.body })}><CensoredText text={card.body} size={15}/></p>)}
          </div>}
          <div className="comic-interaction">
            <div className={`comic-like${likers.length ? ' is-liked' : ''}`}>
              <span className="comic-like-circle"><LikeGlyph size={46}/></span>
              {likers.length
                ? <span className="comic-like-text"><b>{likers.join('，')}</b>{' '}<b className="comic-like-suffix">点赞了此帖</b></span>
                : <b>点赞</b>}
            </div>
            {!liveHook.live.enabled && (card.comments.length > 0 || commentDraft !== null) && <div className={`comic-comment-float${commentEdit != null ? ' is-editing' : ''}`}>
              {card.comments.map((c, i) => <div className={`comic-comment${c.replyTo ? ' is-reply' : ''}${commentEdit === i ? ' is-editing' : ''}`} key={i}>
                <div className={`comic-avatar-drop${drop.target === `comment-preview-${i}` ? ' is-drag-over' : ''}`}
                  title="点击编辑这条评论（换人物 / 换头像）"
                  onClick={() => openCommentEdit(i)}
                  onDragOver={e => drop.over(e, `comment-preview-${i}`)} onDragLeave={e => drop.leave(e, `comment-preview-${i}`)}
                  onDrop={e => void drop.drop(e, `comment-preview-${i}`, async files => cropCommentAvatar(i, await readImage(files[0])), file => void dropHistoryAvatar(file, avatar => cropCommentAvatar(i, avatar)))}>
                  <Avatar src={c.avatar} name={c.username}/>
                </div>
                <div className="comic-comment-body">
                  {inlineEdit?.field === 'commentName' && inlineEdit.index === i
                    ? <input className="comic-name-inline" aria-label={`编辑评论者 ${i + 1}`} autoFocus value={inlineEdit.draft}
                        onChange={event => setInlineEdit({ field: 'commentName', index: i, draft: event.target.value })}
                        onKeyDown={event => {
                          if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                          else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                        }}
                        onBlur={commitEdit} />
                    : <b title="双击修改评论者名字" onDoubleClick={event => {
                        event.stopPropagation();
                        startInline({ field: 'commentName', index: i, draft: c.username });
                      }}>{c.username || '读者'}</b>}
                  {inlineEdit?.field === 'commentText' && inlineEdit.index === i
                    ? <textarea className="comic-comment-inline" rows={2} autoFocus
                        aria-label={`编辑评论 ${i + 1}`}
                        value={inlineEdit.draft}
                        onChange={event => setInlineEdit({ field: 'commentText', index: i, draft: event.target.value })}
                        onKeyDown={event => {
                          if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                          else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                        }}
                        onBlur={commitEdit} />
                    : commentEdit === i ? null : <span title="双击编辑评论" onDoubleClick={() => startInline({ field: 'commentText', index: i, draft: c.text })}>
                        {c.replyTo && <em className="comic-reply-to">回复 @{c.replyTo}：</em>}<CensoredText text={c.text} size={12}/>
                      </span>}
                  {commentEdit === i && <CommentInlineEditor
                    index={i}
                    comment={c}
                    presets={characters}
                    onClose={() => setCommentEdit(null)}
                    onApply={person => applyCommenter(i, person)}
                    onAvatar={avatar => cropCommentAvatar(i, avatar)}
                    onHistoryFile={file => void dropHistoryAvatar(file, avatar => cropCommentAvatar(i, avatar))}
                    onText={text => patchComment(i, { text })}
                    onRename={renameComicPerson}
                    onRemovePerson={removePerson}
                    onPickHistory={() => openHistory({ kind: 'comment', index: i })}
                    onReply={() => { const at = replyTarget(i); addReply(i); openCommentEdit(at); }}
                    onCancelReply={() => patchComment(i, { replyTo: undefined })}
                    onRemove={() => { removeComment(i); setCommentEdit(null); }}
                  />}
                </div>
                <div className="comic-comment-tools">
                  <button type="button" aria-label={`编辑评论 ${i + 1}`} title="编辑这条评论：换人物 / 换头像 / 回复 / 删除"
                    onClick={() => openCommentEdit(i)}><Pencil size={12}/></button>
                </div>
              </div>)}
              {commentDraft !== null && <div className="comic-comment is-new">
                <span className="comic-avatar comic-avatar-fallback">我</span>
                <input className="comic-comment-inline" autoFocus placeholder="写一条评论，回车发送" aria-label="新评论"
                  value={commentDraft}
                  onChange={event => setCommentDraft(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter') { event.preventDefault(); commitComment(); }
                    else if (event.key === 'Escape') { event.preventDefault(); cancelComment.current = true; setCommentDraft(null); }
                  }}
                  onBlur={() => {
                    if (cancelComment.current) { cancelComment.current = false; return; }
                    commitComment();
                  }} />
              </div>}
            </div>}
            {!liveHook.live.enabled && <div className="comic-comment-links">
              {card.comments.length > 0 ? <small>查看全部评论</small> : <span />}
              {commentDraft === null && <button type="button" className="comic-add-comment" onClick={() => setCommentDraft('')}>＋ 添加评论</button>}
            </div>}
          </div>
        </article>}

        {tool === 'image' && <div className="image-tool-stage" style={{
          width: imageCanvas
            ? `min(100%, 980px, calc(${(imageCanvas.w / imageCanvas.h).toFixed(4)} * (100vh - 220px)))`
            : 'min(100%, 360px)'
        }}>
          <div className={`image-stage${!activePictures.length ? ' is-empty' : ''}${drop.target === 'image' ? ' is-drag-over' : ''}`}
            style={imageCanvas ? { aspectRatio: `${imageCanvas.w} / ${imageCanvas.h}` } : { aspectRatio: '3 / 4' }}
            onDragOver={e => drop.over(e, 'image')}
            onDragLeave={e => drop.leave(e, 'image')}
            onDrop={e => void drop.drop(e, 'image', files => void uploadFiles(files))}>
            {!activePictures.length && <div className="comic-empty-image"><button type="button" onClick={() => uploadRef.current?.click()}><ImagePlus size={18}/><span>导入图片，或拖入图片</span></button></div>}
            {activePictures.length > 0 && !imageReady && <div className="image-stage-loading">正在读取图片…</div>}
            {imageReady && imageScene && <CanvasStage className="image-tool-scene"
              {...freeStageProps}
              scene={imageScene}
              view={stageView.view}
              onViewChange={stageView.setView}
              selectedId={textLayers.selectedId}
              selectedImage={selectedImage}
              painting={marksHook.brushing}
              brushWidth={brushWidthOf(imageScene.width, marksHook.brush)}
              markKind={marksHook.kind}
              onEndPainting={marksHook.end}
              onStroke={marksHook.add}
              onSelectText={selectText}
              onSelectImage={selectImage}
              onMoveText={(id, x, y) => textLayers.patch(id, { x, y })}
              onResizeText={(id, fontSize, vertical) => textLayers.patch(id, { fontSize, vertical })}
              onRotateText={(id, rotate) => textLayers.patch(id, { rotate })}
              onScaleImage={next => setImageScaleValue(next)}
              onMoveImage={(patch: ImagePanPatch) => {
                // 覆盖叠加：拖的是覆盖层，只改该张 overlay 的中心 x / y。
                if (patch.offsetIndex != null && (patch.overlayX != null || patch.overlayY != null)) {
                  setActivePictures(prev => prev.map((item, i) => (i === patch.offsetIndex
                    ? {
                      ...item,
                      overlay: {
                        ...(item.overlay ?? DEFAULT_OVERLAY),
                        ...(patch.overlayX != null ? { x: patch.overlayX } : {}),
                        ...(patch.overlayY != null ? { y: patch.overlayY } : {})
                      }
                    }
                    : item)));
                  return;
                }
                // 多图拼接：拖哪张挪哪张，只改该张另一方向的偏移；单图（及覆盖叠加的底图）改场景 x / y。
                if (patch.offsetIndex != null && (patch.offsetX != null || patch.offsetY != null)) {
                  setActivePictures(prev => prev.map((item, i) => (i === patch.offsetIndex
                    ? {
                      ...item,
                      ...(patch.offsetX != null ? { offsetX: patch.offsetX } : {}),
                      ...(patch.offsetY != null ? { offsetY: patch.offsetY } : {})
                    }
                    : item)));
                  return;
                }
                setImagePosition({
                  ...(patch.x !== undefined ? { x: patch.x } : {}),
                  ...(patch.y !== undefined ? { y: patch.y } : {})
                });
              }}
              editingId={textLayers.editingId}
              onEditText={id => { selectText(id); textLayers.setEditingId(id); }}
              onTextChange={(id, text) => textLayers.patch(id, { text })}
              onEndEdit={() => textLayers.setEditingId(null)} />}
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
                    painting={marksHook.brushing}
                    brushWidth={brushWidthOf(TEXT_CARD_IMAGE.w, marksHook.brush)}
                    markKind={marksHook.kind}
                    onEndPainting={marksHook.end}
                    onStroke={marksHook.add}
                    onSelectText={selectText}
                    onSelectImage={selectImage}
                    onMoveText={(id, x, y) => textLayers.patch(id, { x, y })}
                    onResizeText={(id, fontSize, vertical) => textLayers.patch(id, { fontSize, vertical })}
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
              <div className="text-card-author">
                {textAvatar ? <img className="comic-avatar" src={textAvatar} alt={textUsername || '发布者'}/> : <span className="comic-avatar comic-avatar-fallback">{(textUsername || '•').slice(0, 1)}</span>}
                <b>{textUsername || '画师名称'}</b>
              </div>
              {bodyDraft === null
                ? <p className="text-card-body" title="双击编辑正文" onDoubleClick={() => { cancelBody.current = false; setBodyDraft(textBody); }}><CensoredText text={textBody} size={14}/></p>
                : <textarea className="text-card-body text-card-body-inline" aria-label="编辑正文" autoFocus
                    rows={Math.min(12, Math.max(3, bodyDraft.split('\n').length + 1))}
                    value={bodyDraft}
                    onChange={event => setBodyDraft(event.target.value)}
                    onKeyDown={event => {
                      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); setTextBody(bodyDraft); setBodyDraft(null); }
                      else if (event.key === 'Escape') { event.preventDefault(); cancelBody.current = true; setBodyDraft(null); }
                    }}
                    onBlur={() => {
                      if (cancelBody.current) { cancelBody.current = false; setBodyDraft(null); return; }
                      setTextBody(bodyDraft); setBodyDraft(null);
                    }}/>}
              <div className={`text-card-like${textLikers.length ? ' is-liked' : ''}`}>
                <span className="text-card-like-circle"><LikeGlyph size={36}/></span>
                {textLikers.length
                  ? <span className="text-card-like-text"><b>{textLikers.join('，')}</b>{' '}<b className="text-card-like-suffix">点赞了此帖</b></span>
                  : <b>点赞</b>}
              </div>
            </div>
          </div>
        </article>}
      </ComicWorkbench>
    </div>

    <Modal open={Boolean(preview)} title="导出预览"
      subtitle={`${tool === 'image'
        ? `${croppedCount ? '裁剪后成像' : '完整画面'}${activePictures.length > 1 ? (compose === 'overlay' ? ` · ${activePictures.length - 1} 张覆盖叠加` : ` · ${activePictures.length} 张${direction === 'horizontal' ? '横排' : '竖排'}拼接`) : ''} · ${preview?.width ?? 0} × ${preview?.height ?? 0} px${preview?.fileName ? ` · ${preview.fileName}` : ''}`
        : `只导出卡片本身 · ${preview?.width ?? 0} × ${preview?.height ?? 0} px${preview?.fileName ? ` · ${preview.fileName}` : ''}`}${exportExcludeLabel ? ` · 已排除：${exportExcludeLabel}` : ''}`}
      onClose={() => setPreview(null)} size="md"
      footer={<>
        <button type="button" className="ghost" onClick={() => setPreview(null)}>关闭</button>
        <button type="button" className="primary" disabled={!preview} onClick={downloadPreview}><Download size={15}/> 下载 PNG</button>
      </>}>
      {preview && <div className={`comic-export-preview${tool === 'image' ? ' image-export' : ''}`}><img src={preview.src} alt="导出预览"/></div>}
    </Modal>

    <ImageCropDialog open={cropTarget != null}
      title={tool === 'textcard' ? '裁剪配图' : '裁剪画面'}
      subtitle={cropTarget == null ? '' : tool === 'comic'
        ? `第 ${cropTarget + 1} 张 · 应用后卡片只保留框内部分，原图会被记住以支持撤销`
        : tool === 'image'
          ? `${compose === 'overlay' && activePictures.length > 1 ? (cropTarget === 0 ? '底图' : `覆盖层 ${cropTarget}`) : `第 ${cropTarget + 1} 张`} · 应用后${compose === 'overlay' && cropTarget > 0 ? '只覆盖框内部分' : '这张只拼框内部分'}，原图会被记住以支持撤销`
          : '应用后图框只显示框内画面，原图会被记住以支持撤销'}
      src={cropping ? cropping.original ?? cropping.src : ''} crop={cropping?.crop ?? null}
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

function Avatar({ src, name }: { src: string; name: string }) {
  return src ? <img className="comic-avatar" src={src}/> : <span className="comic-avatar comic-avatar-fallback">{name.slice(0, 1) || '•'}</span>;
}
