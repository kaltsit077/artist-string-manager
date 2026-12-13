// AI 侧的数据落盘：data/ai/ 下的 JSON 读写、原子写入、写前备份、损坏恢复。
//
// 为什么不直接复用 main.ts 的 writeJsonFile / backupFile：
//   1) writeJsonFile 写失败时会静默回落（try/catch 后直接写一次），会话数据不能这样——失败必须报给调用方，
//      否则用户会以为「对话已保存」，重开却是旧的。
//   2) backupFile 没有保留策略、也不区分目录，AI 有 sessions/ 子目录与按天轮转的需求。
// 两条差异都是行为级的，合并进 main.ts 会改动现有 gen 的落盘行为，因此这里独立实现（约 20 行）。
// 备份目录沿用 data/.backups/ 约定，AI 的备份统一进 .backups/ai/，不与词库/设置的备份混在一起。

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AiPresetsFile, AiProvidersFile, AiUsageFile } from './types';

/** 每个文件保留最近 7 份备份，与 gen settings 的 GEN_BACKUP_KEEP 对齐。 */
const BACKUP_KEEP = 7;

export type AiReadResult<T> = {
  data: T;
  /** true = 原文件解析失败，已另存备份，本次返回的是兜底结构。 */
  corrupt: boolean;
  /** 损坏文件的备份路径（没有损坏时为空串）。 */
  backup: string;
  /** 给界面看的一句话；正常时为空串。 */
  message: string;
};

export type AiStore = {
  /** data/ai 的绝对路径。 */
  readonly dir: string;
  /** data/ai/<name> */
  file: (name: string) => string;
  /** data/ai/<name>/，按需创建。 */
  subdir: (name: string) => string;
  /** 目录下已存在的 <name>.json（不含扩展名），用于扫会话。 */
  list: (subdirName: string) => string[];
  /** 读普通 JSON；不存在或损坏都返回 fallback。 */
  read: <T>(name: string, fallback: T) => AiReadResult<T>;
  /** 读带 version 的文件：版本不匹配时先备份再返回兜底，绝不静默改写用户文件。 */
  readVersioned: <T extends { version: number }>(
    name: string,
    version: number,
    fallback: () => T,
    migrate?: (raw: any) => T | null
  ) => AiReadResult<T>;
  /** 原子写：先写 .tmp 再 rename；失败抛出（不吞错误）。 */
  write: (name: string, data: unknown, options?: { backup?: boolean }) => void;
  remove: (name: string) => boolean;
};

const pad2 = (value: number) => String(value).padStart(2, '0');

/** 本地日期戳，和 GENSettings 的 before-save-YYYYMMDD 同一种命名。 */
function dayStamp(now = new Date()): string {
  return `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}`;
}

