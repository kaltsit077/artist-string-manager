import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileUp, History, ImagePlus, Library, Save, Search, Star, Trash2, Upload, X } from 'lucide-react';
import { HistoryImagePicker } from '../ui/HistoryImagePicker';
import {
  MAX_REFERENCE_IMAGES, PRECISE_LABELS, PRECISE_SELECT_TYPES_V45, PRECISE_SELECT_TYPES_V5,
  createReference, displayPreciseType, exportVibeFile, isV5Model, normalizePreciseReference, normalizeVibeReference,
  parseVibeFile, precisePrefersOutfit, preciseStrengthMax, probeReferenceSize, recommendPreciseSize, referencePreviewUrl,
  supportsPrecise, supportsVibe, switchVibeModel, vibeModelWarning, withOutfitPreference,
  type PreciseReference, type ReferenceKind, type VibeReference
} from '../../lib/reference';
import { deleteReference, listReferences, referenceId, saveReference, type ReferenceAsset } from '../../lib/reference-library';

type AnyRef = VibeReference | PreciseReference;

const readDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result || ''));
  reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
  reader.readAsDataURL(file);
});

const isVibeFile = (file: File) => /\.(naiv4vibe|naiv4vibebundle)$/i.test(file.name)
  || (file.name.toLowerCase().endsWith('.json') && (file.type === '' || file.type === 'application/json'));

/** 一个文件 → 参考条目：Vibe 文件可一次带出多张；图片按当前模块的默认参数建一条。 */
async function refsFromFile(file: File, kind: ReferenceKind): Promise<AnyRef[]> {
  if (isVibeFile(file)) {
    if (kind !== 'vibe') throw new Error('精准参考不支持 Vibe 文件');
    const parsed = parseVibeFile(await file.text());
    return parsed.map(item => normalizeVibeReference(item));
  }
  if (!file.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)) {
    throw new Error('不支持的文件格式');
  }
  const dataUrl = await readDataUrl(file);
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw new Error('无法读取图片');
  const base64 = dataUrl.slice(comma + 1);
  const size = await probeReferenceSize(base64);
  const name = file.name.replace(/\.[^.]+$/, '');
  return [createReference(kind, base64, name, size)];
}

function SliderField(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  help?: string;
  onChange: (next: number) => void;
}) {
  const { label, value, min, max, step = 0.01, help, onChange } = props;
  const safe = Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Number(value))) : min;
  return (
    <label className="ref-slider">
      <span className="ref-slider-head"><span>{label}</span><output>{safe.toFixed(2)}</output></span>
      <input type="range" min={min} max={max} step={step} value={safe}
        aria-label={label} onChange={event => onChange(Number(event.target.value))} />
      {help && <small>{help}</small>}
    </label>
  );
}

