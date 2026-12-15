import { useCallback, useState } from 'react';
import {
  SCALE_DEFAULT, clampPosition, clampScale, nudgeScale, type CropRect
} from '../../lib/image-edit';
import type { ComicPicture } from './render';
import { loadImage, renderImageDoc } from './render';
import { blobToDataUrl } from './useComicShared';

/**
 * 图片编辑的共享编排：裁剪成新图 + 原图留住可撤销、缩放与位置的边界规则。
 *
 * 漫画卡、文字卡、图片工具三处都有「确认裁剪 → 把画面裁成新 src → 原图留着能撤销」这套动作，
 * 以前各写一遍。这里把编排收成一份纯函数 + 一个小 hook，版式仍由各宿主自己排（复用逻辑，不复用版式）。
 * 渲染始终走 renderImageDoc → paintScene，预览与导出同一条链路；这里只决定「裁哪块、存哪张」。
 *
 * 缩放与位置的边界（SCALE_MIN/MAX、clampScale、nudgeScale、clampPosition）统一在
 * `lib/image-edit.ts`，三处工具共用同一组常量与函数，不再各自内联 1~2.5 与 Math.max(1,…)。
 */

/** 把一张图按矩形裁成新画面，返回可直接放进 ComicPicture 的新对象；原图留在 original 供撤销。 */
export async function applyCrop(picture: ComicPicture, rect: CropRect): Promise<ComicPicture> {
  const base = picture.original ?? picture.src;
  const { blob } = await renderImageDoc(base, rect, [], 1);
  return { src: await blobToDataUrl(blob), original: base, crop: rect };
}

/** 撤销裁剪：回到原图；没有原图（没裁过）就原样返回。 */
export function undoCrop(picture: ComicPicture): ComicPicture {
  return picture.original ? { src: picture.original } : picture;
}

/** 是否已裁剪（有原图即裁过），三处共用同一个判定。 */
export function isCropped(picture: ComicPicture | null | undefined): boolean {
  return Boolean(picture?.original);
}

/** 单图编辑器的状态：一张图 + 缩放 + 位置。图片工具用这份；卡片是多图 / 固定画框，复用上面的纯函数与 lib 边界。 */
export function usePictureEditor() {
  const [picture, setPicture] = useState<ComicPicture>({ src: '' });
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  const [scale, setScaleState] = useState(SCALE_DEFAULT);
  const [position, setPositionState] = useState({ x: 50, y: 50 });

  /** 换一份画面（可带 original/crop），尺寸、缩放、位置一起重置到默认（1×、居中）。 */
  const setDoc = useCallback((next: ComicPicture, w: number, h: number) => {
    setPicture(next);
    setNatural({ w, h });
    setScaleState(SCALE_DEFAULT);
    setPositionState({ x: 50, y: 50 });
  }, []);

  /** 换新图：裁剪状态一并清空。 */
  const setImage = useCallback((src: string, w: number, h: number) => setDoc({ src }, w, h), [setDoc]);

  /** 确认裁剪：裁成新图（记住原图），尺寸取裁剪框；画布换成裁剪后的画面，视图变换回默认。 */
  const crop = useCallback(async (rect: CropRect) => {
    const next = await applyCrop(picture, rect);
    setDoc(next, Math.round(rect.w), Math.round(rect.h));
    return next;
  }, [picture, setDoc]);

  /** 撤销裁剪：回到整张原图并重新量尺寸。 */
  const undoImageCrop = useCallback(async () => {
    if (!picture.original) return false;
    const im = await loadImage(picture.original);
    if (!im) return false;
    setDoc({ src: picture.original }, im.naturalWidth, im.naturalHeight);
    return true;
  }, [picture, setDoc]);

  const setScale = useCallback((value: number) => setScaleState(clampScale(value)), []);
  const nudge = useCallback((delta: number) => setScaleState(value => nudgeScale(value, delta)), []);
  const setPosition = useCallback((patch: Partial<{ x: number; y: number }>) => {
    setPositionState(value => ({
      x: clampPosition(patch.x ?? value.x),
      y: clampPosition(patch.y ?? value.y)
    }));
  }, []);
  const resetView = useCallback(() => {
    setScaleState(SCALE_DEFAULT);
    setPositionState({ x: 50, y: 50 });
  }, []);

  return {
    picture, setPicture, natural, scale, position,
    setDoc, setImage, crop, undoImageCrop,
    setScale, nudge, setPosition, resetView,
    cropped: Boolean(picture.original)
  };
}
