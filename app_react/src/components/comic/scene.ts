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
import type { PictureTransform } from './picture-transform';

/** 漫画气泡样式。none = 纯文字，其余六种共用同一套 canvas 绘制（paint.ts#drawBubble）。 */
export type BubbleStyle = 'none' | 'speech' | 'thought' | 'shout' | 'narration' | 'duo' | 'sms' | 'oval' | 'box' | 'whisper' | 'electric';

/** 面板选项：键与绘制分支一一对应，新增样式只在这里和 paint.ts#drawBubble 各加一处。 */
export const BUBBLE_STYLES: Array<{ key: BubbleStyle; label: string }> = [
  { key: 'none', label: '无' },
  { key: 'speech', label: '对话' },
  { key: 'thought', label: '思考' },
  { key: 'shout', label: '尖叫' },
  { key: 'narration', label: '叙述' },
  { key: 'duo', label: '双人' },
  { key: 'sms', label: '短信' }
  , { key: 'oval', label: '椭圆' }
  , { key: 'box', label: '方框旁白' }
  , { key: 'whisper', label: '悄悄话' }
  , { key: 'electric', label: '闪电' }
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
  /** 艺术字体的 FontFace 名；缺省走系统 sans-serif，兼容旧数据。 */
  fontFamily?: string;
  /** 文字旋转（度，顺时针，绕左上角锚点）；缺省为 0。 */
  rotate?: number;
};

export type ScenePicture = {
  src: string;
  transform?: PictureTransform;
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
  /** 横排拼接里每张自己的上下偏移（百分比，50 = 居中）；竖排不用它（走 offsetX）。 */
  offsetY?: number;
  /** 覆盖叠加模式里这张图（第 2 张起）的落点：中心 x / y 与宽度都是画布百分比；底图不用它。 */
  overlay?: PictureOverlay | null;
};

/** 覆盖层落点（百分比）：x / y 是中心点相对画布的位置，w 是宽度占画布宽的比例。高度按图片比例自动算。 */
export type PictureOverlay = { x: number; y: number; w: number };

/** 画笔笔迹的一个点：画布百分比，与文字同一套语义（换画布尺寸 / 倍率都不漂）。 */
export type SceneMarkPoint = { x: number; y: number };

/** 涂抹打码的笔迹类型：画笔 = 就地马赛克，白横杠 / 黑横杠 = 实心横条。 */
export type SceneMarkKind = 'mosaic' | 'bar-white' | 'bar-black';

/** 一笔涂抹：一条笔迹 + 笔刷直径（画布设计坐标）。打码不再按文字块盖，改成在画面上画。
 *  横杠只存起止两点（同一 y，宽度取横杠粗细）；缺省 kind 按 mosaic 处理，兼容旧数据。 */
export type SceneMark = {
  kind?: SceneMarkKind;
  points: SceneMarkPoint[];
  width: number;
};

/** 直播外观：图片创作三工具共用的可选覆层（画在画面最上层，预览与导出同一套）。
 *  弹幕由用户自己输入（取代卡片评论区），图片上是取景框、频道徽标、左下弹幕流与右下红心 / 表情上升特效。 */
export type LiveOverlay = {
  enabled: boolean;
  /** 左上徽标里的频道名（粗体白字）。 */
  channel: string;
  /** 徽标里的观看数（青绿小字，显示为「● 1.2w」）。 */
  viewers: string;
  /** 右上角装饰字（如 RICC // LIVE）。 */
  deco: string;
  /** 用户输入的弹幕原文：一行一条，支持「[舰长] 昵称：内容」/「昵称：内容」/ 纯内容。 */
  danmaku: string;
  /** 右下角红心之外飘散的表情（单个 emoji，如 ✨）。 */
  emoji: string;
};

