import { BookmarkPlus, X } from 'lucide-react';
import { TagSuggestTextarea } from '../ui/TagSuggestTextarea';
import { NameSuggest, type NameSuggestion } from '../ui/NameSuggest';

/** NAI 角色提示词：正面 / 负面各一段，按角色顺序随生成一起发送。 */
export type CharPrompt = {
  id: string;
  name?: string;
  enabled?: boolean;
  prompt?: string;
  negativePrompt?: string;
};

/** 模型能力 + 已启用条数只在这里算一次：入口按钮、抽屉页眉、越限提示共用同一份判定。 */
export function characterPromptInfo(model: unknown, items: CharPrompt[]) {
  const key = String(model || '');
  const supported = /-5-|-4-5|-4-/.test(key);
  const limit = /^nai-diffusion-5-/.test(key) ? 22 : 6;
  const enabled = items.filter(item => item && item.enabled !== false && String(item.prompt || '').trim()).length;
  return { supported, limit, enabled, over: enabled > limit };
}

/** 每次创建 / 插入角色都生成新 id，避免预设快照与现有角色共用标识。 */
export function newCharId(): string {
  return `char-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** 增删改都只回写整份 charCaptions，不另存状态；两个入口（入口按钮侧、抽屉里）用同一套。 */
export function characterPromptTools(items: CharPrompt[], commit: (next: CharPrompt[]) => void) {
  return {
    add: () => commit([...items, {
      id: newCharId(),
      name: `角色 ${items.length + 1}`, enabled: true, prompt: '', negativePrompt: ''
    }]),
    patch: (id: string, patch: Partial<CharPrompt>) =>
      commit(items.map(item => (item.id === id ? { ...item, ...patch } : item))),
    remove: (id: string) => commit(items.filter(item => item.id !== id))
  };
}

/** 角色列表：一行一个角色，正面 / 负面各一个输入框；列表本身不滚动，交给外层容器滚。
 *  两个输入框都接主提示词同款联想（词库 + 可选离线词典），写法与主分段保持一致。 */
export function CharacterPromptList({ items, onPatch, onRemove, dictSuggest = false, onSavePreset, presets, onApplyPreset }: {
  items: CharPrompt[];
  onPatch: (id: string, patch: Partial<CharPrompt>) => void;
  onRemove: (id: string) => void;
  /** 打字时是否同时联想离线词典；与主提示词共用同一个设置开关。 */
  dictSuggest?: boolean;
  /** 保存单个角色为预设；不传就不显示入口。 */
  onSavePreset?: (item: CharPrompt) => void;
  /** 角色名输入框的下拉来源：已保存的角色预设；选一项把整份内容带进这一行。 */
  presets?: CharPrompt[];
  onApplyPreset?: (id: string, preset: CharPrompt) => void;
}) {
  // 名称下拉按预设名去重：同名只留第一条，和保存预设时「同名覆盖」的口径一致。
  const nameOptions: NameSuggestion[] = [];
  const seenNames = new Set<string>();
  for (const preset of presets || []) {
    const label = String(preset?.name || '').trim();
    if (!label || seenNames.has(label)) continue;
    seenNames.add(label);
    nameOptions.push({ key: label, label, hint: '角色预设' });
  }
  if (!items.length) {
    return <p className="muted small-text char-prompt-empty">还没有角色。每个角色单独写正面与负面提示词，生成时按顺序生效。</p>;
  }
  return (
    <div className="char-prompt-list">
      {items.map((item, index) => (
        <article className="char-prompt-row" key={item.id || index}>
          <div className="char-prompt-row-head">
            <span className="char-prompt-index">{String(index + 1).padStart(2, '0')}</span>
            <NameSuggest wrapClassName="char-name-wrap" value={item.name || `角色 ${index + 1}`}
              ariaLabel={`角色 ${index + 1} 名称`}
              placeholder={`角色 ${index + 1}`}
              title="角色名：点开或输入可搜索角色预设，点选后带入该预设的名称与正面 / 负面提示词"
              options={nameOptions}
              onChange={value => onPatch(item.id, { name: value })}
              onPick={option => {
                const hit = (presets || []).find(preset => String(preset?.name || '').trim() === option.label);
                if (hit && onApplyPreset) onApplyPreset(item.id, hit);
                else onPatch(item.id, { name: option.label });
              }} />
            <label className="char-prompt-switch">
              <input type="checkbox" checked={item.enabled !== false}
                onChange={event => onPatch(item.id, { enabled: event.target.checked })} />启用
            </label>
            <button type="button" className="icon-button char-row-save" title="把这个角色存为预设"
              aria-label={`把角色 ${index + 1} 存为预设`}
              onClick={() => onSavePreset?.(item)}><BookmarkPlus size={13} /></button>
            <button type="button" className="icon-button char-row-del" title="删除这个角色" aria-label={`删除角色 ${index + 1}`}
              onClick={() => onRemove(item.id)}><X size={13} /></button>
          </div>
          <label className="char-prompt-field">角色正面
            <TagSuggestTextarea value={item.prompt || ''} dictSuggest={dictSuggest}
              promptField="text" minHeight={72}
              ariaLabel={`角色 ${index + 1} 正面提示词`}
              placeholder="角色外观、服装、姿势…"
              onChange={value => onPatch(item.id, { prompt: value })} />
          </label>
          <label className="char-prompt-field">角色负面
            <TagSuggestTextarea value={item.negativePrompt || ''} dictSuggest={dictSuggest}
              promptField="negative" minHeight={56}
              ariaLabel={`角色 ${index + 1} 负面提示词`}
              placeholder="该角色不希望出现的特征…"
              onChange={value => onPatch(item.id, { negativePrompt: value })} />
          </label>
        </article>
      ))}
    </div>
  );
}
