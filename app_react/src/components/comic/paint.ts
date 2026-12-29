/**
 * 绘制：把 Scene 画进任意 canvas。
 *
 * 预览与导出**只走这一个函数**——预览给一个「显示尺寸」的 canvas，导出给「设计尺寸 × 倍率」的
 * canvas，同一个场景因此长得一模一样。这里只做绘制，不认指针、不认 React 状态。
 */
import { paintMarks, paperMosaic } from './mosaic';
import { ensureFontFamily, fontStack } from '../../lib/art-font-store';
import { pictureHandles } from './picture-transform';
import {
  clampFontSize, imageHandles, liveLayout, pictureRects, textFrames, textHandles, textLetterSpacing,
  textLineHeight, textRotateGrip, textRowWidth, textStyleOf,
  LIVE_FONT_EMOJI, LIVE_FONT_MONO, LIVE_FONT_SANS,
  type Box, type BubbleStyle, type ComicTextStyle, type LiveLayout, type Scene, type SceneText, type TextFrame
} from './scene';

export type PaintOptions = {
  selectedPictureIndex?: number;
  guides?: { x?: number; y?: number } | null;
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
  // 字测量与绘制都要用已注册的字体：await 后再算 textFrames，预览/导出才不会一个用一个系统字。
  await Promise.all(Array.from(new Set(scene.texts.map(text => text.fontFamily))).map(family => ensureFontFamily(family)));
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, width, height);
  ctx.clip();
  ctx.fillStyle = options.background ?? '#ece8e4';
  ctx.fillRect(0, 0, width, height);

  const rects = pictureRects(scene, images.map(im => ({ w: im?.naturalWidth ?? 0, h: im?.naturalHeight ?? 0 })));
  rects.forEach((box, index) => {
    const im = images[index];
    if (!im) return;
    // 隐藏层保留几何与取景，只是不画：预览与导出同一处过滤。
    if (scene.pictures[index]?.hidden) return;
    const angle = scene.freeLayout ? scene.pictures[index]?.transform?.rotate || 0 : 0;
    ctx.save();
    if (angle) {
      const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
      ctx.translate(cx, cy);
      ctx.rotate(angle * Math.PI / 180);
      ctx.translate(-cx, -cy);
    }
    const crop = scene.pictures[index]?.crop;
    if (crop && crop.w > 0 && crop.h > 0) {
      // 非破坏取景：只把原图上的取景框画进摆放框；取景比例与摆放框一致时不会拉伸。
      ctx.drawImage(im, crop.x, crop.y, crop.w, crop.h, box.x, box.y, box.w, box.h);
    } else {
      ctx.drawImage(im, box.x, box.y, box.w, box.h);
    }
    ctx.restore();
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
  paintMarks(ctx, scene.marks.map(mark => ({
    kind: mark.kind ?? 'mosaic',
    width: mark.width,
    points: mark.points.map(point => ({ x: width * point.x / 100, y: height * point.y / 100 }))
  })), { x: 0, y: 0, w: width, h: height });

  // 直播外观画在最上层（打码之上、预览选中框之下）：预览与导出共用同一份布局与绘制。
  const live = liveLayout(ctx, scene);
  if (live) paintLive(ctx, scene, live);

  if (options.guides) {
    ctx.save();
    ctx.strokeStyle = '#e04490';
    ctx.lineWidth = Math.max(1, width / 700);
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    if (options.guides.x != null) {
      const x = width * options.guides.x / 100;
      ctx.moveTo(x, 0); ctx.lineTo(x, height);
    }
    if (options.guides.y != null) {
      const y = height * options.guides.y / 100;
      ctx.moveTo(0, y); ctx.lineTo(width, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 图片图层的选中态（预览专用）：虚线画框 + 四角缩放把手。
  if (options.showHandles && options.selectedImage) {
    if (scene.freeLayout && options.selectedPictureIndex != null) {
      const box = rects[options.selectedPictureIndex];
      // 隐藏的选中层不画把手，避免看不到图却能拖框。
      if (box && !scene.pictures[options.selectedPictureIndex]?.hidden) {
        const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate((scene.pictures[options.selectedPictureIndex]?.transform?.rotate || 0) * Math.PI / 180);
        ctx.translate(-cx, -cy);
        ctx.strokeStyle = '#13a89c';
        ctx.fillStyle = '#fff';
        ctx.lineWidth = Math.max(1, scene.width / 600);
        ctx.strokeRect(box.x, box.y, box.w, box.h);
        const r = Math.max(3, scene.width / 120);
        for (const p of pictureHandles(box)) {
          ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
          ctx.strokeRect(p.x - r, p.y - r, r * 2, r * 2);
        }
        ctx.beginPath();
        ctx.moveTo(cx, box.y);
        ctx.lineTo(cx, box.y - 4 * r);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cx, box.y - 4 * r, r, 0, Math.PI * 2);
        ctx.fill(); ctx.stroke();
        ctx.restore();
      }
    } else drawImageSelection(ctx, scene);
  }

  ctx.restore();
  return { frames, rects };
}

/** 直播外观：上下暗角渐变、四角取景框、左上徽标（红点 + 频道名 + 观看数）、右上装饰字、
 *  左下用户弹幕流（越旧越淡）、右下红心按钮与上升的红心 / 表情轨迹（模板落位）。 */
function paintLive(ctx: CanvasRenderingContext2D, scene: Scene, layout: LiveLayout) {
  const live = scene.live;
  if (!live) return;
  const { width, height } = scene;
  const k = layout.k;
  ctx.save();

  // 上下暗角渐变：保证白色取景框、徽标与弹幕在亮画面上也看得清。
  const shade = ctx.createLinearGradient(0, 0, 0, height);
  shade.addColorStop(0, 'rgba(0,0,0,0.22)');
  shade.addColorStop(0.16, 'rgba(0,0,0,0)');
  shade.addColorStop(0.68, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(0,0,0,0.45)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);

  // 四角白色取景框（L 形直角，端点平切）。
  ctx.strokeStyle = 'rgba(255,255,255,0.82)';
  ctx.lineWidth = layout.cornerLine;
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  for (const corner of layout.corners) {
    ctx.moveTo(corner.x, corner.y + corner.dy * layout.cornerArm);
    ctx.lineTo(corner.x, corner.y);
    ctx.lineTo(corner.x + corner.dx * layout.cornerArm, corner.y);
  }
  ctx.stroke();

  // 左上徽标：暗色圆角块 + 左侧青绿竖条。
  const badge = layout.badge;
  ctx.beginPath();
  roundedPath(ctx, badge.x, badge.y, badge.w, badge.h, badge.radius);
  ctx.fillStyle = 'rgba(14,18,22,0.68)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.18)';
  ctx.lineWidth = Math.max(0.6, k);
  ctx.stroke();
  ctx.fillStyle = '#1ED1C2';
  ctx.fillRect(badge.x, badge.y + k, badge.accent, badge.h - 2 * k);

  // 红点（带同色辉光）。
  ctx.save();
  ctx.shadowColor = '#FF4D6A';
  ctx.shadowBlur = 5 * k;
  ctx.beginPath();
  ctx.arc(layout.dot.x, layout.dot.y, layout.dot.r, 0, Math.PI * 2);
  ctx.fillStyle = '#FF4D6A';
  ctx.fill();
  ctx.restore();

  // 频道名（等宽粗体白字）。
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${layout.channel.size}px ${LIVE_FONT_MONO}`;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText((live.channel || '').trim() || 'RIVE', layout.channel.x, layout.channel.y);

  // 观看数胶囊（青绿底 + 浅青字）。
  const viewer = layout.viewer;
  ctx.beginPath();
  roundedPath(ctx, viewer.x, viewer.y, viewer.w, viewer.h, 2 * k);
  ctx.fillStyle = 'rgba(30,209,194,0.16)';
  ctx.fill();
  ctx.font = `${viewer.size}px ${LIVE_FONT_MONO}`;
  ctx.fillStyle = '#D2F7F4';
  ctx.textAlign = 'center';
  ctx.fillText(viewer.text, viewer.x + viewer.w / 2, viewer.y + viewer.h / 2);

  // 右上装饰字（等宽小字、拉开字距）。
  ctx.textAlign = 'right';
  ctx.font = `${layout.deco.size}px ${LIVE_FONT_MONO}`;
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  const decoText = (live.deco || '').trim();
  if (decoText) {
    ctx.save();
    ctx.letterSpacing = `${(layout.deco.size * 0.08).toFixed(2)}px`;
    ctx.fillText(decoText, layout.deco.x, layout.deco.y);
    ctx.restore();
  }

  // 左下弹幕流：每条一个暗色圆角条（可选标签 / 昵称 / 正文），越旧越淡。
  for (const item of layout.danmaku) {
    ctx.save();
    ctx.globalAlpha = item.opacity;
    ctx.beginPath();
    roundedPath(ctx, item.x, item.y, item.w, item.h, item.radius);
    ctx.fillStyle = 'rgba(14,18,22,0.58)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.12)';
    ctx.lineWidth = Math.max(0.6, k);
    ctx.stroke();
    const midY = item.y + item.h / 2;
    let cursorX = item.x + item.padX;
    if (item.tag) {
      const tagH = item.tag.h;
      const tagY = midY - tagH / 2;
      ctx.beginPath();
      roundedPath(ctx, cursorX, tagY, item.tag.w, tagH, 1.5 * k);
      ctx.fillStyle = 'rgba(30,209,194,0.14)';
      ctx.fill();
      ctx.font = `700 ${item.tag.fontSize}px ${LIVE_FONT_MONO}`;
      ctx.fillStyle = '#1ED1C2';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(item.tag.text, cursorX + item.tag.w / 2, midY);
      cursorX += item.tag.w + 4 * k;
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    if (item.user) {
      ctx.font = `600 ${item.fontSize}px ${LIVE_FONT_SANS}`;
      ctx.fillStyle = '#8CECE3';
      ctx.fillText(item.user.text, cursorX, midY);
      cursorX += item.user.w + 4 * k;
    }
    ctx.font = `${item.fontSize}px ${LIVE_FONT_SANS}`;
    ctx.fillStyle = '#F2F6F8';
    ctx.fillText(item.text, cursorX, midY);
    ctx.restore();
  }

  // 右下角：红心按钮（暗底 + 青绿描边 + 粉红 ♥ + 同色辉光）。
  const anchor = layout.anchor;
  ctx.save();
  ctx.shadowColor = 'rgba(255,92,124,0.35)';
  ctx.shadowBlur = 8 * k;
  ctx.beginPath();
  ctx.arc(anchor.x, anchor.y, anchor.r, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(14,18,22,0.72)';
  ctx.fill();
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.arc(anchor.x, anchor.y, anchor.r, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(30,209,194,0.5)';
  ctx.lineWidth = Math.max(0.7, k);
  ctx.stroke();
  ctx.restore();
  ctx.font = `600 ${anchor.size}px ${LIVE_FONT_SANS}`;
  ctx.fillStyle = '#FF5C7C';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('♥', anchor.x, anchor.y + anchor.size * 0.04);

  // 向上飘散的红心 / 表情（静态定格轨迹；带旋转）。
  for (const particle of layout.particles) {
    ctx.save();
    ctx.globalAlpha = particle.opacity;
    ctx.translate(particle.x, particle.y);
    ctx.rotate(particle.rotate);
    ctx.font = particle.color
      ? `600 ${particle.size}px ${LIVE_FONT_SANS}`
      : `${particle.size}px ${LIVE_FONT_EMOJI}`;
    if (particle.color) ctx.fillStyle = particle.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(particle.glyph, 0, 0);
    ctx.restore();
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
  if (style === 'oval' || style === 'box' || style === 'whisper' || style === 'electric') {
    ctx.fillStyle = '#fff';
    ctx.strokeStyle = '#23201d';
    ctx.lineWidth = line;
    ctx.beginPath();
    if (style === 'box') ctx.rect(x, y, w, h);
    else if (style === 'electric') {
      const vertices = [[0, .12], [.92, 0], [.83, .38], [1, .35], [.88, .9], [.12, 1], [.2, .62], [0, .68]];
      vertices.forEach(([vx, vy], i) => ctx[i ? 'lineTo' : 'moveTo'](x + vx * w, y + vy * h));
      ctx.closePath();
    } else ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    ctx.fill();
    if (style === 'whisper') ctx.setLineDash([line * 2, line * 2]);
    ctx.stroke();
    ctx.restore();
    return;
  }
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

/** 把 #rrggbb 提亮 / 混向另一色（t=0 原色，t=1 目标色）；非 #rrggbb 原样返回。 */
function mixHex(from: string, to: string, t: number): string {
  const parse = (hex: string) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const a = parse(from), b = parse(to);
  if (!a || !b) return from;
  const mix = (i: number) => Math.round(a[i] + (b[i] - a[i]) * t).toString(16).padStart(2, '0');
  return `#${mix(0)}${mix(1)}${mix(2)}`;
}

type TextGlyph = { ch: string; x: number; y: number };

/** 统一落笔：先描边（不带阴影，避免与填充阴影叠成双影），再填充（按开关带阴影 / 渐变）。 */
function paintTextGlyphs(ctx: CanvasRenderingContext2D, glyphs: TextGlyph[], style: ComicTextStyle, size: number) {
  const paint = (draw: (glyph: TextGlyph) => void, withShadow: boolean) => {
    ctx.save();
    if (withShadow) {
      ctx.shadowColor = 'rgba(20, 16, 12, 0.45)';
      ctx.shadowBlur = Math.max(0, style.shadowBlur);
      ctx.shadowOffsetX = style.shadowOffset;
      ctx.shadowOffsetY = style.shadowOffset;
    } else {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 0;
    }
    glyphs.forEach(draw);
    ctx.restore();
  };
  if (style.outlineWidth > 0) paint(glyph => ctx.strokeText(glyph.ch, glyph.x, glyph.y), false);
  if (style.fill === 'gradient') {
    // 渐变字：每个字内部竖向由亮到原色，描边仍是原来的纯色。
    const paintGradient = (withShadow: boolean) => {
      const cache = new Map<number, CanvasGradient>();
      glyphs.forEach(glyph => {
        let grad = cache.get(glyph.y);
        if (!grad) {
          grad = ctx.createLinearGradient(0, glyph.y, 0, glyph.y + size);
          grad.addColorStop(0, mixHex(style.color, '#ffffff', 0.62));
          grad.addColorStop(1, style.color);
          cache.set(glyph.y, grad);
        }
        const prev = ctx.fillStyle;
        ctx.fillStyle = grad;
        if (withShadow) {
          ctx.save();
          ctx.shadowColor = 'rgba(20, 16, 12, 0.45)';
          ctx.shadowBlur = Math.max(0, style.shadowBlur);
          ctx.shadowOffsetX = style.shadowOffset;
          ctx.shadowOffsetY = style.shadowOffset;
          ctx.fillText(glyph.ch, glyph.x, glyph.y);
          ctx.restore();
        } else {
          ctx.fillText(glyph.ch, glyph.x, glyph.y);
        }
        ctx.fillStyle = prev;
      });
    };
    paintGradient(style.shadow);
  } else {
    paint(glyph => ctx.fillText(glyph.ch, glyph.x, glyph.y), style.shadow);
  }
}

/** 字画在局部坐标原点（宿主已平移到锚点并按 rotate 旋转）：预览与导出同一套排版。 */
function drawText(ctx: CanvasRenderingContext2D, text: SceneText, canvasWidth: number) {
  const style = textStyleOf(text);
  const size = clampFontSize(style.fontSize, canvasWidth);
  const rows = String(text.text ?? '').split('\n');
  const spacing = textLetterSpacing(text);
  const lineHeight = textLineHeight(text);
  ctx.save();
  ctx.font = `${style.bold ? '700' : '500'} ${size}px ${fontStack(style.fontFamily)}`;
  ctx.textBaseline = 'top';
  ctx.lineJoin = 'round';
  ctx.lineWidth = style.outlineWidth * 2;
  ctx.strokeStyle = style.outline;
  ctx.fillStyle = style.color;
  // 文字不透明度（0~100）：只叠在文字这一层，不影响图片与气泡。
  ctx.globalAlpha *= Math.max(0, Math.min(1, style.opacity / 100));
  const glyphs: TextGlyph[] = [];
  if (text.vertical) {
    const step = size * 1.12 + spacing;
    let col = 0;
    for (const row of rows) {
      Array.from(row).forEach((char, index) => {
        glyphs.push({ ch: char, x: (rows.length - 1 - col) * step, y: index * step });
      });
      col++;
    }
  } else {
    const widths = rows.map(row => textRowWidth(ctx, row, spacing));
    const widest = Math.max(0, ...widths);
    const align = text.align || 'left';
    rows.forEach((row, index) => {
      const y = index * size * lineHeight;
      const chars = Array.from(row);
      if (!chars.length) return;
      const rowWidth = widths[index];
      let x = 0;
      if (align === 'center') x = Math.max(0, (widest - rowWidth) / 2);
      else if (align === 'right') x = Math.max(0, widest - rowWidth);
      // 两端对齐：只对多行里的非末行生效，把差值均分到字间（单行与末行保持原间距）。
      if (align === 'justify' && rows.length > 1 && index < rows.length - 1 && chars.length > 1) {
        const charWidths = chars.map(ch => ctx.measureText(ch).width);
        const natural = charWidths.reduce((sum, w) => sum + w, 0);
        const gap = Math.max(0, (widest - natural) / (chars.length - 1));
        let cursor = x;
        chars.forEach((ch, i) => { glyphs.push({ ch, x: cursor, y }); cursor += charWidths[i] + gap; });
      } else if (spacing) {
        const charWidths = chars.map(ch => ctx.measureText(ch).width);
        let cursor = x;
        chars.forEach((ch, i) => { glyphs.push({ ch, x: cursor, y }); cursor += charWidths[i] + spacing; });
      } else {
        glyphs.push({ ch: row, x, y });
      }
    });
  }
  paintTextGlyphs(ctx, glyphs, style, size);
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
