import type { CropRect } from '../../lib/image-edit';
import type { PictureTransform } from './picture-transform';
import { paperCell, paperMosaic, paperTileSize, paperTileUrl } from './mosaic';
import { paintScene } from './paint';
import { createScene, type LiveOverlay, type PictureOverlay, type Scene, type SceneMark, type SceneText } from './scene';

/** 文字图层与 Scene 的文字同一份结构（含 rotate）；不在渲染层另立一份字段。 */
export type ComicTextLayer = SceneText;
/** 卡片里的一张图：`src` 就是画到卡片上的那张画面。
    裁剪过的图额外记住原图与裁剪矩形——重置能回到整张，再裁一次也还在原来的框上继续调。
    `offsetX` 是多图拼接时这一张自己的左右偏移（50 = 居中），每张独立，不跟着整块走；
    `overlay` 是覆盖叠加时这张图（第 2 张起）的落点（中心 x / y + 宽度，画布百分比）。 */
export type ComicPicture = {
  src: string; original?: string; crop?: CropRect;
  transform?: PictureTransform;
  offsetX?: number; offsetY?: number; overlay?: PictureOverlay | null;
};

export type ComicCardData = {
  freeLayout?: boolean;
  /** 卡片主图，按数组顺序自上而下拼接；单张时沿用原来的适配 / 缩放 / 位移逻辑。 */
  images: ComicPicture[];
  avatar: string;
  username: string;
  title: string;
  body: string;
  fit: 'contain' | 'cover';
  scale: number;
  x: number;
  y: number;
  textLayers: ComicTextLayer[];
  /** 涂抹打码的笔迹：画在图片与文字之上，预览与导出同一套绘制。 */
  marks?: SceneMark[];
  /** 直播外观（可选）：画在画面最上层；开启后发布者头像与名字让位给 ● 频道名。 */
  live?: LiveOverlay | null;
  comments: Array<{ avatar: string; username: string; text: string; /** 回复谁：填了就是二级回复，渲染时缩进并在正文前加「回复 @某某：」。 */ replyTo?: string }>;
  /** 旧版的图标 / 数字字段：卡片按参考图只画红心与点赞行，这些字段留着兼容旧数据，不再参与绘制。 */
  favoriteIcon?: string;
  likeIcon?: string;
  favoriteCount?: number;
  likeCount?: number;
  /** 点赞者名字：空数组是「未点赞」形态，有名字就是「甲，乙，丙 点赞了此帖」。 */
  likedBy?: string[];
  randomFavoriteCount?: boolean;
  randomLikeCount?: boolean;
  /** 发布者头像直径（卡片设计坐标）；导出与预览共用同一个值。 */
  avatarSize?: number;
  /** 图片框高度（卡片设计坐标），长图可以调高露出更多。 */
  frameH?: number;
  /** 多图拼接时的图间距；0 = 无缝拼接。 */
  gap?: number;
};

/** 卡片本体尺寸：导出只输出这块「小手机」，外面不再铺灰底。
    版式对齐参考图：顶部 Pic. 标签栏、图片满宽、发布者压在图上、红心 + 点赞行、评论轻量浮层。 */
const CARD_W = 568;
/** 卡片设计宽度：预览的图片区与导出按同一个宽度算坐标。 */
export const CARD_WIDTH = CARD_W;
const CARD_TOP_H = 46;
const FRAME_TOP = CARD_TOP_H;
const FRAME_W = CARD_W;
/** 图片框高度范围：上下限只在这里写一次，滑杆与夹取都取它。拼接多张长图时要能放到 6000。 */
export const FRAME_H_MIN = 300;
export const FRAME_H_MAX = 6000;
const FRAME_DEFAULT_H = 660;
/** 图片区底部渐隐到白色的高度（设计坐标）：预览（CanvasStage）与导出（paintScene）共用这一个值，
    不再由 CSS 伪元素各画一份，否则导出图会丢掉这层过渡。 */
export const FRAME_FADE_H = 120;
const AVATAR_MIN = 32;
const AVATAR_MAX = 88;

const CAPTION_X = 22;
const BODY_W = CARD_W - CAPTION_X * 2;
const TITLE_SIZE = 18;
const TITLE_LH = 26;
const BODY_SIZE = 15;
const BODY_LH = 22;
const LIKE_SIZE = 46;
const LIKE_TEXT_SIZE = 15;
const LIKE_TEXT_LH = 22;
const LIKE_SUFFIX = '点赞了此帖';
const LIKE_NAME_COLOR = '#19b3ac';
const LIKE_SUFFIX_COLOR = '#444';
const LIKE_X = 30;
/** 名字从圆形按钮右侧开始，末尾留和正文一样的右边距。 */
const LIKE_TEXT_MAX = CARD_W - (LIKE_X + LIKE_SIZE + 14) - 22;

const COMMENT_X = 22;
const COMMENT_W = CARD_W - COMMENT_X * 2;
const COMMENT_PAD = 10;
const COMMENT_AVATAR = 30;
const COMMENT_LH = 18;
/** 二级回复整体右缩进，和父评论拉开层级；与预览 CSS 的 .comic-comment.is-reply 保持一致。 */
const REPLY_INDENT = 22;
/** 二级回复的浅蓝底：导出 canvas 与预览 CSS 必须用同一色值，预览看不到导出没有的底色。 */
export const COMMENT_REPLY_BG = '#e8f2fb';

const rounded = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  ctx.beginPath(); ctx.roundRect(x, y, w, h, r);
};
/** 解码一张图：预览与导出共用同一份缓存语义（同一 src 只解一次由调用方保证）。 */
export const loadImage = (src: string): Promise<HTMLImageElement | null> =>
  new Promise(resolve => {
    if (!src) return resolve(null);
    const i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => resolve(null);
    i.src = src;
  });

