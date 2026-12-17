/**
 * 绘制：把 Scene 画进任意 canvas。
 *
 * 预览与导出**只走这一个函数**——预览给一个「显示尺寸」的 canvas，导出给「设计尺寸 × 倍率」的
 * canvas，同一个场景因此长得一模一样。这里只做绘制，不认指针、不认 React 状态。
 */
import { paintStrokes, paperMosaic } from './mosaic';
import {
  clampFontSize, imageHandles, liveLayout, pictureRects, textFrames, textHandles, textRotateGrip,
  type Box, type BubbleStyle, type LiveLayout, type Scene, type SceneText, type TextFrame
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
  /** 选中文字时画出四角缩放把手与旋转把手；只在可编辑预览里传，导出不传，成品图不带把手。 */
  showHandles?: boolean;
  /** 图片图层被选中：在画框四角画缩放把手（同样只用于预览，不进导出）。 */
  selectedImage?: boolean;
  /**
   * 正在原位编辑的文字：预览里跳过它的 canvas 字形（气泡保留），避免与叠在上面的
   * DOM 编辑框重影。只在预览传；导出不传，成品图仍是完整文字。
   */
  hiddenTextId?: string | null;
};

/** 一次绘制的产物：文字几何与图片落点（画布坐标）供交互层命中，绘制即布局，不另算一遍。 */
export type PaintResult = {
  /** 每段文字的完整几何（锚点、未旋转框、把手、角度），顺序与 `scene.texts` 一致。 */
  frames: TextFrame[];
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

  const frames = textFrames(ctx, scene);
  for (const text of scene.texts) {
    const frame = frames.find(item => item.id === text.id);
    if (!frame) continue;
    // 气泡、字、选中框都在文字的局部坐标系里画（平移到锚点再旋转）：字形与框一起转，不会错位。
    ctx.save();
    ctx.translate(frame.anchor.x, frame.anchor.y);
    const angle = frame.rotate * Math.PI / 180;
    if (angle) ctx.rotate(angle);
    // 气泡在文字之下绘制：白底 + 深色描边不遮字，文字的彩描边仍然清晰。
    if (text.bubble && text.bubble !== 'none') drawBubble(ctx, frame.local, text.bubble);
    // 编辑中的那段字由叠在画布上的 DOM 输入框接手；画布只留气泡与选中框，避免重影。
    if (options.hiddenTextId !== text.id) drawText(ctx, text, scene.width);
    if (options.selectedId === text.id) strokeSelection(ctx, frame.local, options.showHandles);
    ctx.restore();
  }

  // 涂抹打码画在最后：笔迹要能盖住字，也能盖住图；取样的就是这一块已经画好的像素。
  paintStrokes(ctx, scene.marks.map(mark => ({
    width: mark.width,
    points: mark.points.map(point => ({ x: width * point.x / 100, y: height * point.y / 100 }))
  })), { x: 0, y: 0, w: width, h: height });

  // 直播外观画在最上层（打码之上、预览选中框之下）：预览与导出共用同一份布局与绘制。
  const live = liveLayout(ctx, scene);
  if (live) paintLive(ctx, scene, live);

  // 图片图层的选中态（预览专用）：虚线画框 + 四角缩放把手。
  if (options.showHandles && options.selectedImage) drawImageSelection(ctx, scene);

  ctx.restore();
  return { frames, rects };
}

/** 气泡五档青绿渐变（布局只给 tone 序号，色值只在这里写一份）。 */
const LIVE_BUBBLE_TONES: Array<[string, string]> = [
  ['#2f8f7a', '#43b190'],
  ['#2a7f74', '#399a8c'],
  ['#338a6a', '#4cab86'],
  ['#2c7f86', '#3ea0a8'],
  ['#3a8f72', '#57b592']
];

