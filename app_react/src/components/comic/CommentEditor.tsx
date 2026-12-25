import { CornerUpLeft, Trash2, X } from 'lucide-react';
import { PersonField, type ComicPerson } from './PersonField';
import { FreeTextarea } from '../ui/FreeTextarea';
import type { ComicCardData } from './render';

type ComicComment = ComicCardData['comments'][number];

/**
 * 卡片评论的就地编辑条：直接展开在评论行下面（宽度跟着评论正文走），不是浮层。
 * 控件是 `PersonField` 的紧凑变体（同一套选人 / 新建 / 改名 / 删预设 / 换头像 / 生成历史），
 * 尾部接「回复 / 删除 / 收起」；评论文字本身由双击在原位改成输入框，这里不再放第二个文本框。
 */
export function CommentInlineEditor(props: {
  index: number;
  comment: ComicComment;
  presets: ComicPerson[];
  onClose: () => void;
  onApply: (person: ComicPerson) => void;
  onAvatar: (avatar: string) => void;
  onHistoryFile?: (file: string) => void;
  onText: (text: string) => void;
  onRename: (from: string, to: string) => void;
  onRemovePerson: (name: string) => void;
  onPickHistory: () => void;
  onReply: () => void;
  onRemove: () => void;
  onCancelReply: () => void;
}) {
  const { index, comment, presets, onClose, onApply, onAvatar, onHistoryFile, onText, onRename, onRemovePerson, onPickHistory, onReply, onRemove, onCancelReply } = props;
  return <div className="comic-comment-inline-edit" role="group" aria-label={`编辑评论 ${index + 1}`}>
    {comment.replyTo && <div className="comic-comment-inline-reply">
      <span className="comic-reply-chip">回复 @{comment.replyTo}
        <button type="button" aria-label="取消回复" title="取消回复" onClick={onCancelReply}><X size={11}/></button>
      </span>
    </div>}
    <PersonField compact label={`评论者 ${index + 1}`} name={comment.username} avatar={comment.avatar} presets={presets}
      onApply={onApply} onAvatar={onAvatar} onHistoryFile={onHistoryFile}
      onRename={onRename} onRemove={onRemovePerson}
      onPickHistory={onPickHistory}
      trailing={<>
        <button type="button" className="ghost small" aria-label="回复这条评论" title="回复这条评论" onClick={onReply}><CornerUpLeft size={13}/></button>
        <button type="button" className="ghost small" aria-label="删除这条评论" title="删除这条评论" onClick={onRemove}><Trash2 size={13}/></button>
        <button type="button" className="ghost small" aria-label="收起编辑" title="收起" onClick={onClose}><X size={13}/></button>
      </>}/>
    <FreeTextarea className="comic-comment-inline-text" rows={4} placeholder="评论内容" autoFocus
      aria-label={`评论 ${index + 1} 内容`} value={comment.text} onChange={onText}/>
  </div>;
}
