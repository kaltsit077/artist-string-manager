// AI 模块的 IPC 注册。main.ts 只调用一次 registerAiIpc({ getRootDir })，不把业务逻辑搬进 main.ts。
//
// 通道覆盖服务商（S1.1–S1.3）、模型与路由（S1.4）、会话与对话（S1.5–S1.6）。
// 新增能力都往本文件追加，保持「一个 ai:* 注册点」的写法，不必为每个功能去改 main.ts。

import { app, ipcMain, safeStorage, net, BrowserWindow } from 'electron';
import { AI_DATA_VERSION, createAiStore, emptyPresets, emptyProviders, emptyUsage, type AiStore } from '../lib/ai/store';
import { SAFE_STORAGE_UNAVAILABLE, createSecretBox } from '../lib/ai/secrets';
import * as providerLib from '../lib/ai/providers';
import { authHeaders, requestJson, type AiFetcher } from '../lib/ai/http';
import { createSessionRepo, createTitle, newMessage, type SessionRepo } from '../lib/ai/sessions';
import { measureBudget, toChatTurns, trimToBudget } from '../lib/ai/context';
import { streamChat } from '../lib/ai/turn';
import { estimateTokens } from '../lib/ai/tokens';
import type {
  AiErrorCode, AiMessage, AiProvider, AiProvidersFile, AiProviderView, AiSession, AiSessionMeta
} from '../lib/ai/types';

export type AiIpcOptions = {
  /** main.ts 里的 rootDir 在 app.whenReady 之后才赋值，必须延迟取。 */
  getRootDir: () => string;
};

type Ok<T> = { ok: true } & T;
type Fail = { ok: false; code: AiErrorCode; message: string };

let cached: { rootDir: string; store: AiStore } | null = null;

function storeFor(rootDir: string): AiStore {
  if (!rootDir) throw new Error('数据目录还没准备好，请稍后重试');
  if (cached && cached.rootDir === rootDir) return cached.store;
  cached = { rootDir, store: createAiStore(rootDir) };
  return cached.store;
}

/** 用 Electron 的网络栈（继承系统代理）；没有 net.fetch 的环境回落到全局 fetch。 */
function mainFetcher(): AiFetcher {
  const anyNet = net as any;
  if (anyNet && typeof anyNet.fetch === 'function') return (url, init) => anyNet.fetch(url, init);
  return (url, init) => (globalThis as any).fetch(url, init);
}

const secretBox = () => createSecretBox(safeStorage as any);

function readProviders(store: AiStore): AiProvidersFile {
  const result = store.readVersioned<AiProvidersFile>(
    'providers.json', AI_DATA_VERSION, emptyProviders
  );
  if (result.message) console.warn(`[ai] ${result.message}`);
  // 结构兜底：手改过的文件可能缺字段，缺什么补什么，不让界面拿到 undefined。
  const file = result.data || emptyProviders();
  return {
    version: AI_DATA_VERSION,
    providers: Array.isArray(file.providers) ? file.providers : [],
    models: Array.isArray(file.models) ? file.models : [],
    routes: { chat: String(file.routes?.chat ?? '') },
    fallback: {
      enabled: Boolean(file.fallback?.enabled),
      order: Array.isArray(file.fallback?.order) ? file.fallback.order.map(String) : []
    }
  };
}

function writeProviders(store: AiStore, file: AiProvidersFile) {
  store.write('providers.json', file);
}

/** 首次进入 AI 模块时补齐空结构（presets.json 阶段 1 不实现功能，只占位）。 */
function bootstrap(store: AiStore) {
  store.subdir('sessions');
  if (!store.read('presets.json', null).data) store.write('presets.json', emptyPresets(), { backup: false });
}

function providerViews(file: AiProvidersFile): AiProviderView[] {
  const box = secretBox();
  return file.providers.map(provider => providerLib.toProviderView(provider, box.decrypt(provider.keyCipher)));
}

function providersPayload(store: AiStore) {
  const file = readProviders(store);
  return {
    ok: true as const,
    providers: providerViews(file),
    models: file.models,
    routes: file.routes,
    fallback: file.fallback,
    // 界面据此提前提示「这台机器不支持加密存储」，而不是等保存时才失败。
    encryption: { available: secretBox().available() }
  };
}

