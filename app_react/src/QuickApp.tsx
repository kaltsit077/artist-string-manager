import { useEffect, useState } from 'react';
import { getApi } from './lib/api';
import { LibraryProvider, useLibrary } from './store/library';
import { LibraryModule } from './components/library/LibraryModule';
import { ImportDialog } from './components/imports/ImportDialog';
import { Toast } from './components/ui/Modal';
import { ConfirmHost } from './components/ui/Confirm';
import { useInputContextMenu } from './components/ui/InputContextMenu';
import type { DictIntent } from './components/dict/DictView';
import type { DictRequest } from './components/library/LibraryView';

/**
 * 词库小窗：独立置顶窗口（主进程 loadFile(renderer, { query: { quick: '1' } })）。
 *
 * 它不是第二套词库——卡片、图片、右键菜单、增删改与「同一份 groups:save 写盘」全部复用
 * LibraryModule / LibraryView。这里只补窗口自己的东西：置顶开关、导入弹窗、Toast 与确认框。
 * 旧的 quick/quick-palette.html 自研界面已删除，不要再往这里加第二套词条列表。
 */
export function QuickApp() {
  return (
    <LibraryProvider>
      <QuickShell />
    </LibraryProvider>
  );
}

function QuickShell() {
  const api = getApi();
  const lib = useLibrary();
  const [pinned, setPinned] = useState(true);
  const [importOpen, setImportOpen] = useState(false);
  // 词库右键「查词典」在小窗里同样切到词典页签，而不是把意图丢出去。
  const [dictIntent, setDictIntent] = useState<DictIntent | null>(null);
  const inputMenu = useInputContextMenu(lib.toast);

  useEffect(() => { document.title = '词库小窗'; }, []);

  return (
    <div className="quick-shell">
      <header className="quick-bar">
        <span className="quick-bar-title">词库</span>
        <span className="grow" />
        <label className="quick-pin">
          <input
            type="checkbox"
            checked={pinned}
            onChange={event => { setPinned(event.target.checked); void api?.topmost(event.target.checked); }}
          />
          置顶
        </label>
      </header>
      <div className="quick-body">
        <LibraryModule
          intent={dictIntent}
          onIntentDone={() => setDictIntent(null)}
          onOpenImport={() => setImportOpen(true)}
          onSearchDict={(request: DictRequest) => setDictIntent({ ...request, at: Date.now() })}
          combo={false}
        />
      </div>
      <ImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onOpenCombo={() => lib.toast('提示词组合在主窗顶栏的「组合」里使用')}
      />
      {inputMenu}
      <Toast message={lib.toastMessage} />
      <ConfirmHost />
    </div>
  );
}
