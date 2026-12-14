import { useCallback, useState } from 'react';
import type { CropRect } from '../../lib/image-edit';
import type { ComicPicture } from './render';
import { renderImageDoc } from './render';
import { blobToDataUrl } from './useComicShared';

/**
 * 图片编辑的共享编排：裁剪成新图 + 原图留住可撤销、缩放与位置的边界规则。
 *
 * 漫画卡、文字卡、图片工具三处都有「确认裁剪 → 把画面裁成新 src → 原图留着能撤销」这套动作，
 * 以前各写一遍。这里把编排收成一份纯函数 + 一个小 hook，版式仍由各宿主自己排（复用逻辑，不复用版式）。
 * 渲染始终走 renderImageDoc → paintScene，预览与导出同一条链路；这里只决定「裁哪块、存哪张」。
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

/** 缩放边界：卡片与图片工具都是 1~2.5；步长也共用，保证 +/- 手感一致。 */
export const SCALE_MIN = 1;
export const SCALE_MAX = 2.5;
export const SCALE_STEP = 0.1;
export const clampScale = (value: number) =>
  Math.min(SCALE_MAX, Math.max(SCALE_MIN, Number((Number.isFinite(value) ? value : SCALE_MIN).toFixed(1))));
export const nudgeScale = (value: number, delta: number) => clampScale(value + delta);
/** 位置百分比边界 0~100。 */
export const clampPosition = (value: number) =>
  Math.min(100, Math.max(0, Number.isFinite(value) ? value : 50));

/**
 * 单图编辑器的状态：一张图 + 缩放 + 位置。
 * 图片工具用这份；漫画卡是多图（数组）、文字卡只有一张，复用上面的纯函数，不套这个 hook。
 */
export function usePictureEditor() {
  const [picture, setPicture] = useState<ComicPicture>({ src: '' });
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  const [scale, setScale] = useState(SCALE_MIN);
  const [position, setPosition] = useState({ x: 50, y: 50 });

  /** 换一份画面（可带 original/crop），尺寸、缩放、位置一起重置。 */
  const setDoc = useCallback((next: ComicPicture, w: number, h: number) => {
    setPicture(next);
    setNatural({ w, h });
    setScale(SCALE_MIN);
    setPosition({ x: 50, y: 50 });
  }, []);

  /** 换新图：裁剪状态一并清空。 */
  const setImage = useCallback((src: string, w: number, h: number) => setDoc({ src }, w, h), [setDoc]);

  /** 确认裁剪：裁成新图（记住原图），尺寸取裁剪框。文字/笔迹坐标由调用方按框换算。 */
  const crop = useCallback(async (rect: CropRect) => {
    const next = await applyCrop(picture, rect);
    setDoc(next, Math.round(rect.w), Math.round(rect.h));
    return next;
  }, [picture, setDoc]);

  return {
    picture, setPicture, natural, scale, position,
    setDoc, setImage, crop,
    setScale: (v: number) => setScale(clampScale(v)),
    nudge: (delta: number) => setScale(value => nudgeScale(value, delta)),
    setPosition: (patch: Partial<{ x: number; y: number }>) =>
      setPosition(value => ({ ...value, ...patch, x: clampPosition(patch.x ?? value.x), y: clampPosition(patch.y ?? value.y) })),
    resetView: () => { setScale(SCALE_MIN); setPosition({ x: 50, y: 50 }); },
    cropped: Boolean(picture.original)
  };
}
