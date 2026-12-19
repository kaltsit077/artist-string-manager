/**
 * 马赛克：一个可复用的图像效果，不认识卡片、漫画、裁剪，只吃 canvas 与矩形。
 *
 * 两种取样源，物理上就不是一回事，所以分成两个入口（不是两套效果）：
 * - `pixelate()`：照片上的打码。把矩形内**已经画在该 canvas 上**的像素按格取平均，
 *   关掉平滑放大回去——这就是微信 / PS 那个马赛克，块色跟周围画面连续。
 * - `paperMosaic()`：白纸上的打码（正文、标题、评论）。白纸像素化等于白块，什么都看不见，
 *   所以这里用固定的近黑块充当遮挡（「口口」式涂黑）；格子尺寸与 pixelate 完全一致，观感是同一种块。
 *
 * 画笔涂抹（`paintStrokes()`）是 `pixelate()` 再加一层笔迹遮罩：同一套取样，只是只作用于画过的区域。
 *
 * 两边都用「格边长 = 设计坐标 10px」，导出放大到 2× 时格也跟着放大，相对比例不变。
 */

export type Rect = { x: number; y: number; w: number; h: number };

/** 格边长（设计坐标像素）。10 是手感值：看得见块，又不至于糊成一团。 */
export const MOSAIC_CELL = 10;

/**
 * 纸面打码的格子按字号定：块太大（比字还高）看着就不是马赛克，是一块灰。
 * 取字号的三分之一，夹在 3~8 之间——正文 15px 得 5px 格，标题 18px 得 6px 格，评论 12px 得 4px 格。
 */
export function paperCell(fontSize: number): number {
  const size = Number.isFinite(fontSize) ? fontSize : 15;
  return Math.max(3, Math.min(8, Math.round(size / 3)));
}

/**
 * 近黑五档：纸面打码用「黑块」，不是灰块——白纸上就是「口口」那种涂黑，
 * 档差 6~12 个色阶，放大能看出是格子，缩略看仍是黑的。
 * 单纯 #000 会让格子边界消失、退化成一条黑条，所以留一点亮度差。
 */
const PAPER_TONES = ['#0a0a0a', '#161616', '#101010', '#1f1f1f', '#181818'];
const TILE_CELLS = 4;

/** 稳定的格色：同一 (行, 列) 永远同一个色，预览与导出因此不需要传递任何状态。 */
function toneAt(row: number, col: number): string {
  const hash = (row * 73856093) ^ (col * 19349663);
  return PAPER_TONES[Math.abs(hash) % PAPER_TONES.length];
}

const tileCache = new Map<number, string>();
/** 一张图样 = 4×4 格，格子边长由字号决定；同一字号复用同一张。 */
export function paperTileUrl(cell: number): string {
  const key = Math.max(1, Math.round(cell));
  const cached = tileCache.get(key);
  if (cached) return cached;
  const size = key * TILE_CELLS;
  const cells: string[] = [];
  for (let row = 0; row < TILE_CELLS; row++) {
    for (let col = 0; col < TILE_CELLS; col++) {
      cells.push(`<rect x="${col * key}" y="${row * key}" width="${key}" height="${key}" fill="${toneAt(row, col)}"/>`);
    }
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" shape-rendering="crispEdges">${cells.join('')}</svg>`;
  const url = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  tileCache.set(key, url);
  return url;
}

/** 预览用：一张图样的边长（设计坐标）。CSS 按显示比例缩放它。 */
export function paperTileSize(cell: number): number {
  return Math.max(1, Math.round(cell)) * TILE_CELLS;
}

const tileImages = new Map<number, Promise<HTMLImageElement | null>>();
function paperTile(cell: number): Promise<HTMLImageElement | null> {
  const key = Math.max(1, Math.round(cell));
  const cached = tileImages.get(key);
  if (cached) return cached;
  const promise = new Promise<HTMLImageElement | null>(resolve => {
    const probe = new Image();
    probe.onload = () => resolve(probe);
    probe.onerror = () => resolve(null);
    probe.src = paperTileUrl(key);
  });
  tileImages.set(key, promise);
  return promise;
}

/**
 * 就地像素化：取矩形内现有像素 → 缩到「格数 × 格数」→ 关平滑放大回去。
 * 缩放矩阵从 ctx 读，所以调用方可以处在任意 ctx.scale() 之下，块始终对齐设备像素。
 */
export function pixelate(ctx: CanvasRenderingContext2D, rect: Rect, cell = MOSAIC_CELL): void {
  const box = normalize(rect);
  if (!box) return;
  const matrix = ctx.getTransform();
  const scaleX = Math.abs(matrix.a) || 1;
  const scaleY = Math.abs(matrix.d) || 1;
  // 设备像素矩形：取整，块边界才不会出现半像素的毛边。
  const sx = Math.round(box.x * scaleX + matrix.e);
  const sy = Math.round(box.y * scaleY + matrix.f);
  const sw = Math.max(1, Math.round(box.w * scaleX));
  const sh = Math.max(1, Math.round(box.h * scaleY));
  const cols = Math.max(1, Math.round(box.w / cell));
  const rows = Math.max(1, Math.round(box.h / cell));

  const small = document.createElement('canvas');
  small.width = cols;
  small.height = rows;
  const smallCtx = small.getContext('2d');
  if (!smallCtx) return;
  // 降采样时开平滑 = 每格取该区域的平均色（真马赛克）；放大时必须关掉，才有硬边方块。
  smallCtx.imageSmoothingEnabled = true;
  smallCtx.imageSmoothingQuality = 'high';
  smallCtx.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, cols, rows);

  ctx.save();
  // 用设备坐标直接落块：不受调用方缩放影响，块与块之间不会有缝。
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, sx, sy, sw, sh);
  ctx.restore();
}

