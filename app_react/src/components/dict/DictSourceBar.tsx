import { useCallback, useEffect, useState } from 'react';
import { getApi } from '../../lib/api';
import type { DictStatus } from '../../types';
import { Modal } from '../ui/Modal';

// 词典来源维护：载入/下载/导入/地址/在线翻译。
// 与检索面板（DictPanel）分开：这里只管「词典数据从哪来」，检索与选词不关心这些按钮。

let autoTried = false;

function cleanError(message: unknown): string {
  const detail = String((message as any)?.message || message || '');
  const stripped = detail.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, '');
  return stripped.length > 220 ? `${stripped.slice(0, 220)}…` : stripped;
}

export function DictSourceBar(props: {
  status: DictStatus | null;
  onStatus: (status: DictStatus | null) => void;
  /** 词典换了数据之后重跑当前检索。 */
  onRefresh?: () => void;
  onToast: (message: string) => void;
}) {
  const { status, onStatus, onRefresh, onToast } = props;
  const api = getApi();
  const [downloading, setDownloading] = useState(false);
  const [translateOpen, setTranslateOpen] = useState(false);
  const [translateKey, setTranslateKey] = useState('');
  const [translateState, setTranslateState] = useState<{ configured: boolean } | null>(null);

  const download = useCallback(async () => {
    if (downloading || !api) return;
    setDownloading(true);
    onToast('正在下载词典（约 2 MB / 5.2 万条）…');
    try {
      const result = await api.dictDownload();
      onStatus(result || null);
      let host = '';
      try { host = result?.sourceUrl ? `（${new URL(result.sourceUrl).hostname}）` : ''; } catch { /* 忽略 */ }
      onToast(`词典已下载 ${Number(result?.count || 0).toLocaleString('en-US')} 条${host}${result?.filled ? `，补全了 ${result.filled} 条中文说明` : ''}`);
      onRefresh?.();
    } catch (e) {
      onToast(`词典下载失败：${cleanError(e)}`);
    } finally { setDownloading(false); }
  }, [api, downloading, onRefresh, onStatus, onToast]);

  // 首次挂载探测一次：没有词典就自动拉一份，省得每次都手工下载。
  useEffect(() => {
    if (!api || autoTried) return;
    autoTried = true;
    void api.dictStatus().then(next => { if (!next?.loaded) void download(); }).catch(() => { /* 忽略 */ });
  }, [api, download]);

  const importFile = async () => {
    try {
      const result = await api?.dictImport();
      if (!result) return;
      onStatus(result);
      onToast(`词典已载入 ${Number(result.count).toLocaleString('en-US')} 条${result.filled ? `，补全了 ${result.filled} 条中文说明` : ''}`);
      onRefresh?.();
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
    <>
      <footer className="dict-foot">
        <button type="button" className="ghost small" onClick={download} disabled={downloading}>{downloading ? '下载中…' : '下载词典'}</button>
        <button type="button" className="ghost small" onClick={importFile}>导入文件</button>
        <button type="button" className="ghost small" onClick={copyUrls}>复制地址</button>
        <button type="button" className="ghost small" onClick={openTranslate}>Google 翻译设置</button>
        {!status?.loaded && <span className="muted small-text">词典未载入</span>}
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
    </>
  );
}
