/**
 * Scene：一张画布上「该画什么」的纯数据 + 纯几何。
 *
 * 这里不碰 DOM、不碰 React、不碰指针事件，只回答三个问题：
 * 1. 画布多大、每张图落在哪（`pictureRects`）；
 * 2. 每段文字占多大一块（`measureTextRect`）；
 * 3. 指针点到的是哪段文字（`hitTest`）。
 *
 * 绘制在 `paint.ts`，交互在 `CanvasStage.tsx`。坐标一律是「画布坐标」：
 * 漫画卡的画布是 568 × 图片框高（设计尺寸），图片工具的画布是取景窗口的原图像素。
 * 于是同一份场景既能 1:1 画进预览 canvas，也能乘 2 / 4 画进导出 canvas，不需要第二套换算。
 */
import type { CropRect } from '../../lib/image-edit';

/** 漫画气泡样式。none = 纯文字，其余六种共用同一套 canvas 绘制（paint.ts#drawBubble）。 */
export type BubbleStyle = 'none' | 'speech' | 'thought' | 'shout' | 'narration' | 'duo' | 'sms';

/** 面板选项：键与绘制分支一一对应，新增样式只在这里和 paint.ts#drawBubble 各加一处。 */
export const BUBBLE_STYLES: Array<{ key: BubbleStyle; label: string }> = [
  { key: 'none', label: '无' },
  { key: 'speech', label: '对话' },
  { key: 'thought', label: '思考' },
  { key: 'shout', label: '尖叫' },
  { key: 'narration', label: '叙述' },
  { key: 'duo', label: '双人' },
  { key: 'sms', label: '短信' }
];

export type SceneText = {
  id: string;
  text: string;
  /** 相对画布左上角的百分比（0~100）。卡片与图片工具都用这个语义，换画布尺寸不会漂。 */
  x: number;
  y: number;
  /** 画布坐标里的字号。 */
  fontSize: number;
  color: string;
  outline: string;
  outlineWidth: number;
  bold: boolean;
  vertical: boolean;
  /** 气泡样式；缺省按 none 处理，兼容旧数据。 */
  bubble?: BubbleStyle;
};

export type ScenePicture = {
  src: string;
  /**
   * 取景窗口（原图像素）。**只有「画布就是取景窗口」时才传**（图片工具）：
   * 此时 src 是原图，画布 1:1 映射后再平移 -crop.x / -crop.y。
   * 卡片画面在裁剪确认时已经裁成新 src，只能传 src——带上 crop 会把画面整体推偏。
   */
  crop?: CropRect | null;
  /**
   * 拼接连里的左右偏移（百分比，50 = 居中，0 = 左移半个图宽）。
   * 只影响多图拼接中的这一张：每张各自挪，不再是整块平移。单图不用它（走 scene.x）。
   */
  offsetX?: number;
};

/** 画笔笔迹的一个点：画布百分比，与文字同一套语义（换画布尺寸 / 倍率都不漂）。 */
export type SceneMarkPoint = { x: number; y: number };

/** 一笔涂抹：一条笔迹 + 笔刷直径（画布设计坐标）。打码不再按文字块盖，改成在画面上画。 */
export type SceneMark = {
  points: SceneMarkPoint[];
  width: number;
};

export type Scene = {
  /** 画布尺寸（设计坐标）。绘制与导出都用它，预览只负责缩放显示。 */
  width: number;
  height: number;
  /** 按顺序自上而下拼接；单张时走 fit / scale / x / y。 */
  pictures: ScenePicture[];
  texts: SceneText[];
  /** 涂抹打码的笔迹，画在图与字之上。 */
  marks: SceneMark[];
  fit: 'cover' | 'contain';
  /** 图片缩放（1~2.5），只在单图、无 crop 时生效。 */
  scale: number;
  /** 位移百分比（0~100）：50 表示居中，越小越往左上。 */
  x: number;
  y: number;
  /** 多图拼接的间距（画布坐标）。 */
  gap: number;
};

export type Size = { w: number; h: number };
export type Box = { x: number; y: number; w: number; h: number };

export function createScene(patch: Partial<Scene> & { width: number; height: number }): Scene {
  return { pictures: [], texts: [], marks: [], fit: 'cover', scale: 1, x: 50, y: 50, gap: 0, ...patch };
}

/** 裁掉牛顿负号与零：位移百分比夹在 0~100，避免拖动把图甩出画面后回不来。 */
const clampPercent = (value: number) => Math.max(0, Math.min(100, Number.isFinite(value) ? value : 50));

/**
 * 每张图在画布里的落点。三种情形共用这一处：
 * - 有 crop：取景窗口 1:1 铺满画布（图片工具）；
 * - 单张无 crop：cover / contain + scale + 位移（漫画卡主图）；
 * - 多张：按顺序竖向拼接，统一宽度 = 画布宽 × scale；每张另有自己的左右偏移（`offsetX`），
 *   y% 决定从哪一段看起。
 */
