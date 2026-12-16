// 会话与消息的读写。数据只在 data/ai/sessions/<id>.json，一个会话一个文件（整包回写单个文件，
// 不写「全量会话表」——那会在每次流式合并时重写所有会话）。
//
// 本文件不 import fs：落盘一律交给 AiStore，便于单测与「损坏不覆盖」的统一处理。

import { normalizeTask } from './presets';
import type { AiActionReceipt, AiMessage, AiProposalRecord, AiRef, AiSession, AiSessionMeta } from './types';
import type { AiStore } from './store';

const FILE_VERSION = 1;
const MAX_TITLE = 40;
const MAX_MESSAGES = 400;
const MAX_TOTAL_CHARS = 2_000_000;

let seq = 0;
function uniqueId(prefix: string): string {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq.toString(36)}${Math.random().toString(36).slice(2, 4)}`;
}

export function newMessageId(): string {
  return uniqueId('msg');
}

export function newSessionId(): string {
  return uniqueId('cs');
}

/** 标题取第一句：去掉换行与多余空白，超长截断。空内容给「新会话」。 */
export function createTitle(text: unknown): string {
  const oneLine = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!oneLine) return '新会话';
  return oneLine.length > MAX_TITLE ? `${oneLine.slice(0, MAX_TITLE)}…` : oneLine;
}

export function newSession(modelId = '', title = '新会话', task: AiSession['task'] = 'chat', presetId = ''): AiSession {
  const now = new Date().toISOString();
  return {
    id: newSessionId(),
    title: createTitle(title),
    createdAt: now,
    updatedAt: now,
    modelId: String(modelId ?? ''),
    task,
    ...(presetId ? { presetId } : {}),
    refs: [],
    instruction: '',
    messages: [],
    context: { used: 0, limit: 0, estimated: true },
    status: 'idle',
    revision: 0
  };
}

export function newMessage(role: AiMessage['role'], text: string): AiMessage {
  return {
    id: newMessageId(),
    role,
    parts: [{ type: 'text', text }],
    status: role === 'assistant' ? 'streaming' : 'complete',
    createdAt: new Date().toISOString()
  };
}

/** 磁盘数据 -> 内存结构；任何字段缺失都补默认值，不因为一条脏数据让整个列表打不开。 */
export function normalizeSession(raw: any): AiSession | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id ?? '').trim();
  if (!id) return null;
  const messages: AiMessage[] = Array.isArray(raw.messages)
    ? raw.messages.filter((m: any) => m && typeof m === 'object').map((m: any) => ({
      id: String(m.id ?? newMessageId()),
      role: m.role === 'assistant' || m.role === 'system' ? m.role : 'user',
      parts: Array.isArray(m.parts)
        ? m.parts.filter((p: any) => p && typeof p === 'object').map((p: any) => (
          p.type === 'image' ? { type: 'image' as const, refId: String(p.refId ?? '') }
            : p.type === 'tool' ? { type: 'tool' as const, callId: String(p.callId ?? ''), name: String(p.name ?? ''), status: p.status === 'ok' || p.status === 'error' ? p.status : 'pending' as const, output: p.output == null ? undefined : String(p.output) }
              : { type: 'text' as const, text: String(p.text ?? '') }
        ))
        : [{ type: 'text' as const, text: String(m.content ?? '') }],
      status: m.status === 'streaming' || m.status === 'error' || m.status === 'aborted' ? m.status : 'complete',
      error: m.error == null ? undefined : String(m.error),
      usage: m.usage && typeof m.usage === 'object'
        ? { input: Number(m.usage.input) || 0, output: Number(m.usage.output) || 0, estimated: Boolean(m.usage.estimated) }
        : undefined,
      modelId: m.modelId == null ? undefined : String(m.modelId),
      baseRevision: m.baseRevision == null ? undefined : String(m.baseRevision),
      createdAt: String(m.createdAt ?? new Date().toISOString()),
      completedAt: m.completedAt == null ? undefined : String(m.completedAt)
    })).slice(-MAX_MESSAGES)
    : [];

  const proposals: AiProposalRecord[] = Array.isArray(raw.proposals)
    ? raw.proposals.filter((item: any) => item && typeof item === 'object' && item.id && item.messageId).map((item: any): AiProposalRecord => ({
      id: String(item.id),
      messageId: String(item.messageId),
      at: String(item.at ?? new Date().toISOString()),
      status: item.status === 'applied' || item.status === 'rejected' || item.status === 'conflict'
        ? item.status : 'rejected',
      summary: String(item.summary ?? '').slice(0, 500),
      baseRevision: String(item.baseRevision ?? ''),
      revisionAfter: item.revisionAfter == null ? undefined : String(item.revisionAfter),
      applied: Array.isArray(item.applied)
        ? item.applied.filter((a: any) => a && typeof a === 'object' && a.segmentId).map((a: any) => ({
          target: a.target === 'negative' ? 'negative' as const : 'prompt' as const,
          segmentId: String(a.segmentId),
          field: a.field === 'name' || a.field === 'enabled' ? a.field : 'text' as const
        })).slice(0, 40)
        : undefined,
      paramKeys: Array.isArray(item.paramKeys) ? item.paramKeys.map(String).slice(0, 10) : undefined,
      reason: item.reason == null ? undefined : String(item.reason).slice(0, 500)
    })).slice(-SESSION_LIMITS.maxProposals)
    : [];

  const actions: AiActionReceipt[] = Array.isArray(raw.actions)
    ? raw.actions.filter((item: any) => item && typeof item === 'object' && item.actionId).map((item: any): AiActionReceipt => ({
      actionId: String(item.actionId),
      messageId: String(item.messageId ?? ''),
      at: String(item.at ?? new Date().toISOString()),
      tool: 'generate',
      argsHash: String(item.argsHash ?? ''),
      match: item.match === true,
      status: item.status === 'ok' || item.status === 'cancelled' ? item.status : 'error',
      recordId: item.recordId == null ? undefined : String(item.recordId),
      files: Array.isArray(item.files) ? item.files.map(String).slice(0, 100) : undefined,
      model: item.model == null ? undefined : String(item.model),
      error: item.error == null ? undefined : String(item.error).slice(0, 500)
    })).slice(-SESSION_LIMITS.maxActions)
    : [];

  const refs: AiRef[] = Array.isArray(raw.refs)
    ? raw.refs.filter((item: any) => item && typeof item === 'object').map((item: any) => ({
      id: String(item.id ?? ''),
      kind: 'file' as const,
      label: String(item.label ?? ''),
      absPath: String(item.absPath ?? ''),
      width: Number(item.width) || 0,
      height: Number(item.height) || 0,
      bytes: Number(item.bytes) || 0,
      sha1: String(item.sha1 ?? ''),
      addedAt: String(item.addedAt ?? new Date().toISOString())
    })).filter((item: AiRef) => Boolean(item.id) && Boolean(item.absPath))
    : [];

  return {
    id,
    title: createTitle(raw.title),
    createdAt: String(raw.createdAt ?? new Date().toISOString()),
    updatedAt: String(raw.updatedAt ?? new Date().toISOString()),
    modelId: String(raw.modelId ?? ''),
    task: normalizeTask(raw.task),
    presetId: raw.presetId == null ? undefined : String(raw.presetId),
    presetVersion: raw.presetVersion == null ? undefined : Math.max(1, Math.round(Number(raw.presetVersion) || 1)),
    instruction: raw.instruction == null ? undefined : String(raw.instruction),
    refs,
    proposals,
    actions,
    messages,
    context: {
      used: Number(raw.context?.used) || 0,
      limit: Number(raw.context?.limit) || 0,
      estimated: true,
      omittedImages: raw.context?.omittedImages == null ? undefined : Math.max(0, Math.round(Number(raw.context.omittedImages) || 0))
    },
    status: raw.status === 'running' ? 'running' : raw.status === 'error' ? 'error' : 'idle',
    revision: Number(raw.revision) || 0
  };
}

/**
 * 启动时调用：把上次崩溃留下的 streaming/running 改成 aborted/idle。
 * 返回是否改动过（改动过就要落盘，否则下次启动还会看到同样的残留）。
 */
export function markInterrupted(session: AiSession): boolean {
  let changed = false;
  for (const message of session.messages) {
    if (message.status === 'streaming') {
      message.status = 'aborted';
      message.completedAt = message.completedAt || new Date().toISOString();
      changed = true;
    }
  }
  if (session.status === 'running') { session.status = 'idle'; changed = true; }
  return changed;
}

export function sessionMeta(session: AiSession): AiSessionMeta {
  return {
    id: session.id,
    title: session.title,
    updatedAt: session.updatedAt,
    messageCount: session.messages.length,
    modelId: session.modelId,
    status: session.status
  };
}

export type SessionRepo = {
  list: () => AiSessionMeta[];
  get: (id: string) => AiSession | null;
  save: (session: AiSession) => void;
  remove: (id: string) => boolean;
  create: (modelId?: string, task?: AiSession['task'], presetId?: string) => AiSession;
  /** 启动时扫一遍，改动过的会话会被写回。 */
  repair: () => number;
};

const relPath = (id: string) => `sessions/${id}.json`;

export function createSessionRepo(store: AiStore): SessionRepo {
  const read = (id: string): AiSession | null => {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return null;
    const result = store.read<any>(relPath(id), null);
    if (result.corrupt) console.warn(`[ai] ${result.message}`);
    return normalizeSession(result.data);
  };

  const save = (session: AiSession) => {
    session.updatedAt = new Date().toISOString();
    // 会话文件每次流式合并都写，不做按天备份（备份留给 providers.json 这类低频文件）。
    store.write(relPath(session.id), {
      version: FILE_VERSION,
      ...session
    }, { backup: false });
  };

  return {
    list() {
      return store.list('sessions')
        .map(id => read(id))
        .filter((session): session is AiSession => Boolean(session))
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
        .map(sessionMeta);
    },
    get: read,
    save,
    remove(id: string) {
      if (!read(id)) return false;
      return store.remove(relPath(id));
    },
    create(modelId = '', task = 'chat', presetId = '') {
      const session = newSession(modelId, '新会话', task, presetId);
      save(session);
      return session;
    },
    repair() {
      let repaired = 0;
      for (const id of store.list('sessions')) {
        const session = read(id);
        if (session && markInterrupted(session)) { save(session); repaired += 1; }
      }
      return repaired;
    }
  };
}

export const SESSION_LIMITS = { maxMessages: MAX_MESSAGES, maxTotalChars: MAX_TOTAL_CHARS, maxProposals: 50, maxActions: 50 };