/** 一笔涂抹：画布坐标下的笔迹点 + 笔刷直径（都是设计坐标，不是设备像素）。 */
export type StrokePath = { points: Array<{ x: number; y: number }>; width: number; kind?: 'mosaic' | 'bar-white' | 'bar-black' };

/** 实心横杠：以起止点的中点为中心、粗细 = width 的横条（白 / 黑），夹回画布范围。 */
function paintBar(ctx: CanvasRenderingContext2D, stroke: StrokePath, area: Rect): void {
  const first = stroke.points[0];
  const last = stroke.points[stroke.points.length - 1] || first;
  if (!first || !last) return;
  const height = Math.max(1, Math.min(stroke.width, area.h));
  const left = Math.min(first.x, last.x);
  const right = Math.max(first.x, last.x);
  const length = Math.max(1, Math.min(Math.max(right - left, height), area.w));
  const x = Math.max(area.x, Math.min((left + right) / 2 - length / 2, area.x + area.w - length));
  const centerY = (first.y + last.y) / 2;
  const y = Math.max(area.y, Math.min(centerY - height / 2, area.y + area.h - height));
  ctx.save();
  ctx.fillStyle = stroke.kind === 'bar-white' ? '#ffffff' : '#000000';
  ctx.fillRect(x, y, length, height);
  ctx.restore();
}

/** 打码统一入口：按笔迹顺序画，画笔走马赛克（相邻多笔合批），白/黑横杠直接盖实心条；先后顺序 = 叠放顺序。 */
export function paintMarks(ctx: CanvasRenderingContext2D, marks: StrokePath[], area: Rect, cell = MOSAIC_CELL): void {
  let batch: StrokePath[] = [];
  const flush = () => {
    if (!batch.length) return;
    paintStrokes(ctx, batch, area, cell);
    batch = [];
  };
  for (const mark of marks) {
    if (mark.kind === 'bar-white' || mark.kind === 'bar-black') {
      flush();
      paintBar(ctx, mark, area);
    } else {
      batch.push(mark);
    }
  }
  flush();
}

/**
 * 画笔涂抹打码：只把**笔迹覆盖到**的像素就地打码，笔迹之外一个像素都不动。
 *
 * 一笔算一次，四步都在这笔的外接矩形里完成（矩形按格网取整，相邻两笔的块对得齐）：
 * 1. 把矩形内已经画好的画面拷到草稿画布；
 * 2. 草稿画布整块像素化（与 `pixelate()` 同一套取样：缩到格数再硬边放大）；
 * 3. 用笔迹路径做遮罩（destination-in 只留笔迹），单点笔迹是一个圆点；
 * 4. 贴回主画布，块边界因此不会出现半像素毛边。
 *
 * `area` 是允许涂抹的画布范围（设计坐标），用来把笔迹夹回画布内。
 */
