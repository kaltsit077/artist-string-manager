// AI 模块的纯类型层。以 type / interface 为主，只允许自带版本常量（不依赖任何兄弟模块）。
// 原因：scripts/verify-ai.cjs 用 transpile + vm 直接跑这些模块，`import type` 会被抹掉，
// 一旦出现值导入（import { X } from './xxx'），vm 里就没有兄弟模块可解析。跨模块的常量放 providers.ts。

/** 阶段 1 只实现 openai-compatible；其余三种先登记协议名，适配器留到阶段 3 之后。 */
export type AiProtocol = 'openai-compatible' | 'openai-responses' | 'anthropic-messages' | 'google-gemini';

/** 错误分类：渲染层按 code 判断，不解析中文文案（与参考项目「按 code 判断」一致）。 */
export type AiErrorCode =
  | 'ok'
  | 'no_key'
  | 'no_safe_storage'
  | 'no_vision'
  | 'image_unavailable'
  | 'auth'
  | 'not_found'
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'rate_limit'
  | 'bad_request'
  | 'provider'
  | 'corrupt_data'
  | 'invalid_input'
  | 'unknown';

/**
 * 最近一次连接测试结果。`models` 只是本次探测到的模型数量，
 * 完整清单只在测试响应里回一次，不落盘（避免把服务商目录当成本地模型表）。
 */
export type AiTestResult = {
  at: string;
  ok: boolean;
  code: AiErrorCode;
  message: string;
  modelCount?: number;
};

/** 落盘的服务商：keyCipher 是 safeStorage 密文的 base64，永不返回渲染层。 */
export type AiProvider = {
  id: string;
  name: string;
  protocol: AiProtocol;
  baseUrl: string;
  keyCipher: string;
  enabled: boolean;
  lastTest: AiTestResult | null;
};

/** 渲染层看到的样子：没有密文，只有「有没有 Key」和尾号。 */
export type AiProviderView = Omit<AiProvider, 'keyCipher'> & {
  hasKey: boolean;
  keyTail: string;
};

export type AiProviderInput = {
  id?: string;
  name?: string;
  protocol?: AiProtocol;
  baseUrl?: string;
  /** 明文只在保存的一瞬间存在；空串表示「不改动已有的 Key」。 */
  key?: string;
  clearKey?: boolean;
  enabled?: boolean;
};

/** 能力三源分离：declared（目录/声明）、manual（用户手标）、probe（真实请求推断）。 */
export type AiCapsSource = 'declared' | 'manual' | 'probe';

export type AiCaps = {
  text: boolean;
  vision: boolean;
  tools: boolean;
  json: boolean;
  stream: boolean;
  reasoning: boolean;
};

export type AiModelParams = {
  temperature?: number | null;
  topP?: number | null;
  reasoningEffort?: 'low' | 'medium' | 'high' | null;
};

export type AiModel = {
  id: string;
  providerId: string;
  /** 发给服务商的真实 model id，例如 deepseek-chat。 */
  modelId: string;
  displayName: string;
  contextWindow: number;
  maxOutputTokens: number;
  caps: AiCaps;
  capsSource: AiCapsSource;
  params: AiModelParams;
};

/** 任务类型：chat/reverse/optimize 可用，diagnose/style/batch 只建枚举预留路由（阶段 2 方案 §7）。 */
export type AiTask = 'chat' | 'reverse' | 'optimize' | 'diagnose' | 'style' | 'batch';
export const AI_TASKS: AiTask[] = ['chat', 'reverse', 'optimize', 'diagnose', 'style', 'batch'];
/** 阶段 2 做到可用的三个任务；其余只留路由与 UI 标注。 */
export const READY_TASKS: AiTask[] = ['chat', 'reverse', 'optimize'];

/** 任务 -> 模型。chat 必填且语义不变；其余键缺省为空串表示回落 chat。 */
export type AiRoutes = {
  chat: string;
  reverse?: string;
  optimize?: string;
  diagnose?: string;
  style?: string;
  batch?: string;
};

/** 预设的输出结构约束（挂在预设上，不设 session.output，避免两处真相）。 */
export type AiPresetOutput = {
  language: 'auto' | 'zh' | 'en';
  format: 'tags' | 'blocks' | 'prose';
  maxTags: number | null;
  includeExplanation: boolean;
};

/** 预设的九区块（数据形状，不是界面结构；空字段不拼）。 */
export type AiPresetSections = {
  role?: string;
  goal?: string;
  procedure?: string;
  depth?: string;
  output?: string;
  syntax?: string;
  habits?: string;
  vision?: string;
  constraints?: string;
};

