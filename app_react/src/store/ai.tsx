// AI 页签的状态中枢：会话列表、当前会话、流式增量、发送/停止。
//
// 为什么放在 store 而不是组件里：页签切走时组件仍挂载（keep-alive），但一旦将来出现
// 「AI 页需要重挂」的情况，流式内容不能跟着组件一起丢。事件按 seq 去重、按 messageId 落位，
// 主进程还会在 500ms 间隔把会话写盘，重开也能接着看。

import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode
} from 'react';
import { getApi, type AiEvent, type AiPresetsPayload, type AiProvidersPayload } from '../lib/api';
import type { AiMessage, AiPreset, AiRef, AiSession, AiSessionMeta, AiTask } from '../../electron/lib/ai/types';

export function messageText(message: AiMessage): string {
  return (message.parts || [])
    .filter((part): part is { type: 'text'; text: string } => part?.type === 'text')
    .map(part => part.text)
    .join('');
}

type Pending = { text: string; done?: Pick<AiEvent, 'status' | 'error' | 'usage' | 'context' | 'modelId'> };

/** 事件可能比 ai:send 的返回值先到：先按 messageId 攒着，收到会话快照后再合并。 */
function mergePending(session: AiSession, pending: Map<string, Pending>): AiSession {
  if (!pending.size) return session;
  const messages = session.messages.map(message => {
    const buffered = pending.get(message.id);
    if (!buffered) return message;
    const text = messageText(message) + buffered.text;
    return {
      ...message,
      parts: [{ type: 'text' as const, text }],
      status: buffered.done?.status || message.status,
      error: buffered.done?.error || message.error,
      usage: buffered.done?.usage || message.usage,
      modelId: buffered.done?.modelId || message.modelId
    };
  });
  const lastDone = [...pending.values()].map(item => item.done).filter(Boolean).pop();
  return { ...session, messages, context: lastDone?.context || session.context };
}

/** 把一条事件应用到当前会话；返回新对象（不改原引用，React 才会重渲染）。 */
function applyEvent(session: AiSession, event: AiEvent, pending: Map<string, Pending>): AiSession {
  const index = event.messageId
    ? session.messages.findIndex(message => message.id === event.messageId)
    : -1;

  if (index < 0) {
    if (event.messageId && (event.kind === 'delta' || event.kind === 'done')) {
      const buffered = pending.get(event.messageId) || { text: '' };
      if (event.kind === 'delta') buffered.text += String(event.text || '');
      else buffered.done = { status: event.status, error: event.error, usage: event.usage || undefined, context: event.context, modelId: event.modelId };
      pending.set(event.messageId, buffered);
    }
    return session;
  }

  const messages = session.messages.slice();
  const target = { ...messages[index] };
  if (event.kind === 'delta') {
    target.parts = [{ type: 'text', text: messageText(target) + String(event.text || '') }];
  } else if (event.kind === 'done') {
    target.status = event.status || 'complete';
    target.error = event.error || undefined;
    target.usage = event.usage || target.usage;
    target.modelId = event.modelId || target.modelId;
    target.completedAt = new Date().toISOString();
  }
  messages[index] = target;
  return {
    ...session,
    messages,
    status: event.kind === 'done' ? (event.status === 'error' ? 'error' : 'idle') : session.status,
    context: event.context || session.context
  };
}

type AiStoreValue = {
  sessions: AiSessionMeta[];
  current: AiSession | null;
  providers: AiProvidersPayload | null;
  presets: AiPresetsPayload | null;
  sending: boolean;
  loading: boolean;
  error: string;
  notice: string;
  setNotice: (text: string) => void;
  refreshProviders: () => Promise<void>;
  refreshSessions: () => Promise<void>;
  refreshPresets: () => Promise<void>;
  openSession: (id: string) => Promise<void>;
  createSession: (task?: AiTask, presetId?: string) => Promise<void>;
  deleteSession: (id: string) => Promise<void>;
  switchModel: (modelId: string) => Promise<void>;
  patchSession: (patch: { task?: AiTask; presetId?: string; instruction?: string }) => Promise<void>;
  addRef: (payload: { kind: 'drop' | 'dialog'; path?: string; name?: string }) => Promise<void>;
  removeRef: (refId: string) => Promise<void>;
  send: (text: string, refIds?: string[]) => Promise<void>;
  stop: () => Promise<void>;
};