export function createAiStore(rootDir: string): AiStore {
  const dir = path.join(rootDir, 'ai');
  const backupRoot = path.join(rootDir, '.backups', 'ai');

  // name 允许带子目录（'sessions/<id>.json'），备份文件名里把分隔符压平。
  const file = (name: string) => path.join(dir, name);
  const backupName = (name: string) => String(name).replace(/[\\/]+/g, '__');

  function ensureDir(target: string) {
    fs.mkdirSync(target, { recursive: true });
  }

  /** 按文件名保留最近 BACKUP_KEEP 份：`<basename>.<tag>.bak` 按 tag 排序，超出的删掉。 */
  function pruneBackups(baseName: string) {
    try {
      const prefix = `${baseName}.`;
      const olds = fs.readdirSync(backupRoot)
        .filter(name => name.startsWith(prefix) && name.endsWith('.bak'))
        .sort();
      for (const name of olds.slice(0, Math.max(0, olds.length - BACKUP_KEEP))) {
        try { fs.unlinkSync(path.join(backupRoot, name)); } catch {}
      }
    } catch {}
  }

  /** 写前备份：同一天只留一份，避免 500ms 一次的会话写盘把备份堆爆。 */
  function backupDaily(name: string) {
    const source = file(name);
    if (!fs.existsSync(source)) return '';
    const base = backupName(name);
    try {
      ensureDir(backupRoot);
      const dest = path.join(backupRoot, `${base}.before-save-${dayStamp()}.bak`);
      if (fs.existsSync(dest)) return dest;
      fs.copyFileSync(source, dest);
      pruneBackups(base);
      return dest;
    } catch { return ''; }
  }

  /** 损坏文件另存一份（带毫秒时间戳，不会被按天备份覆盖），再让调用方拿到兜底结构。 */
  function backupCorrupt(name: string): string {
    const base = backupName(name);
    try {
      ensureDir(backupRoot);
      const dest = path.join(backupRoot, `${base}.corrupt-${dayStamp()}-${Date.now()}.bak`);
      fs.copyFileSync(file(name), dest);
      pruneBackups(base);
      return dest;
    } catch { return ''; }
  }

  function list(subdirName: string): string[] {
    try {
      return fs.readdirSync(path.join(dir, subdirName))
        .filter(name => name.endsWith('.json') && !name.startsWith('.'))
        .map(name => name.slice(0, -'.json'.length));
    } catch { return []; }
  }

  function read<T>(name: string, fallback: T): AiReadResult<T> {
    const target = file(name);
    if (!fs.existsSync(target)) return { data: fallback, corrupt: false, backup: '', message: '' };
    try {
      const text = fs.readFileSync(target, 'utf8');
      if (!text.trim()) throw new Error('文件为空');
      return { data: JSON.parse(text) as T, corrupt: false, backup: '', message: '' };
    } catch (error: any) {
      const backup = backupCorrupt(name);
      return {
        data: fallback,
        corrupt: true,
        backup,
        message: `${name} 读取失败（${error?.message || error}）${backup ? `，原文件已备份到 ${path.basename(backup)}` : ''}`
      };
    }
  }

  function readVersioned<T extends { version: number }>(
    name: string,
    version: number,
    fallback: () => T,
    migrate?: (raw: any) => T | null
  ): AiReadResult<T> {
    const result = read<any>(name, null);
    if (result.corrupt || !result.data) return { ...result, data: fallback() };
    const raw = result.data;
    if (Number(raw?.version) === version) return { data: raw as T, corrupt: false, backup: '', message: '' };
    // 版本不一致：能迁移就迁移（只写内存，等下一次保存落盘），否则备份原文件并返回兜底。
    const migrated = migrate ? migrate(raw) : null;
    if (migrated) return { data: migrated, corrupt: false, backup: '', message: '' };
    const backup = backupCorrupt(name);
    return {
      data: fallback(),
      corrupt: false,
      backup,
      message: `${name} 的数据版本是 ${raw?.version ?? '未知'}，当前支持 ${version}；原文件已备份${backup ? `到 ${path.basename(backup)}` : ''}`
    };
  }

  function write(name: string, data: unknown, options: { backup?: boolean } = {}) {
    const target = file(name);
    ensureDir(path.dirname(target));
    if (options.backup !== false) backupDaily(name);
    const text = JSON.stringify(data, null, 2);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, target);
    } catch (error: any) {
      try { fs.unlinkSync(tmp); } catch {}
      throw new Error(`写入 ${name} 失败：${error?.message || error}`);
    }
  }

  function remove(name: string): boolean {
    try { fs.unlinkSync(file(name)); return true; } catch { return false; }
  }

  return {
    dir,
    file,
    subdir: (name: string) => { const target = path.join(dir, name); ensureDir(target); return target; },
    list,
    read,
    readVersioned,
    write,
    remove
  };
}

/** 数据版本是 schema 的一部分，只在 store 里定义一次；ipc 层与测试都从这里取。 */
export const AI_DATA_VERSION = 1;

/** 三个根数据文件的兜底结构，供 ipc 层和测试共用。 */
export const emptyProviders = (): AiProvidersFile => ({
  version: AI_DATA_VERSION,
  providers: [],
  models: [],
  routes: { chat: '' },
  fallback: { enabled: false, order: [] }
});

export const emptyUsage = (): AiUsageFile => ({ version: AI_DATA_VERSION, entries: [] });
export const emptyPresets = (): AiPresetsFile => ({ version: AI_DATA_VERSION, presets: [] });
