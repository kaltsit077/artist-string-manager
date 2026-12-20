import { useEffect, useRef, useState } from 'react';
import { deleteReference, listReferences, parseVibeDocument, referenceId, saveReference, type ReferenceAsset } from '../../lib/reference-library';

const readData = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ''));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});
export function ReferenceLibrary({ kind, refs, onAdd, refType }: {
  kind: 'vibe' | 'precise'; refs: any[]; onAdd: (refs: any[]) => void; refType: string;
}) {
  const [assets, setAssets] = useState<ReferenceAsset[]>([]);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const refresh = async () => { setAssets(await listReferences()); };
  useEffect(() => { void refresh().catch(() => setError('本地参考库读取失败')); }, []);
  const importFiles = async (files: FileList | null) => {
    if (!files) return;
    setError('');
    try {
      for (const file of Array.from(files)) {
        const items = /\.naiv4vibe(bundle)?$/i.test(file.name)
          ? parseVibeDocument(await file.text(), file.name)
          : file.type.startsWith('image/') ? [{
            id: referenceId(), name: file.name.replace(/\.[^.]+$/, ''), kind,
            base64: (await readData(file)).split(',')[1], infoExtracted: 1, type: refType || 'character'
          } as ReferenceAsset] : [];
        if (!items.length) throw new Error('不支持的文件格式');
        for (const item of items) await saveReference(item);
      }
    } catch (e) { setError(e instanceof Error ? e.message : '导入失败'); }
    await refresh().catch(() => setError('本地参考库读取失败'));
    if (input.current) input.current.value = '';
  };
  const saveCurrent = async () => {
    setError('');
    try {
      for (const [i, ref] of refs.entries()) await saveReference({
        id: referenceId(), name: name.trim() || `${kind === 'vibe' ? '氛围' : '精准参考'} ${i + 1}`,
        kind, base64: ref.base64, preview: ref.preview, encoded: ref.encoded,
        model: ref.model, infoExtracted: ref.infoExtracted ?? 1, type: ref.type
      });
      setName(''); await refresh();
    } catch { setError('保存到本地参考库失败'); }
  };
  return <section className="reference-library">
    <h3>本地参考库</h3>
    <input ref={input} hidden type="file" multiple accept={kind === 'vibe' ? 'image/*,.naiv4vibe,.naiv4vibeBundle' : 'image/*'}
      onChange={e => { void importFiles(e.target.files); }}/>
    <button type="button" className="ghost small" onClick={() => input.current?.click()}>导入到参考库</button>
    {refs.length > 0 && <div className="inline-actions">
      <input value={name} onChange={e => setName(e.target.value)} placeholder="参考名称"/>
      <button type="button" className="ghost small" onClick={() => void saveCurrent()}>保存当前参考</button>
    </div>}
    <div className="ref-thumbs">{assets.filter(a => a.kind === kind).map(asset => <div className="ref-thumb-wrap" key={asset.id}>
      {asset.preview ? <img src={asset.preview} alt={asset.name}/> : !asset.encoded && <img src={`data:image/png;base64,${asset.base64}`} alt={asset.name}/>}
      <small>{asset.name}</small>
      <button type="button" className="mini" onClick={() => onAdd([...refs, {
        ...asset, id: referenceId(), strength: 1, fidelity: .5
      }])}>使用</button>
      <button type="button" className="mini danger" onClick={() => {
        void deleteReference(asset.id).then(refresh).catch(() => setError('删除失败'));
      }}>删除</button>
    </div>)}</div>
    {error && <p role="alert">{error}</p>}
  </section>;
}
