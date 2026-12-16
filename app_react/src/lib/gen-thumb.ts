// 生成图缩略图缓存：主进程把原图（1024² 起步）压到长边 420 存 JPEG，渲染层只拿缓存文件地址。
// 单张/列表共用同一份缓存与去重：同一张图只请求一次，翻页、重挂载不重复解码。
// 与旧实现（HistoryView 内联 Thumb）相比，生图历史网格、图片创作历史栏、历史选择器都改走这里。

import { useEffect, useState } from 'react';
import { getApi } from './api';

const done = new Map<string, string | null>();
const pending = new Map<string, Promise<string | null>>();

export function genThumbUrl(rel: string): Promise<string | null> {
  const key = String(rel || '');
  if (!key) return Promise.resolve(null);
  if (done.has(key)) return Promise.resolve(done.get(key) ?? null);
  const running = pending.get(key);
  if (running) return running;
  const api = getApi();
  const task = (api ? api.genThumb(key) : Promise.resolve(null))
    .then(url => { done.set(key, url ?? null); pending.delete(key); return url ?? null; })
    .catch(() => { done.set(key, null); pending.delete(key); return null; });
  pending.set(key, task);
  return task;
}

export function useGenThumb(rel?: string): { src: string | null; settled: boolean } {
  const key = String(rel || '');
  const [state, setState] = useState(() => (key
    ? { src: done.get(key) ?? null, settled: done.has(key) }
    : { src: null, settled: true }));
  useEffect(() => {
    let alive = true;
    if (!key) { setState({ src: null, settled: true }); return () => { alive = false; }; }
    if (done.has(key)) { setState({ src: done.get(key) ?? null, settled: true }); return () => { alive = false; }; }
    setState({ src: null, settled: false });
    void genThumbUrl(key).then(src => { if (alive) setState({ src, settled: true }); });
    return () => { alive = false; };
  }, [key]);
  return state;
}
