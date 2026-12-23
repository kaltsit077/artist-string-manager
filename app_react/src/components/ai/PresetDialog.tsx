import { useEffect, useMemo, useState } from 'react';
import { Copy, Loader2, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import { confirmAction } from '../ui/Confirm';
import { Modal } from '../ui/Modal';
import { NumberInput } from '../ui/NumberInput';
import { useAi } from '../../store/ai';
import type { AiPreset, AiPresetOutput, AiPresetSections, AiTask } from '../../../electron/lib/ai/types';

// 预设编辑器（S2.7）：结构化九区块 / 高级全文 / 版本历史三档。系统预设只读、可克隆。
// 两道锁：结构化只改 sections 字段；高级全文只改 override；都不做反向拆解。

const SECTIONS: Array<{ key: keyof AiPresetSections; label: string }> = [
  { key: 'role', label: '角色' }, { key: 'goal', label: '目标' }, { key: 'procedure', label: '步骤' },
  { key: 'depth', label: '深度' }, { key: 'output', label: '输出' }, { key: 'syntax', label: '语法' },
  { key: 'habits', label: '习惯' }, { key: 'vision', label: '视觉' }, { key: 'constraints', label: '约束' }
];

const TASK_LABEL: Record<AiTask, string> = {
  chat: '创作对话', reverse: '图片反推', optimize: '提示词优化', compile: '提示词编译', propose: '修改提案',
  diagnose: '诊断', style: '风格', batch: '批量'
};

const EMPTY_OUTPUT: AiPresetOutput = { language: 'auto', format: 'prose', maxTags: null, includeExplanation: false };

type EditorMode = 'list' | 'edit';

export function PresetDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const api = getApi();
  const { presets, refreshPresets, setNotice, patchSession, refreshProviders } = useAi();
  const [mode, setMode] = useState<EditorMode>('list');
  const [editId, setEditId] = useState('');
  const [editTask, setEditTask] = useState<AiTask>('chat');
  const [name, setName] = useState('');
  const [sections, setSections] = useState<AiPresetSections>({});
  const [override, setOverride] = useState('');
  const [output, setOutput] = useState<AiPresetOutput>(EMPTY_OUTPUT);
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState(false);

  const system = presets?.system || [];
  const user = presets?.presets || [];
  const editing: AiPreset | null = useMemo(() => {
    if (!editId) return null;
    return system.find(p => p.id === editId) || user.find(p => p.id === editId) || null;
  }, [editId, system, user]);
  const isSystem = Boolean(editing?.system);

  useEffect(() => {
    if (!open) return;
    setMode('list');
    setEditId('');
    void refreshPresets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const loadForEdit = (preset: AiPreset) => {
    setEditId(preset.id);
    setEditTask(preset.task);
    setName(preset.name);
    setSections({ ...preset.sections });
    setOverride(preset.override);
    setOutput({ ...preset.output });
    setAdvanced(Boolean(preset.override.trim()));
    setMode('edit');
  };

  const startNew = () => {
    setEditId('');
    setEditTask('chat');
    setName('');
    setSections({});
    setOverride('');
    setOutput(EMPTY_OUTPUT);
    setAdvanced(false);
    setMode('edit');
  };

  const clone = async (preset: AiPreset) => {
    if (!api) return;
    setBusy(true);
    try {
      const result = await api.aiPresetClone({ fromId: preset.id });
      if (!result.ok) { setNotice(result.message); return; }
      await refreshPresets();
      loadForEdit(result.preset);
      setNotice(`已克隆为「${result.preset.name}」`);
    } finally { setBusy(false); }
  };

  const save = async () => {
    if (!api || isSystem) return;
    setBusy(true);
    try {
      const result = await api.aiPresetSave({
        id: editId || undefined,
        name: name.trim(),
        task: editTask,
        sections: advanced ? {} : sections,
        override: advanced ? override : '',
        output
      });
      if (!result.ok) { setNotice(result.message); return; }
      await refreshPresets();
      await refreshProviders();
      setEditId(result.preset.id);
      setNotice(`预设已保存为 v${result.preset.currentVersion}`);
    } finally { setBusy(false); }
  };

  const remove = async (preset: AiPreset) => {
    if (!api) return;
    const ok = await confirmAction({ title: '删除这个预设？', message: `「${preset.name}」会从本机删除，无法恢复。` });
    if (!ok) return;
    const result = await api.aiPresetDelete(preset.id);
    if (!result.ok) { setNotice(result.message); return; }
    await refreshPresets();
    if (editId === preset.id) setMode('list');
  };

  const restore = async (version: number) => {
    if (!api || !editId || isSystem) return;
    const result = await api.aiPresetRestore({ id: editId, version });
    if (!result.ok) { setNotice(result.message); return; }
    await refreshPresets();
    loadForEdit(result.preset);
    setNotice(`已按 v${version} 生成新版本 v${result.preset.currentVersion}`);
  };

  const usePreset = async (preset: AiPreset) => {
    await patchSession({ task: preset.task, presetId: preset.id });
    setNotice(`已切换预设：${preset.name}`);
    onClose();
  };

  const renderRow = (preset: AiPreset) => (
    <div className="ai-row" key={preset.id}>
      <div className="ai-row-main">
        <strong>{preset.name}</strong>
        <span className="muted small-text">{TASK_LABEL[preset.task]} · v{preset.currentVersion}</span>
      </div>
      <button type="button" className="ghost xs" onClick={() => { void usePreset(preset); }}>使用</button>
      {preset.system ? (
        <button type="button" className="ghost xs" disabled={busy} onClick={() => { void clone(preset); }} title="克隆后可编辑">
          <Copy size={12} /> 克隆
        </button>
      ) : (
        <>
          <button type="button" className="ghost xs" onClick={() => loadForEdit(preset)}>编辑</button>
          <button type="button" className="ghost xs" disabled={busy} onClick={() => { void remove(preset); }}><Trash2 size={12} /></button>
        </>
      )}
    </div>
  );

  return (
    <Modal open={open} onClose={onClose} title="预设" size="wide">
      {mode === 'list' ? (
        <div className="ai-panel">
          <div className="ai-form-actions">
            <button type="button" className="primary" onClick={startNew}><Plus size={12} /> 新建预设</button>
          </div>
          <h3 className="ai-form-title">系统预设（只读）</h3>
          <div className="ai-list">{system.map(renderRow)}</div>
          <h3 className="ai-form-title">我的预设</h3>
          <div className="ai-list">
            {!user.length && <p className="muted small-text">还没有自定义预设。克隆一个系统预设再改，最省事。</p>}
            {user.map(renderRow)}
          </div>
        </div>
      ) : (
        <div className="ai-panel">
          <div className="ai-form">
            <label><span>名称</span><input className="ai-field" value={name} disabled={isSystem}
              onChange={event => setName(event.target.value)} /></label>
            <label><span>任务</span><select className="ai-field" value={editTask} disabled={isSystem}
              onChange={event => setEditTask(event.target.value as AiTask)}>
              {(['chat', 'reverse', 'optimize', 'compile', 'propose'] as AiTask[]).map(task => (
                <option key={task} value={task}>{TASK_LABEL[task]}</option>
              ))}
            </select></label>
          </div>

          {isSystem && (
            <p className="ai-warn">系统预设随包只读，改不了；点「克隆」得到自己的副本后再编辑。</p>
          )}

          <div className="settings-tabs" role="tablist" aria-label="编辑方式">
            <button type="button" role="tab" aria-selected={!advanced} className={!advanced ? 'is-active' : ''}
              onClick={() => setAdvanced(false)}>结构化九块</button>
            <button type="button" role="tab" aria-selected={advanced} className={advanced ? 'is-active' : ''}
              onClick={() => setAdvanced(true)}>高级全文</button>
          </div>

          {advanced ? (
            <>
              <p className="muted small-text">这里编辑的是拼装后的全文，保存后不会再拆回九块；角色设定将整段使用这份文本。</p>
              <textarea className="ai-field" rows={12} disabled={isSystem} value={override}
                placeholder="直接写完整的角色设定全文…"
                onChange={event => setOverride(event.target.value)} />
            </>
          ) : (
            <div className="ai-form">
              {SECTIONS.map(({ key, label }) => (
                <label key={key}><span>{label}</span>
                  <textarea className="ai-field" rows={2} disabled={isSystem} value={sections[key] || ''}
                    onChange={event => setSections(prev => ({ ...prev, [key]: event.target.value }))} />
                </label>
              ))}
            </div>
          )}

          <h3 className="ai-form-title">输出结构</h3>
          <div className="ai-form">
            <label><span>语言</span><select className="ai-field" value={output.language} disabled={isSystem}
              onChange={e => setOutput(prev => ({ ...prev, language: e.target.value as AiPresetOutput['language'] }))}>
              <option value="auto">跟随输入</option><option value="zh">中文</option><option value="en">英文</option>
            </select></label>
            <label><span>形态</span><select className="ai-field" value={output.format} disabled={isSystem}
              onChange={e => setOutput(prev => ({ ...prev, format: e.target.value as AiPresetOutput['format'] }))}>
              <option value="prose">散文 / 建议</option><option value="tags">一行词条</option><option value="blocks">分段</option><option value="json">JSON 结构</option>
            </select></label>
            <label><span>词条上限</span><NumberInput<number | null> className="ai-field" min={1} max={200} disabled={isSystem}
              value={output.maxTags ?? null} placeholder="不限制" emptyValue={null}
              onChange={maxTags => setOutput(prev => ({ ...prev, maxTags }))} /></label>
            <label className="ai-check"><input type="checkbox" checked={output.includeExplanation} disabled={isSystem}
              onChange={e => setOutput(prev => ({ ...prev, includeExplanation: e.target.checked }))} /><span>附解释</span></label>
          </div>

          {editing && editing.versions.length > 0 && (
            <>
              <h3 className="ai-form-title">版本历史</h3>
              <div className="ai-list">
                {[...editing.versions].reverse().map(version => (
                  <div className="ai-row" key={version.version}>
                    <span className="muted small-text">v{version.version} · {version.at.slice(0, 16).replace('T', ' ')}</span>
                    <span className="grow" />
                    <button type="button" className="ghost xs" disabled={isSystem}
                      onClick={() => { void restore(version.version); }} title="按这个版本生成新版本">
                      <RotateCcw size={12} /> 回滚
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}

          <div className="ai-form-actions">
            {!isSystem && (
              <button type="button" className="primary" disabled={busy || !name.trim()}
                onClick={() => { void save(); }}>
                {busy ? <Loader2 size={12} className="ai-spin" /> : <Plus size={12} />} 保存新版本
              </button>
            )}
            {isSystem && <button type="button" className="primary" disabled={busy} onClick={() => { void clone(editing!); }}>
              <Copy size={12} /> 克隆后编辑
            </button>}
            <button type="button" className="ghost small" onClick={() => setMode('list')}><X size={12} /> 返回列表</button>
          </div>
        </div>
      )}
    </Modal>
  );
}
