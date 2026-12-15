/**
 * 图片工具的纯几何：裁剪矩形、比例锁定、坐标换算。
 * 这里不碰 DOM、不读文件，渲染层只负责把指针位移除以显示缩放后传进来。
 *
 * 坐标约定：
 * - crop 用原图像素，原点在左上角；null 表示整张图。
 * - 文字图层沿用原图百分比（x/y 0~100），裁剪只是显示窗口，不会把图层坐标改写成裁剪坐标，
 *   所以先加字再裁剪、先裁剪再加字，字都粘在画面内容上，不会跟着窗口漂移。
 */

export type CropRect = { x: number; y: number; w: number; h: number };
export type CropHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type CropRatio = { key: string; label: string; value: number | null };

/** 比例只给常用档位：自由 + 头像/封面/竖图，够用且不堆菜单。 */
export const CROP_RATIOS: CropRatio[] = [
  { key: 'free', label: '自由', value: null },
  { key: '1:1', label: '1:1', value: 1 },
  { key: '4:3', label: '4:3', value: 4 / 3 },
  { key: '3:4', label: '3:4', value: 3 / 4 },
  { key: '16:9', label: '16:9', value: 16 / 9 },
  { key: '9:16', label: '9:16', value: 9 / 16 }
];

/** 裁剪框最小边：再小就抓不住把手，也没有实际用途。 */
const MIN_CROP = 24;

const clamp = (value: number, min: number, max: number) => (max < min ? min : Math.min(Math.max(value, min), max));
const round = (value: number) => Math.round(value);

export function fullCrop(imgW: number, imgH: number): CropRect {
  return { x: 0, y: 0, w: Math.max(1, imgW), h: Math.max(1, imgH) };
}

/** 收口：尺寸不小于最小边、整框不越出原图。所有入口（拖动、比例、重置）都过这一关。 */
export function clampCrop(rect: CropRect, imgW: number, imgH: number): CropRect {
  const minW = Math.min(MIN_CROP, imgW);
  const minH = Math.min(MIN_CROP, imgH);
  const w = clamp(round(rect.w), minW, imgW);
  const h = clamp(round(rect.h), minH, imgH);
  return {
    x: clamp(round(rect.x), 0, imgW - w),
    y: clamp(round(rect.y), 0, imgH - h),
    w,
    h
  };
}

/** 整框平移：撞到边界就贴住，不改变尺寸。 */
export function moveCrop(rect: CropRect, dx: number, dy: number, imgW: number, imgH: number): CropRect {
  const x = clamp(rect.x + dx, 0, Math.max(0, imgW - rect.w));
  const y = clamp(rect.y + dy, 0, Math.max(0, imgH - rect.h));
  return { ...rect, x: round(x), y: round(y) };
}

/** 按当前框的中心换成指定比例：取框内能放下的最大同比例矩形，只缩不放，手感可预期。 */
export function fitRatio(rect: CropRect, ratio: number, imgW: number, imgH: number): CropRect {
  const cx = rect.x + rect.w / 2;
  const cy = rect.y + rect.h / 2;
  let w = Math.min(rect.w, rect.h * ratio);
  let h = w / ratio;
  if (w > imgW) { w = imgW; h = w / ratio; }
  if (h > imgH) { h = imgH; w = h * ratio; }
  return clampCrop({ x: cx - w / 2, y: cy - h / 2, w, h }, imgW, imgH);
}

/**
 * 拖动把手调整尺寸。dx/dy 已换算成原图像素。
 * ratio 为空是自由拖动；有比例时，角点由指针到锚点的较大位移驱动，边中点只驱动一个方向、
 * 另一个方向以框中心对齐 —— 和常见截图工具一致，不会出现「拖横边却把高度也带歪」的怪手感。
 */
