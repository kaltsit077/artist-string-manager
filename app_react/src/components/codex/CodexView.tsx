import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Box, ChevronDown, ChevronRight, Copy, ExternalLink, Folder, Info, Loader2, Paintbrush,
  Plus, RefreshCw, Search, Sparkles, Sun, Users
} from 'lucide-react';
import { getApi } from '../../lib/api';
import {
  CODEX_BOOKS,
  CODEX_CATEGORIES,
  CODEX_CATEGORY_LABELS,
  dedupeCodexEntries,
  extractCodexIntroduction,
  isCodexIntroductionEntry,
  type CodexCategory,
  type CodexEntry,
  type CodexSnapshot
} from '../../lib/codex';
import { useIncremental } from '../../lib/incremental';
import { useLibrary } from '../../store/library';
import { Modal } from '../ui/Modal';

/** 侧栏分类胶囊用短名，完整分类名仍保留在 title 与既有 CODEX_CATEGORY_LABELS 中。 */
const CHIP_LABELS: Record<CodexCategory, string> = {
  artist: '画师',
  style: '画风',
  clothing: '服饰',
  lighting: '光影',
  scene: '场景',
  composition: '构图',
  character: '角色',
  other: '其他',
  'adult-other': '成人'
};
const BOOK_SHORT: Record<string, string> = {
  regular: '常规法典',
  'adult-upper': '色色(上)',
  'adult-lower': '色色(下)'
};

function sectionIcon(name: string) {
  if (/画师|作者|人物|形象/.test(name)) return Users;
  if (/风格|笔触|厚涂|平涂/.test(name)) return Paintbrush;
  if (/光影|光|氛围/.test(name)) return Sun;
  if (/场景|道具|室内|室外|环境/.test(name)) return Box;
  if (/质感|细节|强化/.test(name)) return Sparkles;
  return Folder;
}

/**
 * 法典页：所长 NovelAI 个人法典（nai4.top 三套）。
 *
 * 数据不内置（用户 2026-12-16 拍板）：首次进入若本地没有有效缓存，主进程联网拉取三套页面、
 * 解析后写入 data/.cache/prompt-codex-v1.json；之后 codex:load 直接读缓存（离线可用），
 * 「手动更新」走 codex:update 重新拉取，失败保留旧快照。
 *
 * 版式：左侧法典切换 / 分类筛选 / 原始章节目录 / 说明卡；右侧搜索 + 双列卡片网格。
 * 结果增量渲染（60 条一批，滚到底自动续）；每条可加入组合、复制提示词、打开来源。
 */
