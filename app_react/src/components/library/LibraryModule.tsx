import { useEffect, useState } from 'react';
import { LibraryView, type DictRequest } from './LibraryView';
import { DictView, type DictIntent } from '../dict/DictView';

/**
 * 词库与词典共用一个窗口，两块内容各占一个页签。
 *
 * 现在唯一的宿主是「词库小窗」（`src/QuickApp.tsx`，主进程 loadFile 时带 `?quick=1`）：
 * 词库已不在画布上开模块窗口，坞里的「词库」项直接打开这个小窗；主窗的词库页仍用 LibraryView。
 * 页签照应用壳的 keep-alive 规则：只切显隐、不卸载，词典首次访问才挂载。
 */
export function LibraryModule(props: {
  /** 词库右键「在 Danbooru 标签词典中查找」带过来的意图：切到词典页并交给 DictView 消费。 */
  intent: DictIntent | null;
  onIntentDone: () => void;
  onOpenImport: () => void;
  onSearchDict: (request: DictRequest) => void;
  /** 组合动作是否可用：词库小窗（唯一宿主）没有组合抽屉，传 false。 */
  combo?: boolean;
}) {
  const { intent, onIntentDone, onOpenImport, onSearchDict, combo } = props;
  const [tab, setTab] = useState<'library' | 'dict'>('library');
  const [dictSeen, setDictSeen] = useState(false);

  useEffect(() => {
    if (!intent?.at) return;
    setTab('dict');
  }, [intent?.at]);

  return (
    <div className="lib-module">
      <div className="lib-module-tabs mode-toggle" role="group" aria-label="词库模块内容">
        <button type="button" className={tab === 'library' ? 'is-active' : ''} onClick={() => setTab('library')}>词库</button>
        <button type="button" className={tab === 'dict' ? 'is-active' : ''}
          onClick={() => { setTab('dict'); setDictSeen(true); }}>词典</button>
      </div>
      <div className="lib-module-body">
        <div className="lib-module-pane" hidden={tab !== 'library'}>
          <LibraryView compact combo={combo} onOpenImport={onOpenImport} onSearchDict={onSearchDict} />
        </div>
        {(dictSeen || tab === 'dict') && (
          <div className="lib-module-pane" hidden={tab !== 'dict'}>
            <DictView compact intent={intent} onIntentDone={onIntentDone} />
          </div>
        )}
      </div>
    </div>
  );
}
