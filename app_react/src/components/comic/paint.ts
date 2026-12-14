/**
 * 绘制：把 Scene 画进任意 canvas。
 *
 * 预览与导出**只走这一个函数**——预览给一个「显示尺寸」的 canvas，导出给「设计尺寸 × 倍率」的
 * canvas，同一个场景因此长得一模一样。这里只做绘制，不认指针、不认 React 状态。
 */
import { paintStrokes, paperMosaic } from './mosaic';
import {
  clampFontSize, measureTextRect, pictureRects, textBoxes,
  type Box, type BubbleStyle, type Scene, type SceneText
} from './scene';

export type PaintOptions = {
  /** 选中态：给这段文字描一圈虚线，方便看出拖的是哪一块。 */
  selectedId?: string | null;
  /** 画布底色（图片没铺满时露出来的部分）。 */
  background?: string;
  /**
   * 图片区底部向上渐隐到白色的高度（画布设计坐标）。卡片预览与导出都传它，
   * 渐变因此只有这一份——以前写在 `.comic-image-wrap::before` 里，导出 canvas 拿不到。
   * 图片工具是取景窗口，不传。
   */
  fadeBottom?: number;
  /** 选中文字时画出四角缩放把手；只在可编辑预览里传，导出不传，成品图不带把手。 */
  showHandles?: boolean;
  /**
   * 正在原位编辑的文字：预览里跳过它的 canvas 字形（气泡保留），避免与叠在上面的
   * DOM 编辑框重影。只在预览传；导出不传，成品图仍是完整文字。
   */
  hiddenTextId?: string | null;
};

/** 一次绘制的产物：文字框与图片落点（画布坐标）供交互层命中，绘制即布局，不另算一遍。 */
export type PaintResult = {
  boxes: Array<{ id: string; box: Box }>;
  /** 每张图的落点，顺序与 `scene.pictures` 一致（多图时用来判断拖的是哪一张）。 */
  rects: Box[];
};

export async function paintScene(
  ctx: CanvasRenderingContext2D,
  scene: Scene,
  images: Array<HTMLImageElement | null>,
  options: PaintOptions = {}
): Promise<PaintResult> {
  const { width, height } = scene;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.fillStyle = options.background ?? '#ece8e4';
  ctx.fillRect(0, 0, width, height);

  const rects = pictureRects(scene, images.map(im => ({ w: im?.naturalWidth ?? 0, h: im?.naturalHeight ?? 0 })));
  rects.forEach((box, index) => {
    const im = images[index];
    if (im) ctx.drawImage(im, box.x, box.y, box.w, box.h);
  });

  // 底部渐隐在图片之后、文字与涂抹之前：图片柔和地融进下方纸面，文字与打码仍然清晰。
  // 位置与旧 CSS 一致（贴着画布底边、整宽），预览与导出走同一个渐变。
  if (options.fadeBottom && options.fadeBottom > 0) {
    const fade = Math.min(height, options.fadeBottom);
    const gradient = ctx.createLinearGradient(0, height - fade, 0, height);
    gradient.addColorStop(0, 'rgba(255,255,255,0)');
    gradient.addColorStop(1, '#fff');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, height - fade, width, fade);
  }

  const boxes = textBoxes(ctx, scene);
  for (const text of scene.texts) {
    const box = boxes.find(item => item.id === text.id)?.box;
    if (!box) continue;
    // 气泡在文字之下绘制：白底 + 深色描边不遮字，文字的彩描边仍然清晰。
    if (text.bubble && text.bubble !== 'none') drawBubble(ctx, box, text.bubble);
    // 编辑中的那段字由叠在画布上的 DOM 输入框接手；画布只留气泡与选中框，避免重影。
    if (options.hiddenTextId !== text.id) drawText(ctx, text, scene.width, scene.height);
    if (options.selectedId === text.id) strokeSelection(ctx, box, options.showHandles);
  }

  // 涂抹打码画在最后：笔迹要能盖住字，也能盖住图；取样的就是这一块已经画好的像素。
  paintStrokes(ctx, scene.marks.map(mark => ({
    width: mark.width,
    points: mark.points.map(point => ({ x: width * point.x / 100, y: height * point.y / 100 }))
  })), { x: 0, y: 0, w: width, h: height });

  ctx.restore();
  return { boxes, rects };
}