export function resizeCrop(
  rect: CropRect, handle: CropHandle, dx: number, dy: number, ratio: number | null, imgW: number, imgH: number
): CropRect {
  const minW = Math.min(MIN_CROP, imgW);
  const minH = Math.min(MIN_CROP, imgH);
  const left = rect.x;
  const right = rect.x + rect.w;
  const top = rect.y;
  const bottom = rect.y + rect.h;
  const west = handle.includes('w');
  const east = handle.includes('e');
  const north = handle.includes('n');
  const south = handle.includes('s');

  if (!ratio) {
    let x = left, y = top, w = rect.w, h = rect.h;
    if (west) { x = clamp(left + dx, 0, right - minW); w = right - x; }
    if (east) w = clamp(rect.w + dx, minW, imgW - left);
    if (north) { y = clamp(top + dy, 0, bottom - minH); h = bottom - y; }
    if (south) h = clamp(rect.h + dy, minH, imgH - top);
    return clampCrop({ x, y, w, h }, imgW, imgH);
  }

  // 角点：锚点是不动的对角，指针离它多远就取多大，横竖取较大的一边再按比例归一。
  if (handle.length === 2) {
    const ax = west ? right : left;
    const ay = north ? bottom : top;
    const px = (west ? left : right) + dx;
    const py = (north ? top : bottom) + dy;
    const maxW = Math.min(west ? ax : imgW - ax, (north ? ay : imgH - ay) * ratio);
    const minTarget = Math.min(maxW, Math.max(minW, minH * ratio));
    const wanted = Math.max(Math.abs(px - ax), Math.abs(py - ay) * ratio);
    const w = clamp(wanted, minTarget, maxW);
    const h = w / ratio;
    return clampCrop({ x: west ? ax - w : ax, y: north ? ay - h : ay, w, h }, imgW, imgH);
  }

  // 左右边：宽度驱动，垂直方向以原框中心对齐；上下边同理。比例极端时先让宽高都不越界。
  if (east || west) {
    const px = (west ? left : right) + dx;
    const maxW = Math.min(west ? right : imgW - left, imgH * ratio);
    const w = clamp(west ? right - px : px - left, Math.min(maxW, Math.max(minW, minH * ratio)), maxW);
    const h = w / ratio;
    const y = clamp(top + rect.h / 2 - h / 2, 0, imgH - h);
    return clampCrop({ x: west ? right - w : left, y, w, h }, imgW, imgH);
  }

  const py = (north ? top : bottom) + dy;
  const cx = left + rect.w / 2;
  const maxH = Math.min(north ? bottom : imgH - top, (2 * Math.min(cx, imgW - cx)) / ratio);
  const h = clamp(north ? bottom - py : py - top, Math.min(maxH, Math.max(minH, minW / ratio)), maxH);
  const w = h * ratio;
  const x = clamp(cx - w / 2, 0, imgW - w);
  return clampCrop({ x, y: north ? bottom - h : top, w, h }, imgW, imgH);
}

/** 原图放进裁剪窗口的定位样式：宽高按窗口放大，左上角用负偏移把窗口外的部分推到框外。 */
export function imageInCrop(crop: CropRect, imgW: number, imgH: number) {
  return {
    width: `${(imgW / crop.w) * 100}%`,
    height: `${(imgH / crop.h) * 100}%`,
    left: `${(-crop.x / crop.w) * 100}%`,
    top: `${(-crop.y / crop.h) * 100}%`
  };
}

/* ---------- 画面变换（缩放 / 位置）与画布视图缩放 ---------- */

/**
 * 画面缩放：图片内容在画框里的倍率，预览与导出共用一份。
 * 不再锁 1~2.5：允许缩到 1 以下、放大到 8，连续任意值；按钮只负责 ±0.1 的轻推。
 */
export const SCALE_MIN = 0.2;
export const SCALE_MAX = 8;
export const SCALE_STEP = 0.1;
export const SCALE_SLIDER_STEP = 0.01;
export const SCALE_DEFAULT = 1;

export function clampScale(value: number): number {
  const safe = Number.isFinite(value) ? value : SCALE_DEFAULT;
  return Math.round(Math.min(SCALE_MAX, Math.max(SCALE_MIN, safe)) * 100) / 100;
}
export const nudgeScale = (value: number, delta: number = SCALE_STEP) => clampScale(value + delta);
/** 缩放显示文案：去掉尾随 0（1× / 1.2× / 1.25×）。 */
export const formatScale = (value: number) => `${Number(clampScale(value).toFixed(2))}×`;

/** 图片在画框里的位置百分比（0~100，50 = 居中），预览与导出共用。 */
export const clampPosition = (value: number) =>
  Math.min(100, Math.max(0, Number.isFinite(value) ? value : 50));

/** 画布视图缩放：只影响编辑时的查看比例和平移，不进入 Scene、不影响导出。 */
export const VIEW_ZOOM_MIN = 0.25;
export const VIEW_ZOOM_MAX = 4;
export const VIEW_ZOOM_STEP = 0.1;
export const VIEW_ZOOM_DEFAULT = 1;

export function clampViewZoom(value: number): number {
  const safe = Number.isFinite(value) ? value : VIEW_ZOOM_DEFAULT;
  return Math.round(Math.min(VIEW_ZOOM_MAX, Math.max(VIEW_ZOOM_MIN, safe)) * 100) / 100;
}

export type StageView = { zoom: number; panX: number; panY: number };
export const DEFAULT_STAGE_VIEW: StageView = { zoom: VIEW_ZOOM_DEFAULT, panX: 0, panY: 0 };

/**
 * 把画幅百分比从一个矩形搬到另一个矩形（裁剪 / 撤销裁剪时文字、笔迹跟随画面）。
 * from / to 用同一套像素坐标（原图像素）；返回相对 to 的百分比，允许落在 0~100 之外。
 */
export function remapPercent(point: { x: number; y: number }, from: CropRect, to: CropRect) {
  const absX = from.x + (point.x / 100) * Math.max(1, from.w);
  const absY = from.y + (point.y / 100) * Math.max(1, from.h);
  return {
    x: ((absX - to.x) / Math.max(1, to.w)) * 100,
    y: ((absY - to.y) / Math.max(1, to.h)) * 100
  };
}
