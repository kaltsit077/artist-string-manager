import { useGenThumb } from '../../lib/gen-thumb';

/** 生成图缩略图：只请求主进程缓存的小图（长边 420），列表里不再直接解码原图。 */
export function GenThumb({ rel, alt, className, waitClassName }: {
  rel?: string;
  alt?: string;
  /** 给 <img> 的类名（尺寸/圆角/object-fit 由使用方样式决定）。 */
  className?: string;
  /** 给占位 <span> 的类名（沿用各列表已有的占位样式）。 */
  waitClassName?: string;
}) {
  const { src, settled } = useGenThumb(rel);
  const wait = waitClassName ? ` ${waitClassName}` : '';
  if (!settled) return <span className={`gen-thumb-wait${wait}`} aria-hidden="true" />;
  if (!src) return <span className={`gen-thumb-wait is-empty${wait}`} aria-hidden="true">—</span>;
  return <img src={src} alt={alt || ''} className={className} loading="lazy" decoding="async" draggable={false} />;
}
