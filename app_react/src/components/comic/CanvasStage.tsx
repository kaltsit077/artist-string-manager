import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { paintScene, textHandles } from './paint';
import { clampFontSize, hitTest, textBoxes, type Box, type Scene, type SceneMark } from './scene';

/** 图片 src 可能是几 MB 的 data URL；直接 join 会在每次渲染复制整串，只取短签名做依赖。 */
function sourceSignature(src: string): string {
  if (!src) return '0';
  const len = src.length;
  const mid = Math.floor(len / 2);
  return `${len}:${src.slice(0, 32)}:${src.slice(mid, mid + 32)}:${src.slice(-32)}`;
}

/**
 * 预览画布：一块 canvas + 尺寸观测 + 指针交互。
 *
 * 它只负责三件事：把 scene 画出来（调用与导出同一个 `paintScene`）、把指针位置换算成画布坐标、
 * 把拖动结果交回宿主。字体、排版、打码全在绘制层，组件里没有第二套几何。
 *
 * 编辑仍然交给 React：文字内容在右侧面板输入，这里只负责选中、拖动与涂抹。
 */
export function CanvasStage(props: {
  scene: Scene;
  /** 选中态（虚线框）；宿主自己持有，组件不存。 */
  selectedId?: string | null;
  /** 关闭后不抢指针：例如图片工具切到「裁剪」，这层只作参考。 */
  interactive?: boolean;
  /** 涂抹模式：按下拖动就画一笔，松手把这笔（画布百分比）交回宿主。 */
  painting?: boolean;
  /** 笔刷直径（画布设计坐标），与已交回的笔迹同一单位。 */
  brushWidth?: number;
  onStroke?: (mark: SceneMark) => void;
  onSelectText?: (id: string | null) => void;
  /** 文字拖动：交回画布百分比，宿主直接写回数据。 */
  onMoveText?: (id: string, xPercent: number, yPercent: number) => void;
  /** 选中文字的四角把手拖动：等比改字号（画布坐标），宿主写回 fontSize。 */
  onResizeText?: (id: string, fontSize: number) => void;
  /** 正在原位编辑的文字 id：命中时画布隐藏该段字，改由叠在画面上的输入框显示。 */
  editingId?: string | null;
  /** 双击画面上的文字：宿主把 editingId 指向它，开始原位编辑。 */
  onEditText?: (id: string) => void;
  /** 原位编辑框内容变化：宿主写回该图层的 text。 */
  onTextChange?: (id: string, text: string) => void;
  /** 收起编辑框（Esc / 失焦）。 */
  onEndEdit?: () => void;
  /** 空白处拖动：交回**本次增量**（画布坐标）与落点所在的那张图（-1 = 不在图上）。 */
  onMoveImage?: (dx: number, dy: number, index: number) => void;
  /** 底部向上渐隐到白色的高度（画布设计坐标）：卡片图片区传它，导出用同一个值。 */
  fadeBottom?: number;
  className?: string;
}) {
  const { scene, selectedId, interactive = true, painting = false, brushWidth = 36, onStroke, onSelectText, onMoveText, onResizeText, onMoveImage, fadeBottom, className, editingId, onEditText, onTextChange, onEndEdit } = props;
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const imagesRef = useRef<Array<HTMLImageElement | null>>([]);
  const boxesRef = useRef<Array<{ id: string; box: Box }>>([]);
  const rectsRef = useRef<Box[]>([]);
  /** 正在画的那一笔：命途与已提交的笔迹一样（画布百分比 + 笔刷直径），松手才交给宿主。 */
  const [draft, setDraft] = useState<SceneMark | null>(null);
  const draftRef = useRef<SceneMark | null>(null);
  const drag = useRef<{
    id: string | null;
    /** resize = 拖四角把手等比改字号；move = 拖文字或图片。 */
    mode: 'move' | 'resize';
    /** 落点所在的那张图：多图拼接时拖动只挪这一张，-1 表示不在图上。 */
    index: number;
    /** 按下点：文字用「起点 + 累计位移」算绝对值，图片只要增量。 */
    start: { x: number; y: number };
    /** 上一次的指针位置：图片位移按增量给，宿主累加不会翻倍。 */
    last: { x: number; y: number };
    origin: { x: number; y: number };
    /** resize 起点：字号与文字锚点，按对角距离比例缩放。 */
    resize?: { fontSize: number; center: { x: number; y: number }; startDist: number };
    moved: boolean;
  } | null>(null);
  const [loaded, setLoaded] = useState(0);
  const srcKey = scene.pictures.map(picture => sourceSignature(picture.src)).join(',');
  const showHandles = Boolean(onResizeText);
  /** 同一帧里的多次状态更新只画一次；旧绘制结果到达时直接丢掉，避免拖动手感发黏。 */
  const paintFrame = useRef(0);
  const paintSeq = useRef(0);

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

  // 绘制：一切状态变化都走这里，绘制即布局（boxes / rects 直接给命中检测用）。
  // 正在画的那一笔当成最后一条笔迹一起画，松手前后画面不会跳。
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
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pixelW, pixelH);
      // 显示尺寸 / 画布尺寸 = 预览缩放；场景仍按设计坐标画，打码格也跟着等比。
      const ratio = size.w / scene.width;
      ctx.scale(ratio * dpr, ratio * dpr);
      const target = draft ? { ...scene, marks: [...scene.marks, draft] } : scene;
      void paintScene(ctx, target, imagesRef.current, { selectedId, fadeBottom, showHandles, hiddenTextId: editingId }).then(result => {
        if (seq !== paintSeq.current) return;
        boxesRef.current = result.boxes;
        rectsRef.current = result.rects;
      });
    });
    return () => {
      if (paintFrame.current) cancelAnimationFrame(paintFrame.current);
      paintFrame.current = 0;
    };
  }, [scene, size, selectedId, loaded, draft, fadeBottom, showHandles, editingId]);

  /** 客户端坐标 → 画布坐标（设计坐标）。 */
  const toCanvas = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) / Math.max(1, rect.width) * scene.width,
      y: (event.clientY - rect.top) / Math.max(1, rect.height) * scene.height
    };
  };
  const toPercent = (point: { x: number; y: number }) => ({
    x: point.x / Math.max(1, scene.width) * 100,
    y: point.y / Math.max(1, scene.height) * 100
  });

  /** 双击画面文字：命中即进入原位编辑。单击仍走拖动逻辑，互不干扰。 */
  const onDoubleClick = (event: ReactMouseEvent<HTMLCanvasElement>) => {
    if (!interactive || painting || !onEditText) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const point = {
      x: (event.clientX - rect.left) / Math.max(1, rect.width) * scene.width,
      y: (event.clientY - rect.top) / Math.max(1, rect.height) * scene.height
    };
    const id = hitTest(boxesRef.current, point);
    if (id) { event.preventDefault(); onEditText(id); }
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    // 涂抹优先：这一层此刻只用来画，不再选中或拖图。
    if (painting) {
      const mark: SceneMark = { points: [toPercent(toCanvas(event))], width: Math.max(4, brushWidth) };
      draftRef.current = mark;
      setDraft(mark);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (!interactive) return;
    const point = toCanvas(event);
    // 把手命中优先：选中的文字四角把手，按下就进入等比缩放，不触发拖动/取消选中。
    if (onResizeText && selectedId) {
      const box = boxesRef.current.find(item => item.id === selectedId)?.box;
      if (box) {
        const handle = textHandles(box).find(h => Math.hypot(h.x - point.x, h.y - point.y) <= Math.max(8, box.w * 0.02));
        if (handle) {
          const text = scene.texts.find(item => item.id === selectedId);
          if (text) {
            // 对角：锚点取把手对面的角，等比缩放就是新距离 / 原距离。
            const opposite = textHandles(box).find(h => h.x !== handle.x && h.y !== handle.y)!;
            drag.current = {
              id: selectedId, mode: 'resize', index: -1, start: point, last: point,
              origin: { x: text.x, y: text.y },
              resize: {
                fontSize: text.fontSize, center: opposite,
                startDist: Math.max(1, Math.hypot(point.x - opposite.x, point.y - opposite.y))
              },
              moved: false
            };
            event.currentTarget.setPointerCapture(event.pointerId);
            return;
          }
        }
      }
    }
    const id = hitTest(boxesRef.current, point);
    if (id) {
      const text = scene.texts.find(item => item.id === id);
      onSelectText?.(id);
      if (!text || !onMoveText) return;
      drag.current = { id, mode: 'move', index: -1, start: point, last: point, origin: { x: text.x, y: text.y }, moved: false };
    } else {
      onSelectText?.(null);
      if (!onMoveImage) return;
      const index = pictureAt(rectsRef.current, point);
      drag.current = { id: null, mode: 'move', index, start: point, last: point, origin: { x: 0, y: 0 }, moved: false };
    }
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (painting) {
      const current = draftRef.current;
      if (!current) return;
      const point = toCanvas(event);
      const next = toPercent(point);
      const last = current.points[current.points.length - 1];
      // 按画布像素判距离：太密的点没有信息量，只会让重绘变慢。
      const dx = (next.x - last.x) / 100 * scene.width;
      const dy = (next.y - last.y) / 100 * scene.height;
      if (Math.hypot(dx, dy) < 1.5) return;
      const mark: SceneMark = { ...current, points: [...current.points, next] };
      draftRef.current = mark;
      setDraft(mark);
      return;
    }
    const current = drag.current;
    if (!current) return;
    const point = toCanvas(event);
    const dx = point.x - current.start.x;
    const dy = point.y - current.start.y;
    if (!current.moved && Math.abs(dx) + Math.abs(dy) < 2) return;
    current.moved = true;
    if (current.mode === 'resize' && current.resize) {
      const dist = Math.hypot(point.x - current.resize.center.x, point.y - current.resize.center.y);
      const size = clampFontSize(Math.round(current.resize.fontSize * dist / current.resize.startDist), scene.width);
      onResizeText?.(current.id!, size);
    } else if (current.id) {
      onMoveText?.(
        current.id,
        clamp(current.origin.x + dx / scene.width * 100),
        clamp(current.origin.y + dy / scene.height * 100)
      );
    } else {
      onMoveImage?.(point.x - current.last.x, point.y - current.last.y, current.index);
    }
    current.last = point;
  };

  /** 松手：这一笔交给宿主存档；拖动则只是收尾。 */
  const end = () => {
    const stroke = draftRef.current;
    draftRef.current = null;
    if (stroke) {
      setDraft(null);
      onStroke?.(stroke);
    }
    drag.current = null;
  };
  const cancel = () => {
    draftRef.current = null;
    setDraft(null);
    drag.current = null;
  };

  // 原位编辑框：位置/字号与 canvas 同一套百分比 + 显示缩放，字形样式跟随图层。
  // 它是覆盖在 canvas 上的临时 DOM，只存在于编辑期，不参与导出。
  const editing = editingId ? scene.texts.find(item => item.id === editingId) : null;
  const displayScale = size.w / Math.max(1, scene.width);
  const editorStyle: CSSProperties | undefined = editing ? {
    left: `${editing.x}%`,
    top: `${editing.y}%`,
    color: editing.color,
    fontSize: `${Math.max(8, editing.fontSize) * displayScale}px`,
    fontWeight: editing.bold ? 700 : 500,
    lineHeight: editing.vertical ? 1.12 : 1.2,
    writingMode: editing.vertical ? 'vertical-rl' : 'horizontal-tb',
    textShadow: editing.outlineWidth > 0
      ? `${editing.outline} 0 0 ${editing.outlineWidth * 2 * displayScale}px`
      : undefined
  } : undefined;

  return <div ref={wrapRef} className={`${className ?? ''}${painting ? ' is-painting' : ''}`.trim()}>
    <canvas ref={canvasRef}
      className="scene-canvas"
      style={{ width: '100%', height: '100%', display: 'block', touchAction: 'none' }}
      onDoubleClick={onDoubleClick}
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

const clamp = (value: number) => Math.max(0, Math.min(100, value));

/** 点在哪个图上：后画的在上面，从后往前找，与文字命中同一个顺序。 */
function pictureAt(rects: Box[], point: { x: number; y: number }): number {
  for (let index = rects.length - 1; index >= 0; index--) {
    const box = rects[index];
    if (point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h) return index;
  }
  return -1;
}
