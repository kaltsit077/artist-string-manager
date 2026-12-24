import { useEffect, useRef, useState } from 'react';
import { Settings2 } from 'lucide-react';
import { getApi } from './lib/api';
import { LibraryProvider, useLibrary } from './store/library';
import { GenView } from './components/gen/GenView';
import { LibraryView } from './components/library/LibraryView';
import { ComboDrawer } from './components/combo/ComboDrawer';
import { ImportDialog } from './components/imports/ImportDialog';
import { DictView, type DictIntent } from './components/dict/DictView';
import { CodexView } from './components/codex/CodexView';
import { Toast } from './components/ui/Modal';
import { ConfirmHost } from './components/ui/Confirm';
import { SettingsDialog } from './components/ui/SettingsDialog';
import { useInputContextMenu } from './components/ui/InputContextMenu';
import { ComicCardView } from './components/comic/ComicCardView';
import { HistoryView } from './components/history/HistoryView';
import { MetadataRecoveryView } from './components/metadata/MetadataRecoveryView';
import { metaSourceLabel, type ImageMetaReport } from './lib/image-meta';
import { AiStoreProvider } from './store/ai';
import { AiView } from './components/ai/AiView';

type TabKey = 'gen' | 'history' | 'metadata' | 'library' | 'dict' | 'codex' | 'comic' | 'ai';

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'gen', label: '生图' },
  { key: 'history', label: '历史' },
  { key: 'metadata', label: '原数据' },
  { key: 'library', label: '词库' },
  { key: 'dict', label: '词典' },
  { key: 'codex', label: '法典' },
  { key: 'comic', label: '图片创作' },
  { key: 'ai', label: 'AI 创作' }
];