export type Scene = {
  /** 自由拼接使用每张图独立的变换。 */
  freeLayout?: boolean;
  /** 画布尺寸（设计坐标）。绘制与导出都用它，预览只负责缩放显示。 */
  width: number;
  height: number;
  /** 按顺序自上而下拼接；单张时走 fit / scale / x / y。 */
  pictures: ScenePicture[];
  texts: SceneText[];
  /** 涂抹打码的笔迹，画在图与字之上。 */
  marks: SceneMark[];
  /** 直播外观（可选）：画在打码之上、选中把手之下。 */
  live?: LiveOverlay | null;
  fit: 'cover' | 'contain';
  /** 图片缩放（自由倍率，默认 1；允许小于 1 也允许大于 2.5）。 */
  scale: number;
  /** 位移百分比（0~100）：50 表示居中，越小越往左上。 */
  x: number;
  y: number;
  /** 多图拼接的间距（画布坐标）。 */
  gap: number;
  /** 多图拼接方向：竖排（自上而下，缺省）或横排（自左向右）。 */
  direction?: 'vertical' | 'horizontal';
  /** 多图合成方式：并排拼接（竖排 / 横排，缺省，卡片不受影响）或覆盖叠加（第 1 张铺底，其余按 overlay 盖在上面）。 */
  compose?: 'stitch' | 'overlay';
};

export type Size = { w: number; h: number };
export type Box = { x: number; y: number; w: number; h: number };
export type Point = { x: number; y: number };

/** 一段文字在画布上的完整几何（含旋转）：绘制、命中、把手全拿这一份，不再另算。 */
export type TextFrame = {
  id: string;
  /** 文字锚点（x/y 百分比换算到画布坐标，旋转绕它进行）。 */
  anchor: Point;
  /** 未旋转的文字框（相对锚点，已含描边留白），与 measureTextRect 同一份。 */
  local: Box;
  /** 四角把手（相对锚点；顺序 左上 → 右上 → 右下 → 左下）。 */
  handles: Point[];
  /** 旋转角度（度）。 */
  rotate: number;
};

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
/** 单张图（或覆盖叠加的底图）在画布里的落点：取景窗口 / cover-contain + scale + 位移。 */
function basePictureRect(scene: Scene, size: Size | undefined): Box {
  const { width, height } = scene;
  const crop = scene.pictures[0]?.crop;
  if (crop && crop.w > 0 && crop.h > 0) {
    // 取景：画布就是 crop 的尺寸，1:1 映射（多乘出来的部分由 canvas 裁掉）。
    return { x: -crop.x, y: -crop.y, w: (size?.w || crop.w), h: (size?.h || crop.h) };
  }
  if (!size || !size.w || !size.h) return { x: 0, y: 0, w: width, h: height };
  const base = scene.fit === 'cover'
    ? Math.max(width / size.w, height / size.h)
    : Math.min(width / size.w, height / size.h);
  // 缩放自由：不再把 1 以下钳回 fit；只防 0 / 负数导致画面消失。
  const scale = base * Math.max(0.01, Number.isFinite(scene.scale) ? scene.scale : 1);
  const dw = size.w * scale;
  const dh = size.h * scale;
  return {
    x: (width - dw) * clampPercent(scene.x) / 100,
    y: (height - dh) * clampPercent(scene.y) / 100,
    w: dw,
    h: dh
  };
}

/** 覆盖层宽度百分比夹到 5~200：太小看不见，太大也能拖回来。 */
export const clampOverlayWidth = (value: number) =>
  Math.max(5, Math.min(200, Number.isFinite(value) ? value : 50));

/** 覆盖层默认落点：居中、半幅宽。 */
export const DEFAULT_OVERLAY: PictureOverlay = { x: 50, y: 50, w: 50 };

/**
 * 每张图在画布里的落点。四种情形共用这一处：
 * - 有 crop：取景窗口 1:1 铺满画布（图片工具）；
 * - 单张无 crop：cover / contain + scale + 位移（漫画卡主图）；
 * - 覆盖叠加（compose='overlay'，多张）：第 1 张按底图铺满，其余按各自的 overlay（中心百分比 + 宽度百分比）盖在上面；
 * - 多张拼接：按顺序竖向 / 横向拼接，统一宽 / 高 = 画布 × scale；每张另有自己的偏移（offsetX / offsetY）。
 */