function findProvider(file: AiProvidersFile, id: string): AiProvider | null {
  return file.providers.find(item => item.id === id) || null;
}

/** 保存服务商：密文只能由主进程生成或沿用上一版，渲染层不持有、也传不进来。 */
function saveProvider(store: AiStore, payload: any): Ok<{ provider: AiProviderView }> | Fail {
  const file = readProviders(store);
  const wantedId = String(payload?.id ?? '').trim();
  const previous = wantedId ? findProvider(file, wantedId) : null;

  const normalized = providerLib.normalizeProvider(payload, {
    index: previous ? file.providers.indexOf(previous) : file.providers.length,
    existingIds: file.providers.map(item => item.id),
    previous
  });
  if (!normalized.ok) return { ok: false, code: normalized.code, message: normalized.message };

  const provider = normalized.provider;
  const box = secretBox();
  const plainKey = String(payload?.key ?? '').trim();

  if (payload?.clearKey) {
    provider.keyCipher = '';
  } else if (plainKey) {
    if (!box.available()) return { ok: false, code: 'no_safe_storage', message: SAFE_STORAGE_UNAVAILABLE };
    try { provider.keyCipher = box.encrypt(plainKey); }
    catch (error: any) { return { ok: false, code: 'no_safe_storage', message: String(error?.message || SAFE_STORAGE_UNAVAILABLE) }; }
  } else if (previous) {
    // 前端不回传密文：同 id 沿用旧密文，避免「改个名字就把 Key 删了」。
    provider.keyCipher = previous.keyCipher;
  }

  saveProviderRecord(file, provider);

  try { writeProviders(store, file); }
  catch (error: any) { return { ok: false, code: 'unknown', message: String(error?.message || error) }; }

  return { ok: true, provider: providerLib.toProviderView(provider, box.decrypt(provider.keyCipher)) };
}

function saveProviderRecord(file: AiProvidersFile, provider: AiProvider) {
  const index = file.providers.findIndex(item => item.id === provider.id);
  if (index >= 0) file.providers[index] = provider;
  else file.providers.push(provider);
}

type TestPayload = { id?: string; providerId?: string; baseUrl?: string; key?: string; modelId?: string };

type TestResponse = {
  ok: boolean;
  code: AiErrorCode;
  message: string;
  models?: string[];
  provider?: AiProviderView;
};

/**
 * 连接测试：真实发请求，先 GET /models。
 * 服务商没有模型列表接口（404/405/501）时才降级成一次最小 Chat 探测，且必须已有 Model ID——
 * 不猜模型名，也不为探测烧掉一次正常生成的钱。
 */
async function testProvider(store: AiStore, payload: TestPayload): Promise<TestResponse> {
  const file = readProviders(store);
  const id = String(payload?.providerId ?? payload?.id ?? '').trim();
  const stored = id ? findProvider(file, id) : null;
  const box = secretBox();

  const baseUrl = providerLib.normalizeBaseUrl(payload?.baseUrl || stored?.baseUrl || '');
  const plainKey = String(payload?.key ?? '').trim() || (stored ? box.decrypt(stored.keyCipher) : '');
  const modelId = String(payload?.modelId ?? '').trim();

  if (!baseUrl) return finish(store, stored, { ok: false, code: 'invalid_input', message: '请填写 Base URL' });
  if (!providerLib.isHttpUrl(baseUrl)) return finish(store, stored, { ok: false, code: 'invalid_input', message: 'Base URL 不是有效的 http/https 地址' });
  if (!plainKey) return finish(store, stored, { ok: false, code: 'no_key', message: '请填写 API Key 再测试' });

  const fetcher = mainFetcher();
  const modelsUrl = providerLib.apiUrl(baseUrl, 'models');
  const listed = await requestJson({
    fetcher, url: modelsUrl, method: 'GET',
    headers: authHeaders(plainKey), timeoutMs: 15_000, secret: plainKey
  });

  if (listed.ok) {
    const ids = providerLib.parseModelIds(listed.data);
    const message = ids.length
      ? `连接成功，读取到 ${ids.length} 个模型`
      : '连接成功（服务商没有返回模型清单，可手动填写 Model ID）';
    return finish(store, stored, { ok: true, code: 'ok', message, models: ids.slice(0, 500) });
  }

  // 只有「路径不对」才说明可能没有模型列表接口；401/超时等直接按原错误返回。
  if (listed.status === 404 || listed.status === 405 || listed.status === 501) {
    if (!modelId) {
      return finish(store, stored, {
        ok: false, code: 'not_found',
        message: '这个服务不提供模型列表接口，请先填写 Model ID 再测试'
      });
    }
    const chatUrl = providerLib.apiUrl(baseUrl, 'chat/completions');
    const probed = await requestJson({
      fetcher, url: chatUrl, method: 'POST',
      headers: authHeaders(plainKey, { 'Content-Type': 'application/json' }),
      body: { model: modelId, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1, stream: false },
      timeoutMs: 20_000, secret: plainKey
    });
    if (probed.ok) return finish(store, stored, { ok: true, code: 'ok', message: `连接成功（用 ${modelId} 做了一次最小请求）` });
    return finish(store, stored, { ok: false, code: probed.code, message: probed.message });
  }

  return finish(store, stored, { ok: false, code: listed.code, message: listed.message });
}