export function pictureRects(scene: Scene, sizes: Size[]): Box[] {
  const { width, height } = scene;
  const pics = scene.pictures;
  if (!pics.length) return [];
  if (pics.length === 1) {
    const size = sizes[0];
    const crop = pics[0].crop;
    if (crop && crop.w > 0 && crop.h > 0) {
      // 取景：画布就是 crop 的尺寸，1:1 映射（多乘出来的部分由 canvas 裁掉）。
      return [{ x: -crop.x, y: -crop.y, w: (size?.w || crop.w), h: (size?.h || crop.h) }];
    }
    if (!size || !size.w || !size.h) return [{ x: 0, y: 0, w: width, h: height }];
    const base = scene.fit === 'cover'
      ? Math.max(width / size.w, height / size.h)
      : Math.min(width / size.w, height / size.h);
    const scale = base * Math.max(1, scene.scale || 1);
    const dw = size.w * scale;
    const dh = size.h * scale;
    return [{
      x: (width - dw) * clampPercent(scene.x) / 100,
      y: (height - dh) * clampPercent(scene.y) / 100,
      w: dw,
      h: dh
    }];
  }
  const scale = Math.max(1, scene.scale || 1);
  const widthUsed = width * scale;
  const heights = sizes.map((size, index) => size && size.w > 0
    ? widthUsed * size.h / size.w
    : widthUsed * 0.75);
  const gap = Math.max(0, scene.gap || 0);
  const total = heights.reduce((sum, value) => sum + value, 0) + gap * (pics.length - 1);
  // 多图时横向只认每张自己的偏移：居中是 50，左右各可挪半张图宽（可以露出画布外）。
  const centered = (width - widthUsed) / 2;
  let dy = (height - total) * clampPercent(scene.y) / 100;
  return heights.map((h, index) => {
    const offset = (clampPercent(pics[index].offsetX ?? 50) - 50) / 100 * widthUsed;
    const box = { x: centered + offset, y: dy, w: widthUsed, h };
    dy += h + gap;
    return box;
  });
}

/** 字号夹到画布能放下的范围：太大的字会撑爆画布，太小的字在导出里看不清。 */
export function clampFontSize(size: number, canvasWidth: number): number {
  const value = Number.isFinite(size) ? size : 0;
  return Math.max(8, Math.min(Math.max(16, canvasWidth * 0.8), Math.round(value)));
}

/**
 * 量一段文字占的框（画布坐标）。预览的命中检测、选中框、打码矩形都用它，不再另写一套排版。
 * 打码的框按「不画字时的占位」算——字被遮住，位置和排版仍与没打码时一模一样。
 */
export function measureTextRect(ctx: CanvasRenderingContext2D, text: SceneText, canvasWidth: number): Box {
  const size = clampFontSize(text.fontSize, canvasWidth);
  const rows = String(text.text ?? '').split('\n');
  ctx.save();
  ctx.font = `${text.bold ? '700' : '500'} ${size}px sans-serif`;
  ctx.textBaseline = 'top';
  let width = 0;
  let height = 0;
  if (text.vertical) {
    const columns = rows.length;
    const longest = Math.max(1, ...rows.map(row => Array.from(row).length));
    width = (columns - 1) * size * 1.12 + size;
    height = (longest - 1) * size * 1.12 + size;
  } else {
    width = Math.max(1, ...rows.map(row => ctx.measureText(row).width));
    height = (rows.length - 1) * size * 1.2 + size;
  }
  ctx.restore();
  // 框从字形顶部往外让一点，描边与阴影不会被裁掉。
  const pad = Math.max(2, text.outlineWidth + 1);
  return { x: -pad, y: -pad, w: width + pad * 2, h: height + pad * 2 };
}

/** 文字框在画布里的绝对位置（百分比 → 画布坐标）。 */
export function textBoxes(ctx: CanvasRenderingContext2D, scene: Scene): Array<{ id: string; box: Box }> {
  return scene.texts.map(text => {
    const local = measureTextRect(ctx, text, scene.width);
    return {
      id: text.id,
      box: {
        x: scene.width * text.x / 100 + local.x,
        y: scene.height * text.y / 100 + local.y,
        w: local.w,
        h: local.h
      }
    };
  });
}

/** 点到哪段文字：后画的在上面，所以从后往前找。 */
export function hitTest(boxes: Array<{ id: string; box: Box }>, point: { x: number; y: number }): string | null {
  for (let index = boxes.length - 1; index >= 0; index--) {
    const { id, box } = boxes[index];
    if (point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h) return id;
  }
  return null;
}
