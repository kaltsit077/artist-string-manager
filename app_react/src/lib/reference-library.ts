// 本地参考图库：IndexedDB 持久化（与画师串数据分开，不写 settings.json）。
// 氛围迁移与精准参考共用一份仓库，按 kind 过滤；条目的规则校验在 lib/reference.ts。

import type { PreciseType, VibeEncoding } from './reference';

export type ReferenceAsset = {
  id: string;
  name: string;
  kind: 'vibe' | 'precise';
  base64: string;
  preview?: string;
  width?: number;
  height?: number;
  infoExtracted: number;
  strength?: number;
  fidelity?: number;
  type?: PreciseType | string;
  encodings?: VibeEncoding[];
};

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('artist-reference-library', 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains('assets')) request.result.createObjectStore('assets', { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('assets', mode);
    const request = run(tx.objectStore('assets'));
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onerror = tx.onabort = () => { db.close(); reject(tx.error || request.error); };
  });
}
export const listReferences = () => transaction('readonly', store => store.getAll()) as Promise<ReferenceAsset[]>;
export const saveReference = (asset: ReferenceAsset) => transaction('readwrite', store => store.put(asset));
export const deleteReference = (id: string) => transaction('readwrite', store => store.delete(id));
export const referenceId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return `ref-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
};
