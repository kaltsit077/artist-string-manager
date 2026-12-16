// 所长 NovelAI 个人法典（nai4.top 三套）：拉取、解析缓存与 IPC。
//
// 数据不随仓库分发：首次进入时 codex:load 发现没有有效缓存才联网拉三套页面，
// 解析后写入 rootDir/.cache/prompt-codex-v1.json；之后离线读缓存，手动更新走 codex:update。
// 契约：失败返回 { ok:false, message }，不抛异常、不碰旧缓存（更新失败仍可继续用上一次快照）。

import { ipcMain } from 'electron';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  CODEX_BOOKS,
  buildCodexSnapshot,
  isCodexSnapshot,
  type CodexBook,
  type CodexResult,
  type CodexSnapshot
} from '../lib/prompt-codex';

const CACHE_NAME = 'prompt-codex-v1.json';
const FETCH_TIMEOUT_MS = 90_000;
const USER_AGENT = 'artist-string-manager/1.0 Prompt-Codex';

export type CodexIpcOptions = {
  getRootDir: () => string;
  /** 主进程传 Electron net.fetch（继承系统代理）；冒烟脚本传桩。 */
  fetch?: (url: string, init?: any) => Promise<any>;
};

function errorText(error: any, fallback = '未知错误'): string {
  if (error == null) return fallback;
  if (typeof error === 'string') return error;
  return String(error.message || error);
}

export function registerCodexIpc(options: CodexIpcOptions) {
  const cachePath = () => path.join(options.getRootDir(), '.cache', CACHE_NAME);
  let inflight: Promise<CodexSnapshot> | null = null;

  function loadCache(): CodexSnapshot | null {
    try {
      const value: unknown = JSON.parse(fs.readFileSync(cachePath(), 'utf8'));
      return isCodexSnapshot(value) ? value : null;
    } catch {
      return null;
    }
  }

  // 原子写：先写同目录临时文件再 rename，避免半截缓存让下次解析失败。
  function writeCache(snapshot: CodexSnapshot) {
    const target = cachePath();
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(snapshot), 'utf8');
      fs.renameSync(tmp, target);
    } catch (error) {
      try { fs.unlinkSync(tmp); } catch { /* 清理失败不掩盖原始错误 */ }
      throw error;
    }
  }

  async function fetchBook(book: CodexBook) {
    const fetcher = options.fetch || ((globalThis as any).fetch as CodexIpcOptions['fetch']);
    if (typeof fetcher !== 'function') throw new Error('当前环境没有可用的网络请求实现');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetcher(book.sourceUrl, {
        headers: { 'user-agent': USER_AGENT, accept: 'text/html,application/xhtml+xml' },
        signal: controller.signal
      });
      if (!response || !response.ok) throw new Error(`《${book.title}》HTTP ${response?.status ?? '无响应'}`);
      return { book, html: await response.text() };
    } catch (error) {
      if (controller.signal.aborted) {
        throw new Error(`《${book.title}》请求超时（${Math.round(FETCH_TIMEOUT_MS / 1000)} 秒）`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  // 同时只跑一批：首次进入的 StrictMode 双调用或「加载 + 立刻点更新」共用同一次拉取。
  async function fetchAll(): Promise<CodexSnapshot> {
    if (inflight) return inflight;
    const task = (async () => {
      const pages = await Promise.all(CODEX_BOOKS.map(fetchBook));
      const snapshot = buildCodexSnapshot(pages);
      writeCache(snapshot);
      return snapshot;
    })();
    inflight = task;
    try {
      return await task;
    } finally {
      if (inflight === task) inflight = null;
    }
  }

  async function load(force: boolean): Promise<CodexResult> {
    if (!force) {
      const cached = loadCache();
      if (cached) return { ok: true, snapshot: cached, source: 'cache' };
    }
    try {
      return { ok: true, snapshot: await fetchAll(), source: 'network' };
    } catch (error) {
      return { ok: false, message: `法典拉取失败：${errorText(error)}` };
    }
  }

  ipcMain.handle('codex:load', () => load(false));
  ipcMain.handle('codex:update', () => load(true));
}
