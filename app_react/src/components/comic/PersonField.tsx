import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Pencil, Trash2, UserPlus } from 'lucide-react';
import { FormDialog } from '../ui/Modal';
import { confirmAction } from '../ui/Confirm';

export type ComicPerson = { name: string; avatar: string };

/**
 * 人物槽位：发布者和评论者共用同一套「从已保存人物里选 / 新建 / 改名 / 删预设 / 换头像」逻辑。
 * 头像的三条入口（点头像、换头像按钮、从生成历史选）都汇到同一个 onAvatar，行为一致。
 */
export function PersonField(props: {
  label: string;
  name: string;
  avatar: string;
  presets: ComicPerson[];
  avatarSize?: number;
  onApply: (person: ComicPerson) => void;
  onAvatar: (avatar: string) => void;
  onAvatarSize?: (size: number) => void;
  onRename: (from: string, to: string) => void;
  onRemove: (name: string) => void;
  onPickHistory: () => void;
  children?: React.ReactNode;
}) {
  const { label, name, avatar, presets, avatarSize, onApply, onAvatar, onAvatarSize, onRename, onRemove, onPickHistory, children } = props;
  const [dialog, setDialog] = useState<'create' | 'rename' | null>(null);
  const [draft, setDraft] = useState('');
  const file = useRef<HTMLInputElement>(null);
  const saved = presets.some(person => person.name === name);
  const current = presets.find(person => person.name === name);

  // 选中的人物不等于卡片当前名字时，说明这一格还是「未保存」状态。
  useEffect(() => { if (dialog === null) setDraft(name); }, [name, dialog]);

  const readFile = (list?: FileList | null) => {
    const picked = list?.[0];
    if (!picked) return;
    const reader = new FileReader();
    reader.onload = () => onAvatar(String(reader.result || ''));
    reader.readAsDataURL(picked);
  };

  const submit = (value: string) => {
    const next = value.trim();
    if (!next) return;
    if (dialog === 'rename' && name && next !== name) onRename(name, next);
    else onApply({ name: next, avatar: dialog === 'rename' ? avatar : '' });
    setDialog(null);
  };

  return (
    <div className="comic-person">
      <div className="comic-person-row">
        <select aria-label={`${label}人物`} value={saved ? name : ''}
          onChange={event => {
            const value = event.target.value;
            if (value === '__new') { setDraft(''); setDialog('create'); return; }
            const person = presets.find(item => item.name === value);
            if (person) onApply(person);
          }}>
          <option value="">{presets.length ? '选择已保存人物' : '还没有人物，先新建一个'}</option>
          {presets.map(person => <option key={person.name} value={person.name}>{person.name}</option>)}
          <option value="__new">＋ 新建人物…</option>
        </select>
        <button type="button" className="ghost small" aria-label={`新建${label}人物`} title="新建人物预设"
          onClick={() => { setDraft(''); setDialog('create'); }}><UserPlus size={14} /></button>
        <button type="button" className="ghost small" aria-label={`修改${label}人物名称`} title="修改人物名称"
          disabled={!saved} onClick={() => { setDraft(name); setDialog('rename'); }}><Pencil size={14} /></button>
        <button type="button" className="ghost small danger" aria-label={`删除${label}人物预设`} title="删除这个人物预设"
          disabled={!current} onClick={async () => {
            if (!current) return;
            if (!await confirmAction({
              title: '删除人物预设',
              message: `删除后「${current.name}」不再出现在人物列表，卡片上当前的头像和名字不会跟着清空。`,
              confirmText: '删除',
              danger: true
            })) return;
            onRemove(current.name);
          }}><Trash2 size={14} /></button>
      </div>

      <div className="comic-person-avatar-row">
        <button type="button" className="comic-person-avatar" aria-label={`更换${label}头像`} title="点击更换头像"
          onClick={() => file.current?.click()}
          onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.currentTarget.classList.add('is-drag-over'); } }}
          onDragLeave={event => event.currentTarget.classList.remove('is-drag-over')}
          onDrop={event => { event.preventDefault(); event.currentTarget.classList.remove('is-drag-over'); readFile(event.dataTransfer.files); }}>
          {avatar ? <img src={avatar} alt="" /> : <span>{name.slice(0, 1) || <ImagePlus size={16} />}</span>}
        </button>
        <div className="comic-person-actions">
          <button type="button" className="ghost small" onClick={() => file.current?.click()}>更换头像</button>
          <button type="button" className="ghost small" onClick={onPickHistory}>从生成历史选头像</button>
        </div>
        <input ref={file} type="file" accept="image/*" hidden onChange={event => { readFile(event.target.files); event.target.value = ''; }} />
      </div>

      {avatarSize != null && onAvatarSize && (
        <label className="comic-person-size">头像大小 {avatarSize}px
          <input type="range" min="32" max="88" step="2" value={avatarSize}
            onChange={event => onAvatarSize(Number(event.target.value))} />
        </label>
      )}

      {children}

      <FormDialog open={dialog !== null} title={dialog === 'rename' ? `修改${label}名称` : `新建${label}`}
        fields={[{ name: 'name', label: '人物名称', required: true, placeholder: '例如：画师名称' }]}
        initial={{ name: dialog === 'rename' ? name : draft }}
        submitLabel={dialog === 'rename' ? '保存' : '创建'}
        hint="人物预设统一存在本机，选过一次就能在发布者和评论者之间复用。"
        onCancel={() => setDialog(null)}
        onSubmit={values => submit(values.name || '')} />
    </div>
  );
}
