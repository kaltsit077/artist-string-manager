// AI 模块的 IPC 注册。main.ts 只调用一次 registerAiIpc({ getRootDir })，不把业务逻辑搬进 main.ts。
//
// 通道覆盖服务商（S1.1–S1.3）、模型与路由（S1.4）、会话与对话（S1.5–S1.6）。
// 新增能力都往本文件追加，保持「一个 ai:* 注册点」的写法，不必为每个功能去改 main.ts。

import { app, ipcMain, safeStorage, net, BrowserWindow, dialog, nativeImage } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { AI_DATA_VERSION, createAiStore, emptyPresets, emptyProviders, emptyUsage, type AiStore } from '../lib/ai/store';
import { SAFE_STORAGE_UNAVAILABLE, createSecretBox } from '../lib/ai/secrets';
import * as providerLib from '../lib/ai/providers';
import { authHeaders, requestJson, type AiFetcher } from '../lib/ai/http';
import { createSessionRepo, createTitle, newMessage, type SessionRepo } from '../lib/ai/sessions';
import { measureBudget, toChatTurns, trimToBudget } from '../lib/ai/context';
import { streamChat } from '../lib/ai/turn';
import { estimateImageTokens, checkImagePath, createImageCache, fitWithin, resolveImageDataUrl, sha1Of, type ImageEncoder } from '../lib/ai/vision';
import * as presetLib from '../lib/ai/presets';
import { applyProposalEdits, normalizeGenerateArgs, parseProposal, proposalRevision } from '../lib/ai/proposals';
import { createTicketStore } from '../lib/ai/approval';
import { toolsForTask } from '../lib/ai/tools';
import type {
  AiActionReceipt, AiErrorCode, AiGenerateArgs, AiMessage, AiPreset, AiPresetsFile, AiProposal,
  AiProposalRecord, AiProvider, AiProvidersFile, AiProviderView, AiRef, AiSession, AiSessionMeta, AiTask
} from '../lib/ai/types';

/** 主进程注入的生图桥接：只暴露快照与窄补丁，写回仍走 main.ts 同一个 genSettings 与 writeGenSettings。 */
export type AiGenSnapshot = {
  promptSegments: any[];
  negativeSegments: any[];
  steps: number;
  model: string;
  modelKeys: string[];
};
export type AiGenPatch = {
  promptSegments?: any[];
  negativeSegments?: any[];
  steps?: number;
  model?: string;
};
export type AiGenBridge = {
  snapshot: () => AiGenSnapshot;
  apply: (patch: AiGenPatch) => { ok: true; snapshot: AiGenSnapshot } | { ok: false; message: string };
};

export type AiIpcOptions = {
  /** main.ts 里的 rootDir 在 app.whenReady 之后才赋值，必须延迟取。 */
  getRootDir: () => string;
  /** P3：提案写回与参数校验用的生图设置桥接；缺省时提案应用会明确报错。 */
  gen?: AiGenBridge;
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
  const models = Array.isArray(file.models) ? file.models : [];
  return {
    version: AI_DATA_VERSION,
    providers: Array.isArray(file.providers) ? file.providers : [],
    models,
    // 修复：原先只读回 chat，reverse/optimize/compile 等路由保存后会丢。
    routes: providerLib.normalizeRoutes(file.routes || {}, models, null),
    fallback: {
      enabled: Boolean(file.fallback?.enabled),
      order: Array.isArray(file.fallback?.order) ? file.fallback.order.map(String) : []
    }
  };
}

function writeProviders(store: AiStore, file: AiProvidersFile) {
  store.write('providers.json', file);
}

function readPresets(store: AiStore): AiPresetsFile {
  const result = store.readVersioned<AiPresetsFile>('presets.json', AI_DATA_VERSION, emptyPresets);
  if (result.message) console.warn(`[ai] ${result.message}`);
  const file = result.data || emptyPresets();
  return {
    version: AI_DATA_VERSION,
    presets: Array.isArray(file.presets) ? file.presets : []
  };
}

