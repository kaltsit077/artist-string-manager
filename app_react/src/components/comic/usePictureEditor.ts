import type { CropRect } from '../../lib/image-edit';
import { renderImageDoc } from './render';
import { blobToDataUrl } from './useComicShared';

/**
 * 图片裁剪的唯一编排：
 * - 画布 / 卡片图层裁剪是非破坏的：只把取景框 CropRect 记在图层上，预览与导出由 scene.ts / paint.ts 按源矩形出图，
 *   原图始终留在 src 上，可继续调整或恢复整张；
 * - 头像仍需要一张真正裁好的小图落成头像数据：唯一烘焙入口在这里 cropImage → renderImageDoc → paintScene。
 */

/** 头像裁剪：把原图按矩形烘焙成新 PNG。 */
export async function cropImage(src: string, rect: CropRect): Promise<string> {
  const { blob } = await renderImageDoc(src, rect, [], 1);
  return blobToDataUrl(blob);
}

/** 是否已裁剪（有取景框即裁过），三处共用同一个判定。 */
export function isCropped(picture: { crop?: CropRect } | null | undefined): boolean {
  return Boolean(picture?.crop && picture.crop.w > 0 && picture.crop.h > 0);
}

/** 恢复整张：清掉取景框（原图始终还在 src 上）。 */
export function undoCrop<T extends { crop?: CropRect }>(picture: T): T {
  if (!picture.crop) return picture;
  const { crop: _crop, ...rest } = picture;
  return rest as T;
}
