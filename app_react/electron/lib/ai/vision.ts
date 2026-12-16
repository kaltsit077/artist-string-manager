// 单图视觉通路的纯模块部分（阶段 2 / S2.5）：校验、token 估算、sha1 与编码缓存。
// 不 import electron、不碰 fs：图片缩放与 base64 由调用方（ipc/ai.ts）用 nativeImage 注入。
// 这样 verify:ai 能用内存里的假编码器跑确定性测试，渲染层拿不到「给 id 吐 base64」的入口。

import { createHash } from 'node:crypto';

export const VISION_LIMITS = {
  allowedExt: ['png', 'jpg', 'jpeg', 'webp'],
  maxBytes: 20 * 1024 * 1024,
  maxEdge: 1536,
  jpegQuality: 0.9,
  cacheSize: 3
} as const;

export type ImageRefCheck = {
  ok: boolean;
  code?: 'invalid_input' | 'image_unavailable';
  message?: string;
  ext?: string;
};

/** 路径扩展名白名单；只按文件名后缀判断，真正的可解码性由注入的编码器负责。 */
export function checkImagePath(input: { path?: string; name?: string; bytes?: number }): ImageRefCheck {
  const name = String(input?.name || input?.path || '').trim();
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (!VISION_LIMITS.allowedExt.includes(ext as any)) {
    return { ok: false, code: 'invalid_input', message: '只支持 png / jpg / jpeg / webp 图片', ext };
  }
  const bytes = Number(input?.bytes);
  if (Number.isFinite(bytes) && bytes > VISION_LIMITS.maxBytes) {
    return { ok: false, code: 'invalid_input', message: '图片不能超过 20MB', ext };
  }
  return { ok: true, ext };
}

/** 图片 token 粗估：clamp(round(w*h/900), 200, 2000)，永远标 estimated。 */
export function estimateImageTokens(width: number, height: number): number {
  const raw = Math.round((Number(width) || 0) * (Number(height) || 0) / 900);
  return Math.max(200, Math.min(2000, Number.isFinite(raw) ? raw : 200));
}

export function sha1Of(data: Uint8Array | Buffer): string {
  return createHash('sha1').update(data).digest('hex');
}

/** 等比缩放后的目标尺寸：长边不超过 maxEdge，小图不放大。 */
export function fitWithin(width: number, height: number, maxEdge = VISION_LIMITS.maxEdge): { width: number; height: number } {
  const w = Number(width) || 0;
  const h = Number(height) || 0;
  if (w <= 0 || h <= 0) return { width: 0, height: 0 };
  const longest = Math.max(w, h);
  if (longest <= maxEdge) return { width: Math.round(w), height: Math.round(h) };
  const ratio = maxEdge / longest;
  return { width: Math.max(1, Math.round(w * ratio)), height: Math.max(1, Math.round(h * ratio)) };
}

/** 编码结果按 sha1 缓存（最多 3 张）；同一张图每轮重复发送不重复编码。 */
export function createImageCache<T>(size = VISION_LIMITS.cacheSize) {
  const entries = new Map<string, T>();
  return {
    get(key: string): T | undefined { return entries.get(key); },
    set(key: string, value: T): T {
      entries.set(key, value);
      while (entries.size > size) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
      return value;
    },
    clear(): void { entries.clear(); }
  };
}

/** 注入的编码器：读文件 + 缩放 + 转 JPEG data URL；返回 null 表示引用失效。 */
export type ImageEncoder = (ref: { absPath: string; width: number; height: number }) => string | null;

/**
 * 把 refId 解析成 image_url 的 data URL。命中 sha1 缓存直接返回；失败返回 null 由调用方退化成文本。
 * 纯模块只拿着编码器与缓存工作，不接触文件路径以外的系统资源。
 */
export function resolveImageDataUrl(
  refId: string,
  refs: Array<{ id: string; sha1: string; absPath: string; width: number; height: number }>,
  encode: ImageEncoder,
  cache: { get: (key: string) => string | undefined; set: (key: string, value: string) => string }
): { url: string | null; unavailable?: string } {
  const ref = refs.find(item => item.id === refId);
  if (!ref) return { url: null, unavailable: '引用不存在' };
  const cached = cache.get(ref.sha1);
  if (cached) return { url: cached };
  const url = encode({ absPath: ref.absPath, width: ref.width, height: ref.height });
  if (!url) return { url: null, unavailable: '引用图不可读' };
  return { url: cache.set(ref.sha1, url) };
}
