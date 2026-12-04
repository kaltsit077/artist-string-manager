// 词库数据模型：字段与旧版 data/artist_group_tags.json 完全一致，不做重命名或收窄。
// 迁移阶段禁止顺手优化字段，因此除少量索引签名外都用可选字段表达。

export type Tag = {
  text: string;
  weight?: number;
  link?: string;
  folder?: string;
  display_name?: string;
  labels?: string[];
  note?: string;
  uses?: number;
  favorite?: boolean;
  preview_file?: string;
};

export type Group = {
  prefix?: string;
  suffix?: string;
  sort_mode?: string;
  dir?: string;
  section?: string;
  parent?: string;
  label?: string;
  layout?: 'cards' | 'compact';
  tags?: Tag[];
};

export type Groups = Record<string, Group>;

export type Section = { key: string; label: string };

// index 是词条在 group.tags 里的下标：同组允许同名词条并存，只有下标才是真实身份。
export type Entry = { group: string; tag: Tag; index?: number };

export type ComboRecord = {
  id?: number;
  title?: string;
  text?: string;
  created?: string;
};

export type SortMode = 'asc' | 'desc' | 'uses' | 'fav';

export type ParsedEntry = {
  text: string;
  weight?: number;
  zh?: string;
  negative?: boolean;
  suggested?: string;
  alt?: string[];
  isArtistPrefix?: boolean;
};

export type ParsedPrompt = {
  entries: ParsedEntry[];
  negative?: ParsedEntry[];
  [key: string]: unknown;
};

export type ImportRecord = {
  id: number;
  created: string;
  name: string;
  raw: string;
  mode: string;
  count: number;
  skipped: number;
  importEntries: boolean;
  saveRaw: boolean;
  mergeSaved: boolean;
  rawTarget?: string;
  breakdown: Record<string, number>;
};

export type DictItem = { tag: string; zh?: string; cat?: string };

export type DictStatus = {
  loaded: boolean;
  count: number;
  source?: string;
  fileName?: string;
  importedAt?: string;
};

export type GenRecord = {
  id: string | number;
  prompt?: string;
  negative?: string;
  images?: string[];
  /** 版本关系：一条作品线是一棵以版本为节点的树 */
  workId?: string;
  parentId?: string | null;
  /** 作品内第几版（从 1 起，允许空洞） */
  number?: number;
  /** 分支首版 id */
  branchId?: string;
  /** 0 = 主线，其余是分支号 */
  branchNumber?: number;
  /** 这一版怎么来的：generate / img2img / inpaint / outpaint / upscale / enhance / variations */
  operation?: { kind: string; [key: string]: unknown };
  params?: { seed?: number; seeds?: number[]; count?: number; [key: string]: unknown };
  files?: string[];
  [key: string]: unknown;
};

export type Snapshot = {
  groups: Groups;
  rootDir: string;
  migrated?: boolean;
  sections: Section[];
};
