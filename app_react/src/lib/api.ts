// preload 桥接的类型化入口。通道名与 docs/baselines/ipc-contract.json 一一对应，
// 这里只做类型声明，不在渲染层做任何数据加工。

import type {
  ComboRecord, DictItem, DictStatus, Groups, ImportRecord, ParsedPrompt, Section, Snapshot, Tag
} from '../types';
// AI 模块的类型定义在主进程侧（electron/lib/ai/types.ts），只有 type、不含运行时代码，可以安全跨引。
import type {
  AiActionReceipt, AiCaps, AiContextState, AiErrorCode, AiGenerateArgs, AiMessage, AiModel, AiPreset,
  AiProposalRecord, AiProviderInput, AiProviderView, AiRef, AiRoutes, AiSession, AiSessionMeta, AiTask, AiUsage
} from '../../electron/lib/ai/types';
// 法典数据模型与回执类型也在主进程纯模块里（type-only，跨引不增加运行时依赖）。
import type { CodexResult } from '../../electron/lib/prompt-codex';
import type { ImageMetaReport } from './image-meta';

type Unwrap<T> = T extends (...args: any[]) => Promise<infer R> ? R : never;

/** 艺术字体状态：id 决定选字体写进图层的值，family 是 FontFace / ctx.font 用的名字。 */
export type ArtFontStatus = { id: string; label: string; family: string; downloaded: boolean; };

/** 主进程推送的生成进度：start=一轮开始，image=落盘一张（只走普通出图请求，没有逐帧预览）；runId 用来丢弃上一轮残留事件。 */
export type GenProgressEvent = {
  runId: string;
  stage: 'start' | 'image';
  done: number;
  total: number;
  batch?: number;
  image?: { file: string; url: string; seed: number };
};

/** AI：服务商列表（密文永不出主进程）。 */
export type AiProvidersPayload = {
  ok: true;
  providers: AiProviderView[];
  models: AiModel[];
  routes: AiRoutes;
  fallback: { enabled: boolean; order: string[] };
  /** 系统安全存储是否可用；false 时界面要提前说明「保存 Key 会失败」。 */
  encryption: { available: boolean };
};

export type AiFail = { ok: false; code: AiErrorCode; message: string };

/** 模型表单的输入形状；不填的数值字段由主进程给保守默认值。 */
export type AiModelInput = {
  id?: string;
  providerId?: string;
  modelId?: string;
  displayName?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  caps?: Partial<AiCaps>;
  capsSource?: 'declared' | 'manual';
  params?: { temperature?: number | null; topP?: number | null; reasoningEffort?: 'low' | 'medium' | 'high' | null };
};

/** 主进程推给渲染层的 AI 事件：按 seq 去重，按 messageId 落到对应消息。 */
export type AiEvent = {
  sessionId: string;
  seq: number;
  kind: 'start' | 'delta' | 'done' | 'trimmed' | 'session';
  messageId?: string;
  text?: string;
  status?: 'complete' | 'error' | 'aborted' | 'streaming';
  error?: string;
  usage?: AiUsage | null;
  context?: AiContextState;
  /** trimmed：本次丢弃的历史条数与实际发送用量。 */
  dropped?: number;
  /** trimmed：本轮因超出预算未发送的引用图数量。 */
  omittedImages?: number;
  used?: number;
  limit?: number;
  modelId?: string;
};

export type AiTestResponse = {
  ok: boolean;
  code: AiErrorCode;
  message: string;
  /** /models 探测到的模型 id（只回本次，不落盘）。 */
  models?: string[];
  provider?: AiProviderView;
};

export type AiPresetsPayload = {
  ok: true;
  presets: AiPreset[];
  system: AiPreset[];
  routes: AiRoutes;
};

/** P3：提案应用结果；冲突时主进程会把冲突回执写进 session 一并返回，界面据此把卡片标成已失效。 */
export type AiProposalApplyResult =
  | { ok: true; session: AiSession; record: AiProposalRecord | null; appliedCount: number; already: boolean }
  | { ok: false; code: AiErrorCode; message: string; session?: AiSession };

export type AiProposalRejectResult =
  | { ok: true; session: AiSession; record: AiProposalRecord }
  | AiFail;

