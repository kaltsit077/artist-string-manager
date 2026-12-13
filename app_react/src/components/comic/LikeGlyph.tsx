/**
 * 点赞圆标的预览侧：只把 `render.ts` 那份路径画成 SVG，几何与导出完全同源。
 * size 传的是「圆的外接方框」边长（漫画卡 46 / 文字卡片 36），不是图形自身尺寸；
 * 颜色由父级 `.comic-like-circle` / `.text-card-like-circle` 的 color 决定（灰或白）。
 */
import { LIKE_GLYPH_PATH, LIKE_GLYPH_VIEW } from './render';

export function LikeGlyph({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox={`0 0 ${LIKE_GLYPH_VIEW} ${LIKE_GLYPH_VIEW}`}
      aria-hidden="true" focusable="false" style={{ display: 'block' }}>
      <path d={LIKE_GLYPH_PATH} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}
