import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Loader2, Plus, Trash2, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import { confirmAction } from '../ui/Confirm';
import { Modal } from '../ui/Modal';
import { useAi } from '../../store/ai';
import type { AiCaps, AiModel } from '../../../electron/lib/ai/types';

// 服务商与模型管理（S1.8）。放在 AI 页里的弹窗，不进「设置」——设置弹窗只管外观与关于。
// 两条硬约束：1) Key 只写不读，输入框空白 = 不改动已保存的 Key；2) 加密不可用时禁止保存并说明原因。

const EMPTY_PROVIDER = { id: '', name: '', baseUrl: '', key: '', enabled: true };
const EMPTY_MODEL = {
  id: '', providerId: '', modelId: '', displayName: '',
  contextWindow: '', maxOutputTokens: '',
  caps: { text: true, vision: false, tools: false, json: false, stream: true, reasoning: false } as AiCaps,
  temperature: '', topP: '', reasoningEffort: '' as '' | 'low' | 'medium' | 'high'
};

export function ProviderDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const api = getApi();
  const { providers, refreshProviders, refreshSessions, setNotice } = useAi();
  const [tab, setTab] = useState<'provider' | 'model'>('provider');
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [providerForm, setProviderForm] = useState({ ...EMPTY_PROVIDER });
  const [modelForm, setModelForm] = useState({ ...EMPTY_MODEL });

  const encryption = providers?.encryption.available !== false;
  const list = providers?.providers || [];
  const models = providers?.models || [];

  // 打开时默认停在「有问题的那一页」：一个服务商都没有就先配服务商。
  useEffect(() => {
    if (!open) return;
    setMessage(null);
    setTab(list.length ? 'model' : 'provider');
    if (models.length && !modelForm.providerId) setModelForm(prev => ({ ...prev, providerId: models[0].providerId }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const providerName = useMemo(() => {
    const map = new Map<string, string>();
    for (const provider of list) map.set(provider.id, provider.name);
    return map;
  }, [list]);

  const modelLabel = useMemo(() => {
    const map = new Map<string, string>();
    for (const model of models) map.set(model.id, `${model.displayName}（${model.modelId}）`);
    return map;
  }, [models]);

  const startEditProvider = (id: string) => {
    const hit = list.find(item => item.id === id);
    if (!hit) return;
    setTab('provider');
    setProviderForm({ id: hit.id, name: hit.name, baseUrl: hit.baseUrl, key: '', enabled: hit.enabled });
    setMessage(null);
  };

  const saveProvider = async () => {
    if (!api) return;
    setBusy('provider');
    setMessage(null);
    try {
      const result = await api.aiProviderSave({
        id: providerForm.id || undefined,
        name: providerForm.name,
        baseUrl: providerForm.baseUrl,
        protocol: 'openai-compatible',
        key: providerForm.key.trim() || undefined,
        enabled: providerForm.enabled
      });
      if (!result.ok) { setMessage({ kind: 'error', text: result.message }); return; }
      setProviderForm({ ...EMPTY_PROVIDER });
      await refreshProviders();
      setMessage({ kind: 'ok', text: '服务商已保存' });
    } finally { setBusy(''); }
  };

  const testProvider = async (id: string) => {
    if (!api) return;
    setBusy(id);
    setMessage(null);
    try {
      const result = await api.aiProviderTest({ providerId: id });
      await refreshProviders();
      setMessage({
        kind: result.ok ? 'ok' : 'error',
        text: result.ok
          ? `${result.message}${result.models?.length ? `：${result.models.slice(0, 6).join('、')}${result.models.length > 6 ? ' …' : ''}` : ''}`
          : result.message
      });
    } finally { setBusy(''); }
  };

  const removeProvider = async (id: string) => {
    if (!api) return;
    const ok = await confirmAction({ title: '删除这个服务商？', message: '它的模型与默认路由会一起移除，已有的会话不受影响。' });
    if (!ok) return;
    const result = await api.aiProviderDelete(id);
    if (!result.ok) { setMessage({ kind: 'error', text: result.message }); return; }
    await refreshProviders();
    setMessage({ kind: 'ok', text: '已删除' });
  };

  const startEditModel = (model: AiModel) => {
    setTab('model');
    setModelForm({
      id: model.id,
      providerId: model.providerId,
      modelId: model.modelId,
      displayName: model.displayName,
      contextWindow: String(model.contextWindow),
      maxOutputTokens: String(model.maxOutputTokens),
      caps: { ...model.caps },
      temperature: model.params.temperature == null ? '' : String(model.params.temperature),
      topP: model.params.topP == null ? '' : String(model.params.topP),
      reasoningEffort: (model.params.reasoningEffort || '') as '' | 'low' | 'medium' | 'high'
    });
    setMessage(null);
  };

  const saveModel = async () => {
    if (!api) return;
    setBusy('model');
    setMessage(null);
    try {
      const result = await api.aiModelSave({
        id: modelForm.id || undefined,
        providerId: modelForm.providerId,
        modelId: modelForm.modelId,
        displayName: modelForm.displayName || undefined,
        contextWindow: modelForm.contextWindow ? Number(modelForm.contextWindow) : undefined,
        maxOutputTokens: modelForm.maxOutputTokens ? Number(modelForm.maxOutputTokens) : undefined,
        caps: modelForm.caps,
        capsSource: 'manual',
        params: {
          temperature: modelForm.temperature === '' ? null : Number(modelForm.temperature),
          topP: modelForm.topP === '' ? null : Number(modelForm.topP),
          reasoningEffort: modelForm.reasoningEffort || null
        }
      });
      if (!result.ok) { setMessage({ kind: 'error', text: result.message }); return; }
      setModelForm({ ...EMPTY_MODEL, providerId: modelForm.providerId });
      await refreshProviders();
      await refreshSessions();
      setMessage({ kind: 'ok', text: '模型已保存' });
    } finally { setBusy(''); }
  };

  const removeModel = async (id: string) => {
    if (!api) return;
    const ok = await confirmAction({ title: '删除这个模型？', message: '如果它是默认聊天模型，默认会清空，需要重新选一个。' });
    if (!ok) return;
    const result = await api.aiModelDelete(id);
    if (!result.ok) { setMessage({ kind: 'error', text: result.message }); return; }
    await refreshProviders();
    await refreshSessions();
    setNotice('模型已删除');
  };

  const setDefaultModel = async (modelId: string) => {
    if (!api) return;
    const result = await api.aiRouteSave({ chat: modelId });
    if (!result.ok) { setMessage({ kind: 'error', text: result.message }); return; }
    await refreshProviders();
  };

  return (
    <Modal open={open} size="lg" title="模型与连接" subtitle="服务商、模型能力与默认聊天模型" onClose={onClose}
      footer={<button type="button" className="primary" onClick={onClose}>完成</button>}>
      {!encryption && (
        <p className="ai-warn"><AlertTriangle size={13} /> 这台机器上系统安全存储不可用，保存 API Key 会失败——请先确认系统钥匙串 / 凭据管理器可用。</p>
      )}

      <div className="settings-tabs" role="tablist" aria-label="模型与连接">
        <button type="button" role="tab" aria-selected={tab === 'provider'} className={tab === 'provider' ? 'is-active' : ''}
          onClick={() => setTab('provider')}>服务商</button>
        <button type="button" role="tab" aria-selected={tab === 'model'} className={tab === 'model' ? 'is-active' : ''}
          onClick={() => setTab('model')}>模型</button>
      </div>

      {message && (
        <p className={`ai-tip${message.kind === 'error' ? ' is-error' : ''}`}>
          {message.kind === 'error' ? <X size={12} /> : <Check size={12} />} {message.text}
        </p>
      )}

      {tab === 'provider' ? (
        <section className="ai-panel">
          <div className="ai-list">
            {!list.length && <p className="muted small-text">还没有服务商。下面填一个 OpenAI 兼容接口即可（DeepSeek、OpenRouter、本地 Ollama / LM Studio 都算）。</p>}
            {list.map(provider => (
              <div className="ai-row" key={provider.id}>
                <div className="ai-row-main">
                  <strong>{provider.name}</strong>
                  <span className="muted small-text">{provider.baseUrl}</span>
                </div>
                <span className={`ai-badge${provider.hasKey ? '' : ' is-quiet'}`}>
                  {provider.hasKey ? `Key …${provider.keyTail}` : '未配置 Key'}
                </span>
                {provider.lastTest && (
                  <span className={`ai-badge${provider.lastTest.ok ? ' is-ok' : ' is-error'}`} title={provider.lastTest.message}>
                    {provider.lastTest.ok ? '连接正常' : '连接失败'}
                  </span>
                )}
                <button type="button" className="ghost small" disabled={busy === provider.id} onClick={() => { void testProvider(provider.id); }}>
                  {busy === provider.id ? <Loader2 size={12} className="ai-spin" /> : null} 测试
                </button>
                <button type="button" className="ghost small" onClick={() => startEditProvider(provider.id)}>编辑</button>
                <button type="button" className="ghost small" onClick={() => { void removeProvider(provider.id); }}><Trash2 size={12} /></button>
              </div>
            ))}
          </div>

          <h3 className="ai-form-title">{providerForm.id ? '编辑服务商' : '添加服务商'}</h3>
          <div className="ai-form">
            <label>
              <span>名称</span>
              <input className="ai-field" value={providerForm.name} placeholder="DeepSeek / 本地中转"
                onChange={event => setProviderForm(prev => ({ ...prev, name: event.target.value }))} />
            </label>
            <label>
              <span>Base URL</span>
              <input className="ai-field" value={providerForm.baseUrl} placeholder="https://api.deepseek.com 或 http://127.0.0.1:11434/v1"
                onChange={event => setProviderForm(prev => ({ ...prev, baseUrl: event.target.value }))} />
            </label>
            <label>
              <span>API Key {providerForm.id ? '（留空表示不改）' : ''}</span>
              <input className="ai-field" type="password" autoComplete="off" value={providerForm.key}
                placeholder={providerForm.id ? '不填就沿用已保存的 Key' : 'sk-…'}
                onChange={event => setProviderForm(prev => ({ ...prev, key: event.target.value }))} />
            </label>
            <label className="ai-check">
              <input type="checkbox" checked={providerForm.enabled}
                onChange={event => setProviderForm(prev => ({ ...prev, enabled: event.target.checked }))} />
              <span>启用</span>
            </label>
          </div>
          <div className="ai-form-actions">
            <button type="button" className="primary" disabled={busy === 'provider'} onClick={() => { void saveProvider(); }}>
              {busy === 'provider' ? <Loader2 size={12} className="ai-spin" /> : <Plus size={12} />} 保存服务商
            </button>
            {providerForm.id && (
              <button type="button" className="ghost small" onClick={() => setProviderForm({ ...EMPTY_PROVIDER })}>取消编辑</button>
            )}
          </div>
          <p className="muted small-text">协议固定为 OpenAI 兼容（阶段 1 唯一实现）。NovelAI Token 仍按旧版明文存在 <code>settings.json</code>，与本页的加密存储是两条路径。</p>
        </section>
      ) : (
        <section className="ai-panel">
          <h3 className="ai-form-title">默认聊天模型</h3>
          <select className="ai-field" value={providers?.routes.chat || ''} onChange={event => { void setDefaultModel(event.target.value); }}>
            <option value="">未选择</option>
            {models.map(model => <option key={model.id} value={model.id}>{modelLabel.get(model.id)}</option>)}
          </select>

          <div className="ai-list">
            {!models.length && <p className="muted small-text">还没有模型。一个服务商可以挂多个模型。</p>}
            {models.map(model => (
              <div className="ai-row" key={model.id}>
                <div className="ai-row-main">
                  <strong>{model.displayName}</strong>
                  <span className="muted small-text">{model.modelId} · {providerName.get(model.providerId) || '服务商已删除'}</span>
                </div>
                <span className="ai-badge">{Math.round(model.contextWindow / 1000)}k 上下文</span>
                {model.caps.vision && <span className="ai-badge is-ok">视觉</span>}
                {!model.caps.vision && <span className="ai-badge is-quiet">纯文本</span>}
                <button type="button" className="ghost small" onClick={() => startEditModel(model)}>编辑</button>
                <button type="button" className="ghost small" onClick={() => { void removeModel(model.id); }}><Trash2 size={12} /></button>
              </div>
            ))}
          </div>

          <h3 className="ai-form-title">{modelForm.id ? '编辑模型' : '添加模型'}</h3>
          <div className="ai-form">
            <label>
              <span>所属服务商</span>
              <select className="ai-field" value={modelForm.providerId}
                onChange={event => setModelForm(prev => ({ ...prev, providerId: event.target.value }))}>
                <option value="">请选择</option>
                {list.map(provider => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
              </select>
            </label>
            <label>
              <span>Model ID</span>
              <input className="ai-field" value={modelForm.modelId} placeholder="deepseek-chat"
                onChange={event => setModelForm(prev => ({ ...prev, modelId: event.target.value }))} />
            </label>
            <label>
              <span>显示名称</span>
              <input className="ai-field" value={modelForm.displayName} placeholder="留空就用 Model ID"
                onChange={event => setModelForm(prev => ({ ...prev, displayName: event.target.value }))} />
            </label>
            <label>
              <span>上下文窗口</span>
              <input className="ai-field" value={modelForm.contextWindow} placeholder="128000"
                onChange={event => setModelForm(prev => ({ ...prev, contextWindow: event.target.value }))} />
            </label>
            <label>
              <span>最大输出</span>
              <input className="ai-field" value={modelForm.maxOutputTokens} placeholder="8192"
                onChange={event => setModelForm(prev => ({ ...prev, maxOutputTokens: event.target.value }))} />
            </label>
            <label>
              <span>Temperature</span>
              <input className="ai-field" value={modelForm.temperature} placeholder="留空 = 不发送"
                onChange={event => setModelForm(prev => ({ ...prev, temperature: event.target.value }))} />
            </label>
            <label>
              <span>Top P</span>
              <input className="ai-field" value={modelForm.topP} placeholder="留空 = 不发送"
                onChange={event => setModelForm(prev => ({ ...prev, topP: event.target.value }))} />
            </label>
            <label>
              <span>推理强度</span>
              <select className="ai-field" value={modelForm.reasoningEffort}
                onChange={event => setModelForm(prev => ({ ...prev, reasoningEffort: event.target.value as any }))}>
                <option value="">不发送</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
              </select>
            </label>
          </div>

          <div className="ai-caps">
            {([
              ['vision', '视觉输入'], ['tools', '工具调用'], ['json', 'JSON 输出'],
              ['stream', '流式'], ['reasoning', '推理参数']
            ] as Array<[keyof AiCaps, string]>).map(([key, label]) => (
              <label className="ai-check" key={key}>
                <input type="checkbox" checked={modelForm.caps[key]}
                  onChange={event => setModelForm(prev => ({ ...prev, caps: { ...prev.caps, [key]: event.target.checked } }))} />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <p className="muted small-text">能力由你标注：不勾「视觉输入」的模型不会收到图片（阶段 3 才有图片通道）。系统只会在真实请求失败后提示，不会自己烧钱探测。</p>

          <div className="ai-form-actions">
            <button type="button" className="primary" disabled={busy === 'model'} onClick={() => { void saveModel(); }}>
              {busy === 'model' ? <Loader2 size={12} className="ai-spin" /> : <Plus size={12} />} 保存模型
            </button>
            {modelForm.id && (
              <button type="button" className="ghost small" onClick={() => setModelForm({ ...EMPTY_MODEL, providerId: modelForm.providerId })}>取消编辑</button>
            )}
          </div>
        </section>
      )}
    </Modal>
  );
}