/** 授权生图票据：一次性、argsHash 绑定参数、5 分钟过期。 */
export type AiActionTicketView = {
  actionId: string;
  tool: 'generate';
  args: AiGenerateArgs;
  argsHash: string;
  expiresAt: number;
  issuedAt?: number;
};

export type AiActionResultPayload = {
  actionId: string;
  status: 'ok' | 'error' | 'cancelled';
  argsUsed?: AiGenerateArgs;
  record?: { id?: string; files?: string[]; model?: string };
  error?: string;
};

export type AiActionResultResponse =
  | { ok: true; receipt: AiActionReceipt; session: AiSession }
  | AiFail;

/** 图片创作导出目标：file = 单张另存为的具体路径；dir = 多张一次选中后写入的文件夹。 */
export type ComicExportTarget = { kind: 'file' | 'dir'; path: string };
export type ComicExportStartResult = { canceled: true } | { canceled: false; target: ComicExportTarget };

export type ArtistApi = {
  snapshot: () => Promise<Snapshot>;
  /** 词库数据文件版本戳（mtime+size）；窗口聚焦时先比它，没变就不重读 snapshot。 */
  libraryStamp: () => Promise<string>;
  save: (groups: Groups) => Promise<Snapshot>;
  saveSections: (sections: Section[]) => Promise<Snapshot>;
  /** 另一个窗口改写词库后的推送；返回取消订阅函数。 */
  onLibraryChanged: (cb: () => void) => () => void;
  deleteGroup: (name: string) => Promise<{ trash: string; group: unknown }>;

  pickImages: (multiple?: boolean) => Promise<string[]>;
  importImages: (group: string, tag: Tag, files: string[]) => Promise<{ count: number; folder: string; files: string[] }>;
  firstImage: (folder: string, preferred?: string) => Promise<string | null>;
  /** 批量首图：一屏词条卡一次 IPC 解决（顺序与入参一致）。 */
  firstImages: (items: Array<{ folder: string; preferred?: string }>) => Promise<Array<string | null>>;
  setPreviewImage: (folder: string, file: string) => Promise<unknown>;
  clearImages: (folder: string) => Promise<unknown>;
  moveImages: (folder: string, group: string, copy?: boolean) => Promise<string>;
  moveImagesMany: (moves: Array<{ rel: string; target: string }>) => Promise<Array<{ rel: string; moved: string }>>;
  listImages: (folder: string) => Promise<Array<{ file: string; url: string }>>;
  showInFolder: (folder: string, file?: string) => Promise<boolean>;

  importLegacy: () => Promise<{ canceled?: boolean }>;
  exportData: () => Promise<boolean>;
  /** 图片创作导出第一步：只弹一次保存框（单张另存为文件 / 多张选文件夹并确认覆盖）。 */
  comicExportStart: (names: string[]) => Promise<ComicExportStartResult>;
  /** 图片创作导出第二步：把一张 PNG 字节写到刚才选定的目标。 */
  comicExportWrite: (payload: { target: ComicExportTarget; name: string; data: Uint8Array }) => Promise<{ path: string }>;
  openFolder: (path: string) => Promise<unknown>;
  openLink: (url: string) => Promise<unknown>;
  copy: (text: string) => Promise<unknown>;
  readClipboard: () => Promise<string>;

  topmost: (value: boolean) => Promise<unknown>;
  openQuickPalette: () => Promise<unknown>;
  root: () => Promise<string>;

  loadHistory: () => Promise<ComboRecord[]>;
  saveHistory: (history: ComboRecord[]) => Promise<unknown>;

  promptParse: (text: string) => Promise<ParsedPrompt>;
  promptCommit: (payload: PromptCommitPayload) => Promise<CommitResult>;
  translate: (text: string, cat?: string) => Promise<{ zh: string; en: string }>;
  retranslateGroup: (group: string) => Promise<{
    changed: number; byDictionary: number; byGoogle: number; backup: string; notes: Record<string, string>;
  }>;
  undoRetranslate: (payload: { backup: string; group: string; notes: Record<string, string> }) =>
    Promise<{ restored: number; snapshot: Snapshot }>;

  translationStatus: () => Promise<{ configured: boolean; provider: string }>;
  translationSave: (key: string) => Promise<{ configured: boolean; provider: string }>;
  /** 目标语言默认 zh-CN（英译中）；中译英传 'en'。 */
  translateGoogle: (texts: string[], target?: 'zh-CN' | 'en') => Promise<string[]>;

  listImports: () => Promise<ImportRecord[]>;

  dictStatus: () => Promise<DictStatus>;
  dictSearch: (query: string, limit?: number) => Promise<DictItem[]>;
  dictSearchPage: (query: string, limit: number, offset: number) => Promise<{ items: DictItem[]; total: number }>;
  dictLookup: (texts: string[]) => Promise<string[]>;
  dictImport: () => Promise<DictStatus & { filled?: number } | null>;
  dictDownload: () => Promise<DictStatus & { filled?: number; sourceUrl?: string }>;
  dictUrls: () => Promise<string[]>;

  /** 内置艺术字体包：清单、下载、取字节（渲染层注册 FontFace 用）。 */
  fontList: () => Promise<Array<ArtFontStatus>>;
  fontDownload: (id: string) => Promise<Array<ArtFontStatus>>;
  fontBuffer: (id: string) => Promise<Uint8Array | null>;
  /** 法典：有缓存直接回缓存（离线可用）；没有有效缓存时由主进程联网拉取三套页面并写 data/.cache。 */
  codexLoad: () => Promise<CodexResult>;
  /** 法典：强制从 nai4.top 重新拉取；失败返回 ok:false，旧缓存保留。 */
  codexUpdate: () => Promise<CodexResult>;

  danbooruSearch: (query: string, limit?: number, page?: number) => Promise<any>;
  danbooruCount: (query: string) => Promise<number>;
  danbooruImage: (url: string) => Promise<string>;
  danbooruImport: (payload: any) => Promise<any>;

  pngRead: (path?: string) => Promise<ImageMetaReport & { fileName?: string }>;
  imageBase64: (input: string) => Promise<string | null>;
  promptReadFile: (path: string) => Promise<{ text: string; fileName: string }>;

  genOptions: () => Promise<{ models: Array<{ key: string; label: string }>; samplers: Array<{ key: string; label: string }>; sizes: Array<{ key: string; width: number; height: number }> }>;
  genSettings: () => Promise<{ hasKey: boolean; model: string; groups?: string[]; favorites?: string[]; stylePresets?: any[]; charCaptions?: any[]; charPromptPresets?: any[]; generationGroup?: string; fileNamePrefix?: string; steps?: number; batchCount?: number; batchInterval?: number; keyTail?: string; endpoint?: string; accounts?: Array<{ id: string; name: string; tail: string; kind?: 'official' | 'relay'; endpoint?: string; imageEndpoint?: string; hasKey?: boolean }>; activeId?: string; proxy?: { mode: string; url: string }; subscription?: { anlas: number | null; tier: string; expiresAt: string; active: boolean }; canvasMode?: boolean; canvasLayout?: any; textView?: 'bench' | 'canvas'; promptSegments?: Array<{ id: string; name: string; text: string; negative?: string; group?: string; enabled?: boolean }>; negativeSegments?: Array<{ id: string; name: string; text: string; negative?: string; group?: string; enabled?: boolean }>; promptSegmentPresets?: Array<{ id: string; name: string; segments: Array<{ id: string; name: string; text: string; negative?: string; group?: string; enabled?: boolean }> }>; segmentNamePresets?: string[] }>;
  genAccountKey: (id: string) => Promise<string>;
  genSave: (payload: any) => Promise<any>;
  genTest: () => Promise<{ ok: boolean; subscription?: any }>;
  genRun: (payload: any) => Promise<{ record: any; records?: any[]; summary?: any; total: number; subscription?: any; cancelled?: boolean }>;
  /** 生图队列：取消在飞生成；已落盘的张仍保留为一条记录（返回结果带 cancelled: true）。 */
  genCancel: () => Promise<{ ok: boolean; cancelled: boolean }>;
  /** 生图队列：暂停 / 继续当前批量在张与张之间的推进（不打断正在采样的一帧）。 */
  genPause: (paused: boolean) => Promise<{ ok: boolean; paused: boolean; running?: boolean }>;
  onGenProgress: (cb: (event: GenProgressEvent) => void) => () => void;
  /** 余额/订阅更新广播（测试连接、生成完成等）：顶栏剩余 Anlas 据此即时刷新。 */
  onGenSubscription: (cb: (subscription: any) => void) => () => void;
  /** 历史摘要列表（不含 fields / charCaptions / negative 整段快照）；全文按需 genRecord。 */
  genHistory: () => Promise<any[]>;
  genHistoryStamp: () => Promise<string>;
  genRecord: (id: string | number) => Promise<any | null>;
  genHistoryPatch: (payload: { id: string; patch: { trashed?: boolean; group?: string; archive?: any } }) =>
    Promise<{ ok: boolean; record: any | null }>;
  genHistoryPatchMany: (payload: { ids: string[]; patch: { trashed?: boolean; group?: string } }) =>
    Promise<{ ok: boolean; records: any[] }>;
  genHistoryRemoveImages: (targets: Array<{ id: string; file: string }>) =>
    Promise<{ ok: boolean; records: any[] }>;
  genConvertCommit: () => Promise<{ added: number }>;
  genThumb: (rel: string) => Promise<string | null>;
  genSaveHistory: (list: any[]) => Promise<boolean>;
  genDelete: (id: string | number) => Promise<unknown>;
  /** 回收站批量永久删除：一次写盘，返回真正删掉的条数。 */
  genDeleteMany: (ids: Array<string | number>) => Promise<number>;
  genOpenFolder: () => Promise<unknown>;
  genShowInFolder: (rel: string) => Promise<boolean>;
  genQuote: (payload: any) => Promise<{ amount: number; perImage: number; count: number; details: string[]; balance: number | null; remaining: number | null; remainingCount: number | null; free: boolean }>;
  genExportZip: (ids?: string[]) => Promise<boolean>;
  /** 备份导出：按选中顺序编号 001.png…，导出副本去内嵌元数据，原图不动。 */
  genBackupExport: (items: Array<{ id: string; file: string }>, mode: 'zip' | 'folder') => Promise<boolean>;
  genConvertIndex: () => Promise<string[]>;
  genCopyImage: (file: string) => Promise<boolean>;

  trashImages: (rel: string) => Promise<string>;
  trashImagesMany: (rels: string[]) => Promise<Array<{ rel: string; trash: string }>>;
  trashRestore: (trash: string, rel: string) => Promise<boolean>;

  // AI 创作（阶段 1）：服务商 / 模型 / 会话 / 对话通道。全部走主进程，渲染层不出网。
  aiProviders: () => Promise<AiProvidersPayload>;
  aiProviderSave: (payload: AiProviderInput) => Promise<{ ok: true; provider: AiProviderView } | AiFail>;
  aiProviderTest: (payload: { id?: string; providerId?: string; baseUrl?: string; key?: string; modelId?: string }) => Promise<AiTestResponse>;
  aiProviderDelete: (id: string) => Promise<{ ok: true; providers: AiProviderView[]; models: AiModel[]; routes: AiRoutes } | AiFail>;
  aiModelSave: (payload: AiModelInput) => Promise<{ ok: true; model: AiModel; routes: AiRoutes } | AiFail>;
  aiModelDelete: (id: string) => Promise<{ ok: true; models: AiModel[]; routes: AiRoutes } | AiFail>;
  aiRouteSave: (payload: Partial<AiRoutes>) => Promise<{ ok: true; routes: AiRoutes } | AiFail>;

  /** 预设（P1）：系统随包只读，用户预设可增删改克隆回滚。 */
  aiPresets: () => Promise<AiPresetsPayload>;
  aiPresetSave: (payload: any) => Promise<{ ok: true; preset: AiPreset } | AiFail>;
  aiPresetDelete: (id: string) => Promise<{ ok: true; presets: AiPreset[] } | AiFail>;
  aiPresetClone: (payload: { fromId: string; name?: string }) => Promise<{ ok: true; preset: AiPreset } | AiFail>;
  aiPresetRestore: (payload: { id: string; version: number }) => Promise<{ ok: true; preset: AiPreset } | AiFail>;

  aiSessions: () => Promise<{ ok: true; sessions: AiSessionMeta[] }>;
  aiSession: (id: string) => Promise<{ ok: true; session: AiSession } | AiFail>;
  aiSessionNew: (payload: { modelId?: string; task?: AiTask; presetId?: string }) => Promise<{ ok: true; session: AiSession } | AiFail>;
  /** 白名单字段 patch（任务/预设/模型/临时指令），取代 aiSessionModel；切任务不清空消息。 */
  aiSessionPatch: (payload: { id: string; task?: AiTask; presetId?: string; modelId?: string; instruction?: string }) => Promise<{ ok: true; session: AiSession } | AiFail>;
  aiSessionDelete: (id: string) => Promise<{ ok: boolean }>;
  /** 单图引用（P1）：拖入路径或主进程弹框两种入口，阶段 2 只支持一张。 */
  aiRefAdd: (payload: { sessionId: string; kind: 'drop' | 'dialog'; path?: string; name?: string }) =>
    Promise<{ ok: true; ref: AiRef; session: AiSession } | AiFail>;
  aiRefRemove: (payload: { sessionId: string; refId: string }) => Promise<{ ok: true; session: AiSession } | AiFail>;
  aiSend: (payload: { sessionId: string; text: string; modelId?: string; refIds?: string[] }) =>
    Promise<{ ok: true; session: AiSession; messageId: string } | AiFail>;
  aiCancel: (payload: { sessionId: string }) => Promise<{ ok: true; cancelled: boolean } | AiFail>;
  onAiEvent: (cb: (event: AiEvent) => void) => () => void;
  /** P3：提案写回（主进程校验 revision + 逐段 before 后改 genSettings）与忽略。 */
  aiProposalApply: (payload: { sessionId: string; messageId: string }) => Promise<AiProposalApplyResult>;
  aiProposalReject: (payload: { sessionId: string; messageId: string }) => Promise<AiProposalRejectResult>;
  /** P3：授权生图三步——签发票据 → 一次性领取 → 调现有 gen:run → 回执。 */
  aiActionIssue: (payload: { sessionId: string; messageId: string }) => Promise<{ ok: true; ticket: AiActionTicketView } | AiFail>;
  aiActionClaim: (payload: { actionId: string }) => Promise<{ ok: true; ticket: AiActionTicketView } | AiFail>;
  aiActionResult: (payload: AiActionResultPayload) => Promise<AiActionResultResponse>;
  /** 主进程写回生图设置或新增生成记录后通知渲染层重读（非 invoke 通道）。 */
  onGenChanged: (cb: (event: { source?: string }) => void) => () => void;

  filePath: (file: File) => string;
};

