// 缩略图缓存：同一 目录+首选文件 只请求一次；目录内容变化时按前缀失效。
// 与旧版 firstImageCached 行为一致，只是把 Map 提到模块级便于跨组件共享。

import { useEffect, useState } from 'react';
import { getApi } from './api';

const cache = new Map<string, Promise<string | null>>();
// 已解析结果单独存一份：切页签/重挂载时 useState 能同步拿到值，
// 否则首帧一定是 null，缩略图会「闪一下再出现」。
const resolved = new Map<string, string | null>();

export function clearThumb(...folders: Array<string | undefined>) {
  for (const folder of folders) {
    if (!folder) continue;
    for (const key of [...cache.keys()]) {
      if (key === folder || key.startsWith(`${folder}\n`)) { cache.delete(key); resolved.delete(key); }
    }
  }
}

export function firstImage(folder?: string, preferred = ''): Promise<string | null> {
  if (!folder) return Promise.resolve(null);
  const key = `${folder}\n${preferred}`;
  let request = cache.get(key);
  if (!request) {
    const api = getApi();
    request = api
      ? api.firstImage(folder, preferred)
        .then(url => { resolved.set(key, url); return url; })
        .catch(() => { cache.delete(key); return null; })
      : Promise.resolve(null);
    cache.set(key, request);
  }
  return request;
}

export function useThumb(folder?: string, preferred = ''): string | null {
  const key = folder ? `${folder}\n${preferred}` : '';
  const [src, setSrc] = useState<string | null>(() => (key ? resolved.get(key) ?? null : null));
  useEffect(() => {
    let alive = true;
    if (!folder) { setSrc(null); return () => { alive = false; }; }
    if (resolved.has(key)) { setSrc(resolved.get(key) ?? null); return () => { alive = false; }; }
    firstImage(folder, preferred).then(url => { if (alive) setSrc(url); });
    return () => { alive = false; };
  }, [folder, preferred, key]);
  return src;
}

// 词条目录的全部图片（缩略图条用）。列表跟随 clearThumb 失效策略。
const listCache = new Map<string, Promise<Array<{ file: string; url: string }>>>();

export function listImages(folder?: string): Promise<Array<{ file: string; url: string }>> {
  if (!folder) return Promise.resolve([]);
  let request = listCache.get(folder);
  if (!request) {
    const api = getApi();
    request = api
      ? api.listImages(folder).catch(() => { listCache.delete(folder); return []; })
      : Promise.resolve([]);
    listCache.set(folder, request);
  }
  return request;
}

export function invalidateList(folder?: string) {
  if (!folder) return;
  listCache.delete(folder);
  for (const key of [...cache.keys()]) {
    if (key === folder || key.startsWith(`${folder}\n`)) { cache.delete(key); resolved.delete(key); }
  }
}

export function useImages(folder?: string): Array<{ file: string; url: string }> {
  const [list, setList] = useState<Array<{ file: string; url: string }>>([]);
  useEffect(() => {
    let alive = true;
    if (!folder) { setList([]); return () => { alive = false; }; }
    listImages(folder).then(items => { if (alive) setList(items); });
    return () => { alive = false; };
  }, [folder]);
  return list;
}
