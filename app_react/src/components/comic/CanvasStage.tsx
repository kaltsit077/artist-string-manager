import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { DEFAULT_STAGE_VIEW, clampScale, clampViewZoom, type StageView } from '../../lib/image-edit';
import { paintScene } from './paint';
import {
  localPicturePoint, pictureContains, pictureGuides, pictureHandles, resizePicture, snapPicture, transformFromBox, type PictureTransform
} from './picture-transform';
import {
  clampFontSize, hitTest, imageHandles, measureTextRect, normalizeDegrees, panPicture, textHandles,
  textLocalToWorld, textRotateGrip, toTextLocal,
  type Box, type ImagePanPatch, type Point, type Scene, type SceneMark, type SceneMarkKind, type SceneText, type TextFrame
} from './scene';

/** 原位编辑框的量字上下文：与画布绘制同一套 measureTextRect，只用来给 textarea 定尺寸。 */
let editorMeasureCtx: CanvasRenderingContext2D | null = null;
function measureEditorBox(text: SceneText, canvasWidth: number): Box {
  if (!editorMeasureCtx) {
    editorMeasureCtx = document.createElement('canvas').getContext('2d');
  }
  if (!editorMeasureCtx) return { x: 0, y: 0, w: 10, h: 16 };
  return measureTextRect(editorMeasureCtx, text, canvasWidth);
}

/** 图片 src 可能是几 MB 的 data URL；直接 join 会在每次渲染复制整串，只取短签名做依赖。 */
function sourceSignature(src: string): string {
  if (!src) return '0';
  const len = src.length;
  const mid = Math.floor(len / 2);
  return `${len}:${src.slice(0, 32)}:${src.slice(mid, mid + 32)}:${src.slice(-32)}`;
}

const clamp = (value: number) => Math.max(0, Math.min(100, value));

type DragState =
  | { mode: 'free-picture'; index: number; action: 'move' | 'resize' | 'rotate'; start: Point; box: Box;
      transform: PictureTransform; corner: number; others: PictureTransform[] }
  | { mode: 'pan-view'; client: Point; pan: Point }
  | { mode: 'move-text'; id: string; start: Point; origin: Point }
  | { mode: 'resize-text'; id: string; anchor: Point; opposite: Point; startDist: number; fontSize: number }
  | { mode: 'rotate-text'; id: string; anchor: Point; startAngle: number; rotate: number }
  | { mode: 'scale-image'; center: Point; startDist: number; scale: number }
  | { mode: 'move-image'; index: number; start: Point; scene: Scene; rects: Box[] };

/**
 * 预览画布：一块 canvas + 尺寸观测 + 指针交互 + 画布视图变换。
 *
 * 它只负责三件事：把 scene 画出来（调用与导出同一个 `paintScene`）、把指针位置换算成画布坐标、
 * 把拖动结果交回宿主。字体、排版、打码、旋转与选中框全在几何/绘制层，组件里没有第二套几何。
 *
 * 统一后的直接操作：
 * - 文字：选中后拖四角连续改字号、拖上方圆点旋转、框内拖动定位；双击原位编辑；
 * - 图片：选中后拖画框四角缩放（自由倍率）、拖图移动；滚轮连续缩放画面；
 * - 画布视图：Ctrl/⌘ + 滚轮缩放视图、中键拖动平移；只改查看，不进导出。
 */
