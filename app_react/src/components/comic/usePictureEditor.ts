import type { CropRect } from '../../lib/image-edit';
import type { ComicPicture } from './render';
import { renderImageDoc } from './render';
import { blobToDataUrl } from './useComicShared';

/**
 * 图片编辑的共享编排：裁剪成新图 + 原图留住可撤销。
 *
 * 漫画卡、文字卡、图片工具三处都有「确认裁剪 → 把画面裁成新 src → 原图留着能撤销」这套动作，
 * 以前各写一遍。这里把编排收成一份纯函数，版式仍由各宿主自己排（复用逻辑，不复用版式）。
 * 渲染始终走 renderImageDoc → paintScene，预览与导出同一条链路；这里只决定「裁哪块、存哪张」。
 *
 * 缩放与位置的边界（SCALE_MIN/MAX、clampScale、nudgeScale、clampPosition）统一在
 * `lib/image-edit.ts`，三处工具共用同一组常量与函数，不再各自内联 1~2.5 与 Math.max(1,…)。
 */

/**
 * 把一张图按矩形裁成新画面，返回可直接放进 ComicPicture 的新对象；原图留在 original 供撤销。
 * keepOrigin = true（图片工具）：输出与原图同尺寸、原位只留框内画面、框外透明，画布与画面比例不变。
 */
export async function applyCrop(picture: ComicPicture, rect: CropRect, keepOrigin = false): Promise<ComicPicture> {
  const base = picture.original ?? picture.src;
  const { blob } = await renderImageDoc(base, rect, [], 1, [], undefined, undefined, keepOrigin);
  return { src: await blobToDataUrl(blob), original: base, crop: rect };
}

/** 撤销裁剪：回到原图（保留多图拼接里的偏移等字段）；没有原图（没裁过）就原样返回。 */
export function undoCrop(picture: ComicPicture): ComicPicture {
  if (!picture.original) return picture;
  const { original, crop: _crop, ...rest } = picture;
  return { ...rest, src: original };
}

/** 是否已裁剪（有原图即裁过），三处共用同一个判定。 */
export function isCropped(picture: ComicPicture | null | undefined): boolean {
  return Boolean(picture?.original);
}
