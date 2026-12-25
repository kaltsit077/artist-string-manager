import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { moveCrop, resizeCrop, type CropHandle, type CropRect } from '../../lib/image-edit';

/**
 * 裁剪舞台：一块容器 + 一张 contain 显示的图 + 一个裁剪框（压暗、三分线、八个把手）。
 *
 * 只做一件事——把指针位移换算成原图像素矩形，然后通过 onChange 交出去；它不持有裁剪状态，
 * 也不认识调用方是谁。图片工具、漫画卡片、文字卡片都用这一个组件，拖动手感只有一份。
 *
 * 坐标约定与 lib/image-edit.ts 一致：crop 是原图像素，null 表示还没量到原图 / 不需要框。
 */

/** 八个把手，视觉顺序：左上 → 上 → 右上 → 右 → 右下 → 下 → 左下 → 左。 */
export const CROP_HANDLES: CropHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

export type StageSize = { w: number; h: number };

/** 原图尺寸：调用方已经量过就传自然尺寸进来，同一张图不会解码两次。 */
export function useNaturalSize(src: string, known?: StageSize): StageSize {
  const knownW = known?.w ?? 0;
  const knownH = known?.h ?? 0;
  const [size, setSize] = useState<StageSize>({ w: knownW, h: knownH });

  useEffect(() => {
    if (knownW && knownH) { setSize({ w: knownW, h: knownH }); return; }
    if (!src) { setSize({ w: 0, h: 0 }); return; }
    let alive = true;
    const probe = new Image();
    probe.onload = () => { if (alive) setSize({ w: probe.naturalWidth, h: probe.naturalHeight }); };
    probe.src = src;
    return () => { alive = false; };
  }, [src, knownW, knownH]);

  return size;
}

export function CropStage({ src, natural, crop, ratio = null, circular = false, onChange, className }: {
  src: string;
  /** 原图尺寸；不传就自己解码量一次。 */
  natural?: StageSize;
  crop: CropRect | null;
  /** 锁定的宽高比；null = 自由。 */
  ratio?: number | null;
  /** 圆形头像裁切：方框按圆形显示取景，锁 1:1 后预览与导出都是圆形头像。 */
  circular?: boolean;
  onChange: (rect: CropRect) => void;
  className?: string;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState({ w: 0, h: 0 });
  const size = useNaturalSize(src, natural);
  const drag = useRef<{ mode: CropHandle | 'move'; x: number; y: number; start: CropRect } | null>(null);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setFrame(prev => (prev.w === el.clientWidth && prev.h === el.clientHeight
      ? prev : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // 图按 contain 铺：显示矩形单独算一份，裁剪框按它定位，letterbox 两侧也照得住。
  const fit = size.w && size.h && frame.w && frame.h ? Math.min(frame.w / size.w, frame.h / size.h) : 0;
  const shown = fit ? { x: (frame.w - size.w * fit) / 2, y: (frame.h - size.h * fit) / 2 } : { x: 0, y: 0 };

  const startDrag = (event: ReactPointerEvent<HTMLElement>, mode: CropHandle | 'move') => {
    if (!crop || !fit) return;
    event.preventDefault();
    if (mode !== 'move') event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { mode, x: event.clientX, y: event.clientY, start: crop };
  };
  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (!current || !fit) return;
    // 指针位移先除以显示缩放，再进纯函数：几何只认原图像素。
    const dx = (event.clientX - current.x) / fit;
    const dy = (event.clientY - current.y) / fit;
    onChange(current.mode === 'move'
      ? moveCrop(current.start, dx, dy, size.w, size.h)
      : resizeCrop(current.start, current.mode, dx, dy, ratio, size.w, size.h));
  };
  const endDrag = () => { drag.current = null; };

  return <div ref={wrapRef} className={`crop-stage${className ? ` ${className}` : ''}`}>
    {src && <img className="crop-stage-img" src={src} alt="待裁剪图片" draggable={false}/>}
    {src && !fit && <span className="crop-stage-loading">正在读取图片…</span>}
    {fit > 0 && crop && <div className={`image-crop-box${circular ? ' is-circular' : ''}`} style={{
      left: `${shown.x + crop.x * fit}px`,
      top: `${shown.y + crop.y * fit}px`,
      width: `${crop.w * fit}px`,
      height: `${crop.h * fit}px`
    }}
      onPointerDown={event => startDrag(event, 'move')}
      onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}>
      <span className="image-crop-line is-v" style={{ left: '33.333%' }}/>
      <span className="image-crop-line is-v" style={{ left: '66.666%' }}/>
      <span className="image-crop-line is-h" style={{ top: '33.333%' }}/>
      <span className="image-crop-line is-h" style={{ top: '66.666%' }}/>
      {CROP_HANDLES.map(handle => <span key={handle} className={`image-crop-handle is-${handle}`} aria-hidden="true"
        onPointerDown={event => startDrag(event, handle)}
        onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}/>)}
    </div>}
  </div>;
}
