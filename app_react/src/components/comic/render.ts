export type ComicTextLayer = {
  id: string;
  text: string;
  x: number;
  y: number;
  fontSize: number;
  color: string;
  outline: string;
  outlineWidth: number;
  bold: boolean;
  vertical: boolean;
};
export type ComicCardData = {
  /** 卡片主图，按数组顺序自上而下拼接；单张时沿用原来的适配 / 缩放 / 位移逻辑。 */
  images: string[];
  avatar: string;
  username: string;
  title: string;
  body: string;
  fit: 'contain' | 'cover';
  scale: number;
  x: number;
  y: number;
  textLayers: ComicTextLayer[];
  comments: Array<{ avatar: string; username: string; text: string; /** 回复谁：填了就是二级回复，渲染时缩进并在正文前加「回复 @某某：」。 */ replyTo?: string }>;
  /** 旧版的图标 / 数字字段：卡片按参考图只画红心与点赞行，这些字段留着兼容旧数据，不再参与绘制。 */
  favoriteIcon?: string;
  likeIcon?: string;
  favoriteCount?: number;
  likeCount?: number;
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
const CARD_TOP_H = 46;
const FRAME_TOP = CARD_TOP_H;
const FRAME_W = CARD_W;
const FRAME_MIN_H = 300;
const FRAME_MAX_H = 2400;
const FRAME_DEFAULT_H = 660;
const AVATAR_MIN = 32;
const AVATAR_MAX = 88;

const CAPTION_X = 22;
const BODY_W = CARD_W - CAPTION_X * 2;
const TITLE_SIZE = 18;
const TITLE_LH = 26;
const BODY_SIZE = 15;
const BODY_LH = 22;
const LIKE_SIZE = 46;

const COMMENT_X = 22;
const COMMENT_W = CARD_W - COMMENT_X * 2;
const COMMENT_PAD = 10;
const COMMENT_AVATAR = 30;
const COMMENT_LH = 18;
/** 二级回复整体右缩进，和父评论拉开层级；与预览 CSS 的 .comic-comment.is-reply 保持一致。 */
const REPLY_INDENT = 22;

const rounded = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => {
  ctx.beginPath(); ctx.roundRect(x, y, w, h, r);
};
const image = (src: string): Promise<HTMLImageElement | null> =>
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
  const im = await image(src);
  if (im) ctx.drawImage(im, x, y, size, size);
  else {
    ctx.fillStyle = '#dcc9bd'; ctx.fillRect(x, y, size, size);
    ctx.fillStyle = '#533f36'; ctx.font = `600 ${size * 0.45}px sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(name.slice(0, 1) || '•', x + size / 2, y + size / 2);
  }
  ctx.restore();
}

/** 点赞按钮里的小人：实心头 + 实心肩，和预览的 lucide UserRound 观感一致。 */
function userGlyph(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, color: string) {
  ctx.save();
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(cx, cy - size * 0.1, size * 0.155, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(cx, cy + size * 0.32, size * 0.245, Math.PI, 0); ctx.closePath(); ctx.fill();
  ctx.restore();
}

export function comicAvatarSize(value?: number): number {
  return Math.max(AVATAR_MIN, Math.min(AVATAR_MAX, Math.round(value ?? 40)));
}

/** 文字图层：图片框内的绝对定位文字，竖排按列向右排。 */
function drawTextLayers(ctx: CanvasRenderingContext2D, layers: ComicTextLayer[], box: { x: number; y: number; w: number; h: number }) {
  for (const layer of layers) {
    const px = box.x + box.w * layer.x / 100;
    const py = box.y + box.h * layer.y / 100;
    const size = layer.fontSize;
    ctx.save();
    ctx.font = `${layer.bold ? '700' : '500'} ${size}px sans-serif`;
    ctx.textBaseline = 'top'; ctx.lineJoin = 'round';
    ctx.lineWidth = layer.outlineWidth * 2;
    ctx.strokeStyle = layer.outline; ctx.fillStyle = layer.color;
    const rows = layer.text.split('\n');
    if (layer.vertical) {
      let col = 0;
      for (const row of rows) {
        Array.from(row).forEach((char, index) => {
          const cx = px + (rows.length - 1 - col) * size * 1.12;
          const cy = py + index * size * 1.12;
          ctx.strokeText(char, cx, cy); ctx.fillText(char, cx, cy);
        });
        col++;
      }
    } else {
      rows.forEach((row, index) => {
        const y = py + index * size * 1.2;
        ctx.strokeText(row, px, y); ctx.fillText(row, px, y);
      });
    }
    ctx.restore();
  }
}

/** 按宽度折行：中文逐字排、手动换行保留；空串也占一行，短内容仍落在原来的坐标上。
    firstMax 只约束第一行，用于「回复 @某某：」这类前缀后挂着的悬挂缩进。 */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, firstMax = maxWidth): string[] {
  const out: string[] = [];
  let limit = firstMax;
  for (const para of String(text ?? '').split('\n')) {
    if (!para) { out.push(''); limit = maxWidth; continue; }
    let line = '';
    for (const ch of Array.from(para)) {
      if (line && ctx.measureText(line + ch).width > limit) { out.push(line); line = ch; limit = maxWidth; }
      else line += ch;
    }
    out.push(line);
    limit = maxWidth;
  }
  return out;
}

type ComicLayout = {
  height: number;
  frameH: number;
  titleTop: number;
  titleLines: string[];
  bodyLines: string[];
  bodyTop: number;
  likeY: number;
  commentTop: number;
  commentHeight: number;
  comments: Array<{ lines: string[]; height: number; indent: number; prefix: string; prefixW: number }>;
};

export function comicFrameHeight(value?: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return FRAME_DEFAULT_H;
  return Math.max(FRAME_MIN_H, Math.min(FRAME_MAX_H, Math.round(num)));
}

export function comicGap(value?: number): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return 0;
  return Math.min(40, Math.round(num));
}

/** 先量后排：图片框 → 标题 → 正文 → 红心 → 点赞行 → 评论，卡片高度跟着内容长。 */
function layoutComicCard(ctx: CanvasRenderingContext2D, data: ComicCardData): ComicLayout {
  ctx.save();
  const frameH = comicFrameHeight(data.frameH);
  const title = String(data.title || '').trim();
  const body = String(data.body || '').trim();

  ctx.font = `700 ${TITLE_SIZE}px sans-serif`;
  const titleLines = title ? wrapText(ctx, title, BODY_W) : [];
  ctx.font = `${BODY_SIZE}px sans-serif`;
  const bodyLines = body ? wrapText(ctx, body, BODY_W) : [];

  let cursor = FRAME_TOP + frameH;
  const titleTop = cursor + 24;
  if (titleLines.length) cursor = titleTop + (titleLines.length - 1) * TITLE_LH + TITLE_SIZE;
  const bodyTop = cursor + (titleLines.length ? 10 : 22);
  if (bodyLines.length) cursor = bodyTop + (bodyLines.length - 1) * BODY_LH + BODY_SIZE;

  const likeY = cursor + 22;
  const commentTop = likeY + LIKE_SIZE + 20;

  ctx.font = '13px sans-serif';
  const textWidth = COMMENT_W - COMMENT_PAD * 2 - COMMENT_AVATAR - 8 - 4;
  const comments = data.comments.map(cm => {
    const indent = cm.replyTo ? REPLY_INDENT : 0;
    const prefix = cm.replyTo ? `回复 @${cm.replyTo}：` : '';
    const prefixW = prefix ? ctx.measureText(prefix).width : 0;
    const width = textWidth - indent;
    const lines = wrapText(ctx, cm.text || '', width, Math.max(80, width - prefixW));
    return { lines, indent, prefix, prefixW, height: Math.max(52, 30 + lines.length * COMMENT_LH + 4) };
  });
  ctx.restore();

  const commentHeight = comments.length
    ? COMMENT_PAD * 2 + comments.reduce((sum, item) => sum + item.height, 0)
    : 0;
  // 有评论时卡片底部还有一行「查看全部评论」，预览与导出都留同样的位置。
  const height = commentTop + commentHeight + (commentHeight ? 12 + 12 : 0) + 22;

  return { height, frameH, titleTop, titleLines, bodyLines, bodyTop, likeY, commentTop, commentHeight, comments };
}

export type ComicCardRender = { blob: Blob; width: number; height: number };

export async function renderComicCard(data: ComicCardData, multiplier = 1): Promise<ComicCardRender> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  // canvas 一改尺寸上下文就会被重置，所以排版必须在 resize 之前量完。
  const layout = layoutComicCard(ctx, data);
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
  ctx.save();
  rounded(ctx, box.x, box.y, box.w, box.h, 0);
  ctx.clip();
  ctx.fillStyle = '#ece8e4';
  ctx.fillRect(box.x, box.y, box.w, box.h);
  const list = (data.images || []).filter(Boolean);
  if (list.length > 1) {
    // 多图：按顺序自上而下拼接，每张按原比例铺满框宽，框高决定露出多少，y 控制从哪一段看起。
    const loaded = await Promise.all(list.map(src => image(src)));
    const gap = comicGap(data.gap);
    const width = box.w * data.scale;
    const heights = loaded.map(im => im ? width * im.height / im.width : width * 0.75);
    const total = heights.reduce((sum, h) => sum + h, 0) + gap * (loaded.length - 1);
    const dx = box.x + (box.w - width) * data.x / 100;
    let dy = box.y + (box.h - total) * data.y / 100;
    loaded.forEach((im, index) => {
      if (im) ctx.drawImage(im, dx, dy, width, heights[index]);
      dy += heights[index] + gap;
    });
  } else if (list.length === 1) {
    const im = await image(list[0]);
    if (im) {
      const base = data.fit === 'cover'
        ? Math.max(box.w / im.width, box.h / im.height)
        : Math.min(box.w / im.width, box.h / im.height);
      const scale = base * data.scale;
      const dw = im.width * scale, dh = im.height * scale;
      const dx = box.x + (box.w - dw) * data.x / 100;
      const dy = box.y + (box.h - dh) * data.y / 100;
      ctx.drawImage(im, dx, dy, dw, dh);
    }
  }
  ctx.restore();

  // 图片底部的白色渐变：参考图正文/红心都落在过渡区上，图像不要硬切到白底。
  const fadeH = 120;
  const fade = ctx.createLinearGradient(0, box.y + box.h - fadeH, 0, box.y + box.h);
  fade.addColorStop(0, 'rgba(255,255,255,0)');
  fade.addColorStop(1, 'rgba(255,255,255,.96)');
  ctx.fillStyle = fade;
  ctx.fillRect(box.x, box.y + box.h - fadeH, box.w, fadeH);

  drawTextLayers(ctx, data.textLayers, box);

  // 发布者：压在图左上，头像不描边，名字用白字 + 阴影从画面里分离出来。
  const size = comicAvatarSize(data.avatarSize);
  const avatarX = 20, avatarY = FRAME_TOP + 16;
  await avatar(ctx, data.avatar, data.username, avatarX, avatarY, size);
  ctx.save();
  ctx.fillStyle = '#fff';
  ctx.font = '600 15px sans-serif';
  ctx.shadowColor = 'rgba(0,0,0,.72)'; ctx.shadowBlur = 6; ctx.shadowOffsetX = 0; ctx.shadowOffsetY = 1;
  const nameX = avatarX + size + 10;
  ctx.fillText(data.username || '画师名称', nameX, avatarY + size * 0.64, Math.max(60, CARD_W - nameX - 16));
  ctx.restore();

  ctx.fillStyle = '#1d1d1d';
  ctx.font = `700 ${TITLE_SIZE}px sans-serif`;
  layout.titleLines.forEach((line, i) => ctx.fillText(line, CAPTION_X, layout.titleTop + i * TITLE_LH));
  ctx.font = `${BODY_SIZE}px sans-serif`;
  ctx.fillStyle = '#4a4a4a';
  layout.bodyLines.forEach((line, i) => ctx.fillText(line, CAPTION_X, layout.bodyTop + i * BODY_LH));

  // 点赞行：青色圆 + 白色小人 + 「点赞」。
  const likeX = 30;
  ctx.beginPath();
  ctx.arc(likeX + LIKE_SIZE / 2, layout.likeY + LIKE_SIZE / 2, LIKE_SIZE / 2, 0, Math.PI * 2);
  ctx.fillStyle = '#23c7c9';
  ctx.fill();
  userGlyph(ctx, likeX + LIKE_SIZE / 2, layout.likeY + LIKE_SIZE / 2, LIKE_SIZE, '#fff');
  ctx.fillStyle = '#19b3ac';
  ctx.font = '600 15px sans-serif';
  ctx.fillText('点赞', likeX + LIKE_SIZE + 14, layout.likeY + LIKE_SIZE / 2 + 5);

  if (layout.commentHeight) {
    // 评论浮层：白底 + 极浅描边，比原来的暖灰更轻，不抢红心与点赞行。
    ctx.fillStyle = '#faf9f7';
    rounded(ctx, COMMENT_X, layout.commentTop, COMMENT_W, layout.commentHeight, 14);
    ctx.fill();
    ctx.strokeStyle = '#f0ede9';
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  let cy = layout.commentTop + COMMENT_PAD;
  for (let n = 0; n < layout.comments.length; n++) {
    const cm = data.comments[n];
    const item = layout.comments[n];
    // 回复比父评论整体右移，头像、名字、正文一起缩进。
    const left = COMMENT_X + COMMENT_PAD + item.indent;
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
      if (!line) return;
      ctx.fillText(line, i === 0 && item.prefix ? nameX + item.prefixW : nameX, cy + 30 + i * COMMENT_LH);
    });
    cy += item.height;
  }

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

export type TextCardData = {
  image: string;
  avatar: string;
  username: string;
  body: string;
};

const TEXT_W = 1000;
const TEXT_PAD = 28;
const TEXT_IMAGE = { x: 28, y: 76, w: 556, h: 372, r: 12 };
const TEXT_SIDE_X = 612;
const TEXT_SIDE_W = TEXT_W - TEXT_SIDE_X - 28;
const TEXT_BODY_SIZE = 14;
const TEXT_BODY_LH = 24;
const TEXT_BODY_TOP = 140;

function layoutTextCard(ctx: CanvasRenderingContext2D, data: TextCardData) {
  ctx.save();
  ctx.font = `${TEXT_BODY_SIZE}px sans-serif`;
  const lines = String(data.body || '').trim() ? wrapText(ctx, data.body, TEXT_SIDE_W) : [];
  ctx.restore();
  const bodyBottom = TEXT_BODY_TOP + Math.max(0, lines.length - 1) * TEXT_BODY_LH + TEXT_BODY_SIZE;
  // 底部只留一个和预览一致的 padding，卡片高度才和实时预览对得上。
  const height = Math.max(TEXT_IMAGE.y + TEXT_IMAGE.h, bodyBottom) + TEXT_PAD;
  const likeY = height - 56;
  return { height, lines, likeY };
}

export async function renderTextCard(data: TextCardData, multiplier = 1): Promise<ComicCardRender> {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const layout = layoutTextCard(ctx, data);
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

  // 左图：固定窗口 + cover，和预览一致。
  ctx.save();
  rounded(ctx, TEXT_IMAGE.x, TEXT_IMAGE.y, TEXT_IMAGE.w, TEXT_IMAGE.h, TEXT_IMAGE.r);
  ctx.clip();
  ctx.fillStyle = '#ece8e4';
  ctx.fillRect(TEXT_IMAGE.x, TEXT_IMAGE.y, TEXT_IMAGE.w, TEXT_IMAGE.h);
  const im = await image(data.image);
  if (im) {
    const scale = Math.max(TEXT_IMAGE.w / im.width, TEXT_IMAGE.h / im.height);
    const dw = im.width * scale, dh = im.height * scale;
    ctx.drawImage(im, TEXT_IMAGE.x + (TEXT_IMAGE.w - dw) / 2, TEXT_IMAGE.y + (TEXT_IMAGE.h - dh) / 2, dw, dh);
  }
  ctx.restore();

  const size = 44;
  await avatar(ctx, data.avatar, data.username, TEXT_SIDE_X, 80, size);
  ctx.fillStyle = '#202020';
  ctx.font = '600 16px sans-serif';
  ctx.fillText(data.username || '画师名称', TEXT_SIDE_X + size + 12, 108);

  ctx.fillStyle = '#333';
  ctx.font = `${TEXT_BODY_SIZE}px sans-serif`;
  layout.lines.forEach((line, i) => ctx.fillText(line, TEXT_SIDE_X, TEXT_BODY_TOP + i * TEXT_BODY_LH));

  ctx.beginPath(); ctx.arc(TEXT_SIDE_X + 18, layout.likeY + 18, 18, 0, Math.PI * 2);
  ctx.fillStyle = '#23c7c9'; ctx.fill();
  userGlyph(ctx, TEXT_SIDE_X + 18, layout.likeY + 18, 36, '#fff');
  ctx.fillStyle = '#9a9289';
  ctx.font = '600 14px sans-serif';
  ctx.fillText('点赞', TEXT_SIDE_X + 48, layout.likeY + 23);

  ctx.restore();
  const blob = await new Promise<Blob>(resolve => canvas.toBlob(b => resolve(b || new Blob()), 'image/png'));
  return { blob, width: canvas.width, height: canvas.height };
}

export async function renderTextImage(src: string, layers: ComicTextLayer[], multiplier = 1): Promise<Blob> {
  const im = await image(src);
  if (!im) throw new Error('请先上传图片');
  const canvas = document.createElement('canvas');
  canvas.width = im.naturalWidth * multiplier;
  canvas.height = im.naturalHeight * multiplier;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建图片画布');
  ctx.scale(multiplier, multiplier);
  ctx.drawImage(im, 0, 0);
  for (const layer of layers) {
    const x = im.naturalWidth * layer.x / 100;
    const y = im.naturalHeight * layer.y / 100;
    const size = layer.fontSize;
    ctx.save();
    ctx.font = `${layer.bold ? '700' : '500'} ${size}px sans-serif`;
    ctx.textBaseline = 'top'; ctx.lineJoin = 'round'; ctx.lineWidth = layer.outlineWidth * 2;
    ctx.strokeStyle = layer.outline; ctx.fillStyle = layer.color;
    const rows = layer.text.split('\n');
    if (layer.vertical) {
      rows.forEach((row, col) => Array.from(row).forEach((char, index) => {
        const cx = x + (rows.length - 1 - col) * size * 1.12;
        const cy = y + index * size * 1.12;
        ctx.strokeText(char, cx, cy); ctx.fillText(char, cx, cy);
      }));
    } else rows.forEach((row, index) => {
      const lineY = y + index * size * 1.2;
      ctx.strokeText(row, x, lineY); ctx.fillText(row, x, lineY);
    });
    ctx.restore();
  }
  return new Promise(resolve => canvas.toBlob(blob => resolve(blob || new Blob()), 'image/png'));
}
