/**
 * 绘制：把 Scene 画进任意 canvas。
 *
 * 预览与导出**只走这一个函数**——预览给一个「显示尺寸」的 canvas，导出给「设计尺寸 × 倍率」的
 * canvas，同一个场景因此长得一模一样。这里只做绘制，不认指针、不认 React 状态。
 */
import { paintStrokes, paperMosaic } from './mosaic';
import {
  clampFontSize, measureTextRect, pictureRects, textBoxes,
  type Box, type Scene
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
    drawText(ctx, text, scene.width, scene.height);
    if (options.selectedId === text.id) strokeSelection(ctx, box);
  }

  // 涂抹打码画在最后：笔迹要能盖住字，也能盖住图；取样的就是这一块已经画好的像素。
  paintStrokes(ctx, scene.marks.map(mark => ({
    width: mark.width,
    points: mark.points.map(point => ({ x: width * point.x / 100, y: height * point.y / 100 }))
  })), { x: 0, y: 0, w: width, h: height });

  ctx.restore();
  return { boxes, rects };
}

function drawText(ctx: CanvasRenderingContext2D, text: Scene['texts'][number], canvasWidth: number, canvasHeight: number) {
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

function strokeSelection(ctx: CanvasRenderingContext2D, box: Box) {
  ctx.save();
  ctx.setLineDash([4, 3]);
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#13a89c';
  ctx.strokeRect(box.x - 3, box.y - 3, box.w + 6, box.h + 6);
  ctx.restore();
}

/** 纸面打码（正文 / 标题 / 评论）：这一层没有底图可采，统一交给 mosaic 的中性灰块。 */
export async function paintPaperMosaic(ctx: CanvasRenderingContext2D, rects: Box[]): Promise<void> {
  await paperMosaic(ctx, rects);
}

export { measureTextRect };
