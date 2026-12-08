// preload 桥接的类型化入口。通道名与 docs/baselines/ipc-contract.json 一一对应，
// 这里只做类型声明，不在渲染层做任何数据加工。

import type {
  ComboRecord, DictItem, DictStatus, Groups, ImportRecord, ParsedPrompt, Section, Snapshot, Tag
} from '../types';

type Unwrap<T> = T extends (...args: any[]) => Promise<infer R> ? R : never;

export type ArtistApi = {
  snapshot: () => Promise<Snapshot>;
  save: (groups: Groups) => Promise<Snapshot>;
  saveSections: (sections: Section[]) => Promise<Snapshot>;
  deleteGroup: (name: string) => Promise<{ trash: string; group: unknown }>;

  pickImages: (multiple?: boolean) => Promise<string[]>;
  importImages: (group: string, tag: Tag, files: string[]) => Promise<{ count: number; folder: string; files: string[] }>;
  firstImage: (folder: string, preferred?: string) => Promise<string | null>;
  setPreviewImage: (folder: string, file: string) => Promise<unknown>;
  clearImages: (folder: string) => Promise<unknown>;
  moveImages: (folder: string, group: string, copy?: boolean) => Promise<string>;
  moveImagesMany: (moves: Array<{ rel: string; target: string }>) => Promise<Array<{ rel: string; moved: string }>>;
  listImages: (folder: string) => Promise<Array<{ file: string; url: string }>>;
  showInFolder: (folder: string, file?: string) => Promise<boolean>;

  importLegacy: () => Promise<{ canceled?: boolean }>;
  exportData: () => Promise<boolean>;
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
  translateGoogle: (texts: string[]) => Promise<string[]>;

  listImports: () => Promise<ImportRecord[]>;

  dictStatus: () => Promise<DictStatus>;
  dictSearch: (query: string, limit?: number) => Promise<DictItem[]>;
  dictLookup: (texts: string[]) => Promise<string[]>;
  dictImport: () => Promise<DictStatus & { filled?: number } | null>;
  dictDownload: () => Promise<DictStatus & { filled?: number; sourceUrl?: string }>;
  dictUrls: () => Promise<string[]>;

  danbooruSearch: (query: string, limit?: number) => Promise<any>;
  danbooruImage: (url: string) => Promise<string>;
  danbooruImport: (payload: any) => Promise<any>;

  pngRead: (path?: string) => Promise<{ prompt: string; negative?: string; source?: string; fileName?: string }>;
  imageBase64: (input: string) => Promise<string | null>;
  promptReadFile: (path: string) => Promise<{ text: string; fileName: string }>;

  genOptions: () => Promise<{ models: Array<{ key: string; label: string }>; samplers: Array<{ key: string; label: string }>; sizes: Array<{ key: string; width: number; height: number }> }>;
  genSettings: () => Promise<{ hasKey: boolean; model: string; groups?: string[]; favorites?: string[]; stylePresets?: any[]; charCaptions?: any[]; generationGroup?: string; fileNamePrefix?: string; steps?: number; batchCount?: number; batchInterval?: number; keyTail?: string; endpoint?: string; accounts?: Array<{ id: string; name: string; tail: string; kind?: 'official' | 'relay'; endpoint?: string; imageEndpoint?: string; hasKey?: boolean }>; activeId?: string; proxy?: { mode: string; url: string }; subscription?: { anlas: number | null; tier: string; expiresAt: string; active: boolean }; canvasMode?: boolean; canvasLayout?: any; promptSegments?: Array<{ id: string; name: string; text: string; negative?: string; group?: string; enabled?: boolean }>; negativeSegments?: Array<{ id: string; name: string; text: string; negative?: string; group?: string; enabled?: boolean }>; promptSegmentPresets?: Array<{ id: string; name: string; segments: Array<{ id: string; name: string; text: string; negative?: string; group?: string; enabled?: boolean }> }> }>;
  genSave: (payload: any) => Promise<any>;
  genTest: () => Promise<{ ok: boolean; subscription?: any }>;
  genRun: (payload: any) => Promise<{ record: any; records?: any[]; total: number; subscription?: any }>;
  genHistory: () => Promise<any[]>;
  genSaveHistory: (list: any[]) => Promise<boolean>;
  genDelete: (id: string | number) => Promise<unknown>;
  genOpenFolder: () => Promise<unknown>;
  genShowInFolder: (rel: string) => Promise<boolean>;
  genQuote: (payload: any) => Promise<{ amount: number; perImage: number; count: number; details: string[]; balance: number | null; remaining: number | null }>;
  genExportZip: (ids?: string[]) => Promise<boolean>;
  genConvertIndex: () => Promise<string[]>;
  genCopyImage: (file: string) => Promise<boolean>;

  trashImages: (rel: string) => Promise<string>;
  trashImagesMany: (rels: string[]) => Promise<Array<{ rel: string; trash: string }>>;
  trashRestore: (trash: string, rel: string) => Promise<boolean>;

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
};

export function getApi(): ArtistApi | null {
  const api = (window as unknown as { artistApp?: ArtistApi }).artistApp;
  return api || null;
}
