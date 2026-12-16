// 预设与系统提示词的唯一实现（阶段 2 / S2.1）。
// 纯模块：不 import electron、不碰 fs，系统预设随包发布，用户预设由 ipc 层落盘。
//
// 硬约束：整个仓库只有本文件的 composeSystemPrompt 拼 system prompt。
// 组件里出现 role:'system' 视为违规；verify:ai 静态扫描 src/**/*.tsx?。
// 与 src/lib/format.ts#buildPrompt 的区别：那里拼的是发给 NovelAI 的出图提示词，
// 这里拼的是发给 LLM 的角色设定；输入、输出、消费方都不同，不合并、不互调。

import {
  AI_TASKS, type AiPreset, type AiPresetOutput, type AiPresetSections,
  type AiPresetVersion, type AiTask
} from './types';

/** 随包发布的只读系统预设；带 system 标记，界面不可编辑、只能克隆。 */
export const SYSTEM_PRESETS: AiPreset[] = [
  {
    id: 'sys_chat_v1',
    name: '创作对话',
    task: 'chat',
    system: true,
    cloneOf: '',
    sections: {
      role: '你是朱砂档案里的创作搭档，熟悉二次元图像生成与漫画分镜。',
      goal: '帮用户把创作意图理清、说清、可执行。',
      procedure: '先确认用户想画什么，再给具体建议；不确定就问，不替用户拍板。',
      output: '用自然语言回答，必要时分点，别堆砌词条。',
      constraints: '不虚构工具、不虚构已经生成的图，不擅自改动用户已有的提示词。'
    },
    override: '',
    output: { language: 'auto', format: 'prose', maxTags: null, includeExplanation: false },
    currentVersion: 1,
    versions: [],
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z'
  },
  {
    id: 'sys_reverse_brief_v1',
    name: '反推 · 只要词条',
    task: 'reverse',
    system: true,
    cloneOf: '',
    sections: {
      role: '你是资深二次元图像分析助手。',
      goal: '从图片反推出可用的 NovelAI 英文提示词。',
      procedure: '先定画风与媒介，再定人物与构图，最后补光影与画质。',
      depth: '只写画面里看得见的元素，不猜测设定与画师名。',
      output: '只输出一行英文小写词条，逗号分隔，不要任何解释、标题或编号。',
      syntax: '权重写成 1.2::tag:: 的形式；普通词条不加权重。',
      constraints: '不要输出中文说明，不要编造画师名，不要描述画面里不存在的东西。'
    },
    override: '',
    output: { language: 'en', format: 'tags', maxTags: 60, includeExplanation: false },
    currentVersion: 1,
    versions: [],
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z'
  },
  {
    id: 'sys_reverse_structured_v1',
    name: '反推 · 分段 + 理由',
    task: 'reverse',
    system: true,
    cloneOf: '',
    sections: {
      role: '你是资深二次元图像分析助手。',
      goal: '从图片反推出可用的 NovelAI 提示词，并解释每一段的判断。',
      procedure: '先定画风与媒介，再定人物与构图，最后补光影与画质。',
      depth: '只写画面里看得见的元素，不猜测设定与画师名。',
      output: '按 画风 / 人物 / 构图 / 光影 / 画质 五段输出，每段一句话理由加该段英文词条；末尾另起一行给出完整词条。',
      syntax: '词条用英文小写，逗号分隔，权重写成 1.2::tag::。',
      constraints: '不要编造画师名，不要描述画面里不存在的东西；理由用中文，词条用英文。'
    },
    override: '',
    output: { language: 'zh', format: 'blocks', maxTags: 60, includeExplanation: true },
    currentVersion: 1,
    versions: [],
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z'
  },
  {
    id: 'sys_optimize_v1',
    name: '提示词优化',
    task: 'optimize',
    system: true,
    cloneOf: '',
    sections: {
      role: '你是 NovelAI 提示词优化助手。',
      goal: '逐段诊断现有提示词并给出改写文本。',
      procedure: '先指出每段的问题（冗余、冲突、权重不当），再给改写后的段落。',
      depth: '保留原分段结构，不合并、不重排、不删停用段。',
      output: '按原分段顺序逐段输出「诊断」与「改写」，最后给一句整体建议。',
      constraints: '只输出建议文本，不修改用户数据；不要把 // 注释行或 15::a, b:: 权重块拆开。'
    },
    override: '',
    output: { language: 'zh', format: 'blocks', maxTags: null, includeExplanation: true },
    currentVersion: 1,
    versions: [],
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z'
  }
];

export const PRESET_LIMITS = {
  maxPresets: 50,
  maxSectionChars: 4000,
  maxOverrideChars: 12000,
  maxVersions: 10,
  maxNameChars: 40
} as const;