/** 直播外观：四角取景框、● 频道名、右侧短评气泡、底部状态条与进度线。 */
function paintLive(ctx: CanvasRenderingContext2D, scene: Scene, layout: LiveLayout) {
  const live = scene.live;
  if (!live) return;
  const { width, height } = scene;
  ctx.save();

  // 四角白色取景框（L 形直角，端点平切）。
  const x0 = layout.inset, y0 = layout.inset, x1 = width - layout.inset, y1 = height - layout.inset;
  const arm = layout.arm;
  ctx.strokeStyle = 'rgba(255,255,255,0.96)';
  ctx.lineWidth = layout.line;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  ctx.moveTo(x0, y0 + arm); ctx.lineTo(x0, y0); ctx.lineTo(x0 + arm, y0);
  ctx.moveTo(x1 - arm, y0); ctx.lineTo(x1, y0); ctx.lineTo(x1, y0 + arm);
  ctx.moveTo(x1, y1 - arm); ctx.lineTo(x1, y1); ctx.lineTo(x1 - arm, y1);
  ctx.moveTo(x0 + arm, y1); ctx.lineTo(x0, y1); ctx.lineTo(x0, y1 - arm);
  ctx.stroke();

  // 红点 + 频道名（粗体白字，轻阴影从画面里分离）。
  ctx.beginPath();
  ctx.arc(layout.dot.x, layout.dot.y, layout.dot.r, 0, Math.PI * 2);
  ctx.fillStyle = '#ff3b30';
  ctx.fill();
  ctx.font = `800 ${layout.channel.size}px sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.shadowColor = 'rgba(0,0,0,0.5)';
  ctx.shadowBlur = layout.channel.size * 0.35;
  ctx.fillText((live.channel || '').trim() || 'RIVE', layout.channel.x, layout.channel.y);
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;

  // 右侧短评气泡：圆角青绿渐变块 + 白字（最多两行）。
  for (const bubble of layout.bubbles) {
    const [from, to] = LIVE_BUBBLE_TONES[bubble.tone % LIVE_BUBBLE_TONES.length];
    const radius = Math.min(bubble.h * 0.34, bubble.fontSize * 0.7);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.22)';
    ctx.shadowBlur = bubble.fontSize * 0.6;
    ctx.shadowOffsetY = bubble.fontSize * 0.18;
    ctx.beginPath();
    roundedPath(ctx, bubble.x, bubble.y, bubble.w, bubble.h, radius);
    const gradient = ctx.createLinearGradient(bubble.x, bubble.y, bubble.x, bubble.y + bubble.h);
    gradient.addColorStop(0, from);
    gradient.addColorStop(1, to);
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    roundedPath(ctx, bubble.x, bubble.y, bubble.w, bubble.h, radius);
    ctx.clip();
    ctx.font = `600 ${bubble.fontSize}px sans-serif`;
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    bubble.lines.forEach((row, index) => {
      ctx.fillText(row, bubble.x + bubble.padX, bubble.y + bubble.padY + bubble.lineHeight * (index + 0.5));
    });
    ctx.restore();
  }

  // 底部状态条（暗色渐变）+ 进度线贴底。
  const bar = layout.bar;
  const barGradient = ctx.createLinearGradient(0, bar.y, 0, height);
  barGradient.addColorStop(0, 'rgba(8,8,10,0)');
  barGradient.addColorStop(0.5, 'rgba(8,8,10,0.55)');
  barGradient.addColorStop(1, 'rgba(8,8,10,0.88)');
  ctx.fillStyle = barGradient;
  ctx.fillRect(0, bar.y, width, bar.h);
  ctx.font = `600 ${layout.status.size}px sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'left';
  ctx.fillText((live.status || '').trim() || '正在生成预览', layout.status.x, layout.status.y);
  ctx.textAlign = 'right';
  ctx.fillText(layout.step.text, layout.step.x, layout.step.y);
  ctx.fillStyle = 'rgba(255,255,255,0.2)';
  ctx.fillRect(0, layout.progress.y, width, layout.progress.h);
  if (layout.progress.fill > 0) {
    ctx.fillStyle = '#29ddd7';
    ctx.fillRect(0, layout.progress.y, width * layout.progress.fill, layout.progress.h);
  }
  ctx.restore();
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

/** 字画在局部坐标原点（宿主已平移到锚点并按 rotate 旋转）：预览与导出同一套排版。 */
function drawText(ctx: CanvasRenderingContext2D, text: SceneText, canvasWidth: number) {
  const size = clampFontSize(text.fontSize, canvasWidth);
  const rows = String(text.text ?? '').split('\n');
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
        const cx = (rows.length - 1 - col) * size * 1.12;
        const cy = index * size * 1.12;
        if (text.outlineWidth > 0) ctx.strokeText(char, cx, cy);
        ctx.fillText(char, cx, cy);
      });
      col++;
    }
  } else {
    rows.forEach((row, index) => {
      const y = index * size * 1.2;
      if (text.outlineWidth > 0) ctx.strokeText(row, 0, y);
      ctx.fillText(row, 0, y);
    });
  }
  ctx.restore();
}

function strokeSelection(ctx: CanvasRenderingContext2D, local: Box, handles = false) {
  ctx.save();
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#13a89c';
  ctx.strokeRect(local.x - 3, local.y - 3, local.w + 6, local.h + 6);
  if (handles) {
    // 四角把手 + 上方旋转把手画在虚线框上；半径按画布比例给，导出不画这一层。
    ctx.setLineDash([]);
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#13a89c';
    ctx.lineWidth = Math.max(1, Math.min(local.w, local.h) * 0.012);
    const r = Math.max(3, Math.min(6, Math.min(local.w, local.h) * 0.05));
    textHandles(local).forEach(({ x: cx, y: cy }) => {
      ctx.beginPath();
      ctx.rect(cx - r, cy - r, r * 2, r * 2);
      ctx.fill();
      ctx.stroke();
    });
    const grip = textRotateGrip(local);
    const topX = local.x + local.w / 2;
    const topY = local.y - 3;
    ctx.beginPath();
    ctx.moveTo(topX, topY);
    ctx.lineTo(grip.x, grip.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(grip.x, grip.y, r * 1.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

/** 图片图层的选中框与四角缩放把手（预览专用）。 */
function drawImageSelection(ctx: CanvasRenderingContext2D, scene: Scene) {
  const handles = imageHandles(scene);
  if (!handles.length) return;
  const left = handles[0].x, top = handles[0].y;
  const right = handles[1].x, bottom = handles[2].y;
  const r = Math.max(5, Math.min(scene.width, scene.height) * 0.018);
  ctx.save();
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#13a89c';
  ctx.strokeRect(left, top, right - left, bottom - top);
  ctx.setLineDash([]);
  ctx.fillStyle = '#fff';
  ctx.strokeStyle = '#13a89c';
  ctx.lineWidth = Math.max(1, Math.min(scene.width, scene.height) * 0.003);
  handles.forEach(({ x, y }) => {
    ctx.beginPath();
    ctx.rect(x - r, y - r, r * 2, r * 2);
    ctx.fill();
    ctx.stroke();
  });
  ctx.restore();
}

/** 纸面打码（正文 / 标题 / 评论）：这一层没有底图可采，统一交给 mosaic 的中性灰块。 */
export async function paintPaperMosaic(ctx: CanvasRenderingContext2D, rects: Box[]): Promise<void> {
  await paperMosaic(ctx, rects);
}