/** 订阅档位显示名：官方 tier 3/2/1 对应 Opus/Scroll/Tablet；字符串原样显示。 */
function tierName(tier: any): string {
  const n = Number(tier);
  if (n === 3) return 'Opus';
  if (n === 2) return 'Scroll';
  if (n === 1) return 'Tablet';
  return String(tier || '');
}
/** 顶栏余额文案（参考 Langbai 的「Opus · Anlas 9118」）。 */
function balanceLabel(sub: any): string {
  const tier = tierName(sub?.tier);
  const anlas = sub?.anlas != null && Number.isFinite(Number(sub.anlas))
    ? Number(sub.anlas).toLocaleString('zh-CN') : '—';
  return `${tier ? `${tier} · ` : ''}Anlas ${anlas}`;
}
function balanceTitle(sub: any): string {
  const pct = sub?.usage && Number.isFinite(Number(sub.usage.percent)) ? Math.round(Number(sub.usage.percent)) : null;
  const anlas = sub?.anlas != null && Number.isFinite(Number(sub.anlas))
    ? `${Number(sub.anlas).toLocaleString('zh-CN')} Anlas` : '未知';
  return `剩余余额 ${anlas}${pct != null ? ` · V5 免费额度剩余 ${pct}%` : ''}\n测试连接或生成完成后自动刷新；中转站余额由平台接口返回，以平台账单为准`;
}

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
  const [prefill, setPrefill] = useState<{
    text: string; at: number; hint?: 'artist' | 'replace'; negative?: string; params?: Record<string, any>; meta?: ImageMetaReport;
  } | null>(null);
  const [droppedImage, setDroppedImage] = useState<{ path: string; at: number } | null>(null);
  const [dictIntent, setDictIntent] = useState<DictIntent | null>(null);
  const [undoLabel, setUndoLabel] = useState('');
  // 页签只切显隐，不卸载：首次访问才挂载（启动不白跑五个页签），之后常驻。
  // 切走再切回来，提示词分段、画布窗口、滚动位置、搜索词都还在，也不重跑挂载副作用。
  const visited = useRef<Set<TabKey>>(new Set<TabKey>(['library']));
  visited.current.add(tab);
  const [comboOpen, setComboOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const inputMenu = useInputContextMenu(lib.toast);
  const [subscription, setSubscription] = useState<any>(null);
  // 顶栏剩余积分：启动读缓存；之后每次测试连接 / 生成完成主进程都会广播最新订阅。
  useEffect(() => {
    if (!api) return;
    let live = true;
    api.genSettings?.().then((st: any) => { if (live) setSubscription(st?.subscription || null); }).catch(() => {});
    const off = api.onGenSubscription?.((sub: any) => { setSubscription(sub || null); });
    return () => { live = false; off?.(); };
  }, [api]);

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
      if (!path) { lib.toast('请拖入图片（PNG / JPG / WebP）'); return; }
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
    // 词库小窗写盘会走 library:changed（store 内订阅），这里只是回到窗口时的兜底同步：
    // 手改过 data/artist_group_tags.json、或推送丢失时，焦点回来还能对上磁盘。
    // 先比 data:stamp（mtime+size），没变就不重读 0.34MB snapshot、也不重渲染整组卡片。
    const onFocus = () => { void lib.reloadIfChanged(); };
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

  // 词库「画师串」卡一键应用：正面填进画师段，负面（若有）填进负向分段，切页签由这里统一做。
  const applyArtistToGen = (payload: { text: string; negative?: string }) => {
    const text = String(payload?.text || '').trim();
    if (!text) return;
    const negative = String(payload?.negative || '').trim();
    setPrefill({ text, at: Date.now(), hint: 'artist', negative: negative || undefined });
    setTab('gen');
    lib.toast(negative ? '已填进生图的画师段与负向词' : '已填进生图的画师段');
  };

  // 历史图元数据「应用到生图」：整段替换提示词，并把解析到的采样参数一起带过去。
  // 带完整解析报告（meta）时走统一原数据回填；只有旧参数时保留旧的轻量回填。
  const applyRecordToGen = (payload: { prompt: string; negative: string; params: Record<string, any>; meta?: ImageMetaReport }) => {
    if (!payload.meta && !String(payload.prompt || '').trim()) { lib.toast('这张图没有可用的提示词'); return; }
    setPrefill({
      text: String(payload.meta?.prompt ?? payload.prompt ?? ''), at: Date.now(), hint: 'replace',
      negative: payload.meta ? String(payload.meta.negative ?? payload.negative ?? '') : payload.negative,
      params: payload.params, ...(payload.meta ? { meta: payload.meta } : {})
    });
    setTab('gen');
    lib.toast(payload.meta ? '已按原图数据回填提示词、尺寸与采样参数' : '已填入生图提示词与参数');
  };

  // 原数据页「应用到生图」：与历史页、拖入回填共用同一份解析报告与渲染层回填实现。
  const applyMetaToGen = (report: ImageMetaReport) => {
    if (!String(report?.prompt || '').trim()) { lib.toast('这张图片没有可用的提示词'); return; }
    setPrefill({ text: report.prompt, at: Date.now(), hint: 'replace', negative: report.negative, meta: report });
    setTab('gen');
    lib.toast(`已回填 ${metaSourceLabel(report)} 原数据：提示词、尺寸与采样参数`);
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
        {subscription && (
          <span className="topbar-balance" title={balanceTitle(subscription)}>
            <span className="topbar-balance-dot" aria-hidden="true" />
            <span className="topbar-balance-text">{balanceLabel(subscription)}</span>
          </span>
        )}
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
          <button type="button" className="ghost small settings-trigger" title="设置与关于" aria-label="设置与关于"
            onClick={() => setSettingsOpen(true)}><Settings2 size={14} /></button>
        </div>
      </header>

      <div className={`shell${tab === 'gen' ? ' is-gen' : ''}`}>
        {visited.current.has('gen') && (
          <div className="tab-host" hidden={tab !== 'gen'}>
            <GenView prefill={prefill} droppedImage={droppedImage}
              onPrefillDone={() => setPrefill(null)} onDropDone={() => setDroppedImage(null)} />
          </div>
        )}
        {visited.current.has('history') && (
          <div className="tab-host" hidden={tab !== 'history'}>
            <HistoryView onApply={applyRecordToGen} />
          </div>
        )}
        {/* 原数据页首次访问才挂载：不打开就不解析图片、不挂历史选择器。 */}
        {visited.current.has('metadata') && (
          <div className="tab-host" hidden={tab !== 'metadata'}>
            <MetadataRecoveryView onApply={applyMetaToGen} />
          </div>
        )}
        {visited.current.has('library') && (
          <div className="tab-host" hidden={tab !== 'library'}>
            <LibraryView onOpenImport={() => setImportOpen(true)} onSearchDict={openDictFor} onApplyToGen={applyArtistToGen} />
          </div>
        )}
        {visited.current.has('dict') && (
          <div className="tab-host" hidden={tab !== 'dict'}>
            <DictView intent={dictIntent} onIntentDone={() => setDictIntent(null)} />
          </div>
        )}
        {/* 法典页同样是首次访问才挂载：不打开就不联网、不读缓存；首次进入由主进程拉取三套并缓存。 */}
        {visited.current.has('codex') && (
          <div className="tab-host" hidden={tab !== 'codex'}>
            <CodexView />
          </div>
        )}
        {/* 图片创作同样是首次访问才挂载：不打开就不挂三个常驻工具、不订阅/校验历史，启动成本为零。
            active 让子工具在切回来时重新量尺寸、校验一次历史版本戳。 */}
        {visited.current.has('comic') && (
          <div className="tab-host" hidden={tab !== 'comic'}>
            <ComicCardView active={tab === 'comic'} />
          </div>
        )}
        {/* AI 页同样是首次访问才挂载：不打开就不读 data/ai、不订阅事件，启动成本为零。
            之后常驻，流式回答与滚动位置在切页签时不丢。 */}
        {visited.current.has('ai') && (
          <div className="tab-host" hidden={tab !== 'ai'}>
            <AiStoreProvider>
              <AiView />
            </AiStoreProvider>
          </div>
        )}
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
