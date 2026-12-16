import { useEffect, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { getApi } from '../../lib/api';
import { useAi } from '../../store/ai';
import type { AiRoutes, AiTask } from '../../../electron/lib/ai/types';

// 右栏任务面板（S2.8）：任务与模型路由、输出形态、临时指令、上下文用量、引用清单。
// 只改当前会话的白名单字段，不另建数据结构；输出形态属于预设，在「预设」页签改。

const TASKS: Array<{ id: AiTask; label: string; ready: boolean; hint?: string }> = [
  { id: 'chat', label: '创作对话', ready: true },
  { id: 'reverse', label: '图片反推', ready: true },
  { id: 'optimize', label: '提示词优化', ready: true },
  { id: 'compile', label: '提示词编译', ready: true },
  { id: 'propose', label: '修改提案', ready: true },
  { id: 'diagnose', label: '诊断', ready: false, hint: '阶段 5' },
  { id: 'style', label: '风格', ready: false, hint: '阶段 5' },
  { id: 'batch', label: '批量', ready: false, hint: '阶段 6' }
];

export function TaskPanel() {
  const { current, providers, presets, sending, patchSession, refreshProviders, setNotice } = useAi();
  const [instruction, setInstruction] = useState('');

  useEffect(() => { setInstruction(current?.instruction || ''); }, [current?.id, current?.instruction]);

  const models = providers?.models || [];
  const routes: AiRoutes = providers?.routes || { chat: '' };
  const task = current?.task || 'chat';
  const currentPreset = presets?.presets.find(p => p.id === current?.presetId)
    || presets?.system.find(p => p.id === current?.presetId)
    || presets?.system.find(p => p.task === task)
    || null;
  const context = current?.context;
  const percent = context && context.limit > 0 ? Math.min(100, Math.round((context.used / context.limit) * 100)) : 0;
  const tight = percent >= 80;
  const visionModel = models.find(m => m.id === current?.modelId)?.caps.vision;

  const switchTask = (next: AiTask) => {
    if (!current || sending || next === task) return;
    void patchSession({ task: next });
  };

  return (
    <div className="ai-task-body">
      <dl className="ai-facts">
        <dt>任务</dt><dd>{TASKS.find(item => item.id === task)?.label || '创作对话'}</dd>
        <dt>预设</dt><dd>{currentPreset ? `${currentPreset.name} v${currentPreset.currentVersion}` : '系统默认'}</dd>
        <dt>能力</dt><dd>{visionModel ? '文本 + 视觉' : '仅文本'}</dd>
      </dl>

      <label className="ai-field-block">
        <span>任务模式</span>
        <select className="ai-field small" value={task} disabled={sending}
          onChange={event => switchTask(event.target.value as AiTask)}>
          {TASKS.map(item => (
            <option key={item.id} value={item.id} disabled={!item.ready}>
              {item.label}{item.hint ? `（${item.hint}）` : ''}
            </option>
          ))}
        </select>
      </label>

      <label className="ai-field-block">
        <span>反推模型（全局路由）</span>
        <select className="ai-field small" value={String((routes as any).reverse || '')}
          onChange={event => {
            const api = getApi();
            if (!api) return;
            void api.aiRouteSave({ ...routes, reverse: event.target.value }).then(result => {
              if (!result.ok) setNotice(result.message);
              else void refreshProviders();
            });
          }}>
          <option value="">{routes.chat ? `回落：${models.find(m => m.id === routes.chat)?.displayName || routes.chat}` : '未设置'}</option>
          {models.map(model => (
            <option key={model.id} value={model.id} disabled={!model.caps.vision}>
              {model.displayName}{model.caps.vision ? '' : '（无视觉）'}
            </option>
          ))}
        </select>
        <small className="muted small-text">无视觉能力的模型不能设为反推；保存时主进程还会再校验一次。</small>
      </label>

      <label className="ai-field-block">
        <span>编译模型（全局路由）</span>
        <select className="ai-field small" value={String(routes.compile || '')}
          onChange={event => {
            const api = getApi();
            if (!api) return;
            void api.aiRouteSave({ ...routes, compile: event.target.value }).then(result => {
              if (!result.ok) setNotice(result.message);
              else void refreshProviders();
            });
          }}>
          <option value="">{routes.chat ? `回落：${models.find(m => m.id === routes.chat)?.displayName || routes.chat}` : '未设置'}</option>
          {models.map(model => (
            <option key={model.id} value={model.id}>{model.displayName}</option>
          ))}
        </select>
        <small className="muted small-text">不选则回落对话路由的模型；编译会把当前分段、画师串候选与词库只读带给模型。</small>
      </label>

      <label className="ai-field-block">
        <span>提案模型（全局路由）</span>
        <select className="ai-field small" value={String(routes.propose || '')}
          onChange={event => {
            const api = getApi();
            if (!api) return;
            void api.aiRouteSave({ ...routes, propose: event.target.value }).then(result => {
              if (!result.ok) setNotice(result.message);
              else void refreshProviders();
            });
          }}>
          <option value="">{routes.chat ? `回落：${models.find(m => m.id === routes.chat)?.displayName || routes.chat}` : '未设置'}</option>
          {models.map(model => (
            <option key={model.id} value={model.id}>{model.displayName}</option>
          ))}
        </select>
        <small className="muted small-text">修改提案会只读带上当前分段、参数与词库；写回要你在提案卡上点「应用」，模型自己改不了数据。</small>
      </label>

      <label className="ai-field-block">
        <span>输出形态（改预设）</span>
        <input className="ai-field small" readOnly value={currentPreset
          ? `${currentPreset.output.language} · ${currentPreset.output.format}${currentPreset.output.maxTags ? ` · ≤${currentPreset.output.maxTags}` : ''}`
          : '—'} />
        <small className="muted small-text">输出属预设，在「模型与连接 → 预设」页签修改。</small>
      </label>

      <label className="ai-field-block">
        <span>本轮临时指令</span>
        <textarea className="ai-field" rows={3} value={instruction} placeholder="例：这次重点看构图，别管画质。"
          onChange={event => setInstruction(event.target.value)} />
      </label>
      <button type="button" className="ghost small" disabled={sending || instruction === (current?.instruction || '')}
        onClick={() => { void patchSession({ instruction }); }}>
        应用临时指令
      </button>
      <p className="muted small-text">临时指令放在系统提示词末尾，覆盖同类要求；不写进聊天历史。</p>

      <div className={`ai-context${tight ? ' is-danger' : ''}`}>
        <div className="ai-context-head"><span>上下文</span><span>{percent}%</span></div>
        <div className="ai-context-bar"><i style={{ width: `${percent}%` }} /></div>
        {context && context.limit ? (
          <>
            <p className="muted small-text ai-context-nums">{context.used} / {context.limit}</p>
            <p className="muted small-text">本地估算 · 预算取窗口 60%{context.omittedImages ? ` · 本轮略过 ${context.omittedImages} 张图` : ''}</p>
          </>
        ) : <p className="muted small-text">还没有用量数据</p>}
      </div>

      <div className="ai-ref-list">
        <strong>引用清单</strong>
        {!(current?.refs || []).length && <p className="muted small-text">还没有引用图片。</p>}
        {(current?.refs || []).map(ref => (
          <div className="ai-ref-row" key={ref.id}>
            <span className="ai-ref-name">{ref.label}</span>
            <span className="muted small-text">{ref.width}×{ref.height}</span>
          </div>
        ))}
      </div>

      {task === 'reverse' && !(current?.refs || []).length && (
        <p className="ai-warn"><AlertTriangle size={13} /> 图片反推需要先加一张图，否则发送按钮不可用。</p>
      )}
    </div>
  );
}
