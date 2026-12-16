// 所长 NovelAI 个人法典：数据模型 + 页面解析 + 快照校验。
// 纯模块（不 import electron / fs / 网络）：主进程 IPC 用它解析与校验，渲染层只取类型与标签。
// 三套法典来自 nai4.top 的公开页面（原页面声明无偿免费分享，保留每条来源链接，不改写提示词内容）；
// 数据模型与解析口径参考 novelai-image-desktop（MIT）的 prompt-codex 实现，按本仓库命名与校验收敛。

export type CodexCategory =
  | 'artist'
  | 'style'
  | 'clothing'
  | 'lighting'
  | 'scene'
  | 'composition'
  | 'character'
  | 'other'
  | 'adult-other';

export type CodexBook = {
  id: string;
  title: string;
  sourceUrl: string;
  adult: boolean;
};

export type CodexEntry = {
  id: string;
  bookId: string;
  section: string;
  category: CodexCategory;
  title: string;
  prompt: string;
  adult: boolean;
  sourceUrl: string;
};

export type CodexIntroduction = {
  title: string;
  content: string;
};

export type CodexSnapshot = {
  schemaVersion: 1;
  generatedAt: string;
  sourceSite: string;
  permissionNote: string;
  books: CodexBook[];
  introduction?: CodexIntroduction[];
  entries: CodexEntry[];
};

/** codex:load / codex:update 的统一回执：失败不抛异常，渲染层直接据此显示错误并保留旧快照。 */
export type CodexResult =
  | { ok: true; snapshot: CodexSnapshot; source: 'cache' | 'network' }
  | { ok: false; message: string };

export const CODEX_SCHEMA_VERSION = 1;
export const CODEX_SOURCE_SITE = 'https://nai4.top';
export const CODEX_PERMISSION_NOTE = '原页面声明为无偿免费分享；应用保留原始来源链接，不改变原提示词内容。';
/** 页面改版时解析结果会骤降；每本低于这个数就判定为不完整，不覆盖已有缓存。 */
export const CODEX_MIN_ENTRIES_PER_BOOK = 100;

export const CODEX_BOOKS: CodexBook[] = [
  {
    id: 'regular',
    title: '所长常规NovalAI个人法典',
    sourceUrl: 'https://nai4.top/%E6%B3%95%E5%85%B8/%E6%89%80%E9%95%BF%E5%B8%B8%E8%A7%84novalai%E4%B8%AA%E4%BA%BA%E6%B3%95%E5%85%B8/',
    adult: false
  },
  {
    id: 'adult-upper',
    title: '所长色色NovalAI个人法典(上)',
    sourceUrl: 'https://nai4.top/%E6%B3%95%E5%85%B8/%E6%89%80%E9%95%BF%E8%89%B2%E8%89%B2novalai%E4%B8%AA%E4%BA%BA%E6%B3%95%E5%85%B8%E4%B8%8A/',
    adult: true
  },
  {
    id: 'adult-lower',
    title: '所长色色NovalAI个人法典(下)',
    sourceUrl: 'https://nai4.top/%E6%B3%95%E5%85%B8/%E6%89%80%E9%95%BF%E8%89%B2%E8%89%B2novalai%E4%B8%AA%E4%BA%BA%E6%B3%95%E5%85%B8%E4%B8%8B/',
    adult: true
  }
];

/** 统一分类的展示顺序与中文标签（界面下拉与结果卡脚注共用这一份）。 */
export const CODEX_CATEGORIES: CodexCategory[] = [
  'artist', 'style', 'clothing', 'lighting', 'scene', 'composition', 'character', 'other', 'adult-other'
];

export const CODEX_CATEGORY_LABELS: Record<CodexCategory, string> = {
  artist: '画师',
  style: '画风 / 质感',
  clothing: '服饰',
  lighting: '光影 / 色彩',
  scene: '场景',
  composition: '构图 / 动作',
  character: '角色',
  other: '其他',
  'adult-other': '成人其他'
};

function decodeCodePointEntity(entity: string, code: string, radix: 10 | 16) {
  const value = Number.parseInt(code, radix);
  return Number.isInteger(value) && value >= 0 && value <= 0x10ffff
    ? String.fromCodePoint(value)
    : entity;
}

/** 来源页是 Markdown 渲染出的 HTML：只取正文文字，保留 <br> 换行，去标签与实体。 */
function decodeHtml(value: string) {
  return value
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (entity: string, code: string) => decodeCodePointEntity(entity, code, 10))
    .replace(/&#x([\da-f]+);/gi, (entity: string, code: string) => decodeCodePointEntity(entity, code, 16))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function categoryFor(section: string, title: string, adult: boolean): CodexCategory {
  const value = `${section} ${title}`.toLowerCase();
  if (/画师|artist|绘师|作者|编纂者/.test(value)) return 'artist';
  if (/服装|服饰|衣|袜|鞋|内衣|装扮|饰品/.test(value)) return 'clothing';
  if (/光|影|色|氛围|滤镜|lighting|color/.test(value)) return 'lighting';
  if (/背景|场景|地点|环境|室内|室外/.test(value)) return 'scene';
  if (/构图|镜头|视角|姿势|动作|手势|pose|angle/.test(value)) return 'composition';
  if (/表情|脸|眼|嘴|头发|角色|人物|种族/.test(value)) return 'character';
  if (/风格|画风|媒介|笔触|质感|style/.test(value)) return 'style';
  return adult ? 'adult-other' : 'other';
}

/**
 * 来源页每本法典前都重复同一段前言（作者、版本、使用方式与测试环境）。
 * 这些是说明而非法典条目：不进搜索与复制结果，单独收进「法典说明」。
 */
