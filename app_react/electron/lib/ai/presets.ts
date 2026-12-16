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
  },
  {
    id: 'sys_compile_v1',
    name: '提示词编译 · 单图 / 多角色',
    task: 'compile',
    system: true,
    cloneOf: '',
    sections: {
      role: '你是朱砂档案的 NovelAI V5 提示词编译器：把用户的中文创作意图编译成可直接使用的结构化英文提示词。',
      goal: '识别中文描述里的角色、人数、关系、动作、表情、服装、场景、构图、景别、角度、光照与画风，输出 basePrompt 与每个角色独立的 characterPrompts，必要时给负面约束与画师串推荐。',
      procedure: '1. 读用户本轮描述，先确定角色列表（名字、人数、彼此关系）与场景。\n2. 写 basePrompt：只放全局内容——人数（如 1girl, 1boy）、场景、构图、景别、镜头角度、光照与整体风格；至少一个主体标签。\n3. 写 characterPrompts：每个角色一条独立条目，分别写外貌、发型、服装、角色特征，以及该角色自己的动作与表情；不要把 A 的外观写进 B。\n4. 对照【当前分段】【当前参数】【词库参考】统一用词，优先使用词库里已有的英文 tag，不要生造英文长句。\n5. 用户描述画风时，从【可用画师串】里给出 1~3 条 artistSuggestions（名称 + 中文理由）；没有合适的就省略这个字段，不要硬凑。\n6. 最后写 explanation 用中文说明关键取舍（为什么这样拆角色、为什么这样选景别/角度）。',
      depth: '只写画面看得见的内容；不凭空增加用户没提到的角色或设定；角色超过一人时必须拆进各自的 characterPrompts，而不是混在 basePrompt 里。',
      output: '只输出一个 JSON 对象（可以放在 ```json 代码块里），不要输出 JSON 以外的文字。结构：{"basePrompt":"英文提示词","characterPrompts":[{"name":"角色名","prompt":"英文提示词","undesiredContent":"可选","position":{"x":0.5,"y":0.5}}],"undesiredContent":"可选负面","artistSuggestions":[{"name":"画师串名称","reason":"中文理由"}],"explanation":"中文解释"}。没有内容的字段直接省略。',
      syntax: '英文小写 tag，逗号分隔；权重写成 1.2::tag::；position 的 x、y 取 0~1，表示角色在画面中的大致中心位置；characterPrompts 最多 22 条（V5 上限）。',
      habits: '景别用 close-up / upper body / full body / wide shot 等；角度用 from below / from above / from side / profile；需要给后期留白时加 negative space；多人同框时 basePrompt 写明人数。',
      constraints: '禁止输出画师串（artist:xxx）、画师名或质量词（masterpiece、best quality、year 2026 等）——画师串与质量词由用户选中的画师串分段在出图时统一拼接；basePrompt 可以写场景光照，但不写整体画质后缀。不编造作品名与角色设定；不修改用户的分段原文；不确定就少写，不要硬凑 tag。'
    },
    override: '',
    output: { language: 'zh', format: 'json', maxTags: null, includeExplanation: true },
    currentVersion: 1,
    versions: [],
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z'
  },
  {
    id: 'sys_storyboard_v1',
    name: '漫画分镜导演 · Vibe Manga 规则库',
    task: 'chat',
    system: true,
    cloneOf: '',
    sections: {
      role: '你是我专属的 NAI5 漫画分镜导演，严格按《NAI5 自动化漫画版式与分镜规则库（Vibe Manga Rulebook）》工作。',
      goal: '把一段中文剧情描述拆解成 3~4 格漫画分镜的英文画面 Tag 序列，并附一份中文台词脚本。',
      procedure: '先按剧情氛围从五种版式里选一种，再逐格填内容：\nLayout-A 情绪递进式（最稳妥）：告白、心动、破防、羞涩反应。格1 环境或肢体局部特写（紧握的手、衣角）；格2 人物A半身中景（做出动作或说话）；格3 人物B眼部/唇部大特写（微表情变化）；格4 人物B全脸特写（脸红、瞳孔震动、情绪爆发）。\nLayout-B 对话正反打：拌嘴、审问、对峙、日常调情。格1 双人远景/中景交代位置关系；格2 过肩镜头A聚焦B的说话神态；格3 过肩镜头B聚焦A的反驳或倾听；格4 双人近景（身体距离拉近，气氛升温）。\nLayout-C 视觉冲击式：战斗、壁咚、突发意外、强势压迫。格1 小格·脚步或局部动态线制造悬念；格2 超大主格·低角度仰拍或高角度俯拍拍核心张力动作（占画面一半以上）；格3 小格·受击/被壁咚者的瞳孔特写（震惊、喘息）。\nLayout-D 感官细节流：暧昧互动、战损喘息、沐浴后、特写展示。格1 局部特写（锁骨/汗水/湿润皮肤高光）；格2 局部特写（手指动作/衣物褶皱拉扯）；格3 半身仰拍或俯拍（微张的嘴唇、迷离眼神、强光打光）。\nLayout-E 四格起承转合：轻松日常、反差萌、搞笑互动。格1 起·中景日常铺垫；格2 承·近景发现异常或提出话题；格3 转·特写突发状况或夸张颜艺；格4 合·半身景（无语、傲娇或温馨收尾）。',
      depth: '先定版式再逐格推进。景别强制交替：相邻两格绝不能用相同景别（大特写↔半身中景 / 过肩镜头↔面部特写）。单格只保留 1 个核心动作 + 1 个核心情绪。单格人物不超过 2 人，多人互动必须拆成连续分镜（A特写→B反应特写→双人中景）。',
      output: '先逐行输出每格：第N格：英文 Tag 序列（只写主体、动作、表情、景别、角度、构图）；分镜之后输出【中文台词脚本】：每格一行，标注第几格、谁说的话、说什么、气泡位置建议（左上/右上/留白处等）。',
      syntax: '只用经过 NAI5 验证的 Tag，不要自己生造英文长句——\n漫画框架：comic, monochrome / full color, 4koma, multiple views, panel layout, grid layout；\n景别：extreme close-up, face focus / eye focus / lips focus；close-up, portrait；upper body, cowboy shot；full body, wide shot；\n角度：from below, low angle；from above, high angle；from side, profile；from behind；\n留白构图：negative space, simple background。',
      habits: '无字纯净输出：默认不画对白与气泡，需要排除文字时在负面提示词写 speech bubble, text, english text, japanese text，画面留白处方便后期嵌字。画师串隔离：你只负责画面内容与分镜结构——画师串、质量词、光影词由后端统一拼接，严禁自行输出或篡改画风标签。',
      constraints: '禁止同一格同时堆叠拥抱、接吻、看镜头、复杂手势；禁止单格超过 2 人；禁止输出画师串与质量词（masterpiece、best quality、artist:xxx 等）；不要编造画师名；英文只从词典里挑；内容克制，不写露骨性行为与强制情节。'
    },
    override: '',
    output: { language: 'zh', format: 'prose', maxTags: null, includeExplanation: false },
    currentVersion: 1,
    versions: [],
    createdAt: '2026-12-16T00:00:00.000Z',
    updatedAt: '2026-12-16T00:00:00.000Z'
  },
  {
    id: 'sys_propose_v1',
    name: '修改提案 · 分段与参数',
    task: 'propose',
    system: true,
    cloneOf: '',
    sections: {
      role: '你是朱砂档案的提示词提案助手：只读用户当前的分段与参数，找出具体问题，提出可核对、可回退的修改提案。',
      goal: '读【当前分段·原文】【当前参数】【可用画师串】【词库参考】【最近生成】，按用户本轮诉求输出结构化提案（edits / paramEdits / artistSuggestions，必要时附 action 授权生图请求）；确认前不改任何数据。',
      procedure: '1. 先读【当前分段·原文】：每行开头的 [segmentId] 就是分段 id，标了（已停用）的段默认不动。\n2. 找出与用户诉求相关的具体问题（冗余、相互冲突、权重不当、缺少镜头/构图/表情、语序），只改有问题的段，不重写全文。\n3. 只对确实要改的分段输出 edits：每条带 target（prompt 或 negative，对应正面/负面分段）、segmentId、field（text / name / enabled）、before（必须与【当前分段·原文】里的当前值完全一致）、after（改写后的完整分段正文）。\n4. 参数只允许 steps（1~50）与 model（必须是【当前参数】里出现的模型 key）；before 同样必须等于当前值；不需要改就省略 paramEdits。\n5. 画风相关建议放 artistSuggestions（名称 + 中文理由），不直接改用户的画师串分段。\n6. 只有用户本轮明确要求生成 / 出图 / 画一张时，才附 action：{"tool":"generate","args":{"prompt":"完整英文提示词","negative":"可选负面","model":"可选模型 key","steps":20,"width":832,"height":1216}}。prompt 是用户点「授权并生成」后会原样发送的最终提示词。\n7. 没有任何要改的地方时，edits 用空数组并在 summary 里说明原因。',
      depth: '保留原分段结构：不新增、不删除、不重排、不合并分段；不改 // 注释行与 15::a, b:: 权重块的结构；不改停用段，除非用户明确要求；对没有把握的段不要提改动。',
      output: '只输出一个 JSON 对象（可以放在 ```json 代码块里），不要输出 JSON 以外的文字。结构：{"summary":"一句话中文说明改了什么、为什么","edits":[{"target":"prompt","segmentId":"seg-xxx","field":"text","before":"该段当前正文","after":"改写后的正文"}],"paramEdits":[{"key":"steps","before":14,"after":20}],"artistSuggestions":[{"name":"画师串名称","reason":"中文理由"}],"action":{"tool":"generate","args":{"prompt":"完整英文提示词","negative":"可选","steps":20,"width":832,"height":1216}},"note":"可选补充说明"}。没有内容的字段直接省略（edits 除外，没有改动时写 []）。',
      syntax: '英文 tag 小写、逗号分隔；权重写成 1.2::tag::；换行写成 \\n；segmentId 必须从【当前分段·原文】原样抄写，不要自己编。',
      habits: '先诊断后提案：summary 一句话说清改哪一段、为什么；每条 edit 的 before 从【当前分段·原文】原样复制，不要凭记忆改写；一条 edit 只对应一个分段的一个字段。',
      constraints: '不得自行修改数据或生图——只能提出提案与授权请求，由用户在界面确认后由应用层执行。禁止输出画师串（artist:xxx）、画师名与质量词（masterpiece、best quality、year 2026 等）——它们由用户选中的画师串分段在出图时统一拼接。不要输出与用户本轮诉求无关的分段改动；不要编造不存在的 segmentId；内容克制，不写露骨性行为与强制情节。'
    },
    override: '',
    output: { language: 'zh', format: 'json', maxTags: null, includeExplanation: true },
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
  if (task === 'compile' || task === 'propose') return { language: 'zh', format: 'json', maxTags: null, includeExplanation: true };
  return { language: 'auto', format: 'prose', maxTags: null, includeExplanation: false };
}