export function CodexView() {
  const api = getApi();
  const lib = useLibrary();
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [snapshot, setSnapshot] = useState<CodexSnapshot | null>(null);
  const [source, setSource] = useState<'cache' | 'network' | ''>('');
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [updating, setUpdating] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const noticeTimer = useRef(0);
  const [introOpen, setIntroOpen] = useState(false);
  const [sectionsOpen, setSectionsOpen] = useState(true);

  const [bookId, setBookId] = useState('regular');
  const [category, setCategory] = useState('all');
  const [section, setSection] = useState('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query.trim().toLowerCase());

  const flash = useCallback((next: { kind: 'ok' | 'error'; text: string }) => {
    setNotice(next);
    clearTimeout(noticeTimer.current);
    if (next.kind === 'ok') noticeTimer.current = window.setTimeout(() => setNotice(null), 2600);
  }, []);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  // Ctrl/⌘+K 聚焦搜索；页签用 hidden 切显隐，所以要确认法典页当前可见。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      if (event.key.toLowerCase() !== 'k') return;
      if (rootRef.current?.closest<HTMLElement>('.tab-host')?.hidden) return;
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 初始加载：有缓存读缓存；没有则由主进程拉取。卸载后丢弃结果（StrictMode 双调用也安全）。
  const loadInitial = useCallback(() => {
    if (!api) { setPhase('error'); setError('主进程接口不可用'); return; }
    let alive = true;
    setPhase('loading');
    setError('');
    void api.codexLoad().then(res => {
      if (!alive) return;
      if (res?.ok) {
        setSnapshot(res.snapshot);
        setSource(res.source);
        setPhase('ready');
      } else {
        setPhase('error');
        setError(res?.message || '法典数据加载失败');
      }
    }).catch((err: any) => {
      if (!alive) return;
      setPhase('error');
      setError(String(err?.message || err));
    });
    return () => { alive = false; };
  }, [api]);

  useEffect(() => loadInitial(), [loadInitial]);

  const runUpdate = async () => {
    if (!api || updating) return;
    setUpdating(true);
    setNotice(null);
    try {
      const res = await api.codexUpdate();
      if (res?.ok) {
        setSnapshot(res.snapshot);
        setSource(res.source);
        setPhase('ready');
        setError('');
        flash({ kind: 'ok', text: `已更新 · ${res.snapshot.entries.length} 条` });
      } else {
        const message = res?.message || '更新失败';
        flash({ kind: 'error', text: `${message}（仍使用上一次的快照）` });
        if (!snapshot) { setPhase('error'); setError(message); }
      }
    } catch (err: any) {
      const message = String(err?.message || err);
      flash({ kind: 'error', text: `更新失败：${message}（仍使用上一次的快照）` });
      if (!snapshot) { setPhase('error'); setError(message); }
    } finally {
      setUpdating(false);
    }
  };

  const entries = snapshot?.entries;
  const books = snapshot?.books?.length ? snapshot.books : CODEX_BOOKS;
  const defaultBook = books.find(book => book.id === 'regular')?.id || books[0]?.id || 'all';
  const activeBook = bookId === 'all' || books.some(book => book.id === bookId) ? bookId : defaultBook;

  const introduction = useMemo(
    () => (snapshot ? (snapshot.introduction?.length ? snapshot.introduction : extractCodexIntroduction(snapshot.entries)) : []),
    [snapshot]
  );
  const promptEntries = useMemo(
    () => (entries ? dedupeCodexEntries(entries.filter(entry => !isCodexIntroductionEntry(entry))) : []),
    [entries]
  );
  const bookEntries = useMemo(
    () => promptEntries.filter(entry => activeBook === 'all' || entry.bookId === activeBook),
    [promptEntries, activeBook]
  );
  const categoryCounts = useMemo(() => {
    const map = new Map<CodexCategory, number>();
    for (const entry of bookEntries) map.set(entry.category, (map.get(entry.category) || 0) + 1);
    return map;
  }, [bookEntries]);
  const sections = useMemo(
    () => Array.from(new Set(bookEntries.map(entry => entry.section))),
    [bookEntries]
  );
  const activeSection = section === 'all' || sections.includes(section) ? section : 'all';
  const filtered = useMemo(() => {
    const words = deferredQuery.split(/\s+/).filter(Boolean);
    return bookEntries.filter(entry => {
      if (category !== 'all' && entry.category !== category) return false;
      if (activeSection !== 'all' && entry.section !== activeSection) return false;
      if (!words.length) return true;
      const haystack = `${entry.title}\n${entry.section}\n${entry.prompt}`.toLowerCase();
      return words.every(word => haystack.includes(word));
    });
  }, [bookEntries, category, activeSection, deferredQuery]);

  const paged = useIncremental(filtered.length, {
    step: 60,
    resetKey: `${activeBook}|${category}|${activeSection}|${deferredQuery}`
  });
  const shown = filtered.slice(0, paged.count);

  const selectBook = (value: string) => {
    setBookId(value);
    setCategory('all');
    setSection('all');
  };
  const resetFilters = () => {
    setQuery('');
    setBookId(defaultBook);
    setCategory('all');
    setSection('all');
  };
  const copyEntry = async (entry: CodexEntry) => {
    if (!api) return;
    try {
      await api.copy(entry.prompt);
      flash({ kind: 'ok', text: `已复制 · ${entry.title || entry.section}` });
    } catch (err: any) {
      flash({ kind: 'error', text: `复制失败：${String(err?.message || err)}` });
    }
  };
  const addCombo = (entry: CodexEntry) => {
    if (lib.items.some(item => item.group === '法典' && item.tag.text === entry.prompt)) {
      lib.toast('已经在组合里');
      return;
    }
    // 复用词库现有的组合链路：法典条目以整串原文作为「法典」组的一条，不改词库数据。
    lib.addCombo({ group: '法典', tag: { text: entry.prompt, weight: 1 } });
    lib.toast('已加入组合');
  };

  const dateText = snapshot ? (() => {
    const date = new Date(snapshot.generatedAt);
    return Number.isNaN(date.getTime()) ? '未知' : date.toLocaleDateString('zh-CN');
  })() : '';
  const ready = phase === 'ready' && !!snapshot;

  return (
    <div className="codex-view" ref={rootRef}>
      {!ready && phase === 'loading' && (
        <div className="codex-state">
          <Loader2 size={16} className="codex-spin" />
          <span>正在从 nai4.top 拉取三套法典…首次进入需要联网下载约 20MB 页面并解析，通常几秒钟。</span>
        </div>
      )}
      {!ready && phase === 'error' && (
        <div className="codex-state is-error">
          <span>{error || '法典数据加载失败'}</span>
          <button type="button" className="ghost small" onClick={loadInitial}>
            <RefreshCw size={13} /> 重试
          </button>
        </div>
      )}

      {ready && snapshot && (
        <div className="codex-workspace">
          <aside className="codex-side" aria-label="法典导航">
            <div className="codex-books" role="group" aria-label="选择法典">
              {books.map(book => (
                <button key={book.id} type="button"
                  className={activeBook === book.id ? 'is-active' : ''}
                  aria-pressed={activeBook === book.id}
                  title={book.title}
                  onClick={() => selectBook(book.id)}>
                  {BOOK_SHORT[book.id] || book.title}
                </button>
              ))}
              <button type="button" className={activeBook === 'all' ? 'is-active' : ''} aria-pressed={activeBook === 'all'}
                onClick={() => selectBook('all')}>全部</button>
            </div>

            <div className="codex-side-block">
              <h3>分类筛选</h3>
              <div className="codex-cats">
                <button type="button" className={`codex-cat${category === 'all' ? ' is-active' : ''}`}
                  aria-pressed={category === 'all'} onClick={() => setCategory('all')}>
                  全部 ({bookEntries.length})
                </button>
                {CODEX_CATEGORIES.map(key => {
                  const count = categoryCounts.get(key) || 0;
                  if (!count) return null;
                  return (
                    <button key={key} type="button" className={`codex-cat${category === key ? ' is-active' : ''}`}
                      aria-pressed={category === key} title={CODEX_CATEGORY_LABELS[key]}
                      onClick={() => setCategory(key)}>
                      {CHIP_LABELS[key]} ({count})
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="codex-side-block codex-sections-block">
              <button type="button" className="codex-side-heading" aria-expanded={sectionsOpen}
                onClick={() => setSectionsOpen(value => !value)}>
                <span>原始章节目录</span>
                {sectionsOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
              {sectionsOpen && (
                <div className="codex-sections">
                  <button type="button" className={`codex-section${activeSection === 'all' ? ' is-active' : ''}`}
                    onClick={() => setSection('all')}>
                    <ChevronRight size={12} /><Folder size={13} /><span>全部章节</span>
                  </button>
                  {sections.map(name => {
                    const Icon = sectionIcon(name);
                    return (
                      <button key={name} type="button"
                        className={`codex-section${activeSection === name ? ' is-active' : ''}`}
                        title={name} onClick={() => setSection(name)}>
                        <ChevronRight size={12} /><Icon size={13} /><span>{name}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <button type="button" className="codex-intro-card" onClick={() => setIntroOpen(true)}>
              <Info size={14} />
              <span>
                <b>法典说明与测试环境</b>
                <small>作者 · 版本 · 使用方式与测试环境</small>
              </span>
            </button>
          </aside>

          <section className="codex-main" aria-label="法典条目">
            <div className="codex-toolbar">
              <label className="codex-search">
                <Search size={14} />
                <input ref={searchRef} type="search" className="search-input" value={query}
                  placeholder="搜索名称、章节或 Tag / 提示词… (Ctrl+K)"
                  aria-label="搜索名称、章节或 Tag"
                  onChange={event => setQuery(event.target.value)} />
                <span className="codex-count">{filtered.length} 条</span>
              </label>
              {snapshot && <small className="codex-date">本地缓存 · {dateText}</small>}
              <button type="button" className="codex-icon-btn" disabled={!api || updating}
                title="手动更新" aria-label="手动更新" onClick={() => { void runUpdate(); }}>
                {updating ? <Loader2 size={14} className="codex-spin" /> : <RefreshCw size={14} />}
              </button>
              <button type="button" className="codex-icon-btn" disabled={!snapshot}
                title="访问原网站" aria-label="访问原网站"
                onClick={() => { if (snapshot) void api?.openLink(snapshot.sourceSite); }}>
                <ExternalLink size={14} />
              </button>
            </div>

            {notice && (
              <div className={`codex-notice${notice.kind === 'error' ? ' is-error' : ''}`} role="status">{notice.text}</div>
            )}

            <div className="codex-grid-scroll">
              <div className="codex-grid">
                {shown.map((entry, index) => (
                  <article key={entry.id} className="codex-entry">
                    <header>
                      <span className="codex-entry-num">#{String(index + 1).padStart(3, '0')}</span>
                      <h3 title={entry.title || entry.section}>{entry.title || entry.section}</h3>
                      <span className="codex-entry-section" title={`章节：${entry.section}`}>{entry.section}</span>
                      <span className="codex-entry-badge" title={CODEX_CATEGORY_LABELS[entry.category]}>
                        {CHIP_LABELS[entry.category] || entry.category}
                      </span>
                      <div className="codex-entry-acts">
                        <button type="button" className="codex-entry-act" title="加入组合" onClick={() => addCombo(entry)}>
                          <Plus size={12} /> 组合
                        </button>
                        <button type="button" className="codex-entry-act" title="复制提示词" onClick={() => { void copyEntry(entry); }}>
                          <Copy size={12} /> 复制
                        </button>
                        <button type="button" className="codex-entry-act is-icon" title="打开来源" aria-label="打开来源"
                          onClick={() => { void api?.openLink(entry.sourceUrl); }}>
                          <ExternalLink size={12} />
                        </button>
                      </div>
                    </header>
                    <pre>{entry.prompt}</pre>
                  </article>
                ))}
                {filtered.length === 0 && <div className="codex-empty">没有匹配条目</div>}
              </div>
              {paged.hasMore && (
                <div className="gen-list-more" ref={paged.sentinelRef}>
                  <button type="button" className="mini" onClick={paged.loadMore}>
                    继续显示 · {paged.count}/{filtered.length}
                  </button>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      <Modal open={introOpen} onClose={() => setIntroOpen(false)} title="法典说明与测试环境" size="lg">
        <div className="codex-intro-body">
          {introduction.map((item, index) => (
            <article key={`${item.title}-${index}`}>
              <h3>{item.title}</h3>
              <p>{item.content}</p>
            </article>
          ))}
          {snapshot?.permissionNote && <p className="codex-permission">{snapshot.permissionNote}</p>}
        </div>
      </Modal>
    </div>
  );
}