export function paintStrokes(ctx: CanvasRenderingContext2D, strokes: StrokePath[], area: Rect, cell = MOSAIC_CELL): void {
  if (!strokes.length) return;
  const matrix = ctx.getTransform();
  const scaleX = Math.abs(matrix.a) || 1;
  const scaleY = Math.abs(matrix.d) || 1;
  const unit = Math.max(1, Math.round(cell));
  // 两块草稿画布在整批笔迹里复用：以前每一笔新建两张 canvas，几十笔就是上百次分配与 GC。
  const scratch = document.createElement('canvas');
  const tiny = document.createElement('canvas');
  const sctx = scratch.getContext('2d');
  const tctx = tiny.getContext('2d');
  if (!sctx) return;

  for (const stroke of strokes) {
    const box = strokeBounds(stroke, unit, area);
    if (!box) continue;
    const sx = Math.round(box.x * scaleX + matrix.e);
    const sy = Math.round(box.y * scaleY + matrix.f);
    const sw = Math.max(1, Math.round(box.w * scaleX));
    const sh = Math.max(1, Math.round(box.h * scaleY));

    // resize 会清空画布并重置上下文状态，省掉逐笔 createElement 的分配。
    scratch.width = sw;
    scratch.height = sh;
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalCompositeOperation = 'source-over';
    // 只拷这一块：涂抹与画布上其它内容（叠加多笔）都在同一份像素上继续，不会二次取样整屏。
    sctx.drawImage(ctx.canvas, sx, sy, sw, sh, 0, 0, sw, sh);

    const cols = Math.max(1, Math.round(box.w / unit));
    const rows = Math.max(1, Math.round(box.h / unit));
    if (tctx) {
      tiny.width = cols;
      tiny.height = rows;
      tctx.setTransform(1, 0, 0, 1, 0, 0);
      tctx.globalCompositeOperation = 'source-over';
      tctx.imageSmoothingEnabled = true;
      tctx.imageSmoothingQuality = 'high';
      tctx.drawImage(scratch, 0, 0, sw, sh, 0, 0, cols, rows);
      sctx.save();
      sctx.setTransform(1, 0, 0, 1, 0, 0);
      sctx.imageSmoothingEnabled = false;
      sctx.drawImage(tiny, 0, 0, cols, rows, 0, 0, sw, sh);
      sctx.restore();
    }

    // 遮罩：把笔迹画进草稿，destination-in 只保留笔迹覆盖的部分。
    sctx.save();
    sctx.setTransform(1, 0, 0, 1, 0, 0);
    sctx.globalCompositeOperation = 'destination-in';
    sctx.scale(sw / box.w, sh / box.h);
    sctx.translate(-box.x, -box.y);
    sctx.strokeStyle = '#fff';
    sctx.fillStyle = '#fff';
    sctx.lineWidth = stroke.width;
    sctx.lineCap = 'round';
    sctx.lineJoin = 'round';
    sctx.beginPath();
    if (stroke.points.length === 1) {
      sctx.arc(stroke.points[0].x, stroke.points[0].y, stroke.width / 2, 0, Math.PI * 2);
      sctx.fill();
    } else {
      stroke.points.forEach((point, index) => index ? sctx.lineTo(point.x, point.y) : sctx.moveTo(point.x, point.y));
      sctx.stroke();
    }
    sctx.restore();

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(scratch, sx, sy);
    ctx.restore();
  }
}

/** 笔迹外接矩形：加半个笔宽、夹回画布、再对齐到格网（相邻两笔的块不会错位）。 */
function strokeBounds(stroke: StrokePath, unit: number, area: Rect): Rect | null {
  const half = Math.max(1, stroke.width) / 2;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const point of stroke.points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  if (!Number.isFinite(minX)) return null;
  const left = Math.max(area.x, minX - half);
  const top = Math.max(area.y, minY - half);
  const right = Math.min(area.x + area.w, maxX + half);
  const bottom = Math.min(area.y + area.h, maxY + half);
  if (right - left < 1 || bottom - top < 1) return null;
  const x = Math.floor(left / unit) * unit;
  const y = Math.floor(top / unit) * unit;
  return {
    x,
    y,
    w: Math.ceil((right - x) / unit) * unit,
    h: Math.ceil((bottom - y) / unit) * unit
  };
}

/** 纸面打码：近黑块。格子对齐到格网，相邻的两段打码不会各算各的起点。 */
export async function paperMosaic(ctx: CanvasRenderingContext2D, rects: Rect[], cell = MOSAIC_CELL): Promise<void> {
  const boxes = rects.map(normalize).filter((box): box is Rect => Boolean(box));
  if (!boxes.length) return;
  const unit = Math.max(1, Math.round(cell));
  const tile = await paperTile(unit);
  const pattern = tile ? ctx.createPattern(tile, 'repeat') : null;
  ctx.save();
  if (!pattern) {
    ctx.fillStyle = PAPER_TONES[0];
    for (const box of boxes) ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.restore();
    return;
  }
  for (const box of boxes) {
    // 起点对齐到格网：图案不会因为矩形左右边界不同而出现错位的半格。
    const x = Math.floor(box.x / unit) * unit;
    const y = Math.floor(box.y / unit) * unit;
    ctx.save();
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
    ctx.translate(x, y);
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, box.w + (box.x - x), box.h + (box.y - y));
    ctx.restore();
  }
  ctx.restore();
}

/** 单块打码的统一入口：照片走 pixelate，纸面走 paperMosaic。 */
export function mosaic(ctx: CanvasRenderingContext2D, rect: Rect, source: 'image' | 'paper', cell = MOSAIC_CELL): void | Promise<void> {
  return source === 'image' ? pixelate(ctx, rect, cell) : paperMosaic(ctx, [rect], cell);
}

function normalize(rect: Rect): Rect | null {
  const x = Math.round(rect.x);
  const y = Math.round(rect.y);
  const w = Math.round(rect.w);
  const h = Math.round(rect.h);
  if (w < 1 || h < 1) return null;
  return { x, y, w, h };
}
