// 艺术字体的渲染层单一入口：清单/下载状态走共享 store，字体字节只在本模块注册成 FontFace。
// 任何用 ctx.font 画字的地方（paintScene）在绘制前 await ensureFontFamily，保证预览与导出用同一份字。

import { useSyncExternalStore } from 'react';
import { getApi, type ArtFontStatus } from './api';

type Snapshot = { fonts: ArtFontStatus[]; loading: boolean; error: string };
let fonts: ArtFontStatus[] = [];
let loading = false;
let error = '';
let loaded = false;
let pending: Promise<void> | null = null;
let snapshot: Snapshot = { fonts, loading: false, error: '' };
const listeners = new Set<() => void>();

function emit() {
  snapshot = { fonts, loading, error };
  for (const listener of Array.from(listeners)) {
    try { listener(); } catch { /* 单个订阅者失败不影响其它 */ }
  }
}

function load(): Promise<void> {
  const api = getApi();
  if (!api) return Promise.resolve();
  if (pending) return pending;
  loading = true; error = ''; emit();
  pending = (async () => {
    try {
      fonts = await api.fontList();
      loaded = true;
    } catch (err: any) {
      error = String(err?.message || err);
    } finally {
      loading = false; pending = null; emit();
    }
  })();
  return pending;
}

const registered = new Map<string, Promise<void>>();

/** 把已下载的字体注册到 document.fonts；每个 family 只注册一次，失败不缓存以便重试。 */
export function ensureFontFamily(family: string | undefined): Promise<void> {
  if (!family || family === 'sans-serif') return Promise.resolve();
  const hit = registered.get(family);
  if (hit) return hit;
  const api = getApi();
  if (!api || typeof document === 'undefined' || !document.fonts) return Promise.resolve();
  const task = (async () => {
    const status = fonts.find(item => item.family === family) || (await load(), fonts.find(item => item.family === family));
    if (!status?.downloaded) return;
    const buffer = await api.fontBuffer(status.id);
    if (!buffer) return;
    const face = new FontFace(family, buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) as ArrayBuffer);
    await face.load();
    document.fonts.add(face);
  })().catch(() => { registered.delete(family); });
  registered.set(family, task);
  return task;
}

export function useArtFonts(): Snapshot & { refresh: () => Promise<void>; download: (id: string) => Promise<void> } {
  const state = useSyncExternalStore(
    callback => { listeners.add(callback); return () => listeners.delete(callback); },
    () => snapshot,
    () => snapshot
  );
  if (!loaded && !pending) void load();
  return {
    ...state,
    refresh: async () => { await load(); },
    download: async (id: string) => {
      const api = getApi();
      if (!api) return;
      error = ''; loading = true; emit();
      try {
        fonts = await api.fontDownload(id);
        loaded = true;
      } catch (err: any) {
        error = String(err?.message || err);
      } finally {
        loading = false; emit();
      }
    }
  };
}

/** 传给 ctx.font 的字体栈：没选字体就用系统无衬线，选了就用注册好的 FontFace 名兜底。 */
export function fontStack(family: string | undefined): string {
  return family && family !== 'sans-serif' ? `"${family}", sans-serif` : 'sans-serif';
}
