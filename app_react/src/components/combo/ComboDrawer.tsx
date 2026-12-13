import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { getApi } from '../../lib/api';
import {
  catClass, comboGroupName, comboGroups, comboOutput, comboPromptText, comboRecordText, groupLabel
} from '../../lib/domain';
import { useLibrary } from '../../store/library';
import { BlockEditor } from './BlockEditor';
import { FormDialog } from '../ui/Modal';
import { RowDragHandle, useRowDrag } from '../ui/useRowDrag';

const WIDTH_KEY = 'combo-drawer-width';
const MIN_W = 320;
const MAX_W = 760;

// 组合抽屉：任何页面都能呼出（顶栏按钮 / Alt+C），从右侧滑出，可拖宽、可折叠。
// 内容与词库页解耦——加词条不必离开当前页面，这是旧版右侧常驻栏的核心价值。
export function ComboDrawer({ open, onClose, onSendToGen }: {
  open: boolean;
  onClose: () => void;
  onSendToGen: (text: string) => void;
}) {
  const lib = useLibrary();
  const rowDrag = useRowDrag((from, to) => lib.moveCombo(from, to));
  const api = getApi();
  const { groups, current, items, separator, history, toast } = lib;
  const separatorValue = separator.replaceAll('\\n', '\n');

  const [editor, setEditor] = useState<{ open: boolean; title: string; text: string; recordIndex: number | null }>(
    { open: false, title: '', text: '', recordIndex: null }
  );
  const [saveOpen, setSaveOpen] = useState(false);
  const [width, setWidth] = useState(() => {
    const raw = Number(window.localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(raw) && raw >= MIN_W ? Math.min(MAX_W, raw) : 420;
  });
  const dragging = useRef(false);

  const grouped = useMemo(
    () => comboGroups(items).map(entry => ({ group: entry.group, list: entry.items })),
    [items]
  );
  const output = useMemo(() => comboOutput(groups, items, separatorValue), [groups, items, separatorValue]);
  const promptOnly = useMemo(() => comboPromptText(groups, items, separatorValue), [groups, items, separatorValue]);
  const indexOf = useMemo(
    () => new Map(items.map((item, index) => [`${item.group}\u0000${item.tag.text}`, index])),
    [items]
  );

  // 拖宽：只写本地宽度，不碰布局状态
  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      if (!dragging.current) return;
      setWidth(Math.min(MAX_W, Math.max(MIN_W, window.innerWidth - event.clientX)));
    };
    const onUp = () => {
      if (!dragging.current) return;
      dragging.current = false;
      document.body.classList.remove('is-resizing');
      try { window.localStorage.setItem(WIDTH_KEY, String(width)); } catch { /* 存不了不影响使用 */ }
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [width]);

  // 抽屉打开时挤压主区（窄窗口由 CSS 降级为覆盖），变量挂在根节点供 .shell 读取
  useEffect(() => {
    document.documentElement.style.setProperty('--combo-w', open ? `${width}px` : '0px');
    return () => { document.documentElement.style.setProperty('--combo-w', '0px'); };
  }, [open, width]);

  // 抽屉打开时 Esc 收起；块视图/命名弹窗开着时不抢 Esc
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (document.querySelector('.modal-mask')) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const copy = (text: string) => { void lib.copyText(text, '已复制组合'); };

  const saveRecord = async (title: string) => {
    if (!output.trim()) return toast('组合是空的');
    await lib.addHistory({
      id: Date.now(),
      title: title.trim() || `${items.length} 条 · ${new Date().toLocaleString('zh-CN', { hour12: false })}`,
      text: output,
      created: new Date().toLocaleString('zh-CN', { hour12: false })
    });
    setSaveOpen(false);
    toast('已存入组合记录');
  };

  // 旧版「加入当前分组」的反向语义：把当前分组的整组词条追加进组合。
  const addWholeGroup = () => {
    if (!current) return toast('先在词库选一个分组');
    const list = groups[current]?.tags || [];
    if (!list.length) return toast('当前分组没有词条');
    const exists = new Set(items.map(item => `${item.group}\u0000${item.tag.text}`));
    const add = list
      .filter(tag => tag.text && !exists.has(`${current}\u0000${tag.text}`))
      .map(tag => ({ group: current, tag }));
    if (!add.length) return toast('当前分组的词条都已在组合里');
    lib.setComboItems([...items, ...add]);
    toast(`已加入「${groupLabel(groups, current)}」的 ${add.length} 条`);
  };

  return (
    <aside
      className={`combo-drawer${open ? ' is-open' : ''}`}
      style={{ width }}
      aria-hidden={!open}
    >
      <div
        className="drawer-resize"
        title="拖动调整宽度"
        onMouseDown={event => {
          event.preventDefault();
          dragging.current = true;
          document.body.classList.add('is-resizing');
        }}
      />

      <header className="drawer-head">
        <strong>提示词组合</strong>
        <span className="drawer-count">{items.length}</span>
        <span className="grow" />
        <button type="button" className="icon-button" title="收起（Esc）" onClick={onClose}>×</button>
      </header>

      <div className="drawer-tools">
        <button type="button" className="quiet small" disabled={!current || !items.length} onClick={() => setEditor({ open: true, title: '当前组合', text: output, recordIndex: null })}>
          块视图
        </button>
        <button type="button" className="quiet small" disabled={!items.length} onClick={() => setSaveOpen(true)}>存入记录</button>
        <button type="button" className="quiet small" onClick={addWholeGroup}>整组加入</button>
        <span className="grow" />
        <button type="button" className="quiet small danger" disabled={!items.length} onClick={() => lib.clearCombo()}>清空</button>
      </div>

      <div className="combo-list" ref={rowDrag.listRef}>
        {items.length === 0 && (
          <p className="empty-hint">组合为空 · 点卡片上的 ＋ 加入</p>
        )}
        {grouped.map(group => (
          <div key={group.group} className="combo-group">
            <div className="combo-group-head">{comboGroupName(groups, group.group)}</div>
            {group.list.map(item => {
              const index = indexOf.get(`${item.group}\u0000${item.tag.text}`) ?? 0;
              return (
                <div key={`${item.group}-${item.tag.text}`} {...rowDrag.rowProps(index)}
                  className={`combo-row ${catClass(item.group)}`}>
                  <span className="combo-index">{String(index + 1).padStart(2, '0')}</span>
                  <span className="combo-text" title={`${item.tag.text}${item.tag.note ? ` · ${item.tag.note}` : ''}`}>
                    {item.tag.text}
                    {item.tag.note && <em className="combo-zh">{item.tag.note}</em>}
                  </span>
                  <span className="combo-weight">{Number(item.tag.weight ?? 1) !== 1 ? `×${item.tag.weight}` : ''}</span>
                  <RowDragHandle drag={rowDrag} index={index} label={`拖动第 ${index + 1} 条调整顺序`} />
                  <button type="button" className="icon-button" title="上移" disabled={index === 0} onClick={() => lib.moveCombo(index, index - 1)}>↑</button>
                  <button type="button" className="icon-button" title="下移" disabled={index === items.length - 1} onClick={() => lib.moveCombo(index, index + 1)}>↓</button>
                  <button type="button" className="icon-button danger" title="移除" onClick={() => lib.removeComboAt(index)}>×</button>
                </div>
              );
            })}
          </div>
        ))}
      </div>

      <label className="combo-sep">
        <span>分隔符</span>
        <input value={separator} maxLength={6} onChange={event => lib.setSeparator(event.target.value)} title="支持 \n 表示换行" />
        <span className="muted">\n = 换行</span>
      </label>

      <textarea className="combo-output" readOnly value={output} placeholder="输出结果" />

      <footer className="drawer-foot">
        <div className="foot-pair">
          <button type="button" className="ghost" disabled={!items.length} onClick={() => copy(output)}>带分类</button>
          <button type="button" className="ghost" disabled={!items.length} onClick={() => copy(promptOnly)}>纯提示词</button>
        </div>
        <button
          type="button"
          className="primary"
          disabled={!items.length}
          onClick={() => { onSendToGen(promptOnly); toast('已发送到生图页'); }}
        >应用到生图</button>
      </footer>

      <details className="drawer-history">
        <summary><ChevronRight className="drawer-history-caret" size={12} />已记录组合 · {history.length} 条</summary>
        <div className="combo-records">
          {history.length === 0 && <p className="empty-hint">还没有保存过组合记录。</p>}
          {[...history].reverse().map(record => (
            <div key={`${record.id || record.title}-${record.created}`} className="record-row">
              <button
                type="button"
                className="record-main"
                onClick={() => setEditor({ open: true, title: comboRecordText(record), text: String(record.text || ''), recordIndex: history.indexOf(record) })}
                title="打开块视图"
              >
                <span className="record-title">{comboRecordText(record)}</span>
                <span className="record-text">{String(record.text || '').slice(0, 80)}</span>
                <span className="record-time">{record.created || ''}</span>
              </button>
              <div className="record-actions">
                <button type="button" className="icon-button" title="复制" onClick={() => copy(String(record.text || ''))}>⧉</button>
                <button type="button" className="icon-button danger" title="删除记录" onClick={() => { void lib.deleteHistory(record); }}>×</button>
              </div>
            </div>
          ))}
        </div>
      </details>

      <BlockEditor
        open={editor.open}
        title={editor.title}
        text={editor.text}
        separator={separatorValue}
        groups={groups}
        onClose={() => setEditor(prev => ({ ...prev, open: false }))}
        onToast={toast}
        onCopy={text => copy(text)}
        onOverwrite={async (text, count) => {
          if (editor.recordIndex === null) return;
          const record = history[editor.recordIndex];
          if (!record) return;
          const next = [...history];
          next[editor.recordIndex] = { ...record, text, title: `${comboRecordText(record)} · ${count}词` };
          await api?.saveHistory(next);
          await lib.reload();
          setEditor(prev => ({ ...prev, open: false }));
          toast('组合记录已覆盖保存');
        }}
        onSaveAs={(text, count) => {
          void lib.addHistory({
            id: Date.now(),
            title: `块视图另存 · ${count}词`,
            text,
            created: new Date().toLocaleString('zh-CN', { hour12: false })
          });
          setEditor(prev => ({ ...prev, open: false }));
          toast('已另存为新的组合记录');
        }}
      />

      <FormDialog
        open={saveOpen}
        title="保存组合记录"
        fields={[{ name: 'title', label: '记录名称', placeholder: `默认：${items.length} 条 · 时间` }]}
        initial={{ title: '' }}
        submitLabel="保存"
        onCancel={() => setSaveOpen(false)}
        onSubmit={values => { void saveRecord(values.title || ''); }}
      />
    </aside>
  );
}