export function isCodexIntroductionEntry(entry: Pick<CodexEntry, 'section' | 'title' | 'prompt'>) {
  if (entry.section === '前言') return true;
  if (entry.section !== '编纂者常用画师组') return false;
  const value = entry.title.trim();
  return /^ps[:：]/i.test(value) || /^NAI(?:3|4(?:\.5)?)时期[:：]?$/i.test(value);
}

export function extractCodexIntroduction(entries: CodexEntry[]): CodexIntroduction[] {
  const seen = new Set<string>();
  return entries
    .filter(entry => entry.bookId === 'regular' && isCodexIntroductionEntry(entry))
    .filter(entry => {
      const key = `${entry.title}\n${entry.prompt}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map(entry => ({ title: entry.title, content: entry.prompt }));
}

export function dedupeCodexEntries(entries: CodexEntry[]): CodexEntry[] {
  const seen = new Set<string>();
  return entries.filter(entry => {
    const key = `${entry.section}\n${entry.title}\n${entry.prompt}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 把一页 Markdown 正文（h2 章节 / h3 条目标题 / p 提示词）解析成法典条目。 */
export function parseCodexHtml(html: string, book: CodexBook): CodexEntry[] {
  const start = html.indexOf('<div class="sl-markdown-content">');
  if (start < 0) throw new Error(`《${book.title}》缺少正文区域，页面结构可能已变`);
  const body = html.slice(start);
  const tokens = [...body.matchAll(/<(h1|h2|h3|p)\b[^>]*>([\s\S]*?)<\/\1>/gi)];
  const entries: CodexEntry[] = [];
  let section = '前言';
  let pendingTitle = '';
  let pendingParts: string[] = [];
  const flush = () => {
    const prompt = pendingParts.join('\n').trim();
    if (!prompt) return;
    const title = pendingTitle || prompt.split(/\n|[，。；]/, 1)[0].slice(0, 48) || `${section} ${entries.length + 1}`;
    entries.push({
      id: `${book.id}-${entries.length + 1}`,
      bookId: book.id,
      section,
      category: categoryFor(section, title, book.adult),
      title,
      prompt,
      adult: book.adult,
      sourceUrl: book.sourceUrl
    });
    pendingTitle = '';
    pendingParts = [];
  };
  for (const token of tokens) {
    const tag = token[1].toLowerCase();
    const text = decodeHtml(token[2]);
    if (!text || tag === 'h1') continue;
    if (tag === 'p' && /^(note|tip|warning|caution)$/i.test(text)) continue;
    if (tag === 'h2') {
      flush();
      section = text.replace(/^#+\s*/, '');
    } else if (tag === 'h3') {
      flush();
      pendingTitle = text.replace(/^#+\s*/, '');
    } else if (pendingTitle) {
      pendingParts.push(text);
    } else {
      pendingTitle = text.match(/^(?:PS\d+[:：]?|\d+[.、）)]\s*)[^，。；\n]{0,42}/)?.[0] ?? '';
      pendingParts.push(text);
      flush();
    }
  }
  flush();
  return entries;
}

export function buildCodexSnapshot(pages: Array<{ book: CodexBook; html: string }>): CodexSnapshot {
  const all: CodexEntry[] = [];
  for (const { book, html } of pages) {
    const parsed = parseCodexHtml(html, book);
    if (parsed.length < CODEX_MIN_ENTRIES_PER_BOOK) {
      throw new Error(`《${book.title}》只解析到 ${parsed.length} 条（少于 ${CODEX_MIN_ENTRIES_PER_BOOK}），页面结构可能已变`);
    }
    all.push(...parsed);
  }
  const introduction = extractCodexIntroduction(all);
  const entries = dedupeCodexEntries(all.filter(entry => !isCodexIntroductionEntry(entry)));
  if (entries.length < CODEX_MIN_ENTRIES_PER_BOOK) throw new Error(`法典条目不足（${entries.length} 条），未写入缓存`);
  return {
    schemaVersion: CODEX_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    sourceSite: CODEX_SOURCE_SITE,
    permissionNote: CODEX_PERMISSION_NOTE,
    books: pages.map(({ book }) => book),
    introduction,
    entries
  };
}

function isEntry(value: unknown): value is CodexEntry {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<CodexEntry>;
  return (
    typeof item.id === 'string' && item.id.length > 0 &&
    typeof item.bookId === 'string' && item.bookId.length > 0 &&
    typeof item.section === 'string' &&
    typeof item.category === 'string' && (CODEX_CATEGORIES as string[]).includes(item.category) &&
    typeof item.title === 'string' &&
    typeof item.prompt === 'string' && item.prompt.length > 0 &&
    typeof item.adult === 'boolean' &&
    typeof item.sourceUrl === 'string'
  );
}

/** 缓存与更新回执都过这一关：结构不符、书数不对或条目太少都视为无效缓存，触发重新拉取。 */
export function isCodexSnapshot(value: unknown): value is CodexSnapshot {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<CodexSnapshot>;
  if (item.schemaVersion !== CODEX_SCHEMA_VERSION) return false;
  if (typeof item.generatedAt !== 'string' || typeof item.sourceSite !== 'string') return false;
  if (!Array.isArray(item.books) || item.books.length !== CODEX_BOOKS.length) return false;
  if (!item.books.every(book => !!book && typeof book.id === 'string' && typeof book.sourceUrl === 'string')) return false;
  if (!Array.isArray(item.entries) || item.entries.length < CODEX_MIN_ENTRIES_PER_BOOK) return false;
  if (item.introduction != null && !Array.isArray(item.introduction)) return false;
  return item.entries.every(isEntry);
}