/** 预设快照：versions 只留最近 10 份，回滚 = 用旧快照生成新版本。 */
export type AiPresetVersion = {
  version: number;
  at: string;
  sections: AiPresetSections;
  override: string;
  output: AiPresetOutput;
};

export type AiPreset = {
  id: string;
  name: string;
  task: AiTask;
  /** 从系统预设克隆时记源 id；用户自建为空串。 */
  cloneOf?: string;
  sections: AiPresetSections;
  /** 高级全文：非空时整段替换 sections 主体（不做反向拆解）。 */
  override: string;
  output: AiPresetOutput;
  currentVersion: number;
  versions: AiPresetVersion[];
  createdAt: string;
  updatedAt: string;
  /** 系统预设带此标记，只读不可改，只能克隆。 */
  system?: boolean;
};

export type AiFallback = {
  enabled: boolean;
  order: string[];
};

/** data/ai/providers.json */
export type AiProvidersFile = {
  version: number;
  providers: AiProvider[];
  models: AiModel[];
  routes: AiRoutes;
  fallback: AiFallback;
};

/** data/ai/usage.json —— 阶段 1 只记账，不做费用统计界面。 */
export type AiUsageEntry = {
  at: string;
  sessionId: string;
  modelId: string;
  input: number;
  output: number;
  /** 本地字符估算，不是服务商账单。 */
  estimated: true;
};

export type AiUsageFile = {
  version: number;
  entries: AiUsageEntry[];
};

// ---------- 会话与消息（S1.6）----------

/** 一次调用的用量。estimated=true 表示本地字符估算，不是服务商账单。 */
export type AiUsage = {
  input: number;
  output: number;
  estimated: boolean;
};

/**
 * 消息内容用 parts 数组：阶段 1 只有 text，
 * 图片与工具结果在阶段 3 之后追加种类，不改外层消息结构。
 */
export type AiMessagePart =
  | { type: 'text'; text: string }
  | { type: 'image'; refId: string }
  | { type: 'tool'; callId: string; name: string; status: 'pending' | 'ok' | 'error'; output?: string };

export type AiMessageStatus = 'complete' | 'streaming' | 'error' | 'aborted';

export type AiMessage = {
  id: string;
  role: 'user' | 'assistant' | 'system';
  parts: AiMessagePart[];
  status: AiMessageStatus;
  error?: string;
  usage?: AiUsage;
  /** 这条回答实际用的模型（会话切模型时，历史消息各自保留自己的模型）。 */
  modelId?: string;
  createdAt: string;
  completedAt?: string;
};

export type AiContextState = {
  used: number;
  limit: number;
  /** 本地估算，界面上要标出来。 */
  estimated: true;
  /** 本轮因超出预算未发送的引用图数量（阶段 2）；旧会话没有此字段。 */
  omittedImages?: number;
};

/** 会话内的图片登记表：只存路径与 sha1，不复制图片到 data/ai/。 */
export type AiRef = {
  id: string;
  kind: 'file';
  label: string;
  absPath: string;
  width: number;
  height: number;
  bytes: number;
  sha1: string;
  addedAt: string;
};

export type AiSession = {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  /** 会话当前使用的模型；切换只影响后续请求，不改历史消息。 */
  modelId: string;
  /** 任务只决定「用哪份预设、哪个模型、要什么输入」，不另建会话结构。 */
  task: AiTask;
  /** 当前选中的预设 id（系统或用户）；为空表示用任务默认系统预设。 */
  presetId?: string;
  /** 记录用：会话建于哪个预设版本；不作为重放依据。 */
  presetVersion?: number;
  /** 临时指令，放 system 最后；不进消息历史（避免被当成用户说过的话）。 */
  instruction?: string;
  /** 图片登记表；parts.image.refId 是引用关系，删登记不改历史消息。 */
  refs?: AiRef[];
  messages: AiMessage[];
  context: AiContextState;
  status: 'idle' | 'running' | 'error';
  /** 阶段 3 预留：写入编辑器的修订号基线。阶段 1/2 恒为 0。 */
  revision: number;
};

/** 会话列表项：不读全量消息，只给列表需要的字段。 */
export type AiSessionMeta = {
  id: string;
  title: string;
  updatedAt: string;
  messageCount: number;
  modelId: string;
  status: AiSession['status'];
};

/** data/ai/presets.json —— 只存用户预设；系统预设写在 presets.ts，不进文件。 */
export type AiPresetsFile = {
  version: number;
  presets: AiPreset[];
};