const SECTION_ORDER: Array<keyof AiPresetSections> = [
  'role', 'goal', 'procedure', 'depth', 'output', 'syntax', 'habits', 'vision', 'constraints'
];

export function normalizeTask(value: unknown): AiTask {
  const task = String(value ?? '');
  return (AI_TASKS as string[]).includes(task) ? (task as AiTask) : 'chat';
}

export function defaultOutput(task: AiTask): AiPresetOutput {
  if (task === 'reverse') return { language: 'en', format: 'tags', maxTags: 60, includeExplanation: false };
  return { language: 'auto', format: 'prose', maxTags: null, includeExplanation: false };
}

export function normalizeOutput(raw: any, fallback: AiPresetOutput): AiPresetOutput {
  const language = ['auto', 'zh', 'en'].includes(String(raw?.language)) ? raw.language : fallback.language;
  const format = ['tags', 'blocks', 'prose'].includes(String(raw?.format)) ? raw.format : fallback.format;
  const maxTags = raw?.maxTags === null || raw?.maxTags === undefined
    ? fallback.maxTags
    : Math.max(1, Math.min(200, Math.round(Number(raw.maxTags) || fallback.maxTags || 60)));
  return {
    language,
    format,
    maxTags,
    includeExplanation: typeof raw?.includeExplanation === 'boolean' ? raw.includeExplanation : fallback.includeExplanation
  };
}

export function normalizeSections(raw: any): AiPresetSections {
  const out: AiPresetSections = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of SECTION_ORDER) {
    const value = raw[key];
    if (typeof value !== 'string' || !value.trim()) continue;
    out[key] = value.slice(0, PRESET_LIMITS.maxSectionChars);
  }
  return out;
}

function normalizeVersion(raw: any): AiPresetVersion | null {
  if (!raw || typeof raw !== 'object') return null;
  return {
    version: Math.max(1, Math.round(Number(raw.version) || 1)),
    at: String(raw.at ?? new Date().toISOString()),
    sections: normalizeSections(raw.sections),
    override: typeof raw.override === 'string' ? raw.override.slice(0, PRESET_LIMITS.maxOverrideChars) : '',
    output: normalizeOutput(raw.output, defaultOutput('chat'))
  };
}

export type NormalizePresetResult =
  | { ok: true; preset: AiPreset }
  | { ok: false; code: 'invalid_input'; message: string };

/**
 * 归一化用户预设。系统预设不进文件，传进来的若带 system 标记一律按普通用户预设克隆处理。
 * 版本推进由调用方决定（save 时 +1），这里只钳制字段与裁剪 versions。
 */
export function normalizePreset(raw: any, previous: AiPreset | null = null): NormalizePresetResult {
  if (!raw || typeof raw !== 'object') return { ok: false, code: 'invalid_input', message: '预设数据无效' };
  const task = normalizeTask(raw.task ?? previous?.task);
  const name = String(raw.name ?? previous?.name ?? '').trim().slice(0, PRESET_LIMITS.maxNameChars) || '未命名预设';
  const sections = normalizeSections(raw.sections ?? previous?.sections);
  const override = typeof raw.override === 'string'
    ? raw.override.slice(0, PRESET_LIMITS.maxOverrideChars)
    : (previous?.override || '');
  const output = normalizeOutput(raw.output ?? previous?.output, defaultOutput(task));
  const versions = (Array.isArray(raw.versions) ? raw.versions : (previous?.versions || []))
    .map((item: any) => normalizeVersion(item))
    .filter((item: AiPresetVersion | null): item is AiPresetVersion => Boolean(item))
    .slice(-PRESET_LIMITS.maxVersions);
  const now = new Date().toISOString();
  return {
    ok: true,
    preset: {
      id: String(raw.id ?? previous?.id ?? '').trim(),
      name,
      task,
      cloneOf: String(raw.cloneOf ?? previous?.cloneOf ?? '').trim(),
      sections,
      override,
      output,
      currentVersion: Math.max(1, Math.round(Number(raw.currentVersion ?? previous?.currentVersion) || 1)),
      versions,
      createdAt: String(raw.createdAt ?? previous?.createdAt ?? now),
      updatedAt: now
    }
  };
}

/** 保存时推进一步：把当前内容存成快照，currentVersion +1，超量丢最旧。回滚也走这里（不改历史版本号）。 */
export function advanceVersion(preset: AiPreset, at = new Date().toISOString()): AiPreset {
  const snapshot: AiPresetVersion = {
    version: preset.currentVersion,
    at,
    sections: { ...preset.sections },
    override: preset.override,
    output: { ...preset.output }
  };
  return {
    ...preset,
    currentVersion: preset.currentVersion + 1,
    versions: [...preset.versions, snapshot].slice(-PRESET_LIMITS.maxVersions),
    updatedAt: at
  };
}

