import type { Box, Point } from './scene';

/** 中心、宽高按画布百分比保存，旋转为角度。 */
export type PictureTransform = { x: number; y: number; w: number; h: number; rotate: number };

/** 自由摆放里没有显式变换时的出厂落点：首张铺满，其余 65% 宽、依次右下错开。
 *  同一公式既用于写入 transform，也用于兜底，所以写回后再排序不会跳。 */
export function freeDefaultBox(size: { w: number; h: number }, canvas: { w: number; h: number }, index: number): Box {
  const ratio = size.w && size.h ? size.w / size.h : 1;
  const w = Math.min(canvas.w, canvas.h * ratio) * (index ? .65 : 1);
  const h = w / ratio;
  return {
    x: (canvas.w - w) / 2 + Math.min(index * 12, canvas.w / 5),
    y: (canvas.h - h) / 2 + Math.min(index * 12, canvas.h / 5),
    w, h
  };
}
export function transformBox(t: PictureTransform, width: number, height: number): Box {
  const w = width * t.w / 100, h = height * t.h / 100;
  return { x: width * t.x / 100 - w / 2, y: height * t.y / 100 - h / 2, w, h };
}
/** 一层在画布上实际占用的外接矩形（含旋转）：画布收放 / 贴合内容底边按它算，不用未旋转的摆放框。 */
export function pictureBounds(t: PictureTransform, width: number, height: number): Box {
  const cx = width * t.x / 100, cy = height * t.y / 100;
  const r = t.rotate * Math.PI / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
  const w = width * t.w / 100, h = height * t.h / 100;
  const bw = w * c + h * s, bh = w * s + h * c;
  return { x: cx - bw / 2, y: cy - bh / 2, w: bw, h: bh };
}
export function localPicturePoint(p: Point, box: Box, angle: number): Point {
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const r = -angle * Math.PI / 180, dx = p.x - cx, dy = p.y - cy;
  return { x: cx + dx * Math.cos(r) - dy * Math.sin(r), y: cy + dx * Math.sin(r) + dy * Math.cos(r) };
}
export const transformFromBox = (b: Box, width: number, height: number, rotate = 0): PictureTransform => ({
  x: (b.x + b.w / 2) / width * 100, y: (b.y + b.h / 2) / height * 100,
  w: b.w / width * 100, h: b.h / height * 100, rotate
});
export function pictureHandles(box: Box) {
  const { x, y, w, h } = box;
  return [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
}
export function rotatePoint(p: Point, center: Point, angle: number): Point {
  const r = angle * Math.PI / 180, x = p.x - center.x, y = p.y - center.y;
  return { x: center.x + x * Math.cos(r) - y * Math.sin(r), y: center.y + x * Math.sin(r) + y * Math.cos(r) };
}
export function resizePicture(box: Box, angle: number, corner: number, point: Point, width: number, height: number): PictureTransform {
  const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
  const local = localPicturePoint(point, box, angle);
  const opposite = pictureHandles(box)[(corner + 2) % 4];
  const w = Math.max(8, Math.abs(local.x - opposite.x)), h = Math.max(8, Math.abs(local.y - opposite.y));
  const midpoint = rotatePoint({ x: (local.x + opposite.x) / 2, y: (local.y + opposite.y) / 2 }, center, angle);
  return transformFromBox({ x: midpoint.x - w / 2, y: midpoint.y - h / 2, w, h }, width, height, angle);
}
function extents(p: PictureTransform, width: number, height: number) {
  const r = p.rotate * Math.PI / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
  return { w: (p.w * width * c + p.h * height * s) / Math.max(1, width),
    h: (p.w * width * s + p.h * height * c) / Math.max(1, height) };
}
export function pictureGuides(t: PictureTransform, others: PictureTransform[], width: number, height: number) {
  const b = extents(t, width, height), xs = [0, 50, 100], ys = [0, 50, 100];
  for (const other of others) {
    const o = extents(other, width, height);
    xs.push(other.x - o.w / 2, other.x, other.x + o.w / 2);
    ys.push(other.y - o.h / 2, other.y, other.y + o.h / 2);
  }
  return {
    x: xs.find(v => [t.x - b.w / 2, t.x, t.x + b.w / 2].some(e => Math.abs(e - v) * width / 100 < .5)),
    y: ys.find(v => [t.y - b.h / 2, t.y, t.y + b.h / 2].some(e => Math.abs(e - v) * height / 100 < .5))
  };
}
export function pictureContains(p: Point, box: Box, angle: number): boolean {
  const q = localPicturePoint(p, box, angle);
  return q.x >= box.x && q.y >= box.y && q.x <= box.x + box.w && q.y <= box.y + box.h;
}
export function snapPicture(t: PictureTransform, others: PictureTransform[], width: number, height: number, threshold: number): PictureTransform {
  const axis = (center: number, size: number, targets: number[], pixels: number) => {
    let delta = 0, best = threshold / Math.max(1, pixels) * 100;
    for (const edge of [center - size / 2, center, center + size / 2]) {
      for (const target of targets) {
        const d = target - edge;
        if (Math.abs(d) <= best) { best = Math.abs(d); delta = d; }
      }
    }
    return center + delta;
  };
  // 旋转后的外接矩形用于对齐。
  const box = extents(t, width, height);
  const xs = [0, 50, 100], ys = [0, 50, 100];
  for (const other of others) {
    const b = extents(other, width, height);
    xs.push(other.x - b.w / 2, other.x, other.x + b.w / 2);
    ys.push(other.y - b.h / 2, other.y, other.y + b.h / 2);
  }
  return { ...t, x: axis(t.x, box.w, xs, width), y: axis(t.y, box.h, ys, height) };
}
