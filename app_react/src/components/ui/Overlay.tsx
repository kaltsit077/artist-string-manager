import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * 固定定位浮层的统一出口。
 *
 * 画布 `.cw-world` 带 `transform`，浏览器会把最近的 transform 祖先当成 `position: fixed` 的定位父级，
 * 并且跟着它一起缩放。浮层如果直接渲染在画布里，`inset: 0` 只盖住画布那块、坐标按世界坐标偏移，
 * 放大后标题栏（关闭按钮）还会被推到窗口外——这是「浮层跑到画布外、点不到也关不掉」的根因。
 *
 * 规则：任何 `position: fixed` 的浮层都从这里挂到 body，不要再直接写在画布窗口里。
 */
export function Overlay({ children }: { children: ReactNode }) {
  if (typeof document === 'undefined') return null;
  return createPortal(children, document.body);
}
