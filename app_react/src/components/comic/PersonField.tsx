import { useEffect, useRef, useState } from 'react';
import { History, ImagePlus, Pencil, Trash2, UserPlus } from 'lucide-react';
import { FormDialog } from '../ui/Modal';
import { confirmAction } from '../ui/Confirm';
import { COMIC_HISTORY_MIME } from './useComicShared';
import type { ComicTextStyle } from './scene';

/** 已创建人物：发布者 / 点赞者 / 评论者共用一份；`text` 是这个人物在图上文字框里的样式（颜色、字号、描边等），
    同一个人物下可以放多个文字框，样式共享。 */
export type ComicPerson = { name: string; avatar: string; text?: ComicTextStyle };

/**
 * 点赞者：只从已创建的人物里点选（可多选，再点一次取消），不做手打输入。
 * 卡片上就是「甲，乙，丙 点赞了此帖」，所以这里选中谁、卡片就按同样的顺序排。
 */
export function LikerField(props: { value: string[]; presets: ComicPerson[]; onChange: (names: string[]) => void }) {
  const { value, presets, onChange } = props;
  const picked = value.filter(name => presets.some(person => person.name === name));
  const toggle = (name: string) => onChange(
    picked.includes(name) ? picked.filter(item => item !== name) : [...picked, name]
  );
  return (
    <div className="comic-liker">
      <div className="comic-liker-list">
        {presets.map(person => <button type="button" key={person.name}
          className={`comic-liker-chip${picked.includes(person.name) ? ' is-on' : ''}`}
          aria-pressed={picked.includes(person.name)} title={`${picked.includes(person.name) ? '取消' : '选为'}点赞者`}
          onClick={() => toggle(person.name)}>
          {person.avatar ? <img src={person.avatar} alt="" /> : <span className="comic-liker-dot" />}
          {person.name}
        </button>)}
      </div>
      {!presets.length && <p className="comic-hint">还没有已创建的人物：先在「发布者」或评论里建一个，这里就能直接点选。</p>}
    </div>
  );
}

/**
 * 人物槽位：发布者和评论者共用同一套「从已保存人物里选 / 新建 / 改名 / 删预设 / 换头像」逻辑。
 * 头像的三条入口（点头像、换头像按钮、从生成历史选）都汇到同一个 onAvatar，行为一致。
 *
 * `compact` 是同一套逻辑的紧凑排版：卡片评论行里空间窄，头像缩成 26px、换头像并进头像本身、
 * 「从生成历史」收成图标、尾部留给调用方插回复/删除，不再单开一块 150px 高的面板。
 */
export function PersonField(props: {
  label: string;
  name: string;
  avatar: string;
  presets: ComicPerson[];
  avatarSize?: number;
  compact?: boolean;
  /** compact 时排在第二行末尾的控件（评论条的回复 / 删除 / 收起）。 */
  trailing?: React.ReactNode;
  onApply: (person: ComicPerson) => void;
  onAvatar: (avatar: string) => void;
  /** 生成历史缩略图直接拖到头像上时交给调用方读图（与点头像、拖本地文件同一条写入）。 */
  onHistoryFile?: (file: string) => void;
  onAvatarSize?: (size: number) => void;
  onRename: (from: string, to: string) => void;
  onRemove: (name: string) => void;
  onPickHistory: () => void;
  children?: React.ReactNode;
}) {
  const { label, name, avatar, presets, avatarSize, compact, trailing, onApply, onAvatar, onHistoryFile, onAvatarSize, onRename, onRemove, onPickHistory, children } = props;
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

  const personRow = (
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
  );
  const avatarButton = (
    <button type="button" className={`comic-person-avatar${compact ? ' is-compact' : ''}`} aria-label={`更换${label}头像`} title="点击上传、或拖入图片 / 生成历史缩略图更换头像（圆形自由裁剪）"
      onClick={() => file.current?.click()}
      onDragOver={event => { if (event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes(COMIC_HISTORY_MIME)) { event.preventDefault(); event.currentTarget.classList.add('is-drag-over'); } }}
      onDragLeave={event => event.currentTarget.classList.remove('is-drag-over')}
      onDrop={event => {
        event.preventDefault(); event.currentTarget.classList.remove('is-drag-over');
        const historyFile = event.dataTransfer.getData(COMIC_HISTORY_MIME);
        if (historyFile) { onHistoryFile?.(historyFile); return; }
        readFile(event.dataTransfer.files);
      }}>
      {avatar ? <img src={avatar} alt="" /> : <span>{name.slice(0, 1) || <ImagePlus size={16} />}</span>}
    </button>
  );
  const fileInput = <input ref={file} type="file" accept="image/*" hidden onChange={event => { readFile(event.target.files); event.target.value = ''; }} />;

  // 紧凑排版：人物行 + 头像/尾部操作同一行，用于卡片评论条；对话框与删除确认仍是同一套。
  if (compact) return (
    <div className="comic-person is-compact">
      {personRow}
      <div className="comic-person-row is-compact-body">
        {avatarButton}
        {children}
        <button type="button" className="ghost small" aria-label="从生成历史选头像" title="从生成历史选头像" onClick={onPickHistory}><History size={14} /></button>
        {trailing}
        {fileInput}
      </div>
      <FormDialog open={dialog !== null} title={dialog === 'rename' ? `修改${label}名称` : `新建${label}`}
        fields={[{ name: 'name', label: '人物名称', required: true, placeholder: '例如：画师名称' }]}
        initial={{ name: dialog === 'rename' ? name : draft }}
        submitLabel={dialog === 'rename' ? '保存' : '创建'}
        hint="人物预设统一存在本机，选过一次就能在发布者和评论者之间复用。"
        onCancel={() => setDialog(null)}
        onSubmit={values => submit(values.name || '')} />
    </div>
  );

  return (
    <div className="comic-person">
      {personRow}

      <div className="comic-person-avatar-row">
        {avatarButton}
        <div className="comic-person-actions">
          <button type="button" className="ghost small" onClick={() => file.current?.click()}>更换头像</button>
          <button type="button" className="ghost small" onClick={onPickHistory}>从生成历史选头像</button>
        </div>
        {fileInput}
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
