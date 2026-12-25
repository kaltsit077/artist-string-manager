import { useRef, useState } from 'react';
import { Pencil } from 'lucide-react';
import { CensoredText } from './CensoredText';
import { CommentInlineEditor } from './CommentEditor';
import { Avatar } from './ComicAvatar';
import { readImage, type useComicDrop } from './useComicShared';
import type { ComicPerson } from './PersonField';
import type { ComicCardData } from './render';

type ComicComment = ComicCardData['comments'][number];
type CommentInlineEdit =
  | { field: 'commentName'; index: number; draft: string }
  | { field: 'commentText'; index: number; draft: string }
  | null;

/**
 * 卡片评论区：漫画动态卡片与文字卡片两个版式共用这一份交互与状态，
 * 数据始终只存于唯一 card.comments，切换版式不丢、任一版式改动另一边同步。
 */
export function ComicComments(props: {
  comments: ComicCardData['comments'];
  presets: ComicPerson[];
  drop: ReturnType<typeof useComicDrop>;
  liveEnabled: boolean;
  onPatchComments: (update: (list: ComicCardData['comments']) => ComicCardData['comments']) => void;
  onUpsertPerson: (person: ComicPerson) => void;
  onRenamePerson: (from: string, to: string) => void;
  onRemovePerson: (name: string) => void;
  onCropAvatar: (index: number, raw: string) => void;
  onDropHistoryAvatar: (file: string, apply: (avatar: string) => void) => void;
  onPickHistory: (index: number) => void;
}) {
  const {
    comments, presets, drop, liveEnabled,
    onPatchComments, onUpsertPerson, onRenamePerson, onRemovePerson,
    onCropAvatar, onDropHistoryAvatar, onPickHistory
  } = props;
  const [inlineEdit, setInlineEdit] = useState<CommentInlineEdit>(null);
  const [commentDraft, setCommentDraft] = useState<string | null>(null);
  const [commentEdit, setCommentEdit] = useState<number | null>(null);
  const cancelEdit = useRef(false);
  const cancelComment = useRef(false);

  const commenterName = (comment?: ComicComment) => (comment?.username || '').trim() || '读者';
  const patchComment = (i: number, next: Partial<ComicComment>) =>
    onPatchComments(list => list.map((item, n) => (n === i ? { ...item, ...next } : item)));
  const addComment = (text?: string) =>
    onPatchComments(list => [...list, { avatar: '', username: '', text: (text ?? '').trim() || '评论内容' }]);
  /** 回复插在父评论后面、同组回复的末尾，保持层级成组。 */
  const addReply = (i: number) => onPatchComments(list => {
    const parent = list[i];
    if (!parent) return list;
    const replyTo = commenterName(parent);
    let at = i + 1;
    while (at < list.length && list[at].replyTo === replyTo) at++;
    const next = [...list];
    next.splice(at, 0, { avatar: '', username: '', text: '回复内容', replyTo });
    return next;
  });
  const replyTarget = (i: number) => {
    const parent = comments[i];
    if (!parent) return i + 1;
    const replyTo = commenterName(parent);
    let at = i + 1;
    while (at < comments.length && comments[at].replyTo === replyTo) at++;
    return at;
  };
  /** 删评论连带删掉它下面的回复，避免留下没有对象的「回复 @某某」。 */
  const removeComment = (i: number) => onPatchComments(list => {
    if (!list[i]) return list;
    const name = commenterName(list[i]);
    const next = [...list];
    next.splice(i, 1);
    while (i < next.length && next[i].replyTo === name) next.splice(i, 1);
    return next;
  });
  const applyCommenter = (i: number, person: ComicPerson) => {
    const name = person.name.trim();
    if (!name) return;
    const from = (comments[i]?.username || '').trim();
    onPatchComments(list => list.map((item, n) => {
      const next = n === i ? { ...item, username: name, avatar: person.avatar } : item;
      return from && from !== name && next.replyTo === from ? { ...next, replyTo: name } : next;
    }));
    onUpsertPerson(person);
  };
  /** 就地改评论者名字：所有「回复 @旧名」一起改，回复不会指向一个已经不存在的名字。 */
  const renameCommenter = (index: number, name: string) => {
    const next = name.trim();
    const from = commenterName(comments[index]);
    if (!next || next === from) return;
    onPatchComments(list => list.map((item, n) => {
      const patched = n === index ? { ...item, username: next } : item;
      return patched.replyTo === from ? { ...patched, replyTo: next } : patched;
    }));
    onUpsertPerson({ name: next, avatar: comments[index]?.avatar || '' });
  };
  const commitEdit = () => {
    const edit = inlineEdit;
    if (!edit) return;
    if (cancelEdit.current) { cancelEdit.current = false; setInlineEdit(null); return; }
    if (edit.field === 'commentName') renameCommenter(edit.index, edit.draft);
    else if (comments[edit.index]?.text !== edit.draft) patchComment(edit.index, { text: edit.draft });
    setInlineEdit(null);
  };
  const commitComment = () => {
    const text = (commentDraft || '').trim();
    setCommentDraft(null);
    if (text) addComment(text);
  };
  const openCommentEdit = (i: number) => {
    if (inlineEdit && inlineEdit.index === i) setInlineEdit(null);
    setCommentEdit(i);
  };

  if (liveEnabled) return null;

  return <>
    {(comments.length > 0 || commentDraft !== null) && <div className={`comic-comment-float${commentEdit != null ? ' is-editing' : ''}`}>
      {comments.map((c, i) => <div className={`comic-comment${c.replyTo ? ' is-reply' : ''}${commentEdit === i ? ' is-editing' : ''}`} key={i}>
        <div className={`comic-avatar-drop${drop.target === `comment-preview-${i}` ? ' is-drag-over' : ''}`}
          title="点击编辑这条评论（换人物 / 换头像）"
          onClick={() => openCommentEdit(i)}
          onDragOver={event => drop.over(event, `comment-preview-${i}`)} onDragLeave={event => drop.leave(event, `comment-preview-${i}`)}
          onDrop={event => void drop.drop(event, `comment-preview-${i}`,
            async files => onCropAvatar(i, await readImage(files[0])),
            file => onDropHistoryAvatar(file, avatar => onCropAvatar(i, avatar)))}>
          <Avatar src={c.avatar} name={c.username}/>
        </div>
        <div className="comic-comment-body">
          {inlineEdit?.field === 'commentName' && inlineEdit.index === i
            ? <input className="comic-name-inline" aria-label={`编辑评论者 ${i + 1}`} autoFocus value={inlineEdit.draft}
                onChange={event => setInlineEdit({ field: 'commentName', index: i, draft: event.target.value })}
                onKeyDown={event => {
                  if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                  else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                }}
                onBlur={commitEdit} />
            : <b title="双击修改评论者名字" onDoubleClick={event => {
                event.stopPropagation();
                setCommentEdit(null);
                cancelEdit.current = false;
                setInlineEdit({ field: 'commentName', index: i, draft: c.username });
              }}>{c.username || '读者'}</b>}
          {inlineEdit?.field === 'commentText' && inlineEdit.index === i
            ? <textarea className="comic-comment-inline" rows={2} autoFocus
                aria-label={`编辑评论 ${i + 1}`}
                value={inlineEdit.draft}
                onChange={event => setInlineEdit({ field: 'commentText', index: i, draft: event.target.value })}
                onKeyDown={event => {
                  if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                  else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                }}
                onBlur={commitEdit} />
            : commentEdit === i ? null : <span title="双击编辑评论" onDoubleClick={() => {
                cancelEdit.current = false;
                setInlineEdit({ field: 'commentText', index: i, draft: c.text });
              }}>
                {c.replyTo && <em className="comic-reply-to">回复 @{c.replyTo}：</em>}<CensoredText text={c.text} size={12}/>
              </span>}
          {commentEdit === i && <CommentInlineEditor
            index={i}
            comment={c}
            presets={presets}
            onClose={() => setCommentEdit(null)}
            onApply={person => applyCommenter(i, person)}
            onAvatar={avatar => onCropAvatar(i, avatar)}
            onHistoryFile={file => void onDropHistoryAvatar(file, avatar => onCropAvatar(i, avatar))}
            onText={text => patchComment(i, { text })}
            onRename={onRenamePerson}
            onRemovePerson={onRemovePerson}
            onPickHistory={() => onPickHistory(i)}
            onReply={() => { const at = replyTarget(i); addReply(i); openCommentEdit(at); }}
            onCancelReply={() => patchComment(i, { replyTo: undefined })}
            onRemove={() => { removeComment(i); setCommentEdit(null); }}
          />}
        </div>
        <div className="comic-comment-tools">
          <button type="button" aria-label={`编辑评论 ${i + 1}`} title="编辑这条评论：换人物 / 换头像 / 回复 / 删除"
            onClick={() => openCommentEdit(i)}><Pencil size={12}/></button>
        </div>
      </div>)}
      {commentDraft !== null && <div className="comic-comment is-new">
        <span className="comic-avatar comic-avatar-fallback">我</span>
        <input className="comic-comment-inline" autoFocus placeholder="写一条评论，回车发送" aria-label="新评论"
          value={commentDraft}
          onChange={event => setCommentDraft(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); commitComment(); }
            else if (event.key === 'Escape') { event.preventDefault(); cancelComment.current = true; setCommentDraft(null); }
          }}
          onBlur={() => {
            if (cancelComment.current) { cancelComment.current = false; return; }
            commitComment();
          }} />
      </div>}
    </div>}
    <div className="comic-comment-links">
      {comments.length > 0 ? <small>查看全部评论</small> : <span />}
      {commentDraft === null && <button type="button" className="comic-add-comment" onClick={() => setCommentDraft('')}>＋ 添加评论</button>}
    </div>
  </>;
}
