import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Copy, ExternalLink, Loader2, RefreshCw, Search } from 'lucide-react';
import { getApi } from '../../lib/api';
import {
  CODEX_BOOKS,
  CODEX_CATEGORIES,
  CODEX_CATEGORY_LABELS,
  dedupeCodexEntries,
  extractCodexIntroduction,
  isCodexIntroductionEntry,
  type CodexEntry,
  type CodexSnapshot
} from '../../lib/codex';
import { useIncremental } from '../../lib/incremental';

/**
 * 法典页：所长 NovelAI 个人法典（nai4.top 三套）。
 *
 * 数据不内置（用户 2026-12-16 拍板）：首次进入若本地没有有效缓存，主进程联网拉取三套页面、
 * 解析后写入 data/.cache/prompt-codex-v1.json；之后 codex:load 直接读缓存（离线可用），
 * 「手动更新」走 codex:update 重新拉取，失败保留旧快照。
 *
 * 交互：按书（含「全部」）、统一分类、原章节、关键词筛选；结果增量渲染（60 条一批，滚到底自动续），
 * 每条可一键复制提示词、打开来源；前言单独收进「法典说明」，不参与搜索与复制。
 */
export function CodexView() {
  const api = getApi();
  const [snapshot, setSnapshot] = useState<CodexSnapshot | null>(null);
  const [source, setSource] = useState<'cache' | 'network' | ''>('');
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [updating, setUpdating] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const noticeTimer = useRef(0);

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
  const sections = useMemo(
    () => Array.from(new Set(
      promptEntries
        .filter(entry => activeBook === 'all' || entry.bookId === activeBook)
        .map(entry => entry.section)
    )),
    [promptEntries, activeBook]
  );
  const activeSection = section === 'all' || sections.includes(section) ? section : 'all';
  const filtered = useMemo(() => {
    const words = deferredQuery.split(/\s+/).filter(Boolean);
    return promptEntries.filter(entry => {
      if (activeBook !== 'all' && entry.bookId !== activeBook) return false;
      if (category !== 'all' && entry.category !== category) return false;
      if (activeSection !== 'all' && entry.section !== activeSection) return false;
      if (!words.length) return true;
      const haystack = `${entry.title}\n${entry.section}\n${entry.prompt}`.toLowerCase();
      return words.every(word => haystack.includes(word));
    });
  }, [promptEntries, activeBook, category, activeSection, deferredQuery]);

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
      flash({ kind: 'ok', text: `已复制 · ${entry.title}` });
    } catch (err: any) {
      flash({ kind: 'error', text: `复制失败：${String(err?.message || err)}` });
    }
  };

  const dateText = snapshot ? (() => {
    const date = new Date(snapshot.generatedAt);
    return Number.isNaN(date.getTime()) ? '未知' : date.toLocaleDateString('zh-CN');
  })() : '';
  const ready = phase === 'ready' && !!snapshot;

  return (
    <div className="codex-view">
      <header className="codex-head">
        <div className="codex-title">
          <h2>所长 NovelAI 个人法典</h2>
          <span className="muted small-text">
            {ready ? `三套法典 · ${promptEntries.length} 条 · ${source === 'cache' ? '本地缓存' : '已联网拉取'}` : '三套法典离线收录'}
          </span>
        </div>
        <div className="codex-actions">
          {snapshot && <small className="codex-date">数据时间 · {dateText}</small>}
          <button type="button" className="ghost small" disabled={!snapshot}
            onClick={() => { if (snapshot) void api?.openLink(snapshot.sourceSite); }}>
            <ExternalLink size={13} /> 访问原网站
          </button>
          <button type="button" className="ghost small" disabled={!api || updating || phase === 'loading'}
            onClick={() => { void runUpdate(); }}>
            {updating ? <Loader2 size={13} className="codex-spin" /> : <RefreshCw size={13} />}
            {updating ? '正在更新…' : '手动更新'}
          </button>
        </div>
      </header>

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
        <div className="codex-scroll">
          {introduction.length > 0 && (
            <details className="codex-intro">
              <summary>
                <span className="codex-intro-title">
                  <BookOpen size={13} />
                  <b>法典说明</b>
                  <small>作者、版本、使用方式与测试环境（不作为提示词参与搜索）</small>
                </span>
              </summary>
              <div className="codex-intro-body">
                {introduction.map((item, index) => (
                  <article key={`${item.title}-${index}`}>
                    <h3>{item.title}</h3>
                    <p>{item.content}</p>
                  </article>
                ))}
                {snapshot.permissionNote && <p className="codex-permission">{snapshot.permissionNote}</p>}
              </div>
            </details>
          )}

          <section className="codex-filters">
            <label className="codex-search">
              <Search size={13} />
              <input
                type="search"
                className="search-input"
                value={query}
                placeholder="搜索名称、章节或 Tag / 提示词…"
                aria-label="搜索名称、章节或 Tag"
                onChange={event => setQuery(event.target.value)}
              />
            </label>
            <div className="codex-books" role="group" aria-label="选择法典">
              <button type="button" className={activeBook === 'all' ? 'is-active' : ''} aria-pressed={activeBook === 'all'}
                onClick={() => selectBook('all')}>全部</button>
              {books.map(book => (
                <button key={book.id} type="button"
                  className={activeBook === book.id ? 'is-active' : ''}
                  aria-pressed={activeBook === book.id}
                  onClick={() => selectBook(book.id)}>
                  {book.title}
                  {book.adult && <small>成人内容</small>}
                </button>
              ))}
            </div>
            <div className="codex-filter-row">
              <label>
                <span>统一分类</span>
                <select className="codex-select" value={category} aria-label="统一分类"
                  onChange={event => setCategory(event.target.value)}>
                  <option value="all">全部</option>
                  {CODEX_CATEGORIES.map(key => (
                    <option key={key} value={key}>{CODEX_CATEGORY_LABELS[key]}</option>
                  ))}
                </select>
              </label>
              <label>
                <span>原始章节</span>
                <select className="codex-select" value={activeSection} aria-label="原始章节"
                  onChange={event => setSection(event.target.value)}>
                  <option value="all">全部</option>
                  {sections.map(value => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <output className="codex-count" aria-live="polite">{filtered.length} 条结果</output>
              <button type="button" className="ghost small"
                disabled={!query && activeBook === defaultBook && category === 'all' && activeSection === 'all'}
                onClick={resetFilters}>重置</button>
            </div>
          </section>

          {notice && (
            <div className={`codex-notice${notice.kind === 'error' ? ' is-error' : ''}`} role="status">{notice.text}</div>
          )}

          <section className="codex-list" aria-label="法典条目">
            {shown.map(entry => (
              <article key={entry.id} className="codex-entry">
                <header>
                  <div className="codex-entry-title">
                    <small>{entry.section}</small>
                    <h3>{entry.title}</h3>
                  </div>
                  <button type="button" className="ghost small" onClick={() => { void copyEntry(entry); }}>
                    <Copy size={13} /> 复制提示词
                  </button>
                </header>
                <pre>{entry.prompt}</pre>
                <footer>
                  <span className="codex-chip">{CODEX_CATEGORY_LABELS[entry.category] || entry.category}</span>
                  {entry.adult && <span className="codex-chip is-adult">成人内容</span>}
                  <button type="button" className="quiet small" onClick={() => { void api?.openLink(entry.sourceUrl); }}>
                    打开来源
                  </button>
                </footer>
              </article>
            ))}
            {filtered.length === 0 && <div className="codex-empty">没有匹配条目</div>}
          </section>
          {paged.hasMore && (
            <div className="gen-list-more" ref={paged.sentinelRef}>
              <button type="button" className="mini" onClick={paged.loadMore}>
                继续显示 · {paged.count}/{filtered.length}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