function resolvePreset(store: AiStore, id: string): AiPreset | null {
  if (!id) return null;
  const system = presetLib.SYSTEM_PRESETS.find(item => item.id === id);
  if (system) return system;
  return readPresets(store).presets.find(item => item.id === id) || null;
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

// ---------- P2：compile 任务的只读项目上下文 ----------
// 只读现有 data/ 文件，不落新数据、不暴露给渲染层；任何文件缺失/损坏都返回空槽位。

type CompileVars = {
  segments?: Array<{ id: string; name: string; text: string; negative?: string; enabled?: boolean }>;
  params?: Record<string, string | number | boolean>;
  artists?: Array<{ name: string; preview: string }>;
  tagGroups?: Array<{ group: string; tags: string[] }>;
  history?: string[];
};

const COMPILE_LIMITS = {
  segments: 40,
  artists: 40,
  artistPreview: 110,
  tagGroups: ['构图与镜头', '动作与姿势', '表情', '画风', '光影'],
  tagsPerGroup: 24,
  tagChars: 36,
  history: 5,
  historyPrompt: 160
} as const;

function readJsonFile(file: string): any {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** settings.json 里 enabled 可能是布尔或 'True'/'False' 字符串；未知按启用处理。 */
function segmentDisabled(raw: any): boolean {
  const value = raw?.enabled;
  return value === false || value === 'false' || value === 'False' || value === 0 || value === '0';
}

let historyCache: { file: string; mtimeMs: number; size: number; list: string[] } | null = null;

/** history.json 有十几 MB：按 mtime+size 缓存，只解析一次。 */
function recentHistory(file: string): string[] {
  try {
    const stat = fs.statSync(file);
    if (historyCache && historyCache.file === file && historyCache.mtimeMs === stat.mtimeMs && historyCache.size === stat.size) {
      return historyCache.list;
    }
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const list = (Array.isArray(raw) ? raw : [])
      .slice(0, COMPILE_LIMITS.history)
      .map((item: any) => {
        const prompt = String(item?.prompt ?? '').replace(/\s+/g, ' ').trim().slice(0, COMPILE_LIMITS.historyPrompt);
        if (!prompt) return '';
        const model = String(item?.model ?? '').trim();
        return model ? `${model} · ${prompt}` : prompt;
      })
      .filter(Boolean);
    historyCache = { file, mtimeMs: stat.mtimeMs, size: stat.size, list };
    return list;
  } catch { return []; }
}

function loadCompileVars(rootDir: string): CompileVars {
  if (!rootDir) return {};
  const genDir = path.join(rootDir, 'generate');
  const settings = readJsonFile(path.join(genDir, 'settings.json')) || {};

  const rawSegments = [
    ...(Array.isArray(settings.promptSegments) ? settings.promptSegments : []),
    ...(Array.isArray(settings.negativeSegments) ? settings.negativeSegments : [])
  ];
  const segments = rawSegments
    .filter((item: any) => item && typeof item.text === 'string' && item.text.trim())
    .slice(0, COMPILE_LIMITS.segments)
    .map((item: any, index: number) => ({
      id: String(item.id || `seg-${index}`),
      name: String(item.name || `分段 ${index + 1}`),
      text: String(item.text),
      negative: item.negative ? String(item.negative) : undefined,
      enabled: !segmentDisabled(item)
    }));

  const params: Record<string, string | number | boolean> = {};
  if (settings.model) params.model = String(settings.model);
  const steps = Number(settings.steps);
  if (settings.steps !== '' && settings.steps != null && Number.isFinite(steps)) params.steps = steps;

  const library = readJsonFile(path.join(rootDir, 'artist_group_tags.json'));
  const artistTags = Array.isArray(library?.['画师串']?.tags) ? library['画师串'].tags : [];
  const artists = artistTags
    .filter((item: any) => item && typeof item.text === 'string' && item.text.trim())
    .slice(0, COMPILE_LIMITS.artists)
    .map((item: any) => ({
      name: String(item.display_name || item.name || '').trim()
        || String(item.text).replace(/\s+/g, ' ').trim().slice(0, 16),
      preview: String(item.text).replace(/\s+/g, ' ').trim().slice(0, COMPILE_LIMITS.artistPreview)
    }));

  const tagGroups: Array<{ group: string; tags: string[] }> = [];
  for (const group of COMPILE_LIMITS.tagGroups) {
    const tags = Array.isArray(library?.[group]?.tags) ? library[group].tags : [];
    const list = tags
      .map((item: any) => String(item?.text ?? item ?? '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .map((text: string) => text.slice(0, COMPILE_LIMITS.tagChars))
      .slice(0, COMPILE_LIMITS.tagsPerGroup);
    if (list.length) tagGroups.push({ group, tags: list });
  }

  const history = recentHistory(path.join(genDir, 'history.json'));
  return { segments, params, artists, tagGroups, history };
}

/** 视觉编码：nativeImage 复用 gen:thumb 的写法，长边夹到 1536，输出 JPEG base64。 */
const imageEncodeCache = createImageCache<string>();
const imageEncoder: ImageEncoder = (ref) => {
  try {
    const source = nativeImage.createFromPath(ref.absPath);
    if (source.isEmpty()) return null;
    const size = source.getSize();
    const target = fitWithin(size.width || ref.width, size.height || ref.height);
    if (!target.width || !target.height) return null;
    const scaled = source.resize(target);
    const jpeg = scaled.toJPEG(Math.round(visionQuality() * 100));
    if (!jpeg.length) return null;
    return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
  } catch { return null; }
};
function visionQuality() { return 0.9; }

/** 读取文件字节与 sha1（ref-add 时算一次，落进登记表）。 */
function inspectFile(absPath: string): { bytes: number; sha1: string } | null {
  try {
    const data = fs.readFileSync(absPath);
    return { bytes: data.length, sha1: sha1Of(data) };
  } catch { return null; }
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
  if (file.routes.chat === id || Object.values(file.routes).includes(id)) {
    const cleaned: Record<string, string> = {};
    for (const [key, value] of Object.entries(file.routes)) cleaned[key] = value === id ? '' : String(value || '');
    file.routes = providerLib.normalizeRoutes(cleaned, file.models);
  }
  try { writeProviders(store, file); }
  catch (error: any) { return { ok: false, code: 'unknown', message: String(error?.message || error) }; }
  return { ok: true, models: file.models, routes: file.routes };
}

/** 任务默认模型：只接受已存在的模型 id，空串表示「还没选」。 */
function saveRoute(store: AiStore, payload: any): Ok<{ routes: AiProvidersFile['routes'] }> | Fail {
  const file = readProviders(store);
  const next = providerLib.normalizeRoutes(payload || {}, file.models, file.routes);
  if (providerLib.routeNeedsVision(next, file.models)) {
    return { ok: false, code: 'invalid_input', message: '反推任务的模型必须标注「视觉输入」能力' };
  }
  file.routes = next;
  try { writeProviders(store, file); }
  catch (error: any) { return { ok: false, code: 'unknown', message: String(error?.message || error) }; }
  return { ok: true, routes: file.routes };
}

// ---------- P3：提案与授权执行的纯助手 ----------

let proposalSeq = 0;
function newProposalRecordId(): string {
  proposalSeq += 1;
  return `prop_${Date.now().toString(36)}_${proposalSeq.toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

function messageTextOf(message: AiMessage): string {
  return (message.parts || [])
    .filter(part => part.type === 'text')
    .map(part => String((part as { type: 'text'; text: string }).text ?? ''))
    .join('');
}

function findAssistantMessage(session: AiSession, messageId: string): AiMessage | null {
  if (!messageId) return null;
  return session.messages.find(item => item.id === messageId && item.role === 'assistant') || null;
}

export function registerAiIpc(options: AiIpcOptions) {
  const store = () => {
    const target = storeFor(options.getRootDir());
    bootstrap(target);
    return target;
  };

  // P3：生图设置快照与授权票据（票据只存内存，重启即失效）。
  const genSnapshot = (): AiGenSnapshot => options.gen?.snapshot()
    || { promptSegments: [], negativeSegments: [], steps: 0, model: '', modelKeys: [] };
  const tickets = createTicketStore();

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
    const refs = session.refs || [];
    const costOf = (refId: string) => {
      const ref = refs.find(item => item.id === refId);
      return ref ? estimateImageTokens(ref.width, ref.height) : 200;
    };
    const trimmed = trimToBudget(
      session.messages.filter(message => message.id !== assistant.id),
      model.contextWindow,
      model.maxOutputTokens,
      costOf
    );

    // system 只在 composeSystemPrompt 一处拼；用户预设优先，缺省用任务的系统预设。
    const preset = resolvePreset(store(), session.presetId || '') || presetLib.defaultPresetForTask(session.task);
    const omittedRefIds = new Set(trimmed.omittedImageIds);
    const vars: Parameters<typeof presetLib.composeSystemPrompt>[0]['vars'] = {
      refs: refs.map(ref => ({
        label: ref.label,
        kind: ref.kind,
        unavailable: omittedRefIds.has(ref.id) ? '超出预算，本轮未发送' : undefined
      }))
    };
    // P2：compile 任务读取项目上下文（分段/参数/画师串/词库/历史）；P3：propose 任务同样只读读取并附工具清单。
    if (session.task === 'compile' || session.task === 'propose') Object.assign(vars, loadCompileVars(options.getRootDir()));
    if (session.task === 'propose') vars.tools = toolsForTask('propose');
    const systemText = presetLib.composeSystemPrompt({
      task: session.task,
      preset,
      instruction: session.instruction,
      vars
    });
    const resolveImage = (refId: string) => {
      if (omittedRefIds.has(refId)) return null;
      const ok = checkImagePath({ path: refs.find(ref => ref.id === refId)?.absPath });
      if (!ok.ok) return null;
      return resolveImageDataUrl(refId, refs, imageEncoder, imageEncodeCache).url;
    };
    const turns = toChatTurns(trimmed.kept, systemText, resolveImage);
    session.context = {
      used: trimmed.budget.used,
      limit: trimmed.budget.limit,
      estimated: true,
      omittedImages: trimmed.omittedImageIds.length
    };

    if (trimmed.droppedIds.length || trimmed.omittedImageIds.length) {
      emit(run, {
        kind: 'trimmed',
        dropped: trimmed.droppedIds.length,
        omittedImages: trimmed.omittedImageIds.length,
        used: trimmed.budget.used,
        limit: trimmed.budget.limit
      });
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
    session.context = {
      used: finalBudget.used,
      limit: finalBudget.limit,
      estimated: true,
      omittedImages: trimmed.omittedImageIds.length
    };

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

    // 图片引用只能是本会话 refs 里已登记的；阶段 2 只支持单图，且 vision:false 的模型直接拒绝。
    const refIds = Array.isArray(payload?.refIds) ? payload.refIds.map((item: any) => String(item ?? '')).filter(Boolean).slice(0, 1) : [];
    if (refIds.length) {
      const known = session.refs || [];
      if (refIds.some((refId: string) => !known.some(item => item.id === refId))) {
        return { ok: false, code: 'image_unavailable', message: '这张图不在当前会话的引用里，请重新添加' };
      }
    }

    const file = readProviders(store());
    const wantedModel = String(payload?.modelId ?? '').trim() || session.modelId || file.routes.chat;
    const model = resolveModel(file, wantedModel);
    if (!model) return { ok: false, code: 'invalid_input', message: '先配置一个模型并设为默认' };
    const provider = findProvider(file, model.providerId);
    if (!provider) return { ok: false, code: 'invalid_input', message: '这个模型所属的服务商已删除' };
    if (!provider.enabled) return { ok: false, code: 'invalid_input', message: '这个服务商已停用' };
    if (refIds.length && !model.caps.vision) {
      return { ok: false, code: 'no_vision', message: '当前模型没有视觉能力，不能带图发送' };
    }
    const apiKey = secretBox().decrypt(provider.keyCipher);
    if (!apiKey) return { ok: false, code: 'no_key', message: '这个服务商还没有可用的 API Key' };

    session.modelId = model.id;
    if (!session.messages.length) session.title = createTitle(text);
    const userMessage = newMessage('user', text);
    for (const refId of refIds) userMessage.parts.push({ type: 'image', refId });
    const assistant = newMessage('assistant', '');
    // P3：提案写回要对比「发送那一刻」的创作数据，修订号记在助手消息上。
    if (session.task === 'propose') {
      try { assistant.baseRevision = proposalRevision(genSnapshot()); } catch {}
    }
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
    const file = readProviders(store());
    const task = presetLib.normalizeTask(payload?.task);
    const presetId = String(payload?.presetId ?? '').trim();
    const fallback = presetLib.defaultPresetForTask(task);
    const modelId = String(payload?.modelId ?? '').trim()
      || String((file.routes as any)[task] || file.routes.chat || '')
      || '';
    const session = repo().create(modelId, task, presetId || (presetId === '' && task !== 'chat' ? fallback.id : ''));
    return { ok: true as const, session: sessionView(session) };
  });
  /** 白名单字段 patch，取代 ai:session-model；切任务不清空消息。 */
  ipcMain.handle('ai:session-patch', (_e, payload: any) => {
    const session = repo().get(String(payload?.id ?? ''));
    if (!session) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '会话不存在' };
    if (running.has(session.id)) return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '这轮回答结束前不能改会话设置' };
    const file = readProviders(store());
    if (payload.modelId !== undefined) {
      const model = resolveModel(file, String(payload.modelId ?? '').trim());
      if (!model) return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '模型不在列表里' };
      session.modelId = model.id;
    }
    if (payload.task !== undefined) {
      session.task = presetLib.normalizeTask(payload.task);
      // P2：切到别的任务时，原预设若不属于新任务就解绑，回落该任务的默认系统预设。
      if (payload.presetId === undefined && session.presetId) {
        const bound = resolvePreset(store(), session.presetId);
        if (bound && bound.task !== session.task) session.presetId = '';
      }
      if (payload.modelId === undefined) {
        const routed = String((file.routes as any)[session.task] || '');
        if (routed && resolveModel(file, routed)) session.modelId = routed;
      }
    }
    if (payload.presetId !== undefined) {
      const id = String(payload.presetId ?? '').trim();
      if (id && !resolvePreset(store(), id)) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '预设不存在' };
      session.presetId = id;
    }
    if (payload.instruction !== undefined) session.instruction = String(payload.instruction ?? '').slice(0, 2000);
    try { repo().save(session); } catch (error: any) { return { ok: false as const, code: 'unknown' as AiErrorCode, message: String(error?.message || error) }; }
    return { ok: true as const, session: sessionView(session) };
  });
  ipcMain.handle('ai:session-delete', (_e, id: any) => {
    const key = String(id ?? '');
    const run = running.get(key);
    if (run) run.controller.abort();
    return { ok: repo().remove(key) };
  });

  // 预设（S2.2）：系统预设随包只读，用户预设落 presets.json。
  ipcMain.handle('ai:presets', () => {
    const file = readPresets(store());
    return {
      ok: true as const,
      presets: file.presets,
      system: presetLib.SYSTEM_PRESETS,
      routes: readProviders(store()).routes
    };
  });
  ipcMain.handle('ai:preset-save', (_e, payload: any) => {
    const file = readPresets(store());
    const id = String(payload?.id ?? '').trim();
    const previous = id ? file.presets.find(item => item.id === id) || null : null;
    const normalized = presetLib.normalizePreset(payload, previous);
    if (!normalized.ok) return { ok: false as const, code: normalized.code as AiErrorCode, message: normalized.message };
    const preset = presetLib.advanceVersion({
      ...normalized.preset,
      id: normalized.preset.id || `ups_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`
    });
    const index = file.presets.findIndex(item => item.id === preset.id);
    if (index >= 0) file.presets[index] = preset;
    else {
      if (file.presets.length >= presetLib.PRESET_LIMITS.maxPresets) {
        return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '预设最多 50 个' };
      }
      file.presets.push(preset);
    }
    try { store().write('presets.json', file); }
    catch (error: any) { return { ok: false as const, code: 'unknown' as AiErrorCode, message: String(error?.message || error) }; }
    return { ok: true as const, preset };
  });
  ipcMain.handle('ai:preset-delete', (_e, id: any) => {
    const file = readPresets(store());
    const key = String(id ?? '');
    const next = file.presets.filter(item => item.id !== key);
    if (next.length === file.presets.length) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '预设不存在' };
    try { store().write('presets.json', { ...file, presets: next }); }
    catch (error: any) { return { ok: false as const, code: 'unknown' as AiErrorCode, message: String(error?.message || error) }; }
    return { ok: true as const, presets: next };
  });
  ipcMain.handle('ai:preset-clone', (_e, payload: any) => {
    const source = resolvePreset(store(), String(payload?.fromId ?? ''));
    if (!source) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '预设不存在' };
    const file = readPresets(store());
    if (file.presets.length >= presetLib.PRESET_LIMITS.maxPresets) {
      return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '预设最多 50 个' };
    }
    const id = `ups_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const name = String(payload?.name ?? '').trim().slice(0, presetLib.PRESET_LIMITS.maxNameChars)
      || `${source.name} · 副本`;
    const now = new Date().toISOString();
    const preset: AiPreset = {
      ...source,
      id,
      name,
      system: false,
      cloneOf: source.system ? source.id : (source.cloneOf || ''),
      currentVersion: 1,
      versions: [],
      createdAt: now,
      updatedAt: now,
      sections: { ...source.sections },
      output: { ...source.output }
    };
    file.presets.push(preset);
    try { store().write('presets.json', file); }
    catch (error: any) { return { ok: false as const, code: 'unknown' as AiErrorCode, message: String(error?.message || error) }; }
    return { ok: true as const, preset };
  });
  ipcMain.handle('ai:preset-restore', (_e, payload: any) => {
    const file = readPresets(store());
    const id = String(payload?.id ?? '');
    const target = file.presets.find(item => item.id === id);
    if (!target) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '预设不存在' };
    const restored = presetLib.restoreVersion(target, Number(payload?.version));
    if (!restored) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '这个版本不存在' };
    const index = file.presets.indexOf(target);
    file.presets[index] = restored;
    try { store().write('presets.json', file); }
    catch (error: any) { return { ok: false as const, code: 'unknown' as AiErrorCode, message: String(error?.message || error) }; }
    return { ok: true as const, preset: restored };
  });

  // 单图引用（S2.5）：两种入口——拖放路径或主进程弹框；不给渲染层「给 id 吐图」的通道。
  const addRef = (sessionId: string, absPath: string, label: string): Ok<{ ref: AiRef; session: AiSession }> | Fail => {
    const session = repo().get(sessionId);
    if (!session) return { ok: false, code: 'not_found', message: '会话不存在' };
    if (!session.refs) session.refs = [];
    if (session.refs.length >= 1) return { ok: false, code: 'invalid_input', message: '阶段 2 一次只能引用一张图，请先移除旧图' };
    const checked = checkImagePath({ path: absPath, name: label || absPath });
    if (!checked.ok) return { ok: false, code: checked.code as AiErrorCode, message: checked.message || '图片不合法' };
    const info = inspectFile(absPath);
    if (!info) return { ok: false, code: 'invalid_input', message: '读不到这个文件或不是图片' };
    if (info.bytes > 20 * 1024 * 1024) return { ok: false, code: 'invalid_input', message: '图片不能超过 20MB' };
    const size = nativeImage.createFromPath(absPath).getSize();
    const ref: AiRef = {
      id: `ref_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      kind: 'file',
      label: String(label || path.basename(absPath)).slice(0, 80),
      absPath,
      width: Number(size.width) || 0,
      height: Number(size.height) || 0,
      bytes: info.bytes,
      sha1: info.sha1,
      addedAt: new Date().toISOString()
    };
    if (!ref.width || !ref.height) return { ok: false, code: 'invalid_input', message: '图片解码失败' };
    session.refs.push(ref);
    try { repo().save(session); } catch (error: any) { return { ok: false, code: 'unknown', message: String(error?.message || error) }; }
    return { ok: true, ref, session: sessionView(session) };
  };
  ipcMain.handle('ai:ref-add', (_e, payload: any) => {
    const sessionId = String(payload?.sessionId ?? '').trim();
    const session = repo().get(sessionId);
    if (!session) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '会话不存在' };
    const model = readProviders(store()).models.find(item => item.id === session.modelId);
    if (model && !model.caps.vision) {
      return { ok: false as const, code: 'no_vision' as AiErrorCode, message: '当前模型没有视觉能力，不能加图' };
    }
    let absPath = String(payload?.path ?? '').trim();
    if (payload?.kind === 'dialog') {
      const picked = dialog.showOpenDialogSync(BrowserWindow.getAllWindows()[0], {
        title: '选择一张参考图', properties: ['openFile'],
        filters: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
      });
      if (!picked || !picked.length) return { ok: false as const, code: 'cancelled' as AiErrorCode, message: '已取消' };
      absPath = picked[0];
    }
    if (!absPath) return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '没有拿到图片路径' };
    const result = addRef(sessionId, absPath, String(payload?.name ?? ''));
    if (!result.ok) return result;
    return { ok: true as const, ref: result.ref, session: result.session };
  });
  ipcMain.handle('ai:ref-remove', (_e, payload: any) => {
    const session = repo().get(String(payload?.sessionId ?? ''));
    if (!session) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '会话不存在' };
    const id = String(payload?.refId ?? '');
    const before = (session.refs || []).length;
    session.refs = (session.refs || []).filter(item => item.id !== id);
    if (session.refs.length === before) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '引用不存在' };
    try { repo().save(session); } catch (error: any) { return { ok: false as const, code: 'unknown' as AiErrorCode, message: String(error?.message || error) }; }
    return { ok: true as const, session: sessionView(session) };
  });

  // ---------- P3：提案写回（L3）与授权执行（L4）----------
  // 模型只能提提案/请求；写回与生图都由用户在界面上点击后走这里，主进程校验 revision 与逐段 before。
  ipcMain.handle('ai:proposal-apply', (_e, payload: any) => {
    const session = repo().get(String(payload?.sessionId ?? ''));
    if (!session) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '会话不存在' };
    const message = findAssistantMessage(session, String(payload?.messageId ?? ''));
    if (!message) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '找不到这条回答' };
    if (message.status !== 'complete') return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '这条回答还没完成，不能应用提案' };
    const proposal = parseProposal(messageTextOf(message));
    if (!proposal) return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '这条回答里没有可应用的提案' };

    const proposals = session.proposals || [];
    const existing = proposals.find(item => item.messageId === message.id);
    if (existing?.status === 'applied') {
      return { ok: true as const, session: sessionView(session), record: existing, appliedCount: 0, already: true };
    }
    if (existing?.status === 'rejected') {
      return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '这条提案已被忽略，请让模型重新生成' };
    }
    if (!options.gen) return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '生图设置不可用，无法写回' };

    const recordConflict = (reason: string) => {
      const record: AiProposalRecord = {
        id: newProposalRecordId(), messageId: message.id, at: new Date().toISOString(),
        status: 'conflict', summary: proposal.summary, baseRevision: String(message.baseRevision || ''), reason
      };
      session.proposals = [...proposals.filter(item => item.messageId !== message.id), record].slice(-50);
      try { repo().save(session); } catch (error) { console.warn('[ai] 会话落盘失败', error); }
      return { ok: false as const, code: 'conflict' as AiErrorCode, message: reason, session: sessionView(session) };
    };

    const snapshot = genSnapshot();
    if (!message.baseRevision) return recordConflict('这条消息没有修订基线，无法确认数据未被改动');
    if (proposalRevision(snapshot) !== message.baseRevision) {
      return recordConflict('提示词在确认前已改动，这张提案已失效，请让 AI 重新生成');
    }
    const plan = applyProposalEdits(snapshot, proposal, { modelKeys: snapshot.modelKeys });
    if (!plan.ok) {
      if (plan.code === 'conflict') return recordConflict(plan.message);
      return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: plan.message };
    }
    if (!plan.applied.length && !plan.paramKeys.length) {
      return { ok: true as const, session: sessionView(session), record: null, appliedCount: 0, already: false };
    }

    const patch: AiGenPatch = { promptSegments: plan.next.promptSegments, negativeSegments: plan.next.negativeSegments };
    if (plan.next.steps !== undefined) patch.steps = plan.next.steps;
    if (plan.next.model !== undefined) patch.model = plan.next.model;
    const applied = options.gen.apply(patch);
    if (!applied.ok) return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: applied.message };

    const record: AiProposalRecord = {
      id: newProposalRecordId(), messageId: message.id, at: new Date().toISOString(),
      status: 'applied', summary: proposal.summary, baseRevision: String(message.baseRevision),
      revisionAfter: proposalRevision(applied.snapshot), applied: plan.applied, paramKeys: plan.paramKeys
    };
    session.proposals = [...proposals.filter(item => item.messageId !== message.id), record].slice(-50);
    session.revision = (Number(session.revision) || 0) + 1;
    try { repo().save(session); }
    catch (error: any) { return { ok: false as const, code: 'unknown' as AiErrorCode, message: String(error?.message || error) }; }
    return { ok: true as const, session: sessionView(session), record, appliedCount: plan.applied.length + plan.paramKeys.length, already: false };
  });

  ipcMain.handle('ai:proposal-reject', (_e, payload: any) => {
    const session = repo().get(String(payload?.sessionId ?? ''));
    if (!session) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '会话不存在' };
    const message = findAssistantMessage(session, String(payload?.messageId ?? ''));
    if (!message) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '找不到这条回答' };
    const proposal = parseProposal(messageTextOf(message));
    if (!proposal) return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '这条回答里没有提案' };
    const proposals = session.proposals || [];
    const existing = proposals.find(item => item.messageId === message.id);
    if (existing?.status === 'applied') {
      return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '已经应用过的提案不能忽略' };
    }
    if (existing?.status === 'rejected') {
      return { ok: true as const, session: sessionView(session), record: existing };
    }
    const record: AiProposalRecord = {
      id: newProposalRecordId(), messageId: message.id, at: new Date().toISOString(),
      status: 'rejected', summary: proposal.summary, baseRevision: String(message.baseRevision || ''), reason: '用户忽略'
    };
    session.proposals = [...proposals.filter(item => item.messageId !== message.id), record].slice(-50);
    try { repo().save(session); }
    catch (error: any) { return { ok: false as const, code: 'unknown' as AiErrorCode, message: String(error?.message || error) }; }
    return { ok: true as const, session: sessionView(session), record };
  });

  ipcMain.handle('ai:action-issue', (_e, payload: any) => {
    const session = repo().get(String(payload?.sessionId ?? ''));
    if (!session) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '会话不存在' };
    const message = findAssistantMessage(session, String(payload?.messageId ?? ''));
    if (!message) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '找不到这条回答' };
    if (message.status !== 'complete') return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '这条回答还没完成，不能授权执行' };
    const proposal = parseProposal(messageTextOf(message));
    if (!proposal?.action || proposal.action.tool !== 'generate') {
      return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: '这条回答里没有生图请求' };
    }
    const normalized = normalizeGenerateArgs(proposal.action.args, { modelKeys: genSnapshot().modelKeys });
    if (!normalized.ok) return { ok: false as const, code: 'invalid_input' as AiErrorCode, message: normalized.message };
    const done = (session.actions || []).find(item => item.messageId === message.id && item.status === 'ok');
    if (done) {
      return { ok: false as const, code: 'conflict' as AiErrorCode, message: '这条请求已经生成过了；需要再生成请让 AI 重新提案' };
    }
    const { ticket } = tickets.issue({ sessionId: session.id, messageId: message.id, tool: 'generate', args: normalized.args });
    return {
      ok: true as const,
      ticket: {
        actionId: ticket.actionId, tool: ticket.tool, args: ticket.args,
        argsHash: ticket.argsHash, issuedAt: ticket.issuedAt, expiresAt: ticket.expiresAt
      }
    };
  });

  ipcMain.handle('ai:action-claim', (_e, payload: any) => {
    const claimed = tickets.claim(String(payload?.actionId ?? ''));
    if (!claimed.ok) return claimed;
    const ticket = claimed.ticket;
    return {
      ok: true as const,
      ticket: {
        actionId: ticket.actionId, tool: ticket.tool, args: ticket.args,
        argsHash: ticket.argsHash, expiresAt: ticket.expiresAt
      }
    };
  });

  ipcMain.handle('ai:action-result', (_e, payload: any) => {
    const status = payload?.status === 'ok' || payload?.status === 'cancelled' ? payload.status : 'error';
    const argsUsed = payload?.argsUsed && typeof payload.argsUsed === 'object' ? payload.argsUsed as AiGenerateArgs : undefined;
    const done = tickets.complete(String(payload?.actionId ?? ''), { status, argsUsed });
    if (!done.ok) return done;
    const ticket = done.ticket;
    const session = repo().get(ticket.sessionId);
    if (!session) return { ok: false as const, code: 'not_found' as AiErrorCode, message: '会话不存在或已删除，无法记录回执' };
    const record = payload?.record && typeof payload.record === 'object' ? payload.record : {};
    const receipt: AiActionReceipt = {
      actionId: ticket.actionId,
      messageId: ticket.messageId,
      at: new Date().toISOString(),
      tool: 'generate',
      argsHash: ticket.argsHash,
      match: done.match,
      status: status === 'ok' && !done.match ? 'error' : status,
      ...(record.id ? { recordId: String(record.id).slice(0, 80) } : {}),
      ...(Array.isArray(record.files) ? { files: record.files.map(String).slice(0, 100) } : {}),
      ...(record.model ? { model: String(record.model).slice(0, 80) } : {}),
      ...(status === 'ok' && !done.match
        ? { error: '实际执行参数与授权参数不一致' }
        : (payload?.error ? { error: String(payload.error).slice(0, 500) } : {}))
    };
    session.actions = [...(session.actions || []), receipt].slice(-50);
    try { repo().save(session); }
    catch (error: any) { return { ok: false as const, code: 'unknown' as AiErrorCode, message: String(error?.message || error) }; }
    // 授权生图经 gen:run 写了新历史：通知生成页重读历史（与写回的 gen:changed 同一个事件）。
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue;
      try { win.webContents.send('gen:changed', { source: 'ai-action' }); } catch { /* 窗口关掉不影响回执 */ }
    }
    return { ok: true as const, receipt, session: sessionView(session) };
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