export type PromptCommitEntry = {
  text: string;
  weight?: number;
  zh?: string;
  section?: string;
  target?: string;
  isArtistPrefix?: boolean;
  /** 该词条在库中原本所在的分组（仅跨分组重复时有值）。 */
  from?: string;
  /** true = 把原分组的同名词条移进目标分组；false = 按重复跳过。 */
  move?: boolean;
};

export type PromptCommitPayload = {
  name?: string;
  raw?: string;
  entries?: PromptCommitEntry[];
  importEntries?: boolean;
  saveRaw?: boolean;
  mode?: 'merge' | 'artist' | 'tag';
  skipDuplicates?: boolean;
  /** 跨分组去重：库中其他分组已有同名词条时按重复处理。 */
  dedupeAcross?: boolean;
  /** 'report'：同组重名时不写入也不静默跳过，把冲突条目回传给渲染层统一弹窗决定。 */
  conflictMode?: 'report';
  /** 整串存到哪个分组；不传则退回「整合串」。 */
  rawTarget?: string;
};

export type CommitResult = {
  added: number;
  skipped: number;
  moved?: number;
  created: string;
  mergeSaved: boolean;
  /** 整串实际落到的分组（rawTarget 非法时会退回「整合串」）。 */
  rawTarget?: string;
  breakdown: Record<string, number>;
  conflicts?: Array<{ key?: string; group: string; existingIndex: number; existing: any; incoming: any }>;
};

export function getApi(): ArtistApi | null {
  const api = (window as unknown as { artistApp?: ArtistApi }).artistApp;
  return api || null;
}