/** 把测试结果记到服务商上（只有已保存的服务商才落盘），再原样返回给界面。 */
function finish(store: AiStore, provider: AiProvider | null, input: Omit<TestResponse, 'provider'>): TestResponse {
  const result = providerLib.makeTestResult(input.ok, input.code, input.message, input.models?.length);
  if (!provider) return { ...input };
  const file = readProviders(store);
  const target = findProvider(file, provider.id);
  if (!target) return { ...input };
  target.lastTest = result;
  try { writeProviders(store, file); } catch {}
  return { ...input, provider: providerLib.toProviderView(target, secretBox().decrypt(target.keyCipher)) };
}

function deleteProvider(store: AiStore, id: string): Ok<{ providers: AiProviderView[]; models: AiProvidersFile['models']; routes: AiProvidersFile['routes'] }> | Fail {
  const file = readProviders(store);
  const index = file.providers.findIndex(item => item.id === id);
  if (index < 0) return { ok: false, code: 'not_found', message: '这个服务商已经不存在了' };
  file.providers.splice(index, 1);
  // 服务商没了，它的模型和指向这些模型的默认路由一起收掉，不留悬空引用。
  providerLib.pruneModels(file as { models: AiProvidersFile['models']; routes: AiProvidersFile['routes'] }, id);
  try { writeProviders(store, file); }
  catch (error: any) { return { ok: false, code: 'unknown', message: String(error?.message || error) }; }
  return { ok: true, providers: providerViews(file), models: file.models, routes: file.routes };
}

/** 保存模型：id 由主进程生成；改同 id 时沿用上一版的默认值，不把没填的字段清空。 */
function saveModel(store: AiStore, payload: any): Ok<{ model: AiProvidersFile['models'][number]; routes: AiProvidersFile['routes'] }> | Fail {
  const file = readProviders(store);
  const wantedId = String(payload?.id ?? '').trim();
  const previous = wantedId ? file.models.find(model => model.id === wantedId) || null : null;

  const normalized = providerLib.normalizeModel(payload, {
    index: previous ? file.models.indexOf(previous) : file.models.length,
    existingIds: file.models.map(model => model.id),
    previous,
    providerIds: file.providers.map(provider => provider.id)
  });
  if (!normalized.ok) return { ok: false, code: normalized.code, message: normalized.message };

  const model = normalized.model;
  const index = file.models.findIndex(item => item.id === model.id);
  if (index >= 0) file.models[index] = model;
  else file.models.push(model);
  // 第一个模型自动成为默认聊天模型，省掉一次「还要再点一下」的空转。
  if (!file.routes.chat) file.routes = { chat: model.id };

  try { writeProviders(store, file); }
  catch (error: any) { return { ok: false, code: 'unknown', message: String(error?.message || error) }; }
  return { ok: true, model, routes: file.routes };
}

function deleteModel(store: AiStore, id: string): Ok<{ models: AiProvidersFile['models']; routes: AiProvidersFile['routes'] }> | Fail {
  const file = readProviders(store);
  const index = file.models.findIndex(model => model.id === id);
  if (index < 0) return { ok: false, code: 'not_found', message: '这个模型已经不存在了' };
  file.models.splice(index, 1);
  if (file.routes.chat === id) file.routes = { chat: '' };
  try { writeProviders(store, file); }
  catch (error: any) { return { ok: false, code: 'unknown', message: String(error?.message || error) }; }
  return { ok: true, models: file.models, routes: file.routes };
}

