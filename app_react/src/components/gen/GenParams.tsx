import { useRef, useState, type ReactNode } from 'react';
import { PromptSegments } from './PromptSegments';
import { ReferenceLibrary } from './ReferenceLibrary';
import type { NamePicker } from '../ui/NameSuggest';
import type { PromptSegment, PromptSegmentPreset } from '../../lib/format';

export type GenTab = 'text' | 'image' | 'enhance';

const RESOLUTIONS = [
  { key: '0.5MP', label: '0.5 MP · 快速', width: 768, height: 512 },
  { key: '1MP', label: '1 MP · 普通', width: 1024, height: 1024 },
  { key: '1.5MP', label: '1.5 MP · 精细', width: 1216, height: 1216 },
  { key: '2MP', label: '2 MP · 超清', width: 1408, height: 1408 }
];
const ASPECTS = [
  { key: '1:1', ratio: 1 }, { key: '4:3', ratio: 4 / 3 }, { key: '3:4', ratio: 3 / 4 },
  { key: '16:9', ratio: 16 / 9 }, { key: '9:16', ratio: 9 / 16 }, { key: '3:2', ratio: 3 / 2 }, { key: '2:3', ratio: 2 / 3 }
];
const PRECISE_TYPES = ['character', 'style', 'character&style', 'costume', 'character_mainoutfit', 'character&style_anyoutfit'];
const PRECISE_LABELS: Record<string, string> = {
  character: '角色', style: '风格', 'character&style': '角色 + 风格', costume: '服装（V5）',
  character_mainoutfit: '角色主服装', 'character&style_anyoutfit': '角色风格任意服装'
};

export type GenCanvasModule =
  | 'account' | 'model' | 'style' | 'prompts' | 'reference'
  | 'resolution' | 'seed' | 'advanced' | 'batch' | 'img2img';

