import { useCallback, useEffect, useRef, useState } from 'react';
import { getApi } from '../../lib/api';
import { tempComboText } from '../../lib/domain';
import type { DictItem, DictStatus } from '../../types';
import { Modal } from '../ui/Modal';

let autoTried = false;

function statusText(status: DictStatus | null): string {
  if (!status?.loaded) return '未载入词典';
  const count = Number(status.count || 0).toLocaleString('en-US');
  return `${count} 条${status.importedAt ? ` · ${String(status.importedAt).slice(0, 10)}` : ''}`;
}

function cleanError(message: unknown): string {
  const detail = String((message as any)?.message || message || '');
  const stripped = detail.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
  return stripped.length > 220 ? `${stripped.slice(0, 220)}…` : stripped;
}

// 词典检索面板：全局抽屉、块视图小抽屉共用同一套 UI 与检索逻辑。
export function DictPanel(props: {
  title?: string;
  separator: string;
  onAdd: (item: DictItem) => void;
  onClose?: () => void;
  onBuildGroup?: (query: string, results: DictItem[]) => void;
  onToast: (message: string) => void;
  autoFocus?: boolean;
  // 外部带词进入（词库右键「在 Danbooru 标签词典中查找」）时预填并立即检索一次。
  focusQuery?: string;
}) {
  const { title = 'Danbooru 词典', separator, onAdd, onClose, onBuildGroup, onToast, autoFocus, focusQuery } = props;
  const api = getApi();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<DictItem[]>([]);
  const [status, setStatus] = useState<DictStatus | null>(null);
  const [line, setLine] = useState('');
  const [picked, setPicked] = useState<DictItem[]>([]);
  const [tempText, setTempText] = useState('');
  const [searching, setSearching] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [translateOpen, setTranslateOpen] = useState(false);
  const [translateKey, setTranslateKey] = useState('');
  const [translateState, setTranslateState] = useState<{ configured: boolean } | null>(null);
  const token = useRef(0);
  const timer = useRef<number | undefined>(undefined);

  const refreshStatus = useCallback(async () => {
    try {
      const next = await api?.dictStatus();
      if (next) setStatus(next);
      if (next?.source) setLine(next.source);
      return next;
    } catch { return null; }
  }, [api]);

  const run = useCallback(async (value: string) => {
    const q = value.trim();
    const mine = ++token.current;
    if (!q) { setResults([]); setStatus(prev => prev); return; }
    setSearching(true);
    try {
      const list = await api?.dictSearch(q, 30);
      if (mine !== token.current) return;
      setResults(Array.isArray(list) ? list : []);
    } catch (e) {
      if (mine === token.current) onToast(`检索失败：${cleanError(e)}`);
    } finally {
      if (mine === token.current) setSearching(false);
    }
  }, [api, onToast]);

  const download = useCallback(async () => {
    if (downloading || !api) return;
    setDownloading(true);
    onToast('正在下载词典（约 2 MB / 5.2 万条）…');
    try {
      const result = await api.dictDownload();
      setStatus(result);
      setLine(result?.source || '');
      let host = '';
      try { host = result?.sourceUrl ? `（${new URL(result.sourceUrl).hostname}）` : ''; } catch { /* 忽略 */ }
      onToast(`词典已下载 ${Number(result.count).toLocaleString('en-US')} 条${host}${result.filled ? `，补全了 ${result.filled} 条中文说明` : ''}`);
      await run(query);
    } catch (e) {
      onToast(`词典下载失败：${cleanError(e)}`);
    } finally { setDownloading(false); }
  }, [api, downloading, onToast, query, run]);

  useEffect(() => {
    void refreshStatus();
    if (!autoTried && api) { autoTried = true; void api.dictStatus().then(s => { if (!s?.loaded) void download(); }).catch(() => { /* 忽略 */ }); }
    return () => window.clearTimeout(timer.current);
    // 只在挂载时探测一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!autoFocus) return;
    const id = window.setTimeout(() => document.querySelector<HTMLInputElement>('.dict-input')?.focus(), 30);
    return () => window.clearTimeout(id);
  }, [autoFocus]);

  // 带词进入只消费一次：同一个词重复传入不再重跑，避免外部 re-render 触发检索风暴。
  const lastFocus = useRef('');
  useEffect(() => {
    const value = String(focusQuery || '').trim();
    if (!value || value === lastFocus.current) return;
    lastFocus.current = value;
    setQuery(value);
    void run(value);
    // 只在外部词条变化时触发
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusQuery]);

  useEffect(() => { setTempText(tempComboText(picked, separator)); }, [picked, separator]);

  const togglePick = (item: DictItem, checked: boolean) => {
    setPicked(prev => {
      if (checked) return prev.some(x => x.tag === item.tag) ? prev : [...prev, item];
      return prev.filter(x => x.tag !== item.tag);
    });
  };

  const importFile = async () => {
    try {
      const result = await api?.dictImport();
      if (!result) return;
      setStatus(result);
      onToast(`词典已载入 ${Number(result.count).toLocaleString('en-US')} 条${result.filled ? `，补全了 ${result.filled} 条中文说明` : ''}`);
      await run(query);
    } catch (e) { onToast(`导入词典失败：${cleanError(e)}`); }
  };

  const copyUrls = async () => {
    try {
      const urls = await api?.dictUrls().catch(() => []);
      const list = urls?.length ? urls : ['https://cdn.jsdelivr.net/gh/LBEILC/NovelAIPromptStudio@main/electron/data/dso-dictionary.json'];
      api?.copy(list.join('\n'));
      onToast('下载地址（含镜像）已复制');
    } catch { onToast('复制下载地址失败'); }
  };

  const openTranslate = async () => {
    try { setTranslateState(await api?.translationStatus() || null); } catch { setTranslateState(null); }
    setTranslateOpen(true);
  };

  return (
    <div className="dict-panel">
      <header className="dict-head">
        <span className="dict-title">{title}</span>
        {onClose && <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">×</button>}
      </header>

      <input
        className="dict-input"
        value={query}
        placeholder="输入中文或英文：长发 / long hair / 猫耳"
        autoComplete="off"
        onChange={event => {
          const value = event.target.value;
          setQuery(value);
          window.clearTimeout(timer.current);
          timer.current = window.setTimeout(() => { void run(value); }, 120);
        }}
      />

      <div className="dict-status-line">
        <span className="muted">{searching ? '检索中…' : statusText(status)}</span>
        {onBuildGroup && (
          <button
            type="button"
            className="primary small"
            disabled={!query.trim() || !results.length}
            onClick={() => onBuildGroup(query.trim(), results.slice())}
          >用搜索结果建组</button>
        )}
      </div>

      <div className="dict-list">
        {results.length === 0 && <p className="empty-hint">{query.trim() ? '无匹配' : '输入关键词'}</p>}
        {results.map(item => {
          const checked = picked.some(x => x.tag === item.tag);
          return (
            <div key={item.tag} className="dict-row">
              <input
                type="checkbox"
                className="dict-pick"
                checked={checked}
                aria-label="加入临时组合"
                onChange={event => togglePick(item, event.target.checked)}
              />
              <span className="dict-tag" title={item.tag}>{item.tag}</span>
              <span className="dict-zh">{item.zh || ''}</span>
              <span className="dict-cat">{item.cat || ''}</span>
              <button type="button" className="mini" title="加入" onClick={() => onAdd(item)}>＋</button>
              <button type="button" className="mini" title="复制 tag" onClick={() => { api?.copy(item.tag); onToast(`已复制 ${item.tag}`); }}>⧉</button>
            </div>
          );
        })}
      </div>

      {picked.length > 0 && (
        <div className="dict-temp">
          <div className="dict-temp-head">
            <span>临时组合（{picked.length}）</span>
            <button type="button" className="mini" onClick={() => setPicked([])}>清空</button>
          </div>
          <textarea
            className="dict-temp-text"
            rows={2}
            value={tempText}
            spellCheck={false}
            onChange={event => setTempText(event.target.value)}
          />
          <div className="dict-temp-foot">
            <span className="muted">可直接改顺序/权重，不入词库</span>
            <button
              type="button"
              className="primary small"
              onClick={() => {
                const text = tempText.trim();
                if (!text) return onToast('临时组合是空的');
                api?.copy(text);
                onToast(`已复制临时组合（${picked.length} 条），未写入词库`);
              }}
            >复制组合</button>
          </div>
        </div>
      )}

      <footer className="dict-foot">
        <button type="button" className="ghost small" onClick={download} disabled={downloading}>{downloading ? '下载中…' : '下载词典'}</button>
        <button type="button" className="ghost small" onClick={importFile}>导入文件</button>
        <button type="button" className="ghost small" onClick={copyUrls}>复制地址</button>
        <button type="button" className="ghost small" onClick={openTranslate}>Google 翻译设置</button>
      </footer>

      <Modal
        open={translateOpen}
        title="在线翻译设置"
        subtitle={translateState?.configured ? '已配置密钥，词典未覆盖的词会自动翻译。' : '未配置：批量修正译名时，词典未覆盖的词会被跳过。'}
        onClose={() => setTranslateOpen(false)}
        size="sm"
        footer={(
          <>
            <button type="button" className="ghost" onClick={() => setTranslateOpen(false)}>取消</button>
            <button
              type="button"
              className="primary"
              onClick={async () => {
                try {
                  const next = await api?.translationSave(translateKey.trim());
                  setTranslateState(next || null);
                  setTranslateOpen(false);
                  onToast(next?.configured ? '翻译密钥已保存' : '翻译密钥已清除');
                } catch (e) { onToast(`保存失败：${cleanError(e)}`); }
              }}
            >保存</button>
          </>
        )}
      >
        <label className="form-row">
          <span className="form-label">Google Cloud Translation API Key</span>
          <input
            type="password"
            value={translateKey}
            placeholder={translateState?.configured ? '已保存，留空则清除' : '粘贴 API Key'}
            onChange={event => setTranslateKey(event.target.value)}
          />
          <span className="form-hint">仅保存在本机 data/translation.json，不会上传。</span>
        </label>
      </Modal>
    </div>
  );
}