export function CanvasStage(props: {
  scene: Scene;
  /** 画布视图缩放与平移（只影响预览，不进 Scene / 导出）。 */
  view?: StageView;
  onViewChange?: (next: StageView) => void;
  /** 选中态（虚线框）；宿主自己持有，组件不存。 */
  selectedId?: string | null;
  /** 图片图层是否被选中（画框四角显示缩放把手）。 */
  selectedImage?: boolean;
  /** 锁定画面层：非「画面」页签（文字 / 打码等）时禁止拖动 / 缩放 / 旋转图片与滚轮缩放，文字仍可编辑。 */
  lockPictures?: boolean;
  /** 关闭后不抢指针（例如宿主切到裁剪弹窗期间）。 */
  interactive?: boolean;
  /** 涂抹模式：按下拖动就画一笔，松手把这笔（画布百分比）交回宿主。 */
  painting?: boolean;
  /** 笔刷直径（画布设计坐标），与已交回的笔迹同一单位。 */
  brushWidth?: number;
  /** 当前打码方式：画笔（马赛克）/ 白横杠 / 黑横杠；横杠按起点固定 y 左右拖出来。 */
  markKind?: SceneMarkKind;
  /** 打码状态下右键画面：退出打码（由宿主把 painting 置回 false）。 */
  onEndPainting?: () => void;
  onStroke?: (mark: SceneMark) => void;
  onSelectText?: (id: string | null) => void;
  onSelectImage?: (selected: boolean) => void;
  /** 文字拖动：交回画布百分比，宿主直接写回数据。 */
  onMoveText?: (id: string, xPercent: number, yPercent: number) => void;
  /** 文字四角把手拖动：等比改字号（画布坐标），宿主写回 fontSize。 */
  onResizeText?: (id: string, fontSize: number, vertical: boolean) => void;
  /** 文字上方圆点拖动：绕锚点旋转（度），宿主写回 rotate。 */
  onRotateText?: (id: string, rotate: number) => void;
  /** 图片四角把手 / 滚轮缩放：交回夹好的绝对倍率，宿主写回 scale。 */
  onScaleImage?: (nextScale: number) => void;
  onTransformPicture?: (index: number, transform: PictureTransform) => void;
  snapPictures?: boolean;
  selectedPictureIndex?: number;
  onSelectPictureIndex?: (index: number) => void;
  /** 正在原位编辑的文字 id：命中时画布隐藏该段字，改由叠在画面上的输入框显示。 */
  editingId?: string | null;
  /** 双击画面上的文字：宿主把 editingId 指向它，开始原位编辑。 */
  onEditText?: (id: string) => void;
  /** 原位编辑框内容变化：宿主写回该图层的 text。 */
  onTextChange?: (id: string, text: string) => void;
  /** 收起编辑框（Esc / 失焦）。 */
  onEndEdit?: () => void;
  /** 空白处拖动图片：交回已经换算好的位置补丁（单图 x/y，多图该张 offsetX）。 */
  onMoveImage?: (patch: ImagePanPatch) => void;
  /** 底部向上渐隐到白色的高度（画布设计坐标）：卡片图片区传它，导出用同一个值。 */
  fadeBottom?: number;
  className?: string;
}) {
  const {
    scene, view = DEFAULT_STAGE_VIEW, onViewChange, selectedId, selectedImage = false, lockPictures = false,
    interactive = true, painting = false, brushWidth = 36, markKind = 'mosaic', onEndPainting, onStroke, onSelectText, onSelectImage,
    onMoveText, onResizeText, onRotateText, onScaleImage, onMoveImage, fadeBottom, className,
    editingId, onEditText, onTextChange, onEndEdit
  } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const [localPictureIndex, setLocalPictureIndex] = useState(0);
  const [guides, setGuides] = useState<{ x?: number; y?: number } | null>(null);
  const pictureIndex = props.selectedPictureIndex ?? localPictureIndex;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const imagesRef = useRef<Array<HTMLImageElement | null>>([]);
  const framesRef = useRef<TextFrame[]>([]);
  const rectsRef = useRef<Box[]>([]);
  /** 当前 1 个画布单位 = 多少 CSS 像素（含视图缩放），用于把把手的 CSS 命中半径换算回画布单位。 */
  const displayScaleRef = useRef(1);
  /** 正在画的那一笔：命途与已提交的笔迹一样（画布百分比 + 笔刷直径），松手才交给宿主。 */
  const [draft, setDraft] = useState<SceneMark | null>(null);
  const draftRef = useRef<SceneMark | null>(null);
  const drag = useRef<DragState | null>(null);
  const [loaded, setLoaded] = useState(0);
  const srcKey = scene.pictures.map(picture => sourceSignature(picture.src)).join(',');
  const showHandles = Boolean(onResizeText || onRotateText || onScaleImage || props.onTransformPicture);
  /** 同一帧里的多次状态更新只画一次；旧绘制结果到达时直接丢掉，避免拖动手感发黏。 */
  const paintFrame = useRef(0);
  const paintSeq = useRef(0);

  // 原生滚轮需要 latest 值（effect 只挂一次），用 ref 持有最新 props。
  const latest = useRef({ scene, view, interactive, onViewChange, onScaleImage, lockPictures,
    onTransformPicture: props.onTransformPicture, pictureIndex });
  latest.current = { scene, view, interactive, onViewChange, onScaleImage, lockPictures,
    onTransformPicture: props.onTransformPicture, pictureIndex };

  // 图片解码：同一张图只解一次；换图/追加图时补解，解完重绘。
  useEffect(() => {
    const unique = Array.from(new Set(scene.pictures.map(picture => picture.src).filter(Boolean)));
    let alive = true;
    const cache = new Map<string, HTMLImageElement>();
    const load = (src: string) => new Promise<HTMLImageElement | null>(resolve => {
      const probe = new Image();
      probe.onload = () => resolve(probe);
      probe.onerror = () => resolve(null);
      probe.src = src;
    });
    void Promise.all(unique.map(async src => { cache.set(src, (await load(src)) as HTMLImageElement); }))
      .then(() => {
        if (!alive) return;
        imagesRef.current = scene.pictures.map(picture => cache.get(picture.src) || null);
        setLoaded(value => value + 1);
      });
    return () => { alive = false; };
    // srcKey 覆盖「换图 / 换顺序 / 删图」，其余字段变化不影响解码结果。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcKey]);

  // 尺寸：容器宽高由 CSS 决定（aspect-ratio / 布局），这里只跟着量。
  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const next = { w: Math.round(el.clientWidth), h: Math.round(el.clientHeight) };
      setSize(prev => (prev.w === next.w && prev.h === next.h ? prev : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 绘制：一切状态变化都走这里，绘制即布局（frames / rects 直接给命中检测用）。
  // 视图缩放与平移只作用在 canvas 的显示变换上：Scene 仍是设计坐标，导出拿到的还是原样。
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !size.w || !size.h) return;
    const seq = ++paintSeq.current;
    if (paintFrame.current) cancelAnimationFrame(paintFrame.current);
    paintFrame.current = requestAnimationFrame(() => {
      paintFrame.current = 0;
      const liveCanvas = canvasRef.current;
      if (!liveCanvas) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pixelW = Math.round(size.w * dpr);
      const pixelH = Math.round(size.h * dpr);
      if (liveCanvas.width !== pixelW || liveCanvas.height !== pixelH) {
        liveCanvas.width = pixelW;
        liveCanvas.height = pixelH;
      }
      const ctx = liveCanvas.getContext('2d');
      if (!ctx) return;
      const base = Math.min(size.w / Math.max(1, scene.width), size.h / Math.max(1, scene.height));
      const scale = base * view.zoom;
      displayScaleRef.current = Math.max(0.0001, scale);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pixelW, pixelH);
      // 先切到 CSS 像素坐标，再以视口中心为原点做视图缩放/平移，最后居中画 Scene。
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.translate(size.w / 2 + view.panX, size.h / 2 + view.panY);
      ctx.scale(scale, scale);
      ctx.translate(-scene.width / 2, -scene.height / 2);
      const target = draft ? { ...scene, marks: [...scene.marks, draft] } : scene;
      void paintScene(ctx, target, imagesRef.current, {
        selectedId, selectedImage: selectedImage && !lockPictures, selectedPictureIndex: pictureIndex, guides, fadeBottom, showHandles, hiddenTextId: editingId
      }).then(result => {
        if (seq !== paintSeq.current) return;
        framesRef.current = result.frames;
        rectsRef.current = result.rects;
      });
    });
    return () => {
      if (paintFrame.current) cancelAnimationFrame(paintFrame.current);
      paintFrame.current = 0;
    };
  }, [scene, size, view, selectedId, selectedImage, lockPictures, pictureIndex, guides, loaded, draft, fadeBottom, showHandles, editingId]);

  // 滚轮：Ctrl/⌘ + 滚轮缩放画布视图（围绕指针）；不带修饰键时缩放画面（写回 scale）。
  // 用原生监听 + passive:false，避免浏览器把滚轮当页面滚动抢走 preventDefault。
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      const current = latest.current;
      if (!current.interactive) return;
      const delta = Math.max(-240, Math.min(240, event.deltaY));
      const factor = Math.exp(-delta * 0.0015);
      if (event.ctrlKey || event.metaKey) {
        if (!current.onViewChange) return;
        event.preventDefault();
        const rect = el.getBoundingClientRect();
        const px = event.clientX - rect.left - rect.width / 2;
        const py = event.clientY - rect.top - rect.height / 2;
        const prev = current.view;
        const zoom = clampViewZoom(prev.zoom * factor);
        const ratio = zoom / Math.max(0.01, prev.zoom);
        // 保持指针下的内容不动：p' = p - ratio * (p - pan)。
        current.onViewChange({ zoom, panX: px - ratio * (px - prev.panX), panY: py - ratio * (py - prev.panY) });
        return;
      }
      if (current.scene.freeLayout && current.onTransformPicture && !current.lockPictures) {
        const box = rectsRef.current[current.pictureIndex];
        if (!box || current.scene.pictures[current.pictureIndex]?.hidden) return;
        const t = current.scene.pictures[current.pictureIndex]?.transform
          ?? transformFromBox(box, current.scene.width, current.scene.height);
        event.preventDefault();
        current.onTransformPicture(current.pictureIndex, { ...t,
          w: Math.max(.5, t.w * factor), h: Math.max(.5, t.h * factor) });
        return;
      }
      if (!current.onScaleImage || current.lockPictures) return;
      event.preventDefault();
      const baseScale = Math.max(0.01, Number.isFinite(current.scene.scale) ? current.scene.scale : 1);
      current.onScaleImage(clampScale(baseScale * factor));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  /** 客户端坐标 → 画布坐标（Scene 设计坐标，已逆视图变换）。 */
  const clientToCanvas = (clientX: number, clientY: number, rect: DOMRect) => {
    const base = Math.min(rect.width / Math.max(1, scene.width), rect.height / Math.max(1, scene.height));
    const scale = Math.max(0.0001, base * view.zoom);
    return {
      x: (clientX - rect.left - rect.width / 2 - view.panX) / scale + scene.width / 2,
      y: (clientY - rect.top - rect.height / 2 - view.panY) / scale + scene.height / 2
    };
  };
  const toCanvas = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return clientToCanvas(event.clientX, event.clientY, rect);
  };
  const toPercent = (point: Point) => ({
    x: point.x / Math.max(1, scene.width) * 100,
    y: point.y / Math.max(1, scene.height) * 100
  });
  /** 把手的 CSS 命中半径换算回画布单位：视图缩小时仍然抓得住。 */
  const hitRadius = (cssPx = 10) => cssPx / Math.max(0.0001, displayScaleRef.current);

  /** 双击画面文字：命中即进入原位编辑。单击仍走拖动逻辑，互不干扰。 */
  const onDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!interactive || painting || !onEditText) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const point = clientToCanvas(event.clientX, event.clientY, rect);
    const id = hitTest(framesRef.current, point);
    if (id) { event.preventDefault(); onEditText(id); }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    // 中键拖动：平移画布视图（缩放查看用），不改动 Scene。
    if (event.button === 1 && onViewChange) {
      event.preventDefault();
      drag.current = { mode: 'pan-view', client: { x: event.clientX, y: event.clientY }, pan: { x: view.panX, y: view.panY } };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    // 涂抹优先：这一层此刻只用来画，不再选中或拖图。
    if (painting) {
      // 右键不落笔：交给 contextmenu 退出打码；只认左键（触摸 / 手写笔也是 0）。
      if (event.button !== 0) return;
      const point = toPercent(toCanvas(event));
      const mark: SceneMark = {
        kind: markKind,
        points: markKind === 'mosaic' ? [point] : [point, point],
        width: Math.max(4, brushWidth)
      };
      draftRef.current = mark;
      setDraft(mark);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (!interactive || event.button !== 0) return;
    const point = toCanvas(event);
    const radius = hitRadius(10);

    // 1) 选中的文字：旋转把手优先，其次四角缩放把手。
    if (selectedId) {
      const frame = framesRef.current.find(item => item.id === selectedId);
      const text = scene.texts.find(item => item.id === selectedId);
      if (frame && text) {
        const local = toTextLocal(frame, point);
        const grip = textRotateGrip(frame.local);
        if (onRotateText && Math.hypot(local.x - grip.x, local.y - grip.y) <= radius * 1.35) {
          drag.current = {
            mode: 'rotate-text', id: selectedId, anchor: frame.anchor,
            startAngle: Math.atan2(point.y - frame.anchor.y, point.x - frame.anchor.x),
            rotate: Number.isFinite(text.rotate) ? Number(text.rotate) : 0
          };
          event.currentTarget.setPointerCapture(event.pointerId);
          return;
        }
        if (onResizeText) {
          const handles = textHandles(frame.local);
          const hitIndex = handles.findIndex(item => Math.hypot(local.x - item.x, local.y - item.y) <= radius);
          if (hitIndex >= 0) {
            // 缩放的固定点是「被拖把手的对角」：从对角量距离，框怎么变都不会出现贴着锚点量不准的情况。
            // 文字旋转不影响：对角与指针都在同一个屏幕坐标系里量欧氏距离，缩放比例与角度无关。
            const corner = handles[(hitIndex + 2) % handles.length];
            const opposite = textLocalToWorld(frame, corner);
            drag.current = {
              mode: 'resize-text', id: selectedId, anchor: frame.anchor, opposite,
              startDist: Math.max(0.0001, Math.hypot(point.x - opposite.x, point.y - opposite.y)),
              fontSize: text.fontSize
            };
            event.currentTarget.setPointerCapture(event.pointerId);
            return;
          }
        }
      }
    }

    const startFree = (index: number, action: 'move' | 'resize' | 'rotate', corner = 0) => {
      const box = rectsRef.current[index];
      if (!box) return;
      const transforms = rectsRef.current.map((b, i) =>
        scene.pictures[i]?.transform ?? transformFromBox(b, scene.width, scene.height));
      setLocalPictureIndex(index);
      props.onSelectPictureIndex?.(index);
      onSelectImage?.(true);
      onSelectText?.(null);
      drag.current = { mode: 'free-picture', index, action, corner, start: point, box,
        transform: transforms[index], others: transforms.filter((_, i) => i !== index) };
      event.currentTarget.setPointerCapture(event.pointerId);
    };
    if (scene.freeLayout && props.onTransformPicture && selectedImage && !lockPictures && !scene.pictures[pictureIndex]?.hidden) {
      const box = rectsRef.current[pictureIndex];
      if (box) {
        const local = localPicturePoint(point, box, scene.pictures[pictureIndex]?.transform?.rotate || 0);
        const r = Math.max(3, scene.width / 120);
        const grip = { x: box.x + box.w / 2, y: box.y - 4 * r };
        if (Math.hypot(local.x - grip.x, local.y - grip.y) <= radius * 1.5) {
          startFree(pictureIndex, 'rotate'); return;
        }
        const corner = pictureHandles(box).findIndex(p => Math.hypot(local.x - p.x, local.y - p.y) <= radius * 1.5);
        if (corner >= 0) { startFree(pictureIndex, 'resize', corner); return; }
      }
    }
    // 2) 旧拼接模式的画面缩放。
    if (!scene.freeLayout && selectedImage && onScaleImage && !lockPictures && scene.pictures.length > 0) {
      const hit = imageHandles(scene).some(handle => Math.hypot(handle.x - point.x, handle.y - point.y) <= radius);
      if (hit) {
        const center = { x: scene.width / 2, y: scene.height / 2 };
        drag.current = {
          mode: 'scale-image', center,
          startDist: Math.max(0.0001, Math.hypot(point.x - center.x, point.y - center.y)),
          scale: Math.max(0.01, Number.isFinite(scene.scale) ? scene.scale : 1)
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
    }

    // 3) 命中文字：选中并准备拖动；否则选图片（并准备拖图）。
    const id = hitTest(framesRef.current, point);
    if (id) {
      const text = scene.texts.find(item => item.id === id);
      onSelectText?.(id);
      onSelectImage?.(false);
      if (!text || !onMoveText) return;
      drag.current = { mode: 'move-text', id, start: point, origin: { x: text.x, y: text.y } };
    } else {
      onSelectText?.(null);
      // 非「画面」页签锁定画面层：点空白只取消文字选中，不选中 / 不拖动图片。
      if (lockPictures) { onSelectImage?.(false); return; }
      const hasPictures = scene.pictures.length > 0 && rectsRef.current.length > 0;
      if (scene.freeLayout && props.onTransformPicture && hasPictures) {
        for (let i = rectsRef.current.length - 1; i >= 0; i--) {
          if (scene.pictures[i]?.hidden) continue;
          if (pictureContains(point, rectsRef.current[i], scene.pictures[i]?.transform?.rotate || 0)) {
            startFree(i, 'move'); return;
          }
        }
        onSelectImage?.(false);
        return;
      }
      onSelectImage?.(hasPictures);
      if (!onMoveImage || !hasPictures) return;
      const index = scene.pictures.length > 1 ? pictureAt(rectsRef.current, point) : 0;
      if (index < 0) return;
      // 记住拖动起点的场景快照：每次都从起点 + 累计位移算绝对补丁，React 更新滞后也不会丢位移。
      drag.current = { mode: 'move-image', index, start: point, scene, rects: rectsRef.current };
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const current = drag.current;
    if (current?.mode === 'pan-view') {
      onViewChange?.({
        ...view,
        panX: current.pan.x + (event.clientX - current.client.x),
        panY: current.pan.y + (event.clientY - current.client.y)
      });
      return;
    }
    if (painting) {
      const stroke = draftRef.current;
      if (!stroke) return;
      const point = toCanvas(event);
      const next = toPercent(point);
      // 横杠：只跟手左右延伸，y 固定在落笔处，始终是水平的。
      if (stroke.kind && stroke.kind !== 'mosaic') {
        const start = stroke.points[0];
        const mark: SceneMark = {
          ...stroke,
          points: [start, { x: Math.max(0, Math.min(100, next.x)), y: start.y }]
        };
        draftRef.current = mark;
        setDraft(mark);
        return;
      }
      const last = stroke.points[stroke.points.length - 1];
      // 按画布像素判距离：太密的点没有信息量，只会让重绘变慢。
      const dx = (next.x - last.x) / 100 * scene.width;
      const dy = (next.y - last.y) / 100 * scene.height;
      if (Math.hypot(dx, dy) < 1.5) return;
      const mark: SceneMark = { ...stroke, points: [...stroke.points, next] };
      draftRef.current = mark;
      setDraft(mark);
      return;
    }
    if (!current) return;
    const point = toCanvas(event);
    switch (current.mode) {
      case 'free-picture': {
        const t = current.transform;
        let next: PictureTransform;
        if (current.action === 'resize') {
          next = resizePicture(current.box, t.rotate, current.corner, point, scene.width, scene.height);
        } else if (current.action === 'rotate') {
          const cx = current.box.x + current.box.w / 2, cy = current.box.y + current.box.h / 2;
          const delta = Math.atan2(point.y - cy, point.x - cx) - Math.atan2(current.start.y - cy, current.start.x - cx);
          next = { ...t, rotate: t.rotate + delta * 180 / Math.PI };
          if (props.snapPictures !== false && Math.abs(next.rotate - Math.round(next.rotate / 15) * 15) < 3)
            next.rotate = Math.round(next.rotate / 15) * 15;
        } else {
          next = { ...t, x: t.x + (point.x - current.start.x) / scene.width * 100,
            y: t.y + (point.y - current.start.y) / scene.height * 100 };
          if (props.snapPictures !== false && !event.altKey) {
            next = snapPicture(next, current.others, scene.width, scene.height, hitRadius(7));
            setGuides(pictureGuides(next, current.others, scene.width, scene.height));
          } else setGuides(null);
        }
        props.onTransformPicture?.(current.index, next);
        return;
      }
      case 'move-text': {
        const dx = point.x - current.start.x;
        const dy = point.y - current.start.y;
        if (Math.abs(dx) + Math.abs(dy) < 2 / Math.max(0.01, displayScaleRef.current)) return;
        onMoveText?.(
          current.id,
          clamp(current.origin.x + dx / Math.max(1, scene.width) * 100),
          clamp(current.origin.y + dy / Math.max(1, scene.height) * 100)
        );
        return;
      }
      case 'resize-text': {
        const ratio = Math.hypot(point.x - current.opposite.x, point.y - current.opposite.y) / current.startDist;
        const vertical = Math.abs(point.y - current.opposite.y) > Math.abs(point.x - current.opposite.x);
        onResizeText?.(current.id, clampFontSize(current.fontSize * ratio, scene.width), vertical);
        // 被拖把手的对角保持不动：锚点随缩放绕对角移动（A' = A + (1 - s)(O - A)），再写回百分比位置。
        const anchorX = current.anchor.x + (1 - ratio) * (current.opposite.x - current.anchor.x);
        const anchorY = current.anchor.y + (1 - ratio) * (current.opposite.y - current.anchor.y);
        onMoveText?.(
          current.id,
          clamp(anchorX / Math.max(1, scene.width) * 100),
          clamp(anchorY / Math.max(1, scene.height) * 100)
        );
        return;
      }
      case 'rotate-text': {
        const angle = Math.atan2(point.y - current.anchor.y, point.x - current.anchor.x);
        const degrees = current.rotate + (angle - current.startAngle) * 180 / Math.PI;
        onRotateText?.(current.id, normalizeDegrees(degrees));
        return;
      }
      case 'scale-image': {
        const dist = Math.hypot(point.x - current.center.x, point.y - current.center.y);
        onScaleImage?.(clampScale(current.scale * dist / current.startDist));
        return;
      }
      case 'move-image': {
        const dx = point.x - current.start.x;
        const dy = point.y - current.start.y;
        // 只是点一下选中图片时别把图碰歪：小于 2 个屏幕像素的抖动不算拖动。
        if (Math.hypot(dx, dy) < 2 / Math.max(0.0001, displayScaleRef.current)) return;
        const patch = panPicture(current.scene, current.rects, dx, dy, current.index);
        if (patch) onMoveImage?.(patch);
        return;
      }
    }
  };

  /** 松手：这一笔交给宿主存档；拖动则只是收尾。 */
  const end = () => {
    setGuides(null);
    const stroke = draftRef.current;
    draftRef.current = null;
    if (stroke) {
      setDraft(null);
      onStroke?.(stroke);
    }
    drag.current = null;
  };
  const cancel = () => {
    setGuides(null);
    draftRef.current = null;
    setDraft(null);
    drag.current = null;
  };
  /** 打码状态下右键：丢掉正在画的那一笔并退出打码，不弹右键菜单。 */
  const onContextMenu = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!painting) return;
    event.preventDefault();
    cancel();
    onEndPainting?.();
  };

  // 原位编辑框：位置 / 字号 / 旋转与 canvas 同一套「画布坐标 → 视图变换」，字形样式跟随图层。
  // 它是覆盖在 canvas 上的临时 DOM，只存在于编辑期，不参与导出。
  const editing = editingId ? scene.texts.find(item => item.id === editingId) : null;
  const base = size.w && size.h ? Math.min(size.w / Math.max(1, scene.width), size.h / Math.max(1, scene.height)) : 1;
  const displayScale = Math.max(0.0001, base * view.zoom);
  // 编辑框与画布文字框同尺寸：宽度按真实文字内容量出来（textarea 默认只有 cols=20 宽，
  // 长句会被裁掉，看起来「文字长度和编辑框长度不匹配」）。px/y 与选中框一样含描边留白。
  const editingBox = editing ? measureEditorBox(editing, scene.width) : null;
  const editorPad = editingBox ? -editingBox.x : 0;
  const editorStyle: CSSProperties | undefined = editing ? {
    left: `${size.w / 2 + view.panX + (editing.x / 100 * scene.width - scene.width / 2 + (editingBox?.x ?? 0)) * displayScale}px`,
    top: `${size.h / 2 + view.panY + (editing.y / 100 * scene.height - scene.height / 2 + (editingBox?.y ?? 0)) * displayScale}px`,
    width: editingBox ? `${Math.max(1, editingBox.w) * displayScale}px` : undefined,
    height: editingBox ? `${Math.max(1, editingBox.h) * displayScale}px` : undefined,
    padding: `${editorPad * displayScale}px`,
    color: editing.color,
    fontSize: `${clampFontSize(editing.fontSize, scene.width) * displayScale}px`,
    fontWeight: editing.bold ? 700 : 500,
    lineHeight: editing.vertical ? 1.12 : 1.2,
    writingMode: editing.vertical ? 'vertical-rl' : 'horizontal-tb',
    transform: `rotate(${Number.isFinite(editing.rotate) ? Number(editing.rotate) : 0}deg)`,
    transformOrigin: 'top left',
    textShadow: editing.outlineWidth > 0
      ? `${editing.outline} 0 0 ${editing.outlineWidth * 2 * displayScale}px`
      : undefined
  } : undefined;

  return <div ref={wrapRef} className={`${className ?? ''}${painting ? ' is-painting' : ''}${lockPictures ? ' is-picture-locked' : ''}`.trim()}>
    <canvas ref={canvasRef}
      className="scene-canvas"
      style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={cancel} />
    {editing && <textarea
      autoFocus
      className="scene-text-editor"
      aria-label="画面文字编辑"
      style={editorStyle}
      value={editing.text}
      onChange={event => onTextChange?.(editing.id, event.target.value)}
      onBlur={() => onEndEdit?.()}
      onKeyDown={event => {
        event.stopPropagation();
        if (event.key === 'Escape') { event.preventDefault(); onEndEdit?.(); }
      }}
      onPointerDown={event => event.stopPropagation()}/>}
  </div>;
}

/** 点在哪个图上：后画的在上面，从后往前找，与文字命中同一个顺序。 */
function pictureAt(rects: Box[], point: { x: number; y: number }): number {
  for (let index = rects.length - 1; index >= 0; index--) {
    const box = rects[index];
    if (point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h) return index;
  }
  return -1;
}