export function GenParams(props: {
  options: any;
  value: any;
  onChange: (patch: any) => void;
  segments: PromptSegment[];
  presets: PromptSegmentPreset[];
  onSegmentChange: (id: string, patch: Partial<PromptSegment>) => void;
  onSegmentAdd: (name?: string, group?: string) => void;
  onSegmentRemove: (id: string) => void;
  onSegmentMerge: (id: string, direction: 'up' | 'down') => void;
  onSegmentMove: (id: string, delta: -1 | 1) => void;
  onSegmentSplit: (id: string, caret: number, field?: 'text' | 'negative') => void;
  onSegmentPick: (id: string) => void;
  onSegmentClear: () => void;
  /** 负面提示词自己的分段列表：段数与正面完全解绑。 */
  negativeSegments: PromptSegment[];
  onNegativeChange: (id: string, patch: Partial<PromptSegment>) => void;
  onNegativeAdd: (name?: string, group?: string) => void;
  onNegativeRemove: (id: string) => void;
  onNegativeMerge: (id: string, direction: 'up' | 'down') => void;
  onNegativeMove: (id: string, delta: -1 | 1) => void;
  onNegativeSplit: (id: string, caret: number, field?: 'text' | 'negative') => void;
  onNegativePick: (id: string) => void;
  onNegativeClear: () => void;
  onSavePreset: (name: string) => void;
  onApplyPreset: (id: string) => boolean | Promise<boolean>;
  onDeletePreset: (id: string) => void;
  settings: any;
  onTest: () => void;
  busy: boolean;
  lastSeed?: number | null;
  refImage: string;
  onPickRef: () => void;
  onPickHistory?: () => void;
  onClearRef: () => void;
  onRefFiles: (files: File[]) => void;
  onOpenAccounts: () => void;
  onAccountChange: (id: string) => void;
  tab: GenTab;
  onQuote: () => void;
  onDownloadTags: () => void;
  quote: any;
  onSaveStylePresets: (list: any[]) => void;
  /** 画布窗口按模块渲染：只取该模块的表单内容。 */
  onlyModule: GenCanvasModule;
  /** 复制拼好的提示词：入口在分段页脚（工具条让位给参数下拉）。 */
  onCopyPrompt?: () => void;
  /** 复制拼好的负向词：与 onCopyPrompt 对称，两个分段块各有一个复制入口。 */
  onCopyNegative?: () => void;
  /** 打字联想是否顺带查离线词典：模块级设置，落盘在 settings.json#dictSuggest。 */
  dictSuggest?: boolean;
  onToggleDictSuggest?: (next: boolean) => void;
  /** 分段名下拉（已有段名 / 名称预设 / 模板名 + 存删预设）：正面与负面两个分段区共用。 */
  segmentNamePicker?: NamePicker;
}) {
  const { options, value, onChange, segments, presets, onSegmentChange, onSegmentAdd, onSegmentRemove, onSegmentMerge,
    onSegmentMove, onSegmentSplit, onSegmentPick, onSegmentClear, onSavePreset, onApplyPreset,
    negativeSegments, onNegativeChange, onNegativeAdd, onNegativeRemove, onNegativeMerge,
    onNegativeMove, onNegativeSplit, onNegativePick, onNegativeClear,
    onDeletePreset, settings, onTest, busy,
    lastSeed, refImage, onPickRef, onPickHistory, onClearRef, onRefFiles, onOpenAccounts, onAccountChange, tab,
    onQuote, onDownloadTags, quote, onSaveStylePresets, onlyModule, onCopyPrompt, onCopyNegative,
    dictSuggest = false, onToggleDictSuggest, segmentNamePicker } = props;
  const models = options?.models || [];
  const samplers = options?.samplers || [];
  const [promptTab, setPromptTab] = useState<'positive' | 'negative'>('positive');
  const [styleName, setStyleName] = useState('');
  const [referenceMode, setReferenceMode] = useState<'none' | 'vibe' | 'precise'>('none');
  const refInput = useRef<HTMLInputElement>(null);
  const [refKind, setRefKind] = useState('');

  // V5 Effort 挡位：Medium 固定 14 步 / k_euler_ancestral / 无负向词（内置重 UC）。
  const effortSupported = value.model === 'nai-diffusion-5-full';
  const effort = value.effort === 'medium' ? 'medium' : 'high';
  const locked = effortSupported && effort === 'medium';
  const effective = (key: 'steps' | 'sampler' | 'negative') =>
    locked ? { steps: 14, sampler: 'k_euler_ancestral', negative: '' }[key] : value[key];
  const changeEffort = (next: 'medium' | 'high') => onChange({ effort: next });
  const preciseSupported = /-5-|-4-5/.test(value.model) && effort === 'high';
  const vibeSupported = !String(value.model).includes('-5-');

  const changeResolution = (key: string) => {
    const hit = RESOLUTIONS.find(r => r.key === key);
    if (!hit) return;
    const aspect = ASPECTS.find(a => a.key === value.aspect) || ASPECTS[0];
    const area = hit.width * hit.height;
    const w = Math.round(Math.sqrt(area * aspect.ratio) / 64) * 64;
    const h = Math.round(Math.sqrt(area / aspect.ratio) / 64) * 64;
    onChange({ sizeKey: key, width: Math.max(64, w), height: Math.max(64, h) });
  };
  const changeAspect = (key: string) => {
    const hit = ASPECTS.find(a => a.key === key);
    if (!hit) return;
    const area = Number(value.sizeKey?.replace('MP', '')) * 1024 * 1024 || 1024 * 1024;
    const w = Math.round(Math.sqrt(area * hit.ratio) / 64) * 64;
    const h = Math.round(Math.sqrt(area / hit.ratio) / 64) * 64;
    onChange({ aspect: key, width: Math.max(64, w), height: Math.max(64, h) });
  };

  const stylePresets: any[] = Array.isArray(settings?.stylePresets) ? settings.stylePresets : [];
  const saveStyle = () => {
    const text = String(value.stylePrompt || '').trim();
    if (!text) return;
    const name = styleName.trim() || text.slice(0, 20);
    const next = [...stylePresets.filter((p: any) => p.name !== name), { name, prompt: text }].slice(0, 100);
    onChange({ stylePresetId: name });
    onSaveStylePresets(next);
    setStyleName('');
  };
  const applyStyle = (name: string) => {
    const hit = stylePresets.find((p: any) => p.name === name);
    onChange({ stylePresetId: name, stylePrompt: hit?.prompt || '' });
  };
  const deleteStyle = () => {
    if (!value.stylePresetId) return;
    onSaveStylePresets(stylePresets.filter((p: any) => p.name !== value.stylePresetId));
    onChange({ stylePresetId: '' });
  };

  const refs: any[] = referenceMode === 'vibe' ? (value.vibeImages || []) : (value.preciseReferences || []);
  const setRefs = (next: any[]) => onChange(referenceMode === 'vibe' ? { vibeImages: next } : { preciseReferences: next });
  const addRefFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const api = (window as any).artistApp;
    const added: any[] = [];
    for (const file of Array.from(files).slice(0, 8)) {
      try {
        const path = api?.filePath?.(file);
        const base64 = path ? await api?.imageBase64?.(path) : null;
        if (!base64) continue;
        const ref = referenceMode === 'vibe'
          ? { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, base64, infoExtracted: 1, strength: 1 }
          : { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, base64, type: refKind || 'character', strength: 1, fidelity: 0.5 };
        added.push(ref);
      } catch {}
    }
    if (added.length) setRefs([...refs, ...added]);
    if (refInput.current) refInput.current.value = '';
  };
  const updateRef = (id: string, patch: any) => setRefs(refs.map(ref => ref.id === id ? { ...ref, ...patch } : ref));
  const removeRef = (id: string) => setRefs(refs.filter(ref => ref.id !== id));

  const renderModule = (id: GenCanvasModule): ReactNode => {
    switch (id) {
      case 'account': return (
        <>
          <div className="account-bar">
            <div className="account-pick">
              <label className="param-label" htmlFor="gen-account">生成账户</label>
              <select id="gen-account" value={settings?.activeId || ''} onChange={e => onAccountChange(e.target.value)}>
                {(settings?.accounts || []).map((a: any) => <option key={a.id} value={a.id}>{a.name} · {a.tail}{a.kind === 'relay' ? ' · 中转' : ''}</option>)}
                {!(settings?.accounts || []).length && <option value="">未配置账户</option>}
              </select>
            </div>
            <button type="button" className="ghost small account-manage" onClick={onOpenAccounts}>＋ 账户管理</button>
          </div>
          <div className="account-meta">
            <span className={`net-dot${settings?.hasKey ? ' is-on' : ''}`} aria-hidden="true" />
            <span className="muted small-text">{settings?.hasKey ? '已配置 Key' : '未配置 Key'}</span>
            <button type="button" className="linklike" onClick={onTest} disabled={busy || !settings?.hasKey}>测试连接</button>
            <span className="anlas-line">
              {settings?.subscription?.anlas != null
                ? `Anlas ${Number(settings.subscription.anlas).toLocaleString('zh-CN')}${settings.subscription.expiresAt ? ` · 到期 ${settings.subscription.expiresAt}` : ''}`
                : 'Anlas —'}
            </span>
          </div>
        </>
      );
      case 'model': return (
        <>
          <label className="param-label" htmlFor="p-model">模型</label>
          <select id="p-model" value={value.model} onChange={e => onChange({ model: e.target.value })}>
            {models.map((m: any) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
          {effortSupported && (
            <>
              <label className="param-label">生成档位</label>
              <div className="mode-toggle" role="group" aria-label="生成档位">
                <button type="button" className={effort === 'medium' ? 'is-active' : ''} onClick={() => changeEffort('medium')}>Medium · 中</button>
                <button type="button" className={effort === 'high' ? 'is-active' : ''} onClick={() => changeEffort('high')}>High · 高</button>
              </div>
              {locked && <p className="muted small-text">Medium：14 步 / k_euler_ancestral / 无负向词。</p>}
            </>
          )}
        </>
      );
      case 'style': return (
        <>
          <label className="param-label" htmlFor="p-style">风格提示词（Style Prompt）</label>
          <textarea id="p-style" className="style-prompt" value={value.stylePrompt || ''}
            onChange={e => onChange({ stylePrompt: e.target.value })}
            placeholder="anime style, watercolor…" spellCheck={false} />
          <div className="inline-actions">
            <select value={value.stylePresetId || ''} onChange={e => applyStyle(e.target.value)} aria-label="选择已保存风格" className="grow">
              <option value="">选择已保存风格</option>
              {stylePresets.map((p: any) => <option key={p.name} value={p.name}>{p.name}</option>)}
            </select>
            <button type="button" className="mini" onClick={saveStyle}>保存风格</button>
            <button type="button" className="mini danger" onClick={deleteStyle}>删除</button>
          </div>
          <input className="style-name" value={styleName} onChange={e => setStyleName(e.target.value)} placeholder="风格名（留空取前 20 字）" />
        </>
      );
      case 'prompts': return (
        <>
          <div className="prompt-tabs-row">
            <div className="prompt-tabs" role="group" aria-label="提示词类型">
              <button type="button" className={promptTab === 'positive' ? 'is-active' : ''} onClick={() => setPromptTab('positive')}>正面提示词</button>
              <button type="button" className={promptTab === 'negative' ? 'is-active' : ''} onClick={() => setPromptTab('negative')}>负面提示词</button>
            </div>
            {/* 词典联想：打字时就查离线词典（5.2 万条，中英互查），不必再切到词典页搜。
                关掉只联想自己的词库，输入过程完全不碰词典索引。 */}
            <label className="pseg-enable prompt-dict-toggle"
              title="打字时顺带查离线 Danbooru 词典（中英互查）；关掉就只联想自己的词库">
              <input type="checkbox" checked={dictSuggest} aria-label="打字时联想词典"
                onChange={event => onToggleDictSuggest?.(event.target.checked)} />
              <span>词典联想</span>
            </label>
            {/* 词典维护（下载/补中文）挪到词典开关旁边：它原来挂在「NAI 角色提示词」标题上，
                和角色提示词没有关系，同一件事在词典页也有一份入口。 */}
            <button type="button" className="linklike prompt-dict-download" onClick={onDownloadTags}
              title="下载离线 Danbooru 词典并补全中文说明（与词典页的入口同一份数据）">下载词典</button>
          </div>
          {promptTab === 'positive' ? (
            <PromptSegments segments={segments} presets={presets} onChange={onSegmentChange} onAdd={onSegmentAdd}
              onRemove={onSegmentRemove} onMerge={onSegmentMerge} onMove={onSegmentMove} onSplit={onSegmentSplit}
              onPick={onSegmentPick} onClear={onSegmentClear} dictSuggest={dictSuggest}
              onSavePreset={onSavePreset} onApplyPreset={onApplyPreset} onDeletePreset={onDeletePreset}
              namePicker={segmentNamePicker}
              onCopy={onCopyPrompt} copyLabel="复制正面" />
          ) : (
            // 负面用自己的一套分段：增删、排序、拆分都不影响正面；预设只挂在正面。
            <PromptSegments id="p-negative" disabled={locked} showPresets={false} dictSuggest={dictSuggest}
              segments={negativeSegments} presets={[]}
              onChange={onNegativeChange} onAdd={onNegativeAdd}
              onRemove={onNegativeRemove} onMerge={onNegativeMerge} onMove={onNegativeMove} onSplit={onNegativeSplit}
              onPick={onNegativePick} onClear={onNegativeClear} namePicker={segmentNamePicker}
              onSavePreset={() => {}} onApplyPreset={() => false} onDeletePreset={() => {}}
              onCopy={onCopyNegative} copyLabel="复制负面" />
          )}
        </>
      );
      case 'reference': return (
        <>
          <div className="ref-entries">
            <button type="button" className={referenceMode === 'vibe' ? 'is-active' : ''} disabled={!vibeSupported}
              onClick={() => setReferenceMode(referenceMode === 'vibe' ? 'none' : 'vibe')} title={vibeSupported ? '氛围迁移' : 'V5 不支持氛围迁移'}>氛围迁移</button>
            <button type="button" className={referenceMode === 'precise' ? 'is-active' : ''} disabled={!preciseSupported}
              onClick={() => setReferenceMode(referenceMode === 'precise' ? 'none' : 'precise')} title={preciseSupported ? '精准参考' : 'High 挡 V4.5/V5 支持'}>精准参考</button>
          </div>
          {referenceMode !== 'none' && (
            <div className="ref-list">
              <ReferenceLibrary key={referenceMode} kind={referenceMode} refs={refs} refType={refKind} onAdd={setRefs}/>
              {referenceMode === 'precise' && (
                <select value={refKind} onChange={e => setRefKind(e.target.value)} aria-label="参考类型">
                  <option value="">选择参考类型</option>
                  {PRECISE_TYPES.map(type => <option key={type} value={type}>{PRECISE_LABELS[type]}</option>)}
                </select>
              )}
              <div className="ref-thumbs">
                {refs.map(ref => (
                  <div className="ref-thumb-wrap" key={ref.id}>
                    {ref.preview ? <img src={ref.preview} alt="参考图" /> : !ref.encoded && <img src={`data:image/png;base64,${ref.base64}`} alt="参考图" />}
                    <div className="ref-thumb-actions">
                      <label className="mini">强度 <input type="number" min={0} max={referenceMode === 'vibe' ? 1 : 5} step={0.1}
                        value={ref.strength ?? 1} onChange={e => updateRef(ref.id, { strength: Number(e.target.value) })} /></label>
                      <button type="button" className="mini danger" onClick={() => removeRef(ref.id)}>移除</button>
                    </div>
                  </div>
                ))}
                <button type="button" className="ref-add" onClick={() => refInput.current?.click()}>＋</button>
                <input ref={refInput} type="file" accept="image/*" multiple hidden onChange={e => { void addRefFiles(e.target.files); }} />
              </div>
            </div>
          )}
        </>
      );
      case 'resolution': return (
        <>
          <label className="param-label" htmlFor="p-resolution">总分辨率</label>
          <select id="p-resolution" value={value.sizeKey || '1MP'} onChange={e => changeResolution(e.target.value)}>
            {RESOLUTIONS.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
          <label className="param-label" htmlFor="p-aspect">画面比例</label>
          <select id="p-aspect" value={value.aspect || '1:1'} onChange={e => changeAspect(e.target.value)}>
            {ASPECTS.map(a => <option key={a.key} value={a.key}>{a.key}</option>)}
          </select>
          <p className="muted small-text">{value.width} × {value.height} · {((value.width * value.height) / 1048576).toFixed(3)} MP</p>
          <div className="param-grid">
            <div><label className="param-label" htmlFor="p-width">宽度</label>
              <input id="p-width" type="number" min={64} max={2048} step={64} value={value.width} onChange={e => onChange({ width: Number(e.target.value) })} /></div>
            <div><label className="param-label" htmlFor="p-height">高度</label>
              <input id="p-height" type="number" min={64} max={2048} step={64} value={value.height} onChange={e => onChange({ height: Number(e.target.value) })} /></div>
          </div>
        </>
      );
      case 'seed': return (
        <>
          <label className="param-label" htmlFor="p-seed">{value.seedMode === 'random' ? '随机模式下上次使用的种子' : '固定种子'}</label>
          <div className="key-row">
            <input id="p-seed" type="number" min={0} value={value.seed} onChange={e => onChange({ seed: Number(e.target.value) })} />
            <label className="seed-check"><input type="checkbox" checked={value.seedMode === 'random'}
              onChange={e => onChange({ seedMode: e.target.checked ? 'random' : 'fixed' })} /> 随机种子</label>
          </div>
          <div className="inline-actions">
            <button type="button" className="mini" onClick={() => onChange({ seed: Math.floor(Math.random() * 4294967296), seedMode: 'fixed' })}>随机一个</button>
            <button type="button" className="mini" disabled={lastSeed == null} onClick={() => onChange({ seed: Number(lastSeed), seedMode: 'fixed' })}>用上一张</button>
          </div>
        </>
      );
      // 「高级采样」是独立窗口，直接展开表单，不再依赖别的窗口里的开关。
      case 'advanced': return (
        <div className="advanced">
          <label className="param-label" htmlFor="p-sampler">采样器</label>
          <select id="p-sampler" value={effective('sampler')} disabled={locked} onChange={e => onChange({ sampler: e.target.value })}>
            {locked && !samplers.includes('k_euler_ancestral') && <option value="k_euler_ancestral">k_euler_ancestral</option>}
            {samplers.map((s: string) => <option key={s} value={s}>{s}</option>)}
          </select>
          <div className="param-grid">
            <div><label className="param-label" htmlFor="p-steps">步数</label>
              <input id="p-steps" type="number" min={1} max={50} value={effective('steps')} disabled={locked}
                onChange={e => onChange({ steps: Number(e.target.value) })} /></div>
            <div><label className="param-label" htmlFor="p-scale">CFG</label>
              <input id="p-scale" type="number" min={1} max={10} step={0.5} value={value.scale}
                onChange={e => onChange({ scale: Number(e.target.value) })} /></div>
          </div>
          <label className="seed-check"><input type="checkbox" checked={!!value.variety} onChange={e => onChange({ variety: e.target.checked })} /> 多样化（Variety+）</label>
        </div>
      );
      case 'batch': return (
        <div className="batch-fields">
          <div className="param-grid">
            <div><label className="param-label" htmlFor="p-batch">批量张数</label>
              <input id="p-batch" type="number" min={1} max={100} value={value.batchCount ?? 1}
                onChange={e => onChange({ batchCount: Number(e.target.value) })} /></div>
            <div><label className="param-label" htmlFor="p-interval">每张间隔（秒）</label>
              <input id="p-interval" type="number" min={0} max={3600} value={value.batchInterval ?? 0}
                onChange={e => onChange({ batchInterval: Number(e.target.value) })} /></div>
          </div>
          <label className="param-label" htmlFor="p-prefix">图片命名（文件名前缀）</label>
          <input id="p-prefix" value={value.fileNamePrefix || ''} onChange={e => onChange({ fileNamePrefix: e.target.value })}
            placeholder="我的角色" />
          <label className="param-label" htmlFor="p-gen-group">生成到分组</label>
          <select id="p-gen-group" value={value.group || ''} onChange={e => onChange({ group: e.target.value })}>
            <option value="">未分组</option>
            {(settings?.groups || []).map((name: string) => <option key={name} value={name}>{name}</option>)}
          </select>
          <div className="cost-preview">
            <header>费用预览 <button type="button" className="mini" onClick={onQuote}>重新估算</button></header>
            <strong>{quote ? `本次约扣 ${quote.amount} Anlas（估算）` : '点击重新估算'}</strong>
            <p className="muted small-text">订阅余额：{quote?.balance != null ? `${Number(quote.balance).toLocaleString('zh-CN')} Anlas` : settings?.subscription?.anlas != null ? `${Number(settings.subscription.anlas).toLocaleString('zh-CN')} Anlas` : '尚未同步（点「测试连接」同步）'}</p>
            {quote?.remaining != null && <p className="muted small-text">按当前估算，生成后约剩 {Number(quote.remaining).toLocaleString('zh-CN')} Anlas</p>}
            {quote?.free
              ? <p className="muted small-text">当前订阅与参数符合免费条件，基础生成不扣 Anlas。</p>
              : quote?.remainingCount != null && <p className="muted small-text">按当前参数，余额还够生成约 {quote.remainingCount} 张。</p>}
            {(quote?.details || []).map((line: string, i: number) => <p key={i} className="muted small-text">{line}</p>)}
            <p className="muted small-text">本地公式估算，不代表实际扣费。</p>
          </div>
        </div>
      );
      case 'img2img': return tab === 'image' ? (
        <div className="img2img-fields">
          <label className="param-label">参考图（img2img）</label>
          <div className={`ref-dropzone${refImage ? ' has-image' : ''}`}
            onDragOver={e => { e.preventDefault(); e.currentTarget.classList.add('is-drag'); }}
            onDragLeave={e => e.currentTarget.classList.remove('is-drag')}
            onDrop={e => { e.preventDefault(); e.currentTarget.classList.remove('is-drag'); onRefFiles([...e.dataTransfer.files]); }}>
            {refImage ? <img className="ref-thumb" src={`data:image/png;base64,${refImage}`} alt="参考图" /> : <span className="ref-empty">拖入图片，或选择图片</span>}
            <div className="inline-actions">
              <button type="button" className="mini" onClick={onPickRef}>{refImage ? '换一张' : '选择图片'}</button>
              {onPickHistory && <button type="button" className="mini" onClick={onPickHistory}>历史生成…</button>}
              {refImage && <button type="button" className="mini danger" onClick={onClearRef}>移除</button>}
            </div>
          </div>
          {refImage && (
            <div className="param-grid">
              <div><label className="param-label" htmlFor="p-strength">参考强度</label>
                <input id="p-strength" type="number" min={0.01} max={0.99} step={0.05} value={value.strength ?? 0.6}
                  onChange={e => onChange({ strength: Number(e.target.value) })} /></div>
              <div><label className="param-label" htmlFor="p-noise">噪声</label>
                <input id="p-noise" type="number" min={0} max={0.99} step={0.05} value={value.noise ?? 0.2}
                  onChange={e => onChange({ noise: Number(e.target.value) })} /></div>
            </div>
          )}
        </div>
      ) : <p className="muted small-text">切到「图生图」模式后显示参考图。</p>;
    }
  };

  // 生图页只有自由画布：参数按模块拆进各自窗口，这里只输出该模块的表单内容。
  return <div className="canvas-module-form">{renderModule(onlyModule)}</div>;
}
