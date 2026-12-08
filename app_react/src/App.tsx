import { useEffect, useState } from 'react';
import { Settings2 } from 'lucide-react';
import { getApi } from './lib/api';
import { LibraryProvider, useLibrary } from './store/library';
import { GenView } from './components/gen/GenView';
import { LibraryView } from './components/library/LibraryView';
import { ComboDrawer } from './components/combo/ComboDrawer';
import { ImportDialog } from './components/imports/ImportDialog';
import { DictView, type DictIntent } from './components/dict/DictView';
import { Toast } from './components/ui/Modal';
import { ConfirmHost } from './components/ui/Confirm';
import { SettingsDialog } from './components/ui/SettingsDialog';
import { useInputContextMenu } from './components/ui/InputContextMenu';
import { ComicCardView } from './components/comic/ComicCardView';

type TabKey = 'gen' | 'library' | 'dict' | 'comic';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'gen', label: '生图' },
  { key: 'library', label: '词库' },
  { key: 'dict', label: '词典' },
  { key: 'comic', label: '图片创作' }
];

export function App() {
  return (
    <LibraryProvider>
      <Shell />
    </LibraryProvider>
  );
}

function Shell() {
  const api = getApi();
  const lib = useLibrary();
  const [tab, setTab] = useState<TabKey>('library');
  const [prefill, setPrefill] = useState<{ text: string; at: number } | null>(null);
  const [droppedImage, setDroppedImage] = useState<{ path: string; at: number } | null>(null);
  const [dictIntent, setDictIntent] = useState<DictIntent | null>(null);
  const [undoLabel, setUndoLabel] = useState('');
  const [comboOpen, setComboOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const inputMenu = useInputContextMenu(lib.toast);

  // 应用级拖入图片：阻止浏览器默认打开文件，交给生图页读取 PNG 元数据。
  useEffect(() => {
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.items || []).some(item => item.kind === 'file');
    const preventFileDrop = (event: DragEvent) => {
      if (hasFiles(event)) event.preventDefault();
    };
    const onDrop = (event: DragEvent) => {
      // 组件内的图片目标已经接收此文件时，不再交给生图页的全局元数据导入。
      if (event.defaultPrevented) return;
      if (!hasFiles(event)) return;
      event.preventDefault();
      const file = Array.from(event.dataTransfer?.files || []).find(item => item.type.startsWith('image/'));
      const path = file && api?.filePath(file);
      if (!path) { lib.toast('请拖入 PNG 图片'); return; }
      setDroppedImage({ path, at: Date.now() });
      setTab('gen');
    };
    window.addEventListener('dragover', preventFileDrop);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', preventFileDrop);
      window.removeEventListener('drop', onDrop);
    };
  }, [api, lib.toast]);

  useEffect(() => {
    // 小窗关闭后主窗需要刷新词库：窗口重新获得焦点时静默同步一次。
    const onFocus = () => { void lib.reload(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [lib]);

  useEffect(() => { setUndoLabel(lib.undoLabel); }, [lib.undoLabel]);

  // 导入提示词：Ctrl+I 手动输入，Ctrl+Shift+V 读剪贴板；都在同一个弹窗里完成。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable);
      if (event.ctrlKey || event.metaKey) {
        if (!event.shiftKey && !event.altKey && event.key.toLowerCase() === 'i') {
          event.preventDefault();
          setImportOpen(true);
          return;
        }
        if (event.shiftKey && !event.altKey && event.key.toLowerCase() === 'v') {
          // 输入框里保留系统粘贴，别把用户正在编辑的内容抢走。
          if (typing) return;
          event.preventDefault();
          setImportOpen(true);
          return;
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // 组合抽屉：任何页面 Alt+C 呼出/收起，不必切页签。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key.toLowerCase() !== 'c') return;
      event.preventDefault();
      setComboOpen(prev => !prev);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const sendToGen = (text: string) => {
    setPrefill({ text, at: Date.now() });
    setTab('gen');
    setComboOpen(false);
  };

  // 词库右键「搜索该画师的作品 / 在 Danbooru 标签词典中查找」→ 切到词典页并带上来源词条。
  const openDictFor = (payload: { query: string; mode: 'artist' | 'tag'; source: { group: string; tag: any } | null }) => {
    setDictIntent({ query: payload.query, mode: payload.mode, source: payload.source, at: Date.now() });
    setTab('dict');
  };

  return (
    <div className={`app${comboOpen ? ' combo-is-open' : ''}`}>
      <header className="topbar">
        <div className="brand">画师串管理器</div>
        <nav className="tabs">
          {TABS.map(item => (
            <button
              key={item.key}
              type="button"
              className={`tab${tab === item.key ? ' is-active' : ''}`}
              onClick={() => setTab(item.key)}
            >{item.label}</button>
          ))}
        </nav>
        <span className="grow" />
        <div className="topbar-actions">
          {undoLabel && (
            <button type="button" className="ghost small" onClick={() => { void lib.undoLast(); }} title={undoLabel}>
              撤回{undoLabel}
            </button>
          )}
          <button
            type="button"
            className={`ghost small combo-trigger${comboOpen ? ' is-on' : ''}`}
            onClick={() => setComboOpen(prev => !prev)}
            title="提示词组合（Alt+C）"
          >
            组合
            <span className="combo-count">{lib.items.length}</span>
          </button>
          <button type="button" className="ghost small" onClick={() => { void lib.reload(); }}>刷新</button>
          <button type="button" className="ghost small" onClick={() => { void api?.openQuickPalette(); }}>小窗</button>
          <button type="button" className="ghost small settings-trigger" title="设置与关于" aria-label="设置与关于"
            onClick={() => setSettingsOpen(true)}><Settings2 size={14} /></button>
        </div>
      </header>

      <div className={`shell${tab === 'gen' ? ' is-gen' : ''}`}>
        {tab === 'gen' && <GenView prefill={prefill} droppedImage={droppedImage} />}
        {tab === 'library' && <LibraryView onOpenImport={() => setImportOpen(true)} onSearchDict={openDictFor} />}
        {tab === 'dict' && <DictView intent={dictIntent} onIntentDone={() => setDictIntent(null)} />}
        {/* 图片创作一直挂着，只切换显隐：切去生图/词库再回来，图片、正文、评论都还在。 */}
        <ComicCardView active={tab === 'comic'} />
      </div>

      <ComboDrawer open={comboOpen} onClose={() => setComboOpen(false)} onSendToGen={sendToGen} />

      <ImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onOpenCombo={() => setComboOpen(true)}
      />

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} />

      {inputMenu}
      <Toast message={lib.toastMessage} />
      <ConfirmHost />
    </div>
  );
}