export function pictureRects(scene: Scene, sizes: Size[]): Box[] {
  const { width, height } = scene;
  const pics = scene.pictures;
  if (!pics.length) return [];
  if (scene.freeLayout) return pics.map((picture, index) => {
    const size = sizes[index];
    const ratio = size?.w && size.h ? size.w / size.h : 1;
    const w = Math.min(width, height * ratio) * (index ? .65 : 1);
    const h = w / ratio;
    const t = picture.transform;
    return t ? { x: width * (t.x - t.w / 2) / 100, y: height * (t.y - t.h / 2) / 100,
      w: width * t.w / 100, h: height * t.h / 100 }
      : { x: (width - w) / 2 + Math.min(index * 12, width / 5), y: (height - h) / 2 + Math.min(index * 12, height / 5), w, h };
  });
  if (scene.compose === 'overlay' && pics.length > 1) {
    return pics.map((picture, index) => {
      if (index === 0) return basePictureRect(scene, sizes[0]);
      const overlay = picture.overlay ?? DEFAULT_OVERLAY;
      const size = sizes[index];
      const ow = width * clampOverlayWidth(overlay.w) / 100;
      const oh = size && size.w > 0 ? ow * size.h / size.w : ow * 0.75;
      return {
        x: width * clampPercent(overlay.x) / 100 - ow / 2,
        y: height * clampPercent(overlay.y) / 100 - oh / 2,
        w: ow,
        h: oh
      };
    });
  }
  if (pics.length === 1) return [basePictureRect(scene, sizes[0])];
  const scale = Math.max(0.01, Number.isFinite(scene.scale) ? scene.scale : 1);
  const gap = Math.max(0, scene.gap || 0);
  // 横排：统一高度 = 画布高 × scale，按比例累加宽度并留间距；主方向位置走 scene.x，
  // 每张的上下偏移走自己的 offsetY（竖排对称：主方向走 scene.y，左右偏移走 offsetX）。
  if (scene.direction === 'horizontal') {
    const heightUsed = height * scale;
    const widths = sizes.map(size => size && size.h > 0
      ? heightUsed * size.w / size.h
      : heightUsed * 4 / 3);
    const total = widths.reduce((sum, value) => sum + value, 0) + gap * (pics.length - 1);
    const centered = (height - heightUsed) / 2;
    let dx = (width - total) * clampPercent(scene.x) / 100;
    return widths.map((w, index) => {
      const offset = (clampPercent(pics[index].offsetY ?? 50) - 50) / 100 * heightUsed;
      const box = { x: dx, y: centered + offset, w, h: heightUsed };
      dx += w + gap;
      return box;
    });
  }
  const widthUsed = width * scale;
  const heights = sizes.map((size, index) => size && size.w > 0
    ? widthUsed * size.h / size.w
    : widthUsed * 0.75);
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

/** 字号夹到画布能放下的范围：连续保留 1 位小数（自由变换拖拽不跳整数）。 */
export function clampFontSize(size: number, canvasWidth: number): number {
  const value = Number.isFinite(size) ? size : 0;
  return Math.max(8, Math.min(Math.max(16, canvasWidth * 0.8), Math.round(value * 10) / 10));
}

/** 角度归一到 (-180, 180]，避免拖旋转把手转很多圈后数值无限增长。 */
export function normalizeDegrees(value: number): number {
  const safe = Number.isFinite(value) ? value : 0;
  const wrapped = ((safe + 180) % 360 + 360) % 360 - 180;
  return Math.round((wrapped === -180 ? 180 : wrapped) * 10) / 10;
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

/** 选中框比字形框外扩 3（与虚线框一致），四角把手与旋转把手都基于它。 */
export function selectionBox(local: Box): Box {
  return { x: local.x - 3, y: local.y - 3, w: local.w + 6, h: local.h + 6 };
}

/** 四角把手（相对锚点；顺序 左上 → 右上 → 右下 → 左下）。 */
export function textHandles(local: Box): Point[] {
  const box = selectionBox(local);
  return [
    { x: box.x, y: box.y },
    { x: box.x + box.w, y: box.y },
    { x: box.x + box.w, y: box.y + box.h },
    { x: box.x, y: box.y + box.h }
  ];
}

/** 旋转把手：在选中框上边中点正上方，沿文字框自身坐标定义（随旋转一起转）。 */
export function textRotateGrip(local: Box): Point {
  const box = selectionBox(local);
  const gap = Math.max(16, Math.min(box.w, box.h) * 0.18);
  return { x: box.x + box.w / 2, y: box.y - gap };
}

const radOf = (deg: number) => (Number.isFinite(deg) ? deg : 0) * Math.PI / 180;

/** 文字局部坐标（相对锚点、未旋转）→ 画布坐标。 */
export function textLocalToWorld(frame: TextFrame, local: Point): Point {
  const r = radOf(frame.rotate);
  const c = Math.cos(r), s = Math.sin(r);
  return {
    x: frame.anchor.x + local.x * c - local.y * s,
    y: frame.anchor.y + local.x * s + local.y * c
  };
}

/** 画布坐标 → 文字局部坐标（相对锚点、逆旋转）。 */
export function toTextLocal(frame: TextFrame, point: Point): Point {
  const r = radOf(frame.rotate);
  const c = Math.cos(r), s = Math.sin(r);
  const dx = point.x - frame.anchor.x;
  const dy = point.y - frame.anchor.y;
  return { x: dx * c + dy * s, y: -dx * s + dy * c };
}

/** 文字框几何（绘制、命中、把手共用一份；不再在外面另算一套）。 */
export function textFrames(ctx: CanvasRenderingContext2D, scene: Scene): TextFrame[] {
  return scene.texts.map(text => {
    const local = measureTextRect(ctx, text, scene.width);
    return {
      id: text.id,
      anchor: { x: scene.width * text.x / 100, y: scene.height * text.y / 100 },
      local,
      handles: textHandles(local),
      rotate: normalizeDegrees(text.rotate ?? 0)
    };
  });
}

/** 点在文字框内：先逆旋转到文字局部坐标，再做矩形判断；后画的在上面，从后往前找。 */
export function hitTest(frames: TextFrame[], point: Point): string | null {
  for (let index = frames.length - 1; index >= 0; index--) {
    const frame = frames[index];
    const local = toTextLocal(frame, point);
    const { local: box } = frame;
    if (local.x >= box.x && local.x <= box.x + box.w && local.y >= box.y && local.y <= box.y + box.h) return frame.id;
  }
  return null;
}

/** 图片被选中时的四角缩放把手：贴在画框四角内侧（画框 = 当前可视画布）。 */
export function imageHandles(scene: Scene): Point[] {
  const inset = Math.max(6, Math.min(scene.width, scene.height) * 0.02);
  const right = Math.max(inset, scene.width - inset);
  const bottom = Math.max(inset, scene.height - inset);
  return [
    { x: inset, y: inset },
    { x: right, y: inset },
    { x: right, y: bottom },
    { x: inset, y: bottom }
  ];
}

/** 拖动图片后的数据补丁：单图改场景 x/y；拼接改该张 offsetX / offsetY；覆盖叠加改该张 overlay 的中心 x / y。 */
export type ImagePanPatch = {
  x?: number; y?: number;
  offsetIndex?: number; offsetX?: number; offsetY?: number;
  overlayX?: number; overlayY?: number;
};

/**
 * 拖动图片的几何（预览与宿主共用一份）：单图（及覆盖叠加的底图）按画框/图片尺寸差换算成 x/y 百分比，
 * 覆盖层直接改 overlay 中心百分比；拼接按拼接宽度换算该张的 offsetX（横排 offsetY）。
 * 尺寸正好贴合、没有可移动空间时不产生补丁。
 */
export function panPicture(scene: Scene, rects: Box[], dx: number, dy: number, index: number): ImagePanPatch | null {
  if (scene.compose === 'overlay' && scene.pictures.length > 1) {
    if (index > 0) {
      const picture = scene.pictures[index];
      if (!picture) return null;
      const overlay = picture.overlay ?? DEFAULT_OVERLAY;
      return {
        offsetIndex: index,
        overlayX: clampPercent(overlay.x + dx / Math.max(1, scene.width) * 100),
        overlayY: clampPercent(overlay.y + dy / Math.max(1, scene.height) * 100)
      };
    }
  } else if (scene.pictures.length > 1) {
    const picture = scene.pictures[index];
    if (!picture) return null;
    const scale = Math.max(0.01, Number.isFinite(scene.scale) ? scene.scale : 1);
    if (scene.direction === 'horizontal') {
      const heightUsed = scene.height * scale;
      const offsetY = clampPercent((picture.offsetY ?? 50) + (dy / Math.max(1, heightUsed)) * 100);
      return { offsetIndex: index, offsetY };
    }
    const widthUsed = scene.width * scale;
    const offsetX = clampPercent((picture.offsetX ?? 50) + (dx / Math.max(1, widthUsed)) * 100);
    return { offsetIndex: index, offsetX };
  }
  const box = rects[0];
  if (!box) return null;
  const patch: ImagePanPatch = {};
  const ox = scene.width - box.w;
  const oy = scene.height - box.h;
  if (Math.abs(ox) > 0.5) patch.x = clampPercent(scene.x + (dx / ox) * 100);
  if (Math.abs(oy) > 0.5) patch.y = clampPercent(scene.y + (dy / oy) * 100);
  return patch.x !== undefined || patch.y !== undefined ? patch : null;
}

/** 新建文字图层的唯一出厂设置（三处图片工具共用，默认字号随画布宽度走）。 */
export function newTextLayer(canvasWidth: number): SceneText {
  const base = Number.isFinite(canvasWidth) && canvasWidth > 8 ? canvasWidth : 840;
  return {
    id: crypto.randomUUID(),
    text: '输入文字',
    x: 8,
    y: 12,
    fontSize: clampFontSize(Math.round(base * 0.06), base),
    color: '#ff4038',
    outline: '#ffffff',
    outlineWidth: 3,
    bold: true,
    vertical: true,
    rotate: 0
  };
}

/** 复制图层：新 id、字段照搬、略错开落点；原图层不动。 */
export function duplicateTextLayer(source: SceneText): SceneText {
  return {
    ...source,
    id: crypto.randomUUID(),
    x: Math.min(100, source.x + 3),
    y: Math.min(100, source.y + 3)
  };
}

/* ---------- 直播外观：布局（纯几何，预览与导出共用） ---------- */

/** 字体栈与 paint.ts 共用一份：量宽与绘制必须同一套字体，否则弹幕气泡会错位。 */
export const LIVE_FONT_MONO = '"JetBrains Mono", Consolas, "Courier New", monospace';
export const LIVE_FONT_SANS = '-apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
export const LIVE_FONT_EMOJI = '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';

export type LiveDanmakuEntry = { tag: string; user: string; text: string };

/** 解析用户输入的弹幕：一行一条；行首 [舰长] 或 【舰长】 是标签；冒号前（≤16 字、无空格）是昵称。 */
export function parseLiveDanmaku(source: string): LiveDanmakuEntry[] {
  return String(source || '').split(/\r?\n/)
    .map(raw => raw.trim())
    .filter(Boolean)
    .map(line => {
      let rest = line;
      let tag = '';
      const tagged = rest.match(/^[\[【]([^\]】]{1,8})[\]】]\s*(.*)$/);
      if (tagged) { tag = tagged[1].trim(); rest = tagged[2].trim(); }
      let user = '';
      const colon = rest.search(/[:：]/);
      if (colon > 0) {
        const name = rest.slice(0, colon).trim();
        const body = rest.slice(colon + 1).trim();
        if (name && name.length <= 16 && !/\s/.test(name)) { user = name; rest = body; }
      }
      return { tag, user, text: rest };
    })
    .filter(entry => entry.text);
}

export type LiveDanmakuItem = {
  x: number; y: number; w: number; h: number;
  opacity: number;
  fontSize: number;
  padX: number;
  radius: number;
  tag?: { text: string; w: number; h: number; fontSize: number };
  user?: { text: string; w: number };
  text: string;
};

export type LiveParticle = {
  glyph: string;
  x: number; y: number;
  size: number;
  color: string;
  opacity: number;
  rotate: number;
};

export type LiveLayout = {
  /** 设计基准缩放：画布短边 / 420（模板里的 px 值都按 420 宽写）。 */
  k: number;
  pad: number;
  corners: Array<{ x: number; y: number; dx: number; dy: number }>;
  cornerArm: number;
  cornerLine: number;
  badge: { x: number; y: number; w: number; h: number; radius: number; accent: number };
  dot: { x: number; y: number; r: number };
  channel: { x: number; y: number; size: number };
  viewer: { x: number; y: number; w: number; h: number; size: number; text: string };
  deco: { x: number; y: number; size: number };
  danmaku: LiveDanmakuItem[];
  anchor: { x: number; y: number; r: number; size: number };
  particles: LiveParticle[];
};

/**
 * 直播外观的全部落位（模板：四角取景框、左上徽标、右上装饰字、左下弹幕流、右下红心 / 表情轨迹）。
 * 尺寸统一按画布短边等比（k = 短边 / 420），568×660 / 556×372 / 原图像素共用一套规则。
 */
export function liveLayout(ctx: CanvasRenderingContext2D, scene: Scene): LiveLayout | null {
  const live = scene.live;
  if (!live || !live.enabled) return null;
  const { width, height } = scene;
  const u = Math.max(1, Math.min(width, height));
  const k = u / 420;
  const pad = 12 * k;
  const cornerLine = 1.5 * k;
  const cornerArm = 12 * k;
  const cornerInset = 9 * k;
  const corners = [
    { x: cornerInset, y: cornerInset, dx: 1, dy: 1 },
    { x: width - cornerInset, y: cornerInset, dx: -1, dy: 1 },
    { x: width - cornerInset, y: height - cornerInset, dx: -1, dy: -1 },
    { x: cornerInset, y: height - cornerInset, dx: 1, dy: -1 }
  ];

  ctx.save();
  // 顶部徽标：左侧青绿竖条 + 红点 + 频道名 + 观看数小胶囊。
  const channelSize = 11 * k;
  const viewerSize = 9 * k;
  const decoSize = 8.5 * k;
  const channelText = (live.channel || '').trim() || 'RIVE';
  const viewerText = `● ${(live.viewers || '').trim() || '1.2w'}`;
  ctx.font = `700 ${channelSize}px ${LIVE_FONT_MONO}`;
  const channelW = ctx.measureText(channelText).width;
  ctx.font = `${viewerSize}px ${LIVE_FONT_MONO}`;
  const viewerW = ctx.measureText(viewerText).width + 8 * k;
  const dotR = 2.5 * k;
  const accent = 2.5 * k;
  const badgeX = pad + 3 * k;
  const badgeY = pad + 2 * k;
  const innerH = channelSize * 1.36;
  const badgeH = innerH + 4 * k;
  const contentStart = badgeX + accent + 6 * k;
  const dot = { x: contentStart + dotR, y: badgeY + badgeH / 2, r: dotR };
  const channel = { x: dot.x + dotR + 5 * k, y: badgeY + badgeH / 2, size: channelSize };
  const viewerX = channel.x + channelW + 5 * k;
  const viewerH = viewerSize * 1.36;
  const viewer = {
    x: viewerX, y: badgeY + (badgeH - viewerH) / 2, w: viewerW, h: viewerH, size: viewerSize, text: viewerText
  };
  const badgeW = viewerX + viewerW + 7 * k - badgeX;
  const badge = { x: badgeX, y: badgeY, w: badgeW, h: badgeH, radius: 2 * k, accent };
  const deco = { x: width - pad - 3 * k, y: badgeY + badgeH / 2, size: decoSize };

  // 底部舞台：左弹幕流，右红心 / 表情上升轨迹（模板 44×110 设计框）。
  const stageBottom = height - pad - 2 * k;
  const left = pad + 3 * k;
  const right = width - pad - 3 * k;
  const trailW = 44 * k;
  const trailH = 110 * k;
  const trailRight = right;
  const trailBottom = stageBottom;

  const fontSize = 9.5 * k;
  const lineH = fontSize * 1.3;
  const padX = 6 * k;
  const padY = 2.5 * k;
  const itemGap = 4 * k;
  const innerGap = 4 * k;
  const tagSize = 8 * k;
  const wide = width / height > 1.35;
  const listMaxW = Math.min(
    (wide ? 0.55 : 0.72) * (right - left),
    Math.max(40 * k, right - trailW - 12 * k - left)
  );

  const entries = parseLiveDanmaku(live.danmaku);
  const items: LiveDanmakuItem[] = [];
  const maxTop = Math.max(badgeY + badgeH + 8 * k, stageBottom - Math.max(trailH, height * 0.45));
  let cursor = stageBottom;
  const shown: LiveDanmakuItem[] = [];
  for (let index = entries.length - 1; index >= 0; index--) {
    if (shown.length >= 8) break;
    const entry = entries[index];
    const h = lineH + padY * 2;
    if (cursor - h < maxTop) break;
    let tag: LiveDanmakuItem['tag'];
    let tagW = 0;
    if (entry.tag) {
      ctx.font = `700 ${tagSize}px ${LIVE_FONT_MONO}`;
      const tagText = clipLiveText(ctx, entry.tag, Math.max(12 * k, listMaxW * 0.35));
      tagW = ctx.measureText(tagText).width + 6 * k;
      tag = { text: tagText, w: tagW, h: tagSize * 1.36, fontSize: tagSize };
    }
    let user: LiveDanmakuItem['user'];
    let userW = 0;
    if (entry.user) {
      ctx.font = `600 ${fontSize}px ${LIVE_FONT_SANS}`;
      const userText = clipLiveText(ctx, entry.user, Math.max(20 * k, listMaxW * 0.4));
      userW = ctx.measureText(userText).width;
      user = { text: userText, w: userW };
    }
    const fixed = padX * 2 + (tag ? tagW + innerGap : 0) + (user ? userW + innerGap : 0);
    const textBudget = Math.max(fontSize * 0.9, listMaxW - fixed);
    ctx.font = `${fontSize}px ${LIVE_FONT_SANS}`;
    const text = clipLiveText(ctx, entry.text, textBudget);
    const textW = ctx.measureText(text).width;
    const w = Math.min(listMaxW, fixed + textW);
    shown.push({
      x: left, y: cursor - h, w, h, opacity: 1, fontSize, padX, radius: 3 * k,
      ...(tag ? { tag } : {}), ...(user ? { user } : {}), text
    });
    cursor -= h + itemGap;
  }
  // shown 是从最新往回排的：0 最新；越旧越淡（0/1 → 1，2 → 0.8，更旧 → 0.52），输出按旧→新自上而下。
  shown.forEach((item, age) => {
    item.opacity = age <= 1 ? 1 : age === 2 ? 0.8 : 0.52;
    items.unshift(item);
  });

  // 右下角：红心按钮 + 向上飘散的红心与表情（模板 44×110 设计框里的落位）。
  const anchor = { x: trailRight - 13 * k, y: trailBottom - 11 * k, r: 11 * k, size: 11 * k };
  const emoji = (live.emoji || '').trim() || '✨';
  const particles: LiveParticle[] = [
    { glyph: '♥', x: trailRight - 12.5 * k, y: trailBottom - 32.5 * k, size: 13 * k, color: '#FF5C7C', opacity: 0.95, rotate: -8 },
    { glyph: '♥', x: trailRight - 23.5 * k, y: trailBottom - 49.5 * k, size: 11 * k, color: '#FF859D', opacity: 0.82, rotate: 10 },
    { glyph: emoji, x: trailRight - 10 * k, y: trailBottom - 68 * k, size: 12 * k, color: '', opacity: 0.72, rotate: -5 },
    { glyph: '♥', x: trailRight - 20.5 * k, y: trailBottom - 84.5 * k, size: 9 * k, color: '#1ED1C2', opacity: 0.55, rotate: 12 },
    { glyph: '♥', x: trailRight - 12 * k, y: trailBottom - 100 * k, size: 8 * k, color: '#FF5C7C', opacity: 0.32, rotate: 0 }
  ].map(p => ({ ...p, rotate: p.rotate * Math.PI / 180 }));
  ctx.restore();
  return { k, pad, corners, cornerArm, cornerLine, badge, dot, channel, viewer, deco, danmaku: items, anchor, particles };
}

/** 按宽度截断一行文字（超宽加省略号）。 */
function clipLiveText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  const chars = Array.from(text);
  if (ctx.measureText(text).width <= maxWidth) return text;
  let out = '';
  for (const ch of chars) {
    if (ctx.measureText(out + ch + '…').width > maxWidth) break;
    out += ch;
  }
  return out ? out + '…' : '…';
}