/**
 * 漫画气泡：白底 + 深色轮廓，画在文字下方。六种样式共用「深色大一号轮廓 + 白色本体」
 * 两次填充的画法，既没有描边接缝，也不用 DOM/CSS——预览与导出都走 paintScene，导出能拿到。
 */
function drawBubble(ctx: CanvasRenderingContext2D, box: Box, style: BubbleStyle) {
  const pad = Math.max(6, Math.min(box.w, box.h) * 0.18);
  const x = box.x - pad, y = box.y - pad;
  const w = box.w + pad * 2, h = box.h + pad * 2;
  const line = Math.max(1.5, Math.min(w, h) * 0.035);
  ctx.save();
  ctx.lineJoin = 'round';
  const shapes = bubbleShapes(box, style);
  // 先画深一号的完整轮廓，再画白色本体盖住内部，描边自然成形且各处等宽。
  ctx.fillStyle = '#23201d';
  shapes.forEach(shape => { fillShape(ctx, shape, x - line, y - line, w + line * 2, h + line * 2); });
  ctx.fillStyle = '#fff';
  shapes.forEach(shape => { fillShape(ctx, shape, x, y, w, h); });
  // 叙述框额外加一道内细线，和常见的漫画旁白框一致。
  if (style === 'narration') {
    ctx.strokeStyle = '#23201d';
    ctx.lineWidth = Math.max(1, line * 0.5);
    ctx.strokeRect(x + line * 2, y + line * 2, w - line * 4, h - line * 4);
  }
  ctx.restore();
}

type BubbleShape = 'body' | 'tail' | 'cloud' | 'dots' | 'burst' | 'second' | 'tail2';
/** 每种气泡由哪些填充形状组成；tail/dots 等跟随 body 一起放大缩小。 */
function bubbleShapes(_box: Box, style: BubbleStyle): BubbleShape[] {
  switch (style) {
    case 'speech': return ['body', 'tail'];
    case 'thought': return ['cloud', 'dots'];
    case 'shout': return ['burst', 'body'];
    case 'narration': return ['body'];
    case 'duo': return ['body', 'second', 'tail', 'tail2'];
    case 'sms': return ['body', 'tail'];
    default: return [];
  }
}

