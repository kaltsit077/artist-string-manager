// 生成历史的渲染层单一数据源：生图页、历史页、图片创作、复盘/选择器共享同一份摘要列表，
// 不再各自持有全量副本、各自重读 history.json（原实现一次变更最多 5 次全量 13.8MB 读取）。
// 写入全部乐观更新：先改本地快照并通知订阅者，再走主进程白名单 patch；失败时回退并重拉磁盘校准。
// 全文（fields / charCaptions / negative）按需通过 loadGenRecord 拉取并缓存，列表只拿摘要。

import { useSyncExternalStore } from 'react';
import { getApi } from './api';
import { onHistoryChanged } from './history-bus';

export type GenHistorySnapshot = {
  records: any[];
  loaded: boolean;
  loading: boolean;
  error: string;
};

let records: any[] = [];
let loaded = false;
let loading: Promise<void> | null = null;
let error = '';
let knownStamp = '';
let snapshot: GenHistorySnapshot = { records, loaded, loading: false, error };
const listeners = new Set<() => void>();
const details = new Map<string, any>();
const detailPending = new Map<string, Promise<any | null>>();
let initialized = false;
let lastStaleCheck = 0;
let staleCheckPending: Promise<void> | null = null;

function emit() {
  snapshot = { records, loaded, loading: Boolean(loading), error };
  for (const listener of Array.from(listeners)) {
    try { listener(); } catch { /* 单个订阅者失败不影响其它页面 */ }
  }
}

async function load(force = false): Promise<void> {
  const api = getApi();
  if (!api) return;
  if (loading) return loading;
  if (loaded && !force) return;
  error = '';
  loading = (async () => {
    try {
      // 先取版本戳再取列表：取列表期间若有新写入，戳会落后一版，下次聚焦/事件会再刷新一次（不会漏）。
      const stampBefore = await api.genHistoryStamp();
      const list = await api.genHistory();
      records = Array.isArray(list) ? list : [];
      knownStamp = stampBefore;
      loaded = true;
    } catch (err: any) {
      error = String(err?.message || err);
    } finally {
      loading = null;
      emit();
    }
  })();
  emit();
  return loading;
}

function ensureListeners() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  // 窗口重新获得焦点 / 外部改动广播时只比对版本戳，变了才重读；没有变化就是一次极轻的 IPC。
  window.addEventListener('focus', () => { void refreshHistoryIfStale(); });
  onHistoryChanged(() => { void refreshHistoryIfStale(0); });
  const api = getApi();
  api?.onGenChanged?.(() => { void refreshHistoryIfStale(0); });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  ensureListeners();
  return () => { listeners.delete(listener); };
}

function getSnapshot(): GenHistorySnapshot { return snapshot; }

/** 同步取当前快照（异步流程结束后拿最新列表用，不走 React 闭包）。 */
export function getHistoryRecords(): any[] { return records; }

/** 只订阅共享快照，不触发读取：需要数据的页面显式调 ensureHistoryLoaded / refreshHistoryIfStale。 */
export function useGenHistory(): GenHistorySnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function ensureHistoryLoaded(): Promise<void> {
  ensureListeners();
  return load(false);
}

/** 强制重读摘要列表（刷新按钮、转换索引补录后）。 */
export function refreshHistory(force = true): Promise<void> {
  ensureListeners();
  return load(force);
}

/** 以版本戳判断是否需要重读：未加载过就加载，已加载且磁盘没变就什么都不做。 */
export async function refreshHistoryIfStale(throttleMs = 1200): Promise<void> {
  const api = getApi();
  if (!api) return;
  ensureListeners();
  if (!loaded) { await load(false); return; }
  if (loading) { await loading; return; }
  if (throttleMs > 0) {
    const now = Date.now();
    if (now - lastStaleCheck < throttleMs) return;
    lastStaleCheck = now;
  }
  if (staleCheckPending) return staleCheckPending;
  staleCheckPending = (async () => {
    try {
      const stamp = await api.genHistoryStamp();
      if (stamp !== knownStamp) await load(true);
    } catch { /* 读取失败保留当前快照 */ }
    finally { staleCheckPending = null; }
  })();
  return staleCheckPending;
}