/** 任务默认模型：只接受已存在的模型 id，空串表示「还没选」。 */
function saveRoute(store: AiStore, payload: any): Ok<{ routes: AiProvidersFile['routes'] }> | Fail {
  const file = readProviders(store);
  const wanted = String(payload?.chat ?? '').trim();
  if (wanted && !file.models.some(model => model.id === wanted)) {
    return { ok: false, code: 'invalid_input', message: '这个模型不在列表里，先保存模型再设为默认' };
  }
  file.routes = providerLib.normalizeRoute(wanted, file.models);
  try { writeProviders(store, file); }
  catch (error: any) { return { ok: false, code: 'unknown', message: String(error?.message || error) }; }
  return { ok: true, routes: file.routes };
}

export function registerAiIpc(options: AiIpcOptions) {
  const store = () => {
    const target = storeFor(options.getRootDir());
    bootstrap(target);
    return target;
  };

  const repos = new Map<string, SessionRepo>();
  const repo = () => {
    const target = store();
    const key = target.dir;
    let hit = repos.get(key);
    if (!hit) { hit = createSessionRepo(target); repos.set(key, hit); }
    return hit;
  };

  // 每个会话最多一条在跑的请求。buffer 用于把 token 增量按 60ms 合并成一条事件，
  // 避免每个字都过一次 IPC（流式一秒几十帧会把渲染层压住）。
  type Running = {
    controller: AbortController;
    assistant: AiMessage;
    session: AiSession;
    buffer: string;
    emitTimer: ReturnType<typeof setTimeout> | null;
    saveTimer: ReturnType<typeof setTimeout> | null;
  };
  const running = new Map<string, Running>();
  let seqCounter = 0;

  const broadcast = (payload: Record<string, unknown>) => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      try { win.webContents.send('ai:event', payload); } catch {}
    }
  };

  const emit = (run: Running, event: Record<string, unknown>) => {
    seqCounter += 1;
    broadcast({ sessionId: run.session.id, seq: seqCounter, at: new Date().toISOString(), ...event });
  };

  const flushDeltas = (run: Running) => {
    if (run.emitTimer) { clearTimeout(run.emitTimer); run.emitTimer = null; }
    if (!run.buffer) return;
    const text = run.buffer;
    run.buffer = '';
    emit(run, { kind: 'delta', messageId: run.assistant.id, text });
  };

  const scheduleSave = (run: Running) => {
    if (run.saveTimer) return;
    run.saveTimer = setTimeout(() => {
      run.saveTimer = null;
      try { repo().save(run.session); } catch (error) { console.warn('[ai] 会话落盘失败', error); }
    }, 500);
  };

  const finishRun = (run: Running) => {
    if (run.emitTimer) { clearTimeout(run.emitTimer); run.emitTimer = null; }
    if (run.saveTimer) { clearTimeout(run.saveTimer); run.saveTimer = null; }
    running.delete(run.session.id);
    try { repo().save(run.session); } catch (error) { console.warn('[ai] 会话收尾落盘失败', error); }
  };

  function resolveModel(file: AiProvidersFile, modelId: string) {
    return file.models.find(model => model.id === modelId) || null;
  }

  function sessionView(session: AiSession) {
    return { ...session, context: { ...session.context } };
  }

  async function runTurn(run: Running, model: any, provider: AiProvider, apiKey: string) {
    const { session, assistant } = run;
    const trimmed = trimToBudget(
      session.messages.filter(message => message.id !== assistant.id),
      model.contextWindow,
      model.maxOutputTokens
    );
    const turns = toChatTurns(trimmed.kept);
    session.context = { used: trimmed.budget.used, limit: trimmed.budget.limit, estimated: true };

    if (trimmed.droppedIds.length) {
      emit(run, { kind: 'trimmed', dropped: trimmed.droppedIds.length, used: trimmed.budget.used, limit: trimmed.budget.limit });
    }
    emit(run, { kind: 'start', messageId: assistant.id, modelId: model.id });

    const result = await streamChat({
      fetcher: mainFetcher(),
      baseUrl: provider.baseUrl,
      apiKey,
      modelId: model.modelId,
      messages: turns,
      temperature: model.params?.temperature ?? null,
      topP: model.params?.topP ?? null,
      maxOutputTokens: model.maxOutputTokens,
      signal: run.controller.signal,
      onDelta: (text) => {
        run.buffer += text;
        const part = assistant.parts[0];
        if (part && part.type === 'text') part.text += text;
        if (!run.emitTimer) run.emitTimer = setTimeout(() => flushDeltas(run), 60);
        scheduleSave(run);
      }
    });

    flushDeltas(run);
    assistant.status = result.ok ? 'complete' : result.aborted ? 'aborted' : 'error';
    assistant.completedAt = new Date().toISOString();
    if (result.usage) assistant.usage = result.usage;
    if (result.model) assistant.modelId = result.model;
    else assistant.modelId = model.modelId;
    if (!result.ok && !result.aborted) assistant.error = result.message;
    // 取消时保留已收到的正文（用户能看到「停在哪」），但状态标成 aborted，不当成完整回答。
    session.status = result.ok || result.aborted ? 'idle' : 'error';
    // 收尾时按「全部历史」重算用量：这是用户下次打开会话看到的真实占用。
    const finalBudget = measureBudget(toChatTurns(session.messages), model.contextWindow);
    session.context = { used: finalBudget.used, limit: finalBudget.limit, estimated: true };

    // 用量记进 usage.json（本地估算标记随 usage 一起落地）。
    try {
      const usageFile = store().readVersioned('usage.json', AI_DATA_VERSION, emptyUsage);
      const list = Array.isArray(usageFile.data.entries) ? usageFile.data.entries : [];
      list.push({
        at: new Date().toISOString(),
        sessionId: session.id,
        modelId: model.modelId,
        input: result.usage.input,
        output: result.usage.output,
        estimated: true
      });
      // 只留最近 2000 条，避免账本无限长。
      store().write('usage.json', { version: AI_DATA_VERSION, entries: list.slice(-2000) }, { backup: false });
    } catch {}

    emit(run, {
      kind: 'done',
      messageId: assistant.id,
      status: assistant.status,
      usage: assistant.usage || null,
      error: assistant.error || '',
      context: session.context,
      // 带上真实 model id：渲染层拿到就立刻能挂上「模型」标记，
      // 不用等下次重开会话（否则回答刚结束时徽标是空的）。
      modelId: assistant.modelId || model.modelId
    });
    finishRun(run);
    // 会话状态变化（idle/error）要通知列表刷新。
    broadcast({ sessionId: session.id, kind: 'session' });
  }

  function sendMessage(payload: any): Ok<{ session: AiSession; messageId: string }> | Fail {
    const id = String(payload?.sessionId ?? '').trim();
    const text = String(payload?.text ?? '').trim();
    if (!id) return { ok: false, code: 'invalid_input', message: '缺少会话' };
    if (!text) return { ok: false, code: 'invalid_input', message: '先写点什么再发送' };
    if (text.length > 20_000) return { ok: false, code: 'invalid_input', message: '单条消息不要超过 20000 字' };
    if (running.has(id)) return { ok: false, code: 'invalid_input', message: '这个会话还在回答，先停止或等它结束' };

    const session = repo().get(id);
    if (!session) return { ok: false, code: 'not_found', message: '会话不存在或已删除' };

    const file = readProviders(store());
    const wantedModel = String(payload?.modelId ?? '').trim() || session.modelId || file.routes.chat;
    const model = resolveModel(file, wantedModel);
    if (!model) return { ok: false, code: 'invalid_input', message: '先配置一个模型并设为默认' };
    const provider = findProvider(file, model.providerId);
    if (!provider) return { ok: false, code: 'invalid_input', message: '这个模型所属的服务商已删除' };
    if (!provider.enabled) return { ok: false, code: 'invalid_input', message: '这个服务商已停用' };
    const apiKey = secretBox().decrypt(provider.keyCipher);
    if (!apiKey) return { ok: false, code: 'no_key', message: '这个服务商还没有可用的 API Key' };

    session.modelId = model.id;
    if (!session.messages.length) session.title = createTitle(text);
    const userMessage = newMessage('user', text);
    const assistant = newMessage('assistant', '');
    session.messages.push(userMessage, assistant);
    session.status = 'running';

    const run: Running = {
      controller: new AbortController(),
      assistant,
      session,
      buffer: '',
      emitTimer: null,
      saveTimer: null
    };
    running.set(id, run);
    try { repo().save(session); } catch (error) { console.warn('[ai] 会话落盘失败', error); }

    void runTurn(run, model, provider, apiKey).catch((error: any) => {
      flushDeltas(run);
      run.assistant.status = 'error';
      run.assistant.error = String(error?.message || error);
      run.assistant.completedAt = new Date().toISOString();
      run.session.status = 'error';
      emit(run, { kind: 'done', messageId: run.assistant.id, status: 'error', error: run.assistant.error, usage: null });
      finishRun(run);
    });

    return { ok: true, session: sessionView(session), messageId: assistant.id };
  }

  function cancelTurn(id: string): Ok<{ cancelled: boolean }> | Fail {
    const run = running.get(id);
    if (!run) return { ok: true, cancelled: false };
    run.controller.abort();
    return { ok: true, cancelled: true };
  }

  // 只读：服务商列表、模型、路由、加密可用性。
  ipcMain.handle('ai:providers', () => providersPayload(store()));
  ipcMain.handle('ai:provider-save', (_e, payload: any) => saveProvider(store(), payload));
  ipcMain.handle('ai:provider-test', (_e, payload: any) => testProvider(store(), payload || {}));
  ipcMain.handle('ai:provider-delete', (_e, id: any) => deleteProvider(store(), String(id ?? '')));

  // 模型与任务路由（S1.4）：一个服务商可挂多个模型，默认聊天模型只认已保存的模型 id。
  ipcMain.handle('ai:model-save', (_e, payload: any) => saveModel(store(), payload));
  ipcMain.handle('ai:model-delete', (_e, id: any) => deleteModel(store(), String(id ?? '')));
  ipcMain.handle('ai:route-save', (_e, payload: any) => saveRoute(store(), payload || {}));

  // 会话（S1.6）
  ipcMain.handle('ai:sessions', () => ({ ok: true as const, sessions: repo().list() as AiSessionMeta[] }));
  ipcMain.handle('ai:session', (_e, id: any) => {
    const session = repo().get(String(id ?? ''));
    if (!session) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '会话不存在' };
    return { ok: true as const, session: sessionView(session) };
  });
  ipcMain.handle('ai:session-new', (_e, payload: any) => {
    const modelId = String(payload?.modelId ?? '').trim() || readProviders(store()).routes.chat;
    const session = repo().create(modelId);
    return { ok: true as const, session: sessionView(session) };
  });
  ipcMain.handle('ai:session-model', (_e, payload: any) => {
    const session = repo().get(String(payload?.id ?? ''));
    if (!session) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '会话不存在' };
    const file = readProviders(store());
    const model = resolveModel(file, String(payload?.modelId ?? '').trim());
    if (!model) return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '模型不在列表里' };
    session.modelId = model.id;
    try { repo().save(session); } catch (error: any) { return { ok: false as const, code: 'unknown' as AiErrorCode, message: String(error?.message || error) }; }
    return { ok: true as const, session: sessionView(session) };
  });
  ipcMain.handle('ai:session-delete', (_e, id: any) => {
    const key = String(id ?? '');
    const run = running.get(key);
    if (run) run.controller.abort();
    return { ok: repo().remove(key) };
  });

  // 对话（S1.5 + S1.6）
  ipcMain.handle('ai:send', (_e, payload: any) => sendMessage(payload || {}));
  ipcMain.handle('ai:cancel', (_e, payload: any) => cancelTurn(String(payload?.sessionId ?? payload ?? '')));

  // 启动自检：上次崩溃留下的 streaming / running 改判为 aborted，并落盘。
  //
  // 必须等 app.whenReady 之后再跑：rootDir 是在 whenReady 里才赋值的，
  // 注册通道的这一刻 getRootDir() 还是空串——此前直接调用整段都被 catch 吞掉，
  // 结果是「报了一句自检失败，其实一次没修」。改成 ready 后执行，失败才真的算失败。
  void app.whenReady().then(() => {
    try {
      const repaired = repo().repair();
      if (repaired) console.warn(`[ai] 修复了 ${repaired} 个中断的会话`);
    } catch (error) { console.warn('[ai] 会话自检失败', error); }
  });
}