/** 回滚 = 用旧快照作为当前内容生成新版本，绝不改 versions 里的历史项（版本号不倒流）。 */
export function restoreVersion(preset: AiPreset, version: number): AiPreset | null {
  const hit = preset.versions.find(item => item.version === version);
  if (!hit) return null;
  return advanceVersion({
    ...preset,
    sections: { ...hit.sections },
    override: hit.override,
    output: { ...hit.output }
  });
}

// ---------- 系统提示词拼装（唯一拼装点）----------

/**
 * 任何预设都改不掉的硬约束，永远排在第一段。
 * 第 5 条：语言跟随 output.language（auto = 跟随用户输入），由 output 约束行表达。
 */
const PROGRAM_RULES = [
  '【程序约束·不可覆盖】',
  '- 只能使用本轮实际提供的引用图片与分段；没有附图的轮次不得声称「看到了图」。',
  '- 不虚构工具、不虚构文件路径、不虚构已执行的生图或已写入的数据。',
  '- 不得自行修改用户的提示词或数据；本阶段只输出建议文本。',
  '- 语言要求见下方输出约束；auto 表示跟随用户本轮输入的语言。'
];

/** 输出约束一行，机器可读；maxTags 只对 tags/blocks 生效。 */
function outputRule(output: AiPresetOutput): string {
  const lang = output.language === 'auto' ? '跟随用户输入' : (output.language === 'zh' ? '中文' : '英文');
  const parts = [`回答语言：${lang}`, `输出形态：${output.format}`];
  if ((output.format === 'tags' || output.format === 'blocks') && output.maxTags != null) {
    parts.push(`词条上限：${output.maxTags}`);
  }
  parts.push(`附解释：${output.includeExplanation ? '是' : '否'}`);
  return `【输出约束】${parts.join('；')}。`;
}

export type ComposeInput = {
  task: AiTask;
  preset: AiPreset | null;
  instruction?: string;
  vars: {
    segments?: Array<{ id: string; name: string; text: string; negative?: string; enabled?: boolean }>;
    params?: Record<string, number | string | boolean>;
    refs?: Array<{ label: string; kind: string; unavailable?: string }>;
    output?: AiPresetOutput;
  };
};

export function defaultPresetForTask(task: AiTask): AiPreset {
  return SYSTEM_PRESETS.find(item => item.task === task) || SYSTEM_PRESETS[0];
}

/**
 * 拼装顺序写死：硬约束 → 预设主体（override 或 sections）→ 输出约束 → 变量区 → 临时指令。
 * 变量区的分段原文按原样注入，不 split、不重排、不去重（注释行与权重块原样保留）。
 */
export function composeSystemPrompt(input: ComposeInput): string {
  const lines = [...PROGRAM_RULES];
  const preset = input.preset || defaultPresetForTask(input.task);
  const output = input.vars.output || preset.output;

  if (preset.override.trim()) {
    lines.push('', '【角色设定·全文】', preset.override.trim());
  } else {
    const blocks = SECTION_ORDER
      .map(key => preset.sections[key])
      .filter((value): value is string => typeof value === 'string' && Boolean(value.trim()));
    if (blocks.length) lines.push('', '【角色设定】', ...blocks.map(value => value.trim()));
  }

  lines.push('', outputRule(output));

  const segments = input.vars.segments || [];
  if (segments.length) {
    lines.push('', '【当前分段·原文】');
    for (const segment of segments) {
      const flag = segment.enabled === false ? '（已停用）' : '';
      lines.push(`[${segment.id}] ${segment.name}${flag}：${segment.text}`);
      if (segment.negative) lines.push(`[${segment.id}] 负面：${segment.negative}`);
    }
  }

  const params = input.vars.params || {};
  const paramKeys = Object.keys(params);
  if (paramKeys.length) {
    lines.push('', '【当前参数】', paramKeys.map(key => `${key}=${String(params[key])}`).join('，'));
  }

  const refs = input.vars.refs || [];
  if (refs.length) {
    lines.push('', '【本轮引用】');
    for (const ref of refs) {
      lines.push(ref.unavailable ? `- ${ref.label}（${ref.kind}，不可用：${ref.unavailable}）` : `- ${ref.label}（${ref.kind}）`);
    }
  }

  const instruction = String(input.instruction || '').trim();
  if (instruction) lines.push('', '【本轮临时指令】', instruction);

  return lines.join('\n').trim();
}
