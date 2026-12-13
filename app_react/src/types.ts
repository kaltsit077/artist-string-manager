// 词库数据模型：字段与旧版 data/artist_group_tags.json 完全一致，不做重命名或收窄。
// 迁移阶段禁止顺手优化字段，因此除少量索引签名外都用可选字段表达。

// 变体引用：卡片下挂的画师串（分组名 + 卡片名）。存引用不存快照，
// 画师串卡改了权重，变体面板里跟着变。
export type VariantRef = { group: string; name: string };

export type Tag = {
  text: string;
  weight?: number;
  /**
   * 负面提示词：整串卡（画师串 / 画面质量 / 整合串）的第二个正文段。
   * 与 `text` 一起构成「一条串」，缺省表示这条卡没有负面；单条词条留空即可。
   * 与「负权重」（`1.2::tag::` 里的负数）不是一回事：那是词条在正面里的抑制，
   * 这里是独立的负面提示词，拼接后进生图的负向分段。
   */
  negative?: string;
  link?: string;
  folder?: string;
  display_name?: string;
  labels?: string[];
  note?: string;
  uses?: number;
  favorite?: boolean;
  preview_file?: string;
  /** 变体面板里可左右切换的画师串；只对「画面质量」这类底座卡有意义。 */
  variants?: VariantRef[];
  /**
   * 归档来路标记（只读展示，不参与业务判断）：这张卡由哪条生成记录归档而来。
   * 生成记录被 trimHistory 裁掉后，卡片仍可凭这一标记追溯源头；不建立反向查询。
   */
  source?: ArchiveSource;
};

/** 生成记录侧的归档关联：源头记完整信息，卡片侧只留 ArchiveSource 只读标记。 */
export type ArchiveRole = 'artist' | 'quality' | 'reuseArtist' | 'reuseQuality';

export type ArchiveRoleItem = {
  /** 归档时该分段被指派的用途；与 segment.group（unassigned/原分组）互不写回。 */
  role: ArchiveRole;
  segmentId: string;
  /** 落地到的卡片引用（组名 + 卡片名，按 display_name 或 text 匹配）。 */
  target: VariantRef;
};

export type ArchiveRecord = {
  at: number;
  /** 归档所用生成图的相对路径（generate/images/...）。 */
  image: string;
  roles: ArchiveRoleItem[];
};

export type ArchiveSource = {
  recordId: string;
  createdAt: string;
  image: string;
  at: number;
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