/** 把一种形状按给定的矩形参数填进 ctx；grow 通过传入的 x/y/w/h 体现。 */
function fillShape(ctx: CanvasRenderingContext2D, shape: BubbleShape, x: number, y: number, w: number, h: number) {
  const r = Math.max(3, Math.min(18, h * 0.32, w * 0.22));
  ctx.beginPath();
  switch (shape) {
    case 'body':
      roundedPath(ctx, x, y, w, h - Math.min(h * 0.28, 24), r);
      break;
    case 'tail':
      ctx.moveTo(x + w * 0.16, y + h - Math.min(h * 0.28, 24));
      ctx.lineTo(x + w * 0.06, y + h + 6);
      ctx.lineTo(x + w * 0.36, y + h - Math.min(h * 0.28, 24));
      ctx.closePath();
      break;
    case 'cloud': {
      // 主体椭圆 + 三个凸起圆，同一次 fill 并成一个云朵外轮廓。
      ctx.moveTo(x + w / 2 + w / 2, y + h / 2);
      ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      [[0.24, 0.16, 0.22], [0.5, 0.06, 0.28], [0.76, 0.16, 0.22]].forEach(([cx, cy, cr]) => {
        ctx.moveTo(x + w * cx + w * cr, y + h * cy);
        ctx.arc(x + w * cx, y + h * cy, w * cr, 0, Math.PI * 2);
      });
      break;
    }
    case 'dots':
      [[0.22, 0.98, 0.09], [0.13, 1.12, 0.06]].forEach(([cx, cy, cr]) => {
        ctx.moveTo(x + w * cx + w * cr, y + h * cy);
        ctx.arc(x + w * cx, y + h * cy, w * cr, 0, Math.PI * 2);
      });
      break;
    case 'burst': {
      const cx = x + w / 2, cy = y + h / 2;
      const rx = w * 0.72, ry = h * 0.86;
      const points = 18;
      for (let i = 0; i < points; i++) {
        const angle = (i / points) * Math.PI * 2 - Math.PI / 2;
        const outer = i % 2 === 0;
        const px = cx + Math.cos(angle) * rx * (outer ? 1 : 0.84);
        const py = cy + Math.sin(angle) * ry * (outer ? 1 : 0.84);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath();
      break;
    }
    case 'second':
      roundedPath(ctx, x + w * 0.3, y + h * 0.08, w * 0.7, h - Math.min(h * 0.28, 24) - h * 0.08, r * 0.8);
      break;
    case 'tail2':
      ctx.moveTo(x + w * 0.66, y + h - Math.min(h * 0.28, 24));
      ctx.lineTo(x + w * 0.8, y + h + 6);
      ctx.lineTo(x + w * 0.88, y + h - Math.min(h * 0.28, 24));
      ctx.closePath();
      break;
  }
  ctx.fill();
}

function roundedPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

function drawText(ctx: CanvasRenderingContext2D, text: SceneText, canvasWidth: number, canvasHeight: number) {
  const size = clampFontSize(text.fontSize, canvasWidth);
  const rows = String(text.text ?? '').split('\n');
  const px = canvasWidth * text.x / 100;
  const py = (text.y / 100) * canvasHeight;
  ctx.save();
  ctx.font = `${text.bold ? '700' : '500'} ${size}px sans-serif`;
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.lineWidth = text.outlineWidth * 2;
  ctx.strokeStyle = text.outline;
  ctx.fillStyle = text.color;
  if (text.vertical) {
    let col = 0;
    for (const row of rows) {
      Array.from(row).forEach((char, index) => {
        const cx = px + (rows.length - 1 - col) * size * 1.12;
        const cy = py + index * size * 1.12;
        if (text.outlineWidth > 0) ctx.strokeText(char, cx, cy);
        ctx.fillText(char, cx, cy);
      });
      col++;
    }
  } else {
    rows.forEach((row, index) => {
      const y = py + index * size * 1.2;
      if (text.outlineWidth > 0) ctx.strokeText(row, px, y);
      ctx.fillText(row, px, y);
    });
  }
  ctx.restore();
}

function strokeSelection(ctx: CanvasRenderingContext2D, box: Box, handles = false) {
  ctx.save();
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#13a89c';
  ctx.strokeRect(box.x - 3, box.y - 3, box.w + 6, box.h + 6);
  if (handles) {
    // 四角把手画在虚线框上；半径按画布比例给，导出不画这一层。
    ctx.setLineDash([]);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#13a89c';
    ctx.lineWidth = Math.max(1, Math.min(box.w, box.h) * 0.012);
    const r = Math.max(3, Math.min(6, Math.min(box.w, box.h) * 0.05));
    textHandles(box).forEach(({ x: cx, y: cy }) => {
      ctx.beginPath();
      ctx.rect(cx - r, cy - r, r * 2, r * 2);
      ctx.fill();
      ctx.stroke();
    });
  }
  ctx.restore();
}

/** 四角把手在画布坐标里的位置，与 strokeSelection 同一套偏移，供命中检测复用。 */
export function textHandles(box: Box): Array<{ x: number; y: number }> {
  return [
    { x: box.x - 3, y: box.y - 3 },
    { x: box.x + box.w + 3, y: box.y - 3 },
    { x: box.x - 3, y: box.y + box.h + 3 },
    { x: box.x + box.w + 3, y: box.y + box.h + 3 }
  ];
}

/** 纸面打码（正文 / 标题 / 评论）：这一层没有底图可采，统一交给 mosaic 的中性灰块。 */
export async function paintPaperMosaic(ctx: CanvasRenderingContext2D, rects: Box[]): Promise<void> {
  await paperMosaic(ctx, rects);
}

export { measureTextRect };
