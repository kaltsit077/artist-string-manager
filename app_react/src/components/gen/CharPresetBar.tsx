import { useState } from 'react';
import type { CharPrompt } from './CharacterPrompts';

/** 单个角色预设：一份完整的角色快照（名称 / 正面 / 负面 / 启用态）。
 *  与当前角色数据同形；插入时另生成 id，改文字不会回写预设。 */
export type CharPromptPreset = CharPrompt;

/** 角色预设条：选预设 → 插入；删除对选中项（没选时对第一个）生效。
 *  没有预设时整行不渲染，空抽屉不多占一行。 */
export function CharPresetBar({ presets, onInsert, onDelete }: {
  presets: CharPromptPreset[];
  onInsert: (preset: CharPromptPreset) => void;
  onDelete: (id: string) => void;
}) {
  const [selected, setSelected] = useState('');
  const selectedId = presets.some(item => item.id === selected) ? selected : '';
  const deleteId = selectedId || presets[0]?.id || '';
  const deleteName = presets.find(item => item.id === deleteId)?.name || '';

  if (!presets.length) return null;

  return (
    <div className="char-preset-bar">
      <span className="muted small-text">角色预设</span>
      <select className="char-preset-list" value={selectedId} aria-label="选择角色预设"
        title={selectedId ? '插入后是一份新角色，改文字不会影响预设' : undefined}
        onChange={event => setSelected(event.target.value)}>
        <option value="">选择预设…</option>
        {presets.map(item => <option key={item.id} value={item.id}>{item.name || '未命名角色'}</option>)}
      </select>
      <button type="button" className="mini" disabled={!selectedId}
        title={selectedId ? `把「${presets.find(item => item.id === selectedId)?.name || ''}」插到角色列表末尾` : '先选一个角色预设'}
        onClick={() => {
          const hit = presets.find(item => item.id === selectedId);
          if (hit) onInsert(hit);
        }}>插入</button>
      <button type="button" className="mini danger" disabled={!deleteId}
        title={deleteId ? `删除预设「${deleteName}」` : '没有可删除的预设'}
        onClick={() => deleteId && onDelete(deleteId)}>删除</button>
    </div>
  );
}