async function avatar(ctx: CanvasRenderingContext2D, src: string, name: string, x: number, y: number, size: number) {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2);
  ctx.clip();
  const im = await loadImage(src);
  if (im) ctx.drawImage(im, x, y, size, size);
  else {
    ctx.fillStyle = '#dcc9bd'; ctx.fillRect(x, y, size, size);
    ctx.fillStyle = '#533f36'; ctx.font = `600 ${size * 0.45}px sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(name.slice(0, 1) || '•', x + size / 2, y + size / 2);
  }
  ctx.restore();
}

/**
 * 点赞圆标里的图形：按参考图逐像素描下来的 SVG 路径，1:1 复刻。
 * 坐标是 100×100 的归一画布（圆心 (50,50)、直径 100），路径自带留白，
 * 所以预览的 viewBox 与导出画布都用「圆的外接方框」，不再另算图形缩放。
 * 一条 d 里三个环：主体（粗圆环 + 左下斜把手 + 右侧短横）、圆环内的水滴形孔、右上角小圆点；
 * evenodd 填充让孔自动镂空。预览 `<path d>` 与导出 `Path2D(d)` 共用这一份几何。
 */
export const LIKE_GLYPH_PATH = 'M35.94 76.35 42.26 73.44 54.69 64.60 65.62 63.83 70.31 62.64 71.29 60.94 68.75 53.74 63.63 53.12 65.09 43.75 63.50 37.50 59.38 31.83 54.69 28.73 48.44 27.46 42.19 28.75 36.29 32.81 32.73 39.06 32.81 48.84 35.87 54.69 42.38 60.94 42.52 62.50 32.25 68.75 32.03 71.88ZM46.88 59.29 53.12 53.95 56.72 46.88 56.64 42.19 54.82 39.06 50.00 36.51 45.23 37.50 42.50 40.62 41.54 43.75 42.88 48.44 46.61 53.12 45.07 57.81 45.31 59.06ZM73.44 30.00 75.70 28.12 76.23 25.00 75.00 22.76 71.88 21.64 69.32 23.44 68.76 26.56 70.31 29.30Z';
/** 归一画布边长：圆的外接方框也是这个尺寸。 */
export const LIKE_GLYPH_VIEW = 100;
/** 两态圆标底色：已点赞＝参考图的青，未点赞＝参考图的中性灰描边。 */
export const LIKE_ACTIVE_COLOR = '#29ddd7';
export const LIKE_IDLE_COLOR = '#9c9c9c';

/** 导出侧：把同一条路径按 size 缩放画进以 (cx,cy) 为圆心、边长为 size 的方框。 */
function drawLikeGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) {
  ctx.save();
  ctx.translate(cx - size / 2, cy - size / 2);
  ctx.scale(size / LIKE_GLYPH_VIEW, size / LIKE_GLYPH_VIEW);
  ctx.fillStyle = color;
  ctx.fill(new Path2D(LIKE_GLYPH_PATH), 'evenodd');
  ctx.restore();
}

/* ---------- 打码：马赛克 ---------- */

/** 预览里盖纸面马赛克用的内联样式：格子按字号定，与导出同一个 `mosaic.ts` 规则。
    只用于正文 / 标题 / 评论里的 `||…||`（DOM 文字层）；图片上的打码走 canvas，见 `paintStrokes`。 */
export function mosaicStyle(fontSize = 15, scale = 1): { backgroundImage: string; backgroundSize: string } {
  const cell = paperCell(fontSize);
  const size = Math.max(2, Math.round(paperTileSize(cell) * scale * 100) / 100);
  return { backgroundImage: `url("${paperTileUrl(cell)}")`, backgroundSize: `${size}px ${size}px` };
}

export type CensorSegment = { text: string; censor: boolean };
export type CensorRange = { start: number; end: number };

/** 拆 ||…|| 标记：标记本身不显示，夹住的文字原样留着——展示时给它盖马赛克，不是换成方块。 */
export function censorSegments(text: string): CensorSegment[] {
  const raw = String(text ?? '');
  const segments: CensorSegment[] = [];
  const mark = /\|\|([\s\S]*?)\|\|/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = mark.exec(raw))) {
    if (match.index > last) segments.push({ text: raw.slice(last, match.index), censor: false });
    if (match[1]) segments.push({ text: match[1], censor: true });
    last = match.index + match[0].length;
  }
  if (last < raw.length) segments.push({ text: raw.slice(last), censor: false });
  return segments;
}

/** 去掉标记后的完整文字：排版与折行都按它算，打码只决定「盖在哪一段」。 */
export function plainText(text: string): string {
  return censorSegments(text).map(segment => segment.text).join('');
}

/** 打码区间，按码点计，和逐字折行用的是同一套下标。 */
export function censorRanges(text: string): CensorRange[] {
  const ranges: CensorRange[] = [];
  let at = 0;
  for (const segment of censorSegments(text)) {
    const length = Array.from(segment.text).length;
    if (segment.censor) ranges.push({ start: at, end: at + length });
    at += length;
  }
  return ranges;
}

type MosaicRect = { x: number; y: number; w: number; h: number };

/** 打码矩形：按行拆区间，宽度用 measureText 逐段量，字距、折行、行首缩进都和正常排版一致。 */
function censorRects(ctx: CanvasRenderingContext2D, lines: WrappedLine[], ranges: CensorRange[], geom: {
  font: string;
  lineTop: number;
  lineHeight: number;
  size: number;
  lineX: (index: number) => number;
}): MosaicRect[] {
  if (!ranges.length) return [];
  const rects: MosaicRect[] = [];
  ctx.save();
  ctx.font = geom.font;
  lines.forEach((line, index) => {
    const chars = Array.from(line.text);
    const end = line.start + chars.length;
    for (const range of ranges) {
      const from = Math.max(range.start, line.start);
      const to = Math.min(range.end, end);
      if (to <= from) continue;
      const x = geom.lineX(index) + ctx.measureText(chars.slice(0, from - line.start).join('')).width;
      const w = ctx.measureText(chars.slice(from - line.start, to - line.start).join('')).width;
      rects.push({ x: x - 1, y: geom.lineTop + index * geom.lineHeight - geom.size * 0.86, w: w + 2, h: geom.size * 1.16 });
    }
  });
  ctx.restore();
  return rects;
}

/** 点赞者名单：统一成去重后的名字数组，兼容旧版只存一个字符串的写法。 */
export function likerNames(value?: string[] | string): string[] {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(/[，,、]/);
  return Array.from(new Set(raw.map(name => String(name ?? '').trim()).filter(Boolean)));
}

type LikeSegment = { text: string; color: string };

/** 点赞文字排版：名字按顺序排在前面，末尾统一跟一个加粗的「点赞了此帖」。
    一行放不下时只按名字断行，后缀永远挂在最后一个名字后面，不会单独跑到右边。 */
function layoutLikeText(ctx: CanvasRenderingContext2D, textSize: number, textMax: number, names: string[]): LikeSegment[][] {
  if (!names.length) return [];
  ctx.save();
  ctx.font = `700 ${textSize}px sans-serif`;
  const rows: LikeSegment[][] = [];
  let row: LikeSegment[] = [];
  let rowWidth = 0;
  names.forEach((name, index) => {
    const piece = index ? `，${name}` : name;
    const width = ctx.measureText(piece).width;
    if (rowWidth && rowWidth + width > textMax) {
      rows.push(row);
      row = [{ text: name, color: LIKE_NAME_COLOR }];
      rowWidth = ctx.measureText(name).width;
    } else {
      row.push({ text: piece, color: LIKE_NAME_COLOR });
      rowWidth += width;
    }
  });
  const suffix = ` ${LIKE_SUFFIX}`;
  if (rowWidth + ctx.measureText(suffix).width > textMax) {
    rows.push(row);
    rows.push([{ text: LIKE_SUFFIX, color: LIKE_SUFFIX_COLOR }]);
  } else {
    row.push({ text: suffix, color: LIKE_SUFFIX_COLOR });
    rows.push(row);
  }
  ctx.restore();
  return rows;
}

/** 点赞两种形态：未点赞＝灰色描边圆 +「点赞」；已点赞＝青色实心圆 +「甲，乙，丙 点赞了此帖」。 */
function drawLikeRow(ctx: CanvasRenderingContext2D, x: number, y: number, size: number, likedBy?: string[] | string,
  textSize = LIKE_TEXT_SIZE, textMax = LIKE_TEXT_MAX) {
  const names = likerNames(likedBy);
  const cx = x + size / 2, cy = y + size / 2;
  ctx.save();
  if (!names.length) {
    ctx.font = `600 ${textSize}px sans-serif`;
    ctx.beginPath(); ctx.arc(cx, cy, size / 2 - 1, 0, Math.PI * 2);
    ctx.strokeStyle = LIKE_IDLE_COLOR; ctx.lineWidth = 2; ctx.stroke();
    drawLikeGlyph(ctx, cx, cy, size, LIKE_IDLE_COLOR);
    ctx.fillStyle = '#8f8880';
    ctx.fillText('点赞', x + size + 14, cy + 5);
  } else {
    ctx.beginPath(); ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
    ctx.fillStyle = LIKE_ACTIVE_COLOR; ctx.fill();
    drawLikeGlyph(ctx, cx, cy, size, '#fff');
    const rows = layoutLikeText(ctx, textSize, textMax, names);
    ctx.font = `700 ${textSize}px sans-serif`;
    const top = cy + 5 - (rows.length - 1) * LIKE_TEXT_LH / 2;
    rows.forEach((row, index) => {
      let cursor = x + size + 14;
      for (const segment of row) {
        ctx.fillStyle = segment.color;
        ctx.fillText(segment.text, cursor, top + index * LIKE_TEXT_LH);
        cursor += ctx.measureText(segment.text).width;
      }
    });
  }
  ctx.restore();
}

export function comicAvatarSize(value?: number): number {
  return Math.max(AVATAR_MIN, Math.min(AVATAR_MAX, Math.round(value ?? 40)));
}

type WrappedLine = { text: string; start: number };

/** 按宽度折行：中文逐字排、手动换行保留；空串也占一行，短内容仍落在原来的坐标上。
    每行带上它在原文里的起始下标，打码才知道该盖哪一段。
    firstMax 只约束第一行，用于「回复 @某某：」这类前缀后挂着的悬挂缩进。 */
function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, firstMax = maxWidth): WrappedLine[] {
  const lines: WrappedLine[] = [];
  let base = 0;
  let limit = firstMax;
  for (const para of String(text ?? '').split('\n')) {
    const chars = Array.from(para);
    if (!chars.length) { lines.push({ text: '', start: base }); base += 1; limit = maxWidth; continue; }
    let line = '';
    let start = base;
    chars.forEach((ch, index) => {
      if (line && ctx.measureText(line + ch).width > limit) {
        lines.push({ text: line, start });
        line = '';
        start = base + index;
        limit = maxWidth;
      }
      line += ch;
    });
    lines.push({ text: line, start });
    base += chars.length + 1;
    limit = maxWidth;
  }
  return lines;
}

const wrapText = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number, firstMax = maxWidth) =>
  wrapLines(ctx, text, maxWidth, firstMax).map(line => line.text);

type ComicLayout = {
  height: number;
  frameH: number;
  titleTop: number;
  titleLines: WrappedLine[];
  bodyLines: WrappedLine[];
  bodyTop: number;
  likeY: number;
  commentTop: number;
  commentHeight: number;
  comments: Array<{ lines: WrappedLine[]; height: number; indent: number; prefix: string; prefixW: number }>;
};

export function comicFrameHeight(value?: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return FRAME_DEFAULT_H;
  return Math.max(FRAME_H_MIN, Math.min(FRAME_H_MAX, Math.round(num)));
}

export function comicGap(value?: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(40, Math.round(num));
}

type MeasuredComment = {
  lines: WrappedLine[];
  indent: number;
  prefix: string;
  prefixW: number;
  height: number;
};

/** 评论量高：竖版漫画卡与横版文字卡共用一份字号、缩进和回复层级口径。 */
function measureComments(ctx: CanvasRenderingContext2D, comments: ComicCardData['comments'], width: number, liveEnabled?: boolean): MeasuredComment[] {
  ctx.save();
  ctx.font = '12px sans-serif';
  const textWidth = width - COMMENT_PAD * 2 - COMMENT_AVATAR - 8 - 4;
  const list = liveEnabled ? [] : comments.map(cm => {
    const indent = cm.replyTo ? REPLY_INDENT : 0;
    const prefix = cm.replyTo ? `回复 @${cm.replyTo}：` : '';
    const prefixW = prefix ? ctx.measureText(prefix).width : 0;
    const lineWidth = textWidth - indent;
    const lines = wrapLines(ctx, plainText(cm.text || ''), lineWidth, Math.max(80, lineWidth - prefixW));
    return { lines, indent, prefix, prefixW, height: Math.max(52, 30 + lines.length * COMMENT_LH + 4) };
  });
  ctx.restore();
  return list;
}

function commentBlockHeight(items: MeasuredComment[]): number {
  return items.length ? COMMENT_PAD * 2 + items.reduce((sum, item) => sum + item.height, 0) : 0;
}

/** 评论绘制：一级无底色、二级回复浅蓝底；两份卡片导出与预览同形。 */
async function paintComments(
  ctx: CanvasRenderingContext2D,
  comments: ComicCardData['comments'],
  items: MeasuredComment[],
  x: number, y: number, width: number,
  exclude?: ExportExclude
) {
  let cy = y + COMMENT_PAD;
  for (let n = 0; n < items.length; n++) {
    const cm = comments[n];
    const item = items[n];
    // 回复比父评论整体右移，头像、名字、正文一起缩进。
    const left = x + COMMENT_PAD + item.indent;
    if (cm.replyTo) {
      ctx.fillStyle = COMMENT_REPLY_BG;
      rounded(ctx, left - 8, cy - 6, width - COMMENT_PAD * 2 - item.indent + 8, item.height - 2, 10);
      ctx.fill();
    }
    const nameX = left + COMMENT_AVATAR + 8;
    await avatar(ctx, cm.avatar, cm.username, left, cy, COMMENT_AVATAR);
    ctx.fillStyle = '#222'; ctx.font = '600 12px sans-serif';
    ctx.fillText(cm.username || '读者', nameX, cy + 12);
    ctx.font = '12px sans-serif';
    if (item.prefix) {
      ctx.fillStyle = '#8a8276';
      ctx.fillText(item.prefix, nameX, cy + 30);
    }
    ctx.fillStyle = '#555';
    item.lines.forEach((line, i) => {
      if (!line.text) return;
      ctx.fillText(line.text, i === 0 && item.prefix ? nameX + item.prefixW : nameX, cy + 30 + i * COMMENT_LH);
    });
    // 评论里的打码同样按行量：第一行要让开「回复 @某某：」那段前缀。
    if (!exclude?.marks) await paperMosaic(ctx, censorRects(ctx, item.lines, censorRanges(cm.text), {
      font: '12px sans-serif', lineTop: cy + 30, lineHeight: COMMENT_LH, size: 12,
      lineX: i => nameX + (i === 0 && item.prefix ? item.prefixW : 0)
    }), paperCell(12));
    cy += item.height;
  }
}

/** 先量后排：图片框 → 标题 → 正文 → 红心 → 点赞行 → 评论，卡片高度跟着内容长。 */
function layoutComicCard(ctx: CanvasRenderingContext2D, data: ComicCardData): ComicLayout {
  ctx.save();
  const frameH = comicFrameHeight(data.frameH);
  // 打码标记不参与排版：折行、行高都按去掉标记后的原文算，马赛克只盖在对应字符上。
  const title = plainText(String(data.title || '').trim());
  const body = plainText(String(data.body || '').trim());

  ctx.font = `700 ${TITLE_SIZE}px sans-serif`;
  const titleLines = title ? wrapLines(ctx, title, BODY_W) : [];
  ctx.font = `${BODY_SIZE}px sans-serif`;
  const bodyLines = body ? wrapLines(ctx, body, BODY_W) : [];

  let cursor = FRAME_TOP + frameH;
  const titleTop = cursor + 24;
  if (titleLines.length) cursor = titleTop + (titleLines.length - 1) * TITLE_LH + TITLE_SIZE;
  const bodyTop = cursor + (titleLines.length ? 10 : 22);
  if (bodyLines.length) cursor = bodyTop + (bodyLines.length - 1) * BODY_LH + BODY_SIZE;

  const likeY = cursor + 22;
  // 点赞者多到换行时，点赞行会比圆形按钮高，评论浮层要跟着往下让。
  const likeRows = layoutLikeText(ctx, LIKE_TEXT_SIZE, LIKE_TEXT_MAX, likerNames(data.likedBy));
  const likeExtra = Math.max(0, likeRows.length * LIKE_TEXT_LH - LIKE_SIZE);
  const commentTop = likeY + LIKE_SIZE + likeExtra + 20;

  // 直播外观开启时评论区由画面上的弹幕取代：卡片不再排评论（高度、导出都跟着收掉）。
  const comments = measureComments(ctx, data.comments, COMMENT_W, data.live?.enabled);
  ctx.restore();

  const commentHeight = commentBlockHeight(comments);
  // 有评论时卡片底部还有一行「查看全部评论」，预览与导出都留同样的位置。
  const height = commentTop + commentHeight + (commentHeight ? 12 + 12 : 0) + 22;

  return { height, frameH, titleTop, titleLines, bodyLines, bodyTop, likeY, commentTop, commentHeight, comments };
}

/** 图片区场景：卡片数据 → 一份不认 DOM 的 Scene。
    导出（renderComicCard）与预览（CanvasStage）都拿它去画，不存在两份换算。 */
export function cardScene(data: ComicCardData): Scene {
  return createScene({
    freeLayout: data.freeLayout,
    width: FRAME_W,
    height: comicFrameHeight(data.frameH),
    // 只传 src：卡片画面在确认裁剪时已经裁成新画面存进 src，`original` / `crop` 只是
    // 「撤销裁剪 / 再打开弹窗」用的出身信息。把 crop 带进 Scene 会被当成「画布 = 原图取景窗口」
    // 走 1:1 平移，裁过的卡片就会整块错位（图片工具才是该传 crop 的地方）。
    pictures: (data.images || [])
      .filter(picture => picture && picture.src)
      .map(picture => ({ src: picture.src, offsetX: picture.offsetX, transform: picture.transform })),
    texts: (data.textLayers || []).map(layer => ({ ...layer })),
    marks: (data.marks || []).map(mark => ({ ...(mark.kind ? { kind: mark.kind } : {}), width: mark.width, points: mark.points.map(point => ({ ...point })) })),
    live: data.live ?? null,
    fit: data.fit === 'contain' ? 'contain' : 'cover',
    scale: data.scale,
    x: data.x,
    y: data.y,
    gap: comicGap(data.gap)
  });
}

export type ComicCardRender = { blob: Blob; width: number; height: number };

/**
 * 导出时可排除的画面层（可多选，只影响本次导出的渲染，不改编辑态）：
 * `text` 去掉图片上的文字图层；`marks` 去掉涂抹打码与正文 ||…|| 的纸面马赛克（露出原文）。
 */
export type ExportExclude = { text?: boolean; marks?: boolean };

function filterExportData<T extends { textLayers?: ComicTextLayer[]; marks?: SceneMark[] }>(data: T, exclude?: ExportExclude): T {
  if (!exclude?.text && !exclude?.marks) return data;
  return {
    ...data,
    ...(exclude.text ? { textLayers: [] } : {}),
    ...(exclude.marks ? { marks: [] } : {})
  };
}

export async function renderComicCard(data: ComicCardData, multiplier = 1, exclude?: ExportExclude): Promise<ComicCardRender> {
  const eff = filterExportData(data, exclude);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  // canvas 一改尺寸上下文就会被重置，所以排版必须在 resize 之前量完。
  const layout = layoutComicCard(ctx, eff);
  canvas.width = CARD_W * multiplier;
  canvas.height = layout.height * multiplier;
  ctx.scale(multiplier, multiplier);

  // 圆角外保持透明：导出就是卡片本身，不含预览页的灰色背景。
  ctx.save();
  rounded(ctx, 0, 0, CARD_W, layout.height, 22);
  ctx.clip();
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, CARD_W, layout.height);

  ctx.fillStyle = '#666';
  ctx.font = '600 14px sans-serif';
  ctx.fillText('Pic.', CAPTION_X, 29);

  const box = { x: 0, y: FRAME_TOP, w: FRAME_W, h: layout.frameH };
  // 图片区整体交给 scene：预览与导出同一个绘制函数，图片、文字、打码都在里面算一遍。
  // 按倍率画到独立 canvas 再贴回，导出 2× / 4× 时不会被二次重采样糊掉。
  const scene = cardScene(eff);
  const frameCanvas = document.createElement('canvas');
  frameCanvas.width = Math.max(1, Math.round(FRAME_W * multiplier));
  frameCanvas.height = Math.max(1, Math.round(layout.frameH * multiplier));
  const frameCtx = frameCanvas.getContext('2d');
  if (frameCtx) {
    frameCtx.scale(multiplier, multiplier);
    const imgs = await Promise.all(scene.pictures.map(picture => loadImage(picture.src)));
    await paintScene(frameCtx, scene, imgs, { fadeBottom: FRAME_FADE_H });
    ctx.drawImage(frameCanvas, box.x, box.y, box.w, box.h);
  }

  // 发布者：压在图左上，头像不描边，名字用白字 + 阴影从画面里分离出来。
  // 直播外观开启时这块让位给 ● 频道名，不叠加（预览 DOM 与导出同一规则）。
  if (!eff.live?.enabled) {
    const size = comicAvatarSize(eff.avatarSize);
    const avatarX = 20, avatarY = FRAME_TOP + 16;
    await avatar(ctx, eff.avatar, eff.username, avatarX, avatarY, size);
    ctx.save();
    ctx.fillStyle = '#fff';
    ctx.font = '600 15px sans-serif';
    ctx.shadowColor = 'rgba(0,0,0,.72)'; ctx.shadowBlur = 6; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 1;
    const nameX = avatarX + size + 10;
    ctx.fillText(eff.username || '画师名称', nameX, avatarY + size * 0.64, Math.max(60, CARD_W - nameX - 16));
    ctx.restore();
  }

  ctx.fillStyle = '#1d1d1d';
  ctx.font = `700 ${TITLE_SIZE}px sans-serif`;
  layout.titleLines.forEach((line, i) => ctx.fillText(line.text, CAPTION_X, layout.titleTop + i * TITLE_LH));
  ctx.font = `${BODY_SIZE}px sans-serif`;
  ctx.fillStyle = '#4a4a4a';
  layout.bodyLines.forEach((line, i) => ctx.fillText(line.text, CAPTION_X, layout.bodyTop + i * BODY_LH));
  // 标题与正文里 ||…|| 夹住的那几段盖马赛克：位置按行量出来，和没打码时的排版一模一样。
  if (!exclude?.marks) await paperMosaic(ctx, censorRects(ctx, layout.titleLines, censorRanges(eff.title), {
    font: `700 ${TITLE_SIZE}px sans-serif`, lineTop: layout.titleTop, lineHeight: TITLE_LH, size: TITLE_SIZE, lineX: () => CAPTION_X
  }), paperCell(TITLE_SIZE));
  if (!exclude?.marks) await paperMosaic(ctx, censorRects(ctx, layout.bodyLines, censorRanges(eff.body), {
    font: `${BODY_SIZE}px sans-serif`, lineTop: layout.bodyTop, lineHeight: BODY_LH, size: BODY_SIZE, lineX: () => CAPTION_X
  }), paperCell(BODY_SIZE));

  // 点赞行：未点赞是灰色描边，已点赞换成青色实心并写出所有点赞的人。
  drawLikeRow(ctx, LIKE_X, layout.likeY, LIKE_SIZE, eff.likedBy);

  await paintComments(ctx, eff.comments, layout.comments, COMMENT_X, layout.commentTop, COMMENT_W, exclude);

  if (layout.commentHeight) {
    ctx.fillStyle = '#9a9289';
    ctx.font = '12px sans-serif';
    ctx.fillText('查看全部评论', 30, layout.commentTop + layout.commentHeight + 24);
  }

  ctx.restore();
  const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b || new Blob()), 'image/png'));
  return { blob, width: canvas.width, height: canvas.height };
}

/* ---------- Text. 横版卡 ---------- */

/** 文字卡片配图框（设计坐标）：预览的 CanvasStage 与导出共用同一个尺寸。 */
export const TEXT_CARD_IMAGE = { w: 556, h: 372 } as const;

/** 卡片配图 + 图上编辑的统一数据：三处图片工具共用同一套 fit / scale / x / y / 文字 / 打码。 */
export type TextCardImageData = {
  image: string;
  pictures?: ComicPicture[];
  freeLayout?: boolean;
  fit?: 'cover' | 'contain';
  scale?: number;
  x?: number;
  y?: number;
  textLayers?: ComicTextLayer[];
  marks?: SceneMark[];
  /** 直播外观（可选）：画在配图最上层，预览与导出同一套。 */
  live?: LiveOverlay | null;
};

/** 与漫画动态卡片共用同一份内容字段：发布者、标题、正文、点赞、评论只存一份，切换版式不丢。 */
export type TextCardData = TextCardImageData & {
  avatar: string;
  username: string;
  title?: string;
  body: string;
  /** 点赞者名字：空数组是「未点赞」，有名字就是「甲，乙，丙 点赞了此帖」。 */
  likedBy?: string[];
  comments?: ComicCardData['comments'];
};

/** 文字卡片配图区的场景：预览与导出共用的一份几何（与卡片同一套 Scene / paintScene）。 */
export function textCardScene(data: TextCardImageData): Scene {
  return createScene({
    width: TEXT_CARD_IMAGE.w,
    height: TEXT_CARD_IMAGE.h,
    freeLayout: data.freeLayout,
    pictures: data.freeLayout && data.pictures ? data.pictures : data.image ? [{ src: data.image }] : [],
    texts: (data.textLayers || []).map(layer => ({ ...layer })),
    marks: (data.marks || []).map(mark => ({ ...(mark.kind ? { kind: mark.kind } : {}), width: mark.width, points: mark.points.map(point => ({ ...point })) })),
    live: data.live ?? null,
    fit: data.fit === 'contain' ? 'contain' : 'cover',
    scale: data.scale ?? 1,
    x: data.x ?? 50,
    y: data.y ?? 50
  });
}

const TEXT_W = 1000;
const TEXT_PAD = 28;
const TEXT_IMAGE = { x: 28, y: 76, w: TEXT_CARD_IMAGE.w, h: TEXT_CARD_IMAGE.h, r: 12 };
const TEXT_SIDE_X = 612;
const TEXT_SIDE_W = TEXT_W - TEXT_SIDE_X - 28;
const TEXT_BODY_SIZE = 14;
const TEXT_BODY_LH = 24;
const TEXT_BODY_TOP = 140;
const TEXT_LIKE_SIZE = 36;
const TEXT_LIKE_TEXT_SIZE = 14;
const TEXT_LIKE_TEXT_MAX = TEXT_W - (TEXT_SIDE_X + TEXT_LIKE_SIZE + 14) - 28;

function layoutTextCard(ctx: CanvasRenderingContext2D, data: TextCardData) {
  ctx.save();
  const title = plainText(String(data.title || '').trim());
  ctx.font = `700 ${TITLE_SIZE}px sans-serif`;
  const titleLines = title ? wrapLines(ctx, title, TEXT_SIDE_W) : [];
  ctx.font = `${TEXT_BODY_SIZE}px sans-serif`;
  const lines = String(data.body || '').trim() ? wrapLines(ctx, plainText(data.body), TEXT_SIDE_W) : [];
  const titleTop = TEXT_BODY_TOP;
  const bodyTop = titleLines.length ? titleTop + (titleLines.length - 1) * TITLE_LH + TITLE_SIZE + 8 : TEXT_BODY_TOP;
  const bodyBottom = bodyTop + Math.max(0, lines.length - 1) * TEXT_BODY_LH + TEXT_BODY_SIZE;
  // 点赞行按内容长高：名字多时会换行，卡片底部跟着加高。
  const likeRows = layoutLikeText(ctx, TEXT_LIKE_TEXT_SIZE, TEXT_LIKE_TEXT_MAX, likerNames(data.likedBy));
  const likeHeight = Math.max(TEXT_LIKE_SIZE, likeRows.length * LIKE_TEXT_LH);
  const comments = measureComments(ctx, data.comments || [], TEXT_SIDE_W, data.live?.enabled);
  const commentHeight = commentBlockHeight(comments);
  ctx.restore();
  const baseBottom = Math.max(TEXT_IMAGE.y + TEXT_IMAGE.h, bodyBottom);
  const likeY = Math.max(bodyBottom + 16, baseBottom - 28);
  const likeBottom = likeY + likeHeight;
  const commentTop = likeBottom + 14;
  // 评论接在点赞下方；有评论时底部多留一行「查看全部评论」与预览一致。
  const height = commentHeight
    ? commentTop + commentHeight + 24 + TEXT_PAD
    : Math.max(baseBottom + TEXT_PAD, likeBottom + 20);
  return { height, titleTop, titleLines, lines, bodyTop, likeY, commentTop, commentHeight, comments };
}

export async function renderTextCard(data: TextCardData, multiplier = 1, exclude?: ExportExclude): Promise<ComicCardRender> {
  const eff = filterExportData(data, exclude);
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const layout = layoutTextCard(ctx, eff);
  canvas.width = TEXT_W * multiplier;
  canvas.height = layout.height * multiplier;
  ctx.scale(multiplier, multiplier);

  ctx.save();
  rounded(ctx, 0, 0, TEXT_W, layout.height, 22);
  ctx.clip();
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, TEXT_W, layout.height);

  ctx.fillStyle = '#666';
  ctx.font = '600 14px sans-serif';
  ctx.fillText('Text.', 32, 40);

  // 右上角的青色关闭按钮：纯装饰，参考图上就是这个位置。
  const closeX = TEXT_W - 52, closeY = 40;
  ctx.beginPath(); ctx.arc(closeX, closeY, 20, 0, Math.PI * 2);
  ctx.fillStyle = '#23c7c9'; ctx.fill();
  ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.6; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(closeX - 6, closeY - 6); ctx.lineTo(closeX + 6, closeY + 6);
  ctx.moveTo(closeX + 6, closeY - 6); ctx.lineTo(closeX - 6, closeY + 6); ctx.stroke();

  // 左图：固定窗口；配图、文字、打码统一交给 textCardScene + paintScene，预览的 CanvasStage 调用同一个函数。
  ctx.save();
  rounded(ctx, TEXT_IMAGE.x, TEXT_IMAGE.y, TEXT_IMAGE.w, TEXT_IMAGE.h, TEXT_IMAGE.r);
  ctx.clip();
  ctx.translate(TEXT_IMAGE.x, TEXT_IMAGE.y);
  const scene = textCardScene(eff);
  const images = await Promise.all(scene.pictures.map(picture => loadImage(picture.src)));
  await paintScene(ctx, scene, images);
  ctx.restore();

  const size = 44;
  await avatar(ctx, eff.avatar, eff.username, TEXT_SIDE_X, 80, size);
  ctx.fillStyle = '#202020';
  ctx.font = '600 16px sans-serif';
  ctx.fillText(eff.username || '画师名称', TEXT_SIDE_X + size + 12, 108);

  ctx.fillStyle = '#1d1d1d';
  ctx.font = `700 ${TITLE_SIZE}px sans-serif`;
  layout.titleLines.forEach((line, i) => ctx.fillText(line.text, TEXT_SIDE_X, layout.titleTop + i * TITLE_LH));
  if (!exclude?.marks && layout.titleLines.length) await paperMosaic(ctx, censorRects(ctx, layout.titleLines, censorRanges(eff.title || ''), {
    font: `700 ${TITLE_SIZE}px sans-serif`, lineTop: layout.titleTop, lineHeight: TITLE_LH, size: TITLE_SIZE, lineX: () => TEXT_SIDE_X
  }), paperCell(TITLE_SIZE));

  ctx.fillStyle = '#333';
  ctx.font = `${TEXT_BODY_SIZE}px sans-serif`;
  layout.lines.forEach((line, i) => ctx.fillText(line.text, TEXT_SIDE_X, layout.bodyTop + i * TEXT_BODY_LH));
  // 正文里的 ||…|| 打码：白纸上没有像素可采，交给 mosaic 的中性灰块。
  if (!exclude?.marks) await paperMosaic(ctx, censorRects(ctx, layout.lines, censorRanges(eff.body), {
    font: `${TEXT_BODY_SIZE}px sans-serif`, lineTop: layout.bodyTop, lineHeight: TEXT_BODY_LH, size: TEXT_BODY_SIZE, lineX: () => TEXT_SIDE_X
  }), paperCell(TEXT_BODY_SIZE));

  drawLikeRow(ctx, TEXT_SIDE_X, layout.likeY, TEXT_LIKE_SIZE, eff.likedBy, TEXT_LIKE_TEXT_SIZE, TEXT_LIKE_TEXT_MAX);
  if (layout.commentHeight) {
    await paintComments(ctx, eff.comments || [], layout.comments, TEXT_SIDE_X, layout.commentTop, TEXT_SIDE_W, exclude);
    ctx.fillStyle = '#9a9289';
    ctx.font = '12px sans-serif';
    ctx.fillText('查看全部评论', TEXT_SIDE_X, layout.commentTop + layout.commentHeight + 16);
  }
  ctx.restore();
  const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b || new Blob()), 'image/png'));
  return { blob, width: canvas.width, height: canvas.height };
}

/** 可选视图变换：图片工具裁成新图后缩放/位置也作用其上，预览与导出必须传同一份。 */
export type DocTransform = { fit?: 'cover' | 'contain'; scale?: number; x?: number; y?: number };

/**
 * 图片工具导出：画布 = 当前画面的像素。传 transform（裁后缩放/位置）时整张走 cover + 缩放 + 位移；
 * 不传则按 crop 取景 1:1 铺满（卡片裁剪调用）。与预览调用同一个 `paintScene`，字形、描边、打码两边一致。
 */
export async function renderImageDoc(
  src: string, crop: { x: number; y: number; w: number; h: number } | null, layers: ComicTextLayer[], multiplier = 1,
  marks: SceneMark[] = [], transform?: DocTransform, live?: LiveOverlay | null, keepOrigin = false
): Promise<{ blob: Blob; width: number; height: number }> {
  const im = await loadImage(src);
  if (!im) throw new Error('请先上传图片');
  const view = crop ?? { x: 0, y: 0, w: im.naturalWidth, h: im.naturalHeight };
  // 原位裁剪（图片工具）：输出与原图同尺寸，只留 crop 框内画面、框外透明。
  // 画布尺寸、画面位置和比例都不变，文字 / 打码 / 自由拼接的百分比坐标也无需重算。
  const inPlace = keepOrigin && Boolean(crop);
  const outW = inPlace ? im.naturalWidth : view.w;
  const outH = inPlace ? im.naturalHeight : view.h;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(outW * multiplier));
  canvas.height = Math.max(1, Math.round(outH * multiplier));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建图片画布');
  ctx.scale(multiplier, multiplier);
  if (inPlace && crop) {
    ctx.beginPath();
    ctx.rect(crop.x, crop.y, crop.w, crop.h);
    ctx.clip();
  }
  // 传了 transform（图片工具的「裁后缩放/位置」）：画面已是裁好的新图，整张铺进画布走 cover + 缩放 + 位移，
  // 不再按 crop 1:1 平移；不传则保持原来的取景导出，卡片裁剪调用不受影响。
  const scene = createScene({
    width: outW,
    height: outH,
    pictures: [{ src, crop: transform && !inPlace ? null : view }],
    texts: layers.map(layer => ({ ...layer })),
    marks: marks.map(mark => ({ ...(mark.kind ? { kind: mark.kind } : {}), width: mark.width, points: mark.points.map(point => ({ ...point })) })),
    live: live ?? null,
    fit: transform?.fit ?? 'cover',
    scale: transform?.scale ?? 1,
    x: transform?.x ?? 50,
    y: transform?.y ?? 50
  });
  await paintScene(ctx, scene, [im], inPlace ? { background: 'transparent' } : undefined);
  const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b || new Blob()), 'image/png'));
  return { blob, width: canvas.width, height: canvas.height };
}

/** 图片工具的多图文档：画布尺寸（拼好后的像素）+ 按顺序拼接的图片 + 变换 / 文字 / 打码 / 直播。 */
export type ImageSceneData = {
  freeLayout?: boolean;
  width: number;
  height: number;
  pictures: ComicPicture[];
  scale?: number;
  x?: number;
  y?: number;
  gap?: number;
  direction?: 'vertical' | 'horizontal';
  /** 多图合成方式：覆盖叠加（第 1 张铺底，其余盖上去）或并排拼接（缺省）。 */
  compose?: 'stitch' | 'overlay';
  textLayers?: ComicTextLayer[];
  marks?: SceneMark[];
  live?: LiveOverlay | null;
};

/**
 * 图片工具导出：画布 = 拼好后的画面像素（单张即原图尺寸），图片 / 文字 / 打码 / 直播全交给同一个
 * `paintScene`，与预览的 CanvasStage 同一份 Scene，不存在第二套排版或拼接换算。
 */
export async function renderImageScene(data: ImageSceneData, multiplier = 1, exclude?: ExportExclude): Promise<ComicCardRender> {
  const eff = filterExportData(data, exclude);
  const width = Math.max(1, Math.round(eff.width));
  const height = Math.max(1, Math.round(eff.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * multiplier));
  canvas.height = Math.max(1, Math.round(height * multiplier));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建图片画布');
  ctx.scale(multiplier, multiplier);
  const scene = createScene({
    width,
    height,
    freeLayout: eff.freeLayout,
    pictures: (eff.pictures || [])
      .filter(picture => picture && picture.src)
      .map(picture => ({ src: picture.src, offsetX: picture.offsetX, offsetY: picture.offsetY, overlay: picture.overlay, transform: picture.transform })),
    texts: (eff.textLayers || []).map(layer => ({ ...layer })),
    marks: (eff.marks || []).map(mark => ({ ...(mark.kind ? { kind: mark.kind } : {}), width: mark.width, points: mark.points.map(point => ({ ...point })) })),
    live: eff.live ?? null,
    fit: 'cover',
    scale: eff.scale ?? 1,
    x: eff.x ?? 50,
    y: eff.y ?? 50,
    gap: comicGap(eff.gap),
    direction: eff.direction === 'horizontal' ? 'horizontal' : 'vertical',
    compose: eff.compose === 'overlay' ? 'overlay' : 'stitch'
  });
  const imgs = await Promise.all(scene.pictures.map(picture => loadImage(picture.src)));
  await paintScene(ctx, scene, imgs);
  const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b || new Blob()), 'image/png'));
  return { blob, width: canvas.width, height: canvas.height };
}