const AiStoreContext = createContext<AiStoreValue | null>(null);

export function AiStoreProvider({ children }: { children: ReactNode }) {
  const api = getApi();
  const [sessions, setSessions] = useState<AiSessionMeta[]>([]);
  const [current, setCurrent] = useState<AiSession | null>(null);
  const [providers, setProviders] = useState<AiProvidersPayload | null>(null);
  const [presets, setPresets] = useState<AiPresetsPayload | null>(null);
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const pending = useRef(new Map<string, Pending>());
  const lastSeq = useRef(new Map<string, number>());
  const currentId = useRef('');
  useEffect(() => { currentId.current = current?.id || ''; }, [current?.id]);

  /**
   * 把「早到的增量」并进快照，然后清空缓冲。
   * 必须清空：这些事件在到达时已经推进过 lastSeq，不会再被重放；
   * 若留着缓冲，下一次合并（发第二条消息 / 重新打开会话）会把同一段文字再贴一遍，
   * 表现就是「回答后半段重复」。
   */
  const consume = useCallback((session: AiSession) => {
    const merged = mergePending(session, pending.current);
    pending.current.clear();
    return merged;
  }, []);

  const refreshProviders = useCallback(async () => {
    if (!api) return;
    try { setProviders(await api.aiProviders()); } catch (err: any) { setError(String(err?.message || err)); }
  }, [api]);

  const refreshSessions = useCallback(async () => {
    if (!api) return;
    try {
      const result = await api.aiSessions();
      if (result?.ok) setSessions(result.sessions);
    } catch (err: any) { setError(String(err?.message || err)); }
  }, [api]);

  const refreshPresets = useCallback(async () => {
    if (!api) return;
    try { setPresets(await api.aiPresets()); }
    catch (err: any) { setError(String(err?.message || err)); }
  }, [api]);

  const openSession = useCallback(async (id: string) => {
    if (!api) return;
    setError('');
    try {
      const result = await api.aiSession(id);
      if (!result.ok) { setError(result.message); return; }
      setCurrent(consume(result.session));
    } catch (err: any) { setError(String(err?.message || err)); }
  }, [api, consume]);

  const createSession = useCallback(async (task?: AiTask, presetId?: string) => {
    if (!api) return;
    setError('');
    try {
      const result = await api.aiSessionNew({ modelId: providers?.routes.chat || '', task, presetId });
      if (!result.ok) { setError(result.message); return; }
      setCurrent(consume(result.session));
      await refreshSessions();
    } catch (err: any) { setError(String(err?.message || err)); }
  }, [api, consume, providers?.routes.chat, refreshSessions]);

  const deleteSession = useCallback(async (id: string) => {
    if (!api) return;
    try {
      await api.aiSessionDelete(id);
      if (currentId.current === id) setCurrent(null);
      await refreshSessions();
    } catch (err: any) { setError(String(err?.message || err)); }
  }, [api, refreshSessions]);

  const switchModel = useCallback(async (modelId: string) => {
    if (!api || !current) return;
    try {
      const result = await api.aiSessionPatch({ id: current.id, modelId });
      if (!result.ok) { setError(result.message); return; }
      setCurrent(prev => (prev && prev.id === result.session.id ? { ...prev, modelId: result.session.modelId } : prev));
      await refreshSessions();
    } catch (err: any) { setError(String(err?.message || err)); }
  }, [api, current, refreshSessions]);

  const patchSession = useCallback(async (patch: { task?: AiTask; presetId?: string; instruction?: string }) => {
    if (!api || !current) return;
    setError('');
    try {
      const result = await api.aiSessionPatch({ id: current.id, ...patch });
      if (!result.ok) { setError(result.message); return; }
      setCurrent(prev => (prev && prev.id === result.session.id ? result.session : prev));
      await refreshSessions();
    } catch (err: any) { setError(String(err?.message || err)); }
  }, [api, current, refreshSessions]);

  const addRef = useCallback(async (payload: { kind: 'drop' | 'dialog'; path?: string; name?: string }) => {
    if (!api || !current) return;
    setError('');
    try {
      const result = await api.aiRefAdd({ sessionId: current.id, ...payload });
      if (!result.ok) { setError(result.message); return; }
      setCurrent(prev => (prev && prev.id === result.session.id ? result.session : prev));
    } catch (err: any) { setError(String(err?.message || err)); }
  }, [api, current]);

  const removeRef = useCallback(async (refId: string) => {
    if (!api || !current) return;
    try {
      const result = await api.aiRefRemove({ sessionId: current.id, refId });
      if (!result.ok) { setError(result.message); return; }
      setCurrent(prev => (prev && prev.id === result.session.id ? result.session : prev));
    } catch (err: any) { setError(String(err?.message || err)); }
  }, [api, current]);

  const send = useCallback(async (text: string, refIds?: string[]) => {
    if (!api) return;
    const content = String(text || '').trim();
    if (!content) return;
    setError('');
    setSending(true);
    try {
      let target = current;
      if (!target) {
        const created = await api.aiSessionNew({ modelId: providers?.routes.chat || '' });
        if (!created.ok) { setSending(false); setError(created.message); return; }
        target = created.session;
        setCurrent(created.session);
        await refreshSessions();
      }
      const result = await api.aiSend({ sessionId: target.id, text: content, refIds });
      if (!result.ok) {
        setSending(false);
        pending.current.clear();
        setError(result.message);
        return;
      }
      setCurrent(consume(result.session));
    } catch (err: any) {
      setSending(false);
      setError(String(err?.message || err));
    }
  }, [api, consume, current, providers?.routes.chat, refreshSessions]);

  const stop = useCallback(async () => {
    if (!api || !current) return;
    try { await api.aiCancel({ sessionId: current.id }); }
    catch (err: any) { setError(String(err?.message || err)); }
  }, [api, current]);

  // 事件订阅：只挂一次；用函数式更新，避免闭包拿到旧会话。
  useEffect(() => {
    if (!api) return;
    const off = api.onAiEvent((event) => {
      const last = lastSeq.current.get(event.sessionId) || 0;
      if (event.seq <= last) return;
      lastSeq.current.set(event.sessionId, event.seq);

      setCurrent(prev => {
        if (!prev || prev.id !== event.sessionId) return prev;
        return applyEvent(prev, event, pending.current);
      });

      if (event.kind === 'done') {
        setSending(false);
        void refreshSessions();
      } else if (event.kind === 'session') {
        void refreshSessions();
      } else if (event.kind === 'trimmed') {
        const images = event.omittedImages ? `，${event.omittedImages} 张图因超出预算未发送` : '';
        setNotice(`历史较长，本次只发送最近的内容（约 ${event.used || 0} / ${event.limit || 0}）${images}`);
      }
    });
    return off;
  }, [api, refreshSessions]);

  // 首次进入：先拿服务商与模型，再列会话并打开最新的一个。
  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      await refreshProviders();
      await refreshPresets();
      if (!api) { setLoading(false); return; }
      try {
        const list = await api.aiSessions();
        if (!alive) return;
        if (list?.ok) {
          setSessions(list.sessions);
          if (list.sessions.length) {
            const first = await api.aiSession(list.sessions[0].id);
            if (alive && first.ok) setCurrent(consume(first.session));
          }
        }
      } catch (err: any) {
        if (alive) setError(String(err?.message || err));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
    // 只在挂载时跑一次；之后由 refreshSessions 维护列表。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 会话列表变化时，若当前会话被别处改过（标题、状态），刷新它的元数据但不覆盖正在流式的正文。
  const value = useMemo<AiStoreValue>(() => ({
    sessions, current, providers, presets, sending, loading, error, notice,
    setNotice, refreshProviders, refreshSessions, refreshPresets, openSession, createSession, deleteSession,
    switchModel, patchSession, addRef, removeRef, send, stop
  }), [
    sessions, current, providers, presets, sending, loading, error, notice,
    refreshProviders, refreshSessions, refreshPresets, openSession, createSession, deleteSession,
    switchModel, patchSession, addRef, removeRef, send, stop
  ]);

  return <AiStoreContext.Provider value={value}>{children}</AiStoreContext.Provider>;
}

export function useAi(): AiStoreValue {
  const value = useContext(AiStoreContext);
  if (!value) throw new Error('useAi 必须在 AiStoreProvider 内使用');
  return value;
}