/** 主进程写入后同步一次版本戳，避免下一次聚焦误判为外部变更而白白重读。 */
async function syncKnownStamp() {
  try {
    const api = getApi();
    if (api) knownStamp = await api.genHistoryStamp();
  } catch { /* 戳读不到只是下次多刷一次 */ }
}

function invalidateGenRecord(id: string) {
  details.delete(id);
  detailPending.delete(id);
}

/** 乐观写入：立即改本地快照 → 调主进程；失败回退并重拉磁盘校准后把错误抛给调用方提示。 */
async function optimistic<T>(updater: (list: any[]) => any[], run: () => Promise<T>): Promise<T> {
  const before = records;
  records = updater(records);
  emit();
  try {
    const result = await run();
    void syncKnownStamp();
    return result;
  } catch (err) {
    records = before;
    emit();
    void load(true);
    throw err;
  }
}

/** 新生成的一张图（gen:run / AI 授权生图返回的 summary）直接插到共享列表头部，不再整表重读。 */
export function applyRunSummary(summary: any): void {
  if (!summary || !summary.id) { void refreshHistoryIfStale(0); return; }
  if (!loaded) { void load(false); return; }
  const key = String(summary.id);
  records = records.some(rec => String(rec.id) === key)
    ? records.map(rec => (String(rec.id) === key ? { ...rec, ...summary } : rec))
    : [summary, ...records];
  emit();
  void syncKnownStamp();
}

/** 全文按需拉取（回填参数 / 对照差异 / 历史页弹层）；成功结果按 id 缓存，删除或改写时失效。 */
export async function loadGenRecord(id: string | number): Promise<any | null> {
  const key = String(id ?? '');
  if (!key) return null;
  if (details.has(key)) return details.get(key);
  const running = detailPending.get(key);
  if (running) return running;
  const api = getApi();
  if (!api) return null;
  const task = api.genRecord(key)
    .then(full => {
      detailPending.delete(key);
      if (full) details.set(key, full);
      return full || null;
    })
    .catch(() => { detailPending.delete(key); return null; });
  detailPending.set(key, task);
  return task;
}

export async function setHistoryTrashed(ids: Array<string | number>, trashed: boolean): Promise<void> {
  const keys = ids.map(String).filter(Boolean);
  if (!keys.length) return;
  await optimistic(
    list => list.map(rec => (keys.includes(String(rec.id)) ? { ...rec, trashed } : rec)),
    async () => {
      const api = getApi();
      if (!api) return;
      if (keys.length === 1) {
        const res = await api.genHistoryPatch({ id: keys[0], patch: { trashed } });
        if (!res?.ok) throw new Error('记录不存在或已删除');
      } else {
        const res = await api.genHistoryPatchMany({ ids: keys, patch: { trashed } });
        if (!res?.ok) throw new Error('记录不存在或已删除');
      }
      keys.forEach(invalidateGenRecord);
    }
  );
}

export async function setHistoryGroup(ids: Array<string | number>, group: string): Promise<void> {
  const keys = ids.map(String).filter(Boolean);
  if (!keys.length) return;
  const nextGroup = String(group || '').trim();
  await optimistic(
    list => list.map(rec => (keys.includes(String(rec.id)) ? { ...rec, group: nextGroup } : rec)),
    async () => {
      const api = getApi();
      if (!api) return;
      if (keys.length === 1) {
        const res = await api.genHistoryPatch({ id: keys[0], patch: { group: nextGroup } });
        if (!res?.ok) throw new Error('记录不存在或已删除');
      } else {
        const res = await api.genHistoryPatchMany({ ids: keys, patch: { group: nextGroup } });
        if (!res?.ok) throw new Error('记录不存在或已删除');
      }
      keys.forEach(invalidateGenRecord);
    }
  );
}