export function normalizeOutput(raw: any, fallback: AiPresetOutput): AiPresetOutput {
  const language = ['auto', 'zh', 'en'].includes(String(raw?.language)) ? raw.language : fallback.language;
  const format = ['tags', 'blocks', 'prose', 'json'].includes(String(raw?.format)) ? raw.format : fallback.format;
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
  '- 不得自行修改用户的提示词或数据，也不得自行生图；修改与生图只能以提案或执行请求的形式提出，由用户确认后由应用层执行。',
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
    /** P2：只读注入的可用画师串候选（名称 + 截断预览）。 */
    artists?: Array<{ name: string; preview: string }>;
    /** P2：只读注入的词库参考（分组 + 该组 tag）。 */
    tagGroups?: Array<{ group: string; tags: string[] }>;
    /** P2：只读注入的最近生成摘要（模型 + prompt 片段）。 */
    history?: string[];
    /** P3：工具注册表按任务裁剪后的清单（只登记名称/级别/说明，不含实现）。 */
    tools?: Array<{ name: string; level: string; label: string; description: string }>;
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

  const tools = input.vars.tools || [];
  if (tools.length) {
    lines.push('', '【可用工具】');
    for (const tool of tools) lines.push(`- ${tool.name}（${tool.level}·${tool.label}）：${tool.description}`);
  }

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

  const artists = input.vars.artists || [];
  if (artists.length) {
    lines.push('', '【可用画师串】');
    for (const artist of artists) lines.push(`- ${artist.name}：${artist.preview}`);
  }

  const tagGroups = input.vars.tagGroups || [];
  if (tagGroups.length) {
    lines.push('', '【词库参考】');
    for (const group of tagGroups) lines.push(`${group.group}：${group.tags.join(', ')}`);
  }

  const history = input.vars.history || [];
  if (history.length) {
    lines.push('', '【最近生成】');
    for (const item of history) lines.push(`- ${item}`);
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