export function ReferencePanel(props: {
  kind: ReferenceKind;
  refs: AnyRef[];
  onChange: (next: AnyRef[]) => void;
  model: string;
  effort?: string;
  /** 快速切换模型/档位（能力不满足时的提示条按钮）。 */
  onPatch: (patch: Record<string, any>) => void;
  /** 另一组参考图（氛围迁移 / 精准参考）的张数：两者官方互斥，用来在顶部提示条点明冲突。 */
  otherCount?: number;
  onToast?: (message: string) => void;
}) {
  const { kind, refs, onChange, model, effort, onPatch, otherCount = 0, onToast } = props;
  const safeRefs = useMemo<AnyRef[]>(() => (Array.isArray(refs) ? refs : []), [refs]);
  const vibe = kind === 'vibe';
  const v5 = isV5Model(model);
  const medium = effort === 'medium' || /-medium$/i.test(String(model || ''));
  const label = vibe ? '氛围迁移' : '精准参考';
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const dragDepth = useRef(0);
  const imageInput = useRef<HTMLInputElement>(null);
  const vibeInput = useRef<HTMLInputElement>(null);

  // 从历史生成里挑一张当参考：读原图 base64 + 像素尺寸，按当前模块的默认参数建一条。
  const addHistoryImage = async (image: { abs?: string; file?: string }) => {
    const input = image.abs || image.file || '';
    const base64 = input ? await (window as any).artistApp?.imageBase64?.(input).catch(() => null) : null;
    if (!base64) throw new Error('读不出这张图片');
    if (safeRefs.length >= MAX_REFERENCE_IMAGES) throw new Error(`最多 ${MAX_REFERENCE_IMAGES} 张参考图`);
    const size = await probeReferenceSize(base64);
    const name = input.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') || `${label} ${safeRefs.length + 1}`;
    onChange([...safeRefs, createReference(kind, base64, name, size)]);
    onToast?.(`已从历史添加${label}参考：${name}`);
  };

  // —— 本地参考库（IndexedDB，与设置分离） ——
  const [assets, setAssets] = useState<ReferenceAsset[]>([]);
  const [libOpen, setLibOpen] = useState(false);
  const [libQuery, setLibQuery] = useState('');
  const [libName, setLibName] = useState('');
  const [libError, setLibError] = useState('');
  const [libBusy, setLibBusy] = useState(false);
  const libInput = useRef<HTMLInputElement>(null);
  const refreshLibrary = async () => {
    try {
      const list = await listReferences();
      setAssets(Array.isArray(list) ? list : []);
      setLibError('');
    } catch { setLibError('本地参考库读取失败'); }
  };
  useEffect(() => { void refreshLibrary(); }, []);
  const libAssets = useMemo(() => assets.filter(asset => asset.kind === kind
    && (!libQuery.trim() || String(asset.name || '').toLowerCase().includes(libQuery.trim().toLowerCase()))),
    [assets, kind, libQuery]);

  const assetFromRef = (ref: AnyRef, name: string): ReferenceAsset => vibe
    ? {
      id: referenceId(), name, kind: 'vibe', base64: ref.base64 || '', preview: ref.preview,
      width: ref.width, height: ref.height,
      infoExtracted: (ref as VibeReference).infoExtracted ?? 1,
      strength: ref.strength ?? 1,
      encodings: (ref as VibeReference).encodings
    }
    : {
      id: referenceId(), name, kind: 'precise', base64: ref.base64 || '', preview: ref.preview,
      width: ref.width, height: ref.height,
      infoExtracted: 1, strength: ref.strength ?? 1,
      fidelity: (ref as PreciseReference).fidelity ?? 1,
      type: (ref as PreciseReference).type || 'character'
    };

  const addFiles = async (files: File[]) => {
    if (!files.length || busy) return;
    setBusy(true);
    let next = [...safeRefs];
    let added = 0;
    const errors: string[] = [];
    for (const file of files) {
      try {
        const items = await refsFromFile(file, kind);
        for (const item of items) {
          if (next.length >= MAX_REFERENCE_IMAGES) {
            errors.push(`最多 ${MAX_REFERENCE_IMAGES} 张，多余参考已忽略`);
            break;
          }
          next = [...next, item];
          added += 1;
        }
      } catch (e: any) {
        errors.push(`${file.name || '文件'}：${e?.message || e}`);
      }
    }
    if (added) onChange(next);
    setBusy(false);
    if (errors.length) onToast?.(errors.join('；'));
    else if (added) onToast?.(`已添加 ${added} 张${label}参考`);
  };

  const updateRef = (id: string, patch: Record<string, any>) => {
    onChange(safeRefs.map(ref => (ref.id === id ? { ...ref, ...patch } as AnyRef : ref)));
  };
  const removeRef = (id: string) => {
    onChange(safeRefs.filter(ref => ref.id !== id));
  };
  const clearRefs = () => {
    if (!safeRefs.length) return;
    onChange([]);
    onToast?.(`已清空${label}参考`);
  };

  const exportVibes = () => {
    if (!vibe || !safeRefs.length) return;
    const blob = new Blob([exportVibeFile(safeRefs as VibeReference[])], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'vibes.naiv4vibebundle';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    onToast?.(`已导出 ${safeRefs.length} 张 Vibe 参考`);
  };

  // —— 本地参考库操作 ——
  const saveCurrentToLibrary = async () => {
    if (!safeRefs.length || libBusy) return;
    setLibBusy(true);
    setLibError('');
    try {
      const baseName = libName.trim();
      for (const [index, ref] of safeRefs.entries()) {
        const name = baseName
          ? (safeRefs.length > 1 ? `${baseName} ${index + 1}` : baseName)
          : (ref.name || `${label} ${index + 1}`);
        await saveReference(assetFromRef(ref, name));
      }
      setLibName('');
      await refreshLibrary();
      onToast?.(`已把 ${safeRefs.length} 张${label}存到本地参考库`);
    } catch { setLibError('保存到本地参考库失败'); }
    finally { setLibBusy(false); }
  };
  const importFilesToLibrary = async (files: File[]) => {
    if (!files.length || libBusy) return;
    setLibBusy(true);
    setLibError('');
    try {
      let count = 0;
      for (const file of files) {
        const parsed = await refsFromFile(file, kind);
        for (const [index, item] of parsed.entries()) {
          const name = item.name || `${file.name.replace(/\.[^.]+$/, '')}${parsed.length > 1 ? ` ${index + 1}` : ''}`;
          await saveReference(assetFromRef(item, name));
          count += 1;
        }
      }
      await refreshLibrary();
      onToast?.(`已存入本地参考库 ${count} 条`);
    } catch (e: any) { setLibError(e?.message || '导入失败'); }
    finally { setLibBusy(false); }
  };
  const useAsset = (asset: ReferenceAsset) => {
    if (safeRefs.length >= MAX_REFERENCE_IMAGES) { onToast?.(`最多 ${MAX_REFERENCE_IMAGES} 张参考图`); return; }
    const next = vibe
      ? normalizeVibeReference({
        id: referenceId(), name: asset.name, base64: asset.base64, preview: asset.preview,
        width: asset.width, height: asset.height,
        infoExtracted: asset.infoExtracted ?? 1, strength: asset.strength ?? 1, encodings: asset.encodings
      })
      : normalizePreciseReference({
        id: referenceId(), name: asset.name, base64: asset.base64, preview: asset.preview,
        width: asset.width, height: asset.height,
        type: asset.type || 'character', strength: asset.strength ?? 1, fidelity: asset.fidelity ?? 1
      });
    onChange([...safeRefs, next]);
    onToast?.(`已加入「${asset.name}」`);
  };
  const removeAsset = async (id: string) => {
    try { await deleteReference(id); await refreshLibrary(); }
    catch { setLibError('删除失败'); }
  };

  // —— 能力提示条 ——
  // 官方文档：Vibe Transfer 与 Precise Reference 目前不能同时使用（V5 本身也不支持 Vibe）。
  const conflict = otherCount > 0
    ? {
      text: vibe
        ? '氛围迁移与精准参考目前不能同时使用：精准参考模块里已有参考图，请移除其中一组。'
        : '氛围迁移与精准参考目前不能同时使用：氛围迁移模块里已有参考图，请移除其中一组。',
      action: '清空另一组',
      run: () => onPatch(vibe ? { preciseReferences: [] } : { vibeImages: [] })
    }
    : null;
  const policy = vibe
    ? (!supportsVibe(model)
      ? { text: 'V5 当前不支持氛围迁移；要用氛围迁移请切换到 V4.5。', action: '切到 V4.5', run: () => onPatch({ model: switchVibeModel(model) }) }
      : conflict)
    : (medium
      ? { text: 'Medium 不支持精准参考：用参考图请切回 High；要用 Medium 生成请先移除精准参考图。', action: '切回 High', run: () => onPatch({ effort: 'high' }) }
      : (!supportsPrecise(model, effort)
        ? { text: '当前模型不支持精准参考（仅 V4.5 / V5 的 High 档可用）。', action: '切到 V4.5', run: () => onPatch({ model: switchVibeModel(model) }) }
        : conflict));

  const preciseOptions = v5 ? PRECISE_SELECT_TYPES_V5 : PRECISE_SELECT_TYPES_V45;

  return (
    <div className={`ref-module${vibe ? ' is-vibe' : ' is-precise'}${dragging ? ' is-drag' : ''}`}
      onDragEnter={event => {
        if (!event.dataTransfer?.types?.includes('Files')) return;
        event.preventDefault();
        dragDepth.current += 1;
        setDragging(true);
      }}
      onDragOver={event => {
        if (!event.dataTransfer?.types?.includes('Files')) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={() => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDragging(false);
      }}
      onDrop={event => {
        if (!event.dataTransfer?.files?.length) return;
        event.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        void addFiles(Array.from(event.dataTransfer.files));
      }}>
      {policy && (
        <div className="ref-policy" role="status">
          <span>{policy.text}</span>
          <button type="button" className="ref-link-btn" onClick={policy.run}>{policy.action}</button>
        </div>
      )}
      <p className="ref-hint">{vibe
        ? 'Vibe Transfer：参考整体氛围与画风，可配多张；编码 2 Anlas/张，超过 4 张另计。支持拖入图片 / .naiv4vibe 文件。'
        : 'Precise Reference：参考角色 / 风格 / 服装，最多 16 张；V4.5 按比例匹配下方推荐的三档官方尺寸，偏差大时可能被裁切或补边。'}</p>

      <div className="ref-toolbar">
        <button type="button" className="ref-btn" disabled={busy} onClick={() => imageInput.current?.click()}>
          <ImagePlus size={13} />添加图片
        </button>
        <button type="button" className="ref-btn" disabled={busy || safeRefs.length >= MAX_REFERENCE_IMAGES}
          title="从历史生成里挑一张当参考" onClick={() => setHistoryOpen(true)}>
          <History size={13} />从历史选
        </button>
        {vibe && (
          <>
            <button type="button" className="ref-btn" disabled={busy} onClick={() => vibeInput.current?.click()}>
              <FileUp size={13} />导入 Vibe
            </button>
            <button type="button" className="ref-btn" disabled={!safeRefs.length} onClick={exportVibes}>
              <Download size={13} />导出 Vibe
            </button>
          </>
        )}
        {safeRefs.length > 0 && (
          <button type="button" className="ref-btn danger" onClick={clearRefs}>
            <Trash2 size={13} />清空
          </button>
        )}
        <span className="ref-count">{safeRefs.length}/{MAX_REFERENCE_IMAGES}</span>
        <input ref={imageInput} hidden type="file" multiple
          accept={vibe ? 'image/png,image/jpeg,image/webp' : 'image/png,image/jpeg,image/webp'}
          onChange={event => { const list = Array.from(event.target.files || []); event.target.value = ''; void addFiles(list); }} />
        {vibe && <input ref={vibeInput} hidden type="file" multiple accept=".naiv4vibe,.naiv4vibebundle,.json,application/json"
          onChange={event => { const list = Array.from(event.target.files || []); event.target.value = ''; void addFiles(list); }} />}
      </div>

      {!safeRefs.length && (
        <p className="ref-empty">{vibe
          ? '还没有氛围迁移图。拖入图片或 Vibe 文件，也可以从本地参考库取用。'
          : '还没有精准参考图。拖入图片，或点「添加图片」选择角色 / 风格参考。'}</p>
      )}

      <div className="ref-list">
        {safeRefs.map((ref, index) => {
          const preview = referencePreviewUrl(ref);
          const warning = vibe ? vibeModelWarning(ref, model) : '';
          const psi = ref as PreciseReference;
          const showOutfit = !vibe && v5 && displayPreciseType(psi.type, v5) !== 'style' && displayPreciseType(psi.type, v5) !== 'costume';
          const sizeHint = !vibe ? recommendPreciseSize(ref.width, ref.height, v5) : null;
          return (
            <section className="ref-row" key={ref.id}>
              <div className="ref-row-thumb">
                {preview ? <img src={preview} alt={`${label}参考 ${index + 1}`} /> : <span className="ref-encoded">编码</span>}
                <span className="ref-row-index">{index + 1}</span>
              </div>
              <div className="ref-row-body">
                <div className="ref-row-head">
                  <input className="ref-row-name" value={ref.name || ''}
                    aria-label={`${label}参考 ${index + 1} 名称`}
                    placeholder={`${label} ${index + 1}`}
                    onChange={event => updateRef(ref.id, { name: event.target.value })} />
                  <button type="button" className="ref-icon-btn" title="存到本地参考库"
                    aria-label={`保存${label} ${index + 1} 到本地参考库`}
                    onClick={() => { void (async () => { try {
                      await saveReference(assetFromRef(ref, ref.name || `${label} ${index + 1}`));
                      await refreshLibrary();
                      onToast?.('已存到本地参考库');
                    } catch { setLibError('保存到本地参考库失败'); } })(); }}>
                    <Star size={12} />
                  </button>
                  <button type="button" className="ref-icon-btn" title="移除这张参考"
                    aria-label={`移除${label} ${index + 1}`} onClick={() => removeRef(ref.id)}>
                    <X size={13} />
                  </button>
                </div>
                {vibe ? (
                  <>
                    {(ref as VibeReference).encodings?.length ? (
                      <p className="ref-meta">含编码：{[...new Set(((ref as VibeReference).encodings || []).map(e => e.model))].join('、')}</p>
                    ) : null}
                    {warning && <p className="ref-warn" role="alert">{warning}</p>}
                    <SliderField label="信息提取量" value={(ref as VibeReference).infoExtracted ?? 1} min={0} max={1} step={0.01}
                      help="调低先减少纹理和高频细节；调高提取更多参考图信息。"
                      onChange={value => updateRef(ref.id, { infoExtracted: value })} />
                    <SliderField label="参考强度" value={ref.strength ?? 1} min={0} max={1} step={0.01}
                      help="越高越接近参考图的整体氛围与画风，越低越服从文字提示词。"
                      onChange={value => updateRef(ref.id, { strength: value })} />
                  </>
                ) : (
                  <>
                    <div className="ref-row-controls">
                      <label className="ref-field">
                        <span>参考类型</span>
                        <select value={displayPreciseType(psi.type, v5)}
                          aria-label={`${label} ${index + 1} 参考类型`}
                          onChange={event => updateRef(ref.id, { type: event.target.value })}>
                          {preciseOptions.map(type => <option key={type} value={type}>{PRECISE_LABELS[type]}</option>)}
                        </select>
                      </label>
                      {showOutfit && (
                        <label className="ref-check" title="开启后 V5 会用「优先相同服装」的参考类型">
                          <input type="checkbox" checked={precisePrefersOutfit(psi.type)}
                            onChange={event => updateRef(ref.id, { type: withOutfitPreference(psi.type, event.target.checked) })} />
                          <span>优先相同服装</span>
                        </label>
                      )}
                    </div>
                    <SliderField label="参考强度" value={Math.min(psi.strength ?? 1, preciseStrengthMax(v5))}
                      min={0} max={preciseStrengthMax(v5)} step={0.01}
                      help={v5 ? 'V5 的强度范围 0–5；越高参考特征越明显。' : 'V4.5 的强度范围 0–1。'}
                      onChange={value => updateRef(ref.id, { strength: value })} />
                    {!v5 && (
                      <SliderField label="保真度" value={psi.fidelity ?? 1} min={0} max={1} step={0.01}
                        help="越高越严格保留参考图细节（V4.5 次级强度 = 1 − 保真度）。"
                        onChange={value => updateRef(ref.id, { fidelity: value })} />
                    )}
                    {sizeHint && (
                      <p className={`ref-size-hint${sizeHint.exact ? ' is-exact' : ''}`}>
                        原图 {ref.width}×{ref.height} → 参考画布 {sizeHint.target.width}×{sizeHint.target.height}
                        {sizeHint.exact ? '（已匹配，无留白）' : `（发送前自动缩放并白边补足，约 ${sizeHint.padPercent}% 留白）`}
                      </p>
                    )}
                  </>
                )}
              </div>
            </section>
          );
        })}
      </div>

      {dragging && <div className="ref-drop-hint">松开以添加{label}参考</div>}

      <HistoryImagePicker open={historyOpen} onClose={() => setHistoryOpen(false)}
        title={`从历史生成选${label}参考`} onPick={image => addHistoryImage(image)} />

      <section className={`ref-library${libOpen ? ' is-open' : ''}`}>
        <button type="button" className="ref-library-head" aria-expanded={libOpen} onClick={() => setLibOpen(value => !value)}>
          <Library size={13} />
          <span>本地参考库</span>
          <em>{assets.filter(asset => asset.kind === kind).length}</em>
          <span className="grow" />
          <span className="ref-library-toggle">{libOpen ? '收起' : '展开'}</span>
        </button>
        {libOpen && (
          <div className="ref-library-body">
            <div className="ref-library-tools">
              <label className="ref-library-search">
                <Search size={12} />
                <input value={libQuery} onChange={event => setLibQuery(event.target.value)} placeholder="筛选本地参考" aria-label="筛选本地参考" />
              </label>
              <button type="button" className="ref-btn" disabled={libBusy} onClick={() => libInput.current?.click()}>
                <Upload size={12} />导入到参考库
              </button>
              <input ref={libInput} hidden type="file" multiple
                accept={vibe ? 'image/png,image/jpeg,image/webp,.naiv4vibe,.naiv4vibebundle,.json' : 'image/png,image/jpeg,image/webp'}
                onChange={event => { const list = Array.from(event.target.files || []); event.target.value = ''; void importFilesToLibrary(list); }} />
            </div>
            {safeRefs.length > 0 && (
              <div className="ref-library-save">
                <input value={libName} onChange={event => setLibName(event.target.value)}
                  placeholder="预设名称（留空用参考名）" aria-label="本地参考预设名称" />
                <button type="button" className="ref-btn" disabled={libBusy} onClick={() => void saveCurrentToLibrary()}>
                  <Save size={12} />保存当前{label}
                </button>
              </div>
            )}
            {libError && <p className="ref-warn" role="alert">{libError}</p>}
            {!libAssets.length
              ? <p className="ref-library-empty">本地参考库还没有{label}预设。</p>
              : (
                <div className="ref-library-grid">
                  {libAssets.map(asset => {
                    const preview = referencePreviewUrl(asset);
                    return (
                      <div className="ref-library-item" key={asset.id}>
                        <div className="ref-library-thumb">
                          {preview ? <img src={preview} alt={asset.name} /> : <span className="ref-encoded">编码</span>}
                        </div>
                        <span className="ref-library-name" title={asset.name}>{asset.name}</span>
                        <div className="ref-library-item-actions">
                          <button type="button" className="ref-btn" onClick={() => useAsset(asset)}>使用</button>
                          <button type="button" className="ref-icon-btn" title="从参考库删除" aria-label={`删除本地参考 ${asset.name}`}
                            onClick={() => void removeAsset(asset.id)}><Trash2 size={12} /></button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
          </div>
        )}
      </section>
    </div>
  );
}
