import { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, MessageSquarePlus, PanelLeftOpen, Search, Settings2, Trash2 } from 'lucide-react';
import { confirmAction } from '../ui/Confirm';
import { Toast } from '../ui/Modal';
import { useAi } from '../../store/ai';
import { MessageStream } from './MessageStream';
import { Composer } from './Composer';
import { ProviderDialog } from './ProviderDialog';
import { PresetDialog } from './PresetDialog';
import { TaskPanel } from './TaskPanel';

// AI 工作台（S1.7）：左会话 / 中对话 / 右任务信息。
// 右栏在 <1280px 收进抽屉（CSS 控制），不挤压中间对话区；左栏可折叠成窄条。

const timeOf = (iso: string) => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay
    ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
    : date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
};

export function AiView() {
  const {
    sessions, current, providers, presets, sending, loading, notice, setNotice,
    openSession, createSession, deleteSession, switchModel
  } = useAi();
  const [collapsed, setCollapsed] = useState(false);
  const [query, setQuery] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [presetOpen, setPresetOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);

  // 提示只做一次性回执（例如「模型已删除」），两秒后自己收掉。
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 2600);
    return () => clearTimeout(timer);
  }, [notice, setNotice]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return sessions;
    return sessions.filter(item => item.title.toLowerCase().includes(keyword));
  }, [sessions, query]);

  const models = providers?.models || [];
  const currentModel = models.find(model => model.id === current?.modelId) || null;
  const provider = currentModel ? providers?.providers.find(item => item.id === currentModel.providerId) : null;
  const task = current?.task || 'chat';
  const taskLabel = ({ chat: '对话', reverse: '反推', optimize: '优化', compile: '提示词编译', propose: '修改提案', diagnose: '诊断', style: '风格', batch: '批量' } as Record<string, string>)[task] || task;
  const activePreset = presets?.presets.find(item => item.id === current?.presetId)
    || presets?.system.find(item => item.id === current?.presetId);

  return (
    <div className={`ai-view${collapsed ? ' is-collapsed' : ''}`}>
      <aside className="ai-side">
        <header className="ai-side-head">
          {!collapsed && <strong>会话</strong>}
          <span className="grow" />
          <button type="button" className="ghost small" title={collapsed ? '展开会话列表' : '收起会话列表'}
            onClick={() => setCollapsed(prev => !prev)}>
            {collapsed ? <ChevronRight size={14} /> : <ChevronLeft size={14} />}
          </button>
        </header>

        {collapsed ? (
          <div className="ai-side-rail">
            <button type="button" className="ghost small" title="新建会话" onClick={() => { void createSession(); }}>
              <MessageSquarePlus size={14} />
            </button>
            <button type="button" className="ghost small" title="展开" onClick={() => setCollapsed(false)}>
              <PanelLeftOpen size={14} />
            </button>
          </div>
        ) : (
          <>
            <div className="ai-side-actions">
              <button type="button" className="primary small" onClick={() => { void createSession(); }}>
                <MessageSquarePlus size={13} /> 新建会话
              </button>
              <button type="button" className="ghost small" title="模型与连接" onClick={() => setSettingsOpen(true)}>
                <Settings2 size={13} />
              </button>
            </div>
            <label className="ai-search">
              <Search size={12} />
              <input className="ai-field small" type="search" value={query} placeholder="搜索会话标题…"
                onChange={event => setQuery(event.target.value)} />
            </label>
            <div className="ai-side-list">
              {loading && <p className="muted small-text">正在读取会话…</p>}
              {!loading && !filtered.length && (
                <p className="muted small-text">{sessions.length ? '没有匹配的会话' : '还没有会话'}</p>
              )}
              {filtered.map(item => (
                <div className={`ai-session${current?.id === item.id ? ' is-active' : ''}`} key={item.id}
                  role="button" tabIndex={0}
                  onClick={() => { void openSession(item.id); }}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); void openSession(item.id); } }}>
                  <div className="ai-session-main">
                    <span className="ai-session-title">{item.title}</span>
                    <span className="ai-session-meta">
                      {timeOf(item.updatedAt)} · {item.messageCount} 条{item.status === 'running' ? ' · 生成中' : ''}
                    </span>
                  </div>
                  <button type="button" className="quiet xs ai-session-del" title="删除会话"
                    onClick={async (event) => {
                      event.stopPropagation();
                      const ok = await confirmAction({ title: '删除这个会话？', message: '会话记录会从本机删除，无法恢复。' });
                      if (ok) void deleteSession(item.id);
                    }}>
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </aside>

      <section className="ai-main">
        <header className="ai-head">
          <div className="ai-head-title">
            <strong>{current?.title || 'AI 创作'}</strong>
            <span className="muted small-text">
              {taskLabel}{activePreset ? ` · ${activePreset.name} v${activePreset.currentVersion}` : ''}
              {' · '}{currentModel ? `${currentModel.displayName}` : '未配置模型'}
              {provider ? ` · ${provider.name}` : ''}
            </span>
          </div>
          <button type="button" className="ghost small" onClick={() => setPresetOpen(true)} title="预设管理">预设</button>
          <select className="ai-field small ai-model-select" aria-label="切换模型"
            value={current?.modelId || ''}
            onChange={event => { void switchModel(event.target.value); }}>
            <option value="">{models.length ? '选择模型' : '还没有模型'}</option>
            {models.map(model => (
              <option key={model.id} value={model.id}>{model.displayName}</option>
            ))}
          </select>
          <button type="button" className="ghost small" onClick={() => setSettingsOpen(true)} title="服务商与模型">
            <Settings2 size={13} /> 模型与连接
          </button>
          <button type="button" className="ghost small ai-task-toggle" onClick={() => setTaskOpen(prev => !prev)} title="任务信息">
            任务
          </button>
        </header>

        <MessageStream session={current} sending={sending} />
        <Composer />
      </section>

      <aside className={`ai-task${taskOpen ? ' is-open' : ''}`}>
        <header className="ai-task-head">
          <strong>任务</strong>
          <button type="button" className="ghost small ai-task-close" onClick={() => setTaskOpen(false)}>收起</button>
        </header>
        <TaskPanel />
      </aside>

      <ProviderDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <PresetDialog open={presetOpen} onClose={() => setPresetOpen(false)} />
      <Toast message={notice} />
    </div>
  );
}
