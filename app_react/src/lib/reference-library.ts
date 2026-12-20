export type ReferenceAsset = {
  id: string;
  name: string;
  kind: 'vibe' | 'precise';
  base64: string;
  preview?: string;
  infoExtracted: number;
  type?: string;
  model?: string;
  encoded?: boolean;
  original?: unknown;
};

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('artist-reference-library', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('assets', { keyPath: 'id' });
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
export const referenceId = () => crypto.randomUUID();

export function parseVibeDocument(raw: string, fallbackName: string): ReferenceAsset[] {
  const doc = JSON.parse(raw);
  const files: any[] = Array.isArray(doc?.vibes) ? doc.vibes : [doc];
  const assets: ReferenceAsset[] = [];
  for (const file of files) {
    if (!file || typeof file !== 'object') continue;
    for (const [model, cache] of Object.entries(file.encodings || {})) {
      if (!cache || typeof cache !== 'object') continue;
      for (const [key, entry] of Object.entries(cache)) {
        const record = entry as any;
        const encoding = typeof record === 'string' ? record : record?.encoding;
        if (typeof encoding !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoding)) continue;
        const info = Number(record?.params?.informationExtracted ?? record?.params?.information_extracted ?? key);
        const preview = typeof file.thumbnail === 'string' ? file.thumbnail : typeof file.image === 'string' ? file.image : '';
        assets.push({
          id: referenceId(), name: `${file.name || fallbackName} · ${model} · ${key}`,
          kind: 'vibe', base64: encoding, model, encoded: true, original: file,
          infoExtracted: Number.isFinite(info) && info >= 0 && info <= 1 ? info : 1,
          preview: preview ? (preview.startsWith('data:') ? preview : `data:image/png;base64,${preview}`) : undefined
        });
      }
    }
  }
  if (!assets.length) throw new Error('文件中没有可识别的氛围编码');
  return assets;
}