/** 归档关联（词库归档弹层）：挂到记录上的只读来路标记，乐观写入后失败回滚。 */
export async function patchHistoryArchive(id: string | number, archive: any): Promise<boolean> {
  const key = String(id ?? '');
  if (!key || !records.some(rec => String(rec.id) === key)) return false;
  await optimistic(
    list => list.map(rec => (String(rec.id) === key ? { ...rec, archive } : rec)),
    async () => {
      const api = getApi();
      if (!api) return;
      const res = await api.genHistoryPatch({ id: key, patch: { archive } });
      if (!res?.ok) throw new Error('找不到这条生成记录');
      invalidateGenRecord(key);
    }
  );
  return true;
}

/** 删除记录里的若干张图：与主进程同一套规则——整条全选 → 移入回收站，部分选中 → 摘掉并移文件进回收站目录。 */
export async function removeHistoryImages(targets: Array<{ id: string | number; file: string }>): Promise<void> {
  const picks = new Map<string, Set<string>>();
  for (const target of Array.isArray(targets) ? targets : []) {
    const id = String(target?.id ?? '');
    const file = String(target?.file ?? '');
    if (!id || !file) continue;
    const set = picks.get(id) ?? new Set<string>();
    set.add(file);
    picks.set(id, set);
  }
  if (!picks.size) return;
  const flat = [...picks].flatMap(([id, files]) => [...files].map(file => ({ id, file })));
  const updater = (list: any[]) => list.map(rec => {
    const pick = picks.get(String(rec?.id ?? ''));
    if (!pick) return rec;
    const files = Array.isArray(rec.files) ? rec.files : [];
    const hit = files.filter((file: any) => pick.has(String(file)));
    if (!hit.length) return rec;
    if (hit.length >= files.length) return { ...rec, trashed: true };
    const nextFiles = [...files];
    const nextSeeds = Array.isArray(rec.params?.seeds) ? [...rec.params.seeds] : [];
    for (let i = files.length - 1; i >= 0; i -= 1) {
      if (!pick.has(String(files[i]))) continue;
      nextFiles.splice(i, 1);
      if (i < nextSeeds.length) nextSeeds.splice(i, 1);
    }
    return {
      ...rec,
      files: nextFiles,
      params: rec.params ? { ...rec.params, seeds: nextSeeds } : rec.params,
      images: Array.isArray(rec.images) ? rec.images.filter((img: any) => !pick.has(String(img?.file ?? ''))) : rec.images
    };
  });
  await optimistic(updater, async () => {
    const api = getApi();
    if (!api) return;
    const result = await api.genHistoryRemoveImages(flat);
    if (!result?.ok) throw new Error('记录里没有这张图片（可能已被删除）');
    for (const id of picks.keys()) invalidateGenRecord(id);
  });
}

/** 永久删除单条记录（连图片文件一起删，不可恢复）。 */
export async function deleteHistoryRecord(id: string | number): Promise<void> {
  const key = String(id ?? '');
  if (!key) return;
  await optimistic(
    list => list.filter(rec => String(rec.id) !== key),
    async () => {
      const ok = await getApi()?.genDelete(key);
      if (!ok) throw new Error('记录不存在或已删除');
      invalidateGenRecord(key);
    }
  );
}

/** 回收站批量永久删除：一次写盘、一次删文件。 */
export async function deleteHistoryRecords(ids: Array<string | number>): Promise<number> {
  const keys = ids.map(String).filter(Boolean);
  if (!keys.length) return 0;
  let removed = 0;
  await optimistic(
    list => list.filter(rec => !keys.includes(String(rec.id))),
    async () => {
      removed = Number(await getApi()?.genDeleteMany(keys)) || 0;
      keys.forEach(invalidateGenRecord);
    }
  );
  return removed;
}
