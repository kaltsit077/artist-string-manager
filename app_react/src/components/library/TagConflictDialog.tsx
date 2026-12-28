import { useEffect, useState } from 'react';
import { groupFullPath } from '../../lib/domain';
import type { ConflictDecision, TagConflict } from '../../lib/tag-conflict';
import type { Entry, Groups, Section, Tag } from '../../types';
import { Modal } from '../ui/Modal';
import { TagFormFields, TagImages } from './Dialogs';

// 词库重名冲突窗口：一次列出所有冲突，逐条选「保留新来的 / 保留词库那条 / 编辑词库那条」。
// 编辑区复用 TagFormFields / TagImages，与「编辑词条」是同一套字段与配图管理。
export function TagConflictDialog(props: {
  open: boolean;
  conflicts: TagConflict[];
  groups: Groups;
  sections: Section[];
  onClose: () => void;
  onResolve: (decisions: ConflictDecision[]) => void;
  onImportImages: (entry: Entry) => void;
  onClearImages: (entry: Entry) => void;
}) {
  const { open, conflicts, groups, sections, onClose, onResolve, onImportImages, onClearImages } = props;
  const [actions, setActions] = useState<Record<string, 'keep-new' | 'keep-old' | 'edit-old'>>({});
  const [edited, setEdited] = useState<Record<string, Tag>>({});

  useEffect(() => {
    if (!open) return;
    const next: Record<string, 'keep-new' | 'keep-old' | 'edit-old'> = {};
    const nextEdited: Record<string, Tag> = {};
    for (const conflict of conflicts) {
      next[conflict.key] = 'keep-new';
      nextEdited[conflict.key] = { ...conflict.existing };
    }
    setActions(next);
    setEdited(nextEdited);
  }, [open, conflicts]);

  if (!open || !conflicts.length) return null;

  const submit = () => {
    const decisions: ConflictDecision[] = conflicts.map(conflict => {
      const action = actions[conflict.key] || 'keep-new';
      return { key: conflict.key, action, conflict, edited: action === 'edit-old' ? edited[conflict.key] : undefined };
    });
    onResolve(decisions);
  };

  return (
    <Modal
      open={open}
      title="词库已有同名词条"
      subtitle={`有 ${conflicts.length} 条与词库重名，逐条决定保留哪一个；选「编辑词库那条」可直接在本窗口修改词库里保存的内容。`}
      onClose={onClose}
      size="lg"
      footer={(
        <>
          <button type="button" className="ghost" onClick={onClose}>取消</button>
          <button type="button" className="primary" onClick={submit}>确定（处理 {conflicts.length} 条）</button>
        </>
      )}
    >
      <div className="tc-list">
        {conflicts.map((conflict, index) => {
          const { key, group, existing, incoming } = conflict;
          const action = actions[key] || 'keep-new';
          const isCard = groups[group]?.layout !== 'compact';
          const editedTag = edited[key] || existing;
          return (
            <section className="tc-item" key={key}>
              <header className="tc-head">
                <span className="tc-index">{index + 1}</span>
                <span className="tc-path">{groupFullPath(groups, sections, group)}</span>
                <span className="tc-name">{incoming.text}</span>
              </header>
              <div className="tc-compare">
                <div className="tc-side">
                  <div className="tc-side-label">词库里已有</div>
                  <div className="tc-text">{existing.display_name || existing.text}</div>
                  {existing.display_name && <div className="tc-sub muted">{existing.text}</div>}
                  <div className="tc-meta muted">
                    权重 {existing.weight ?? 1}
                    {existing.note ? ` · ${existing.note}` : ''}
                    {existing.folder ? ' · 有配图' : ''}
                  </div>
                </div>
                <div className="tc-side">
                  <div className="tc-side-label">新来的</div>
                  <div className="tc-text">{incoming.text}</div>
                  <div className="tc-meta muted">
                    权重 {incoming.weight ?? 1}
                    {incoming.display_name ? ` · ${incoming.display_name}` : ''}
                    {incoming.note ? ` · ${incoming.note}` : ''}
                  </div>
                </div>
              </div>
              <div className="tc-actions">
                <button type="button" className={`ghost small${action === 'keep-new' ? ' is-on' : ''}`}
                  aria-pressed={action === 'keep-new'}
                  onClick={() => setActions(prev => ({ ...prev, [key]: 'keep-new' }))}>保留新来的（合并旧资料）</button>
                <button type="button" className={`ghost small${action === 'keep-old' ? ' is-on' : ''}`}
                  aria-pressed={action === 'keep-old'}
                  onClick={() => setActions(prev => ({ ...prev, [key]: 'keep-old' }))}>保留词库那条</button>
                <button type="button" className={`ghost small${action === 'edit-old' ? ' is-on' : ''}`}
                  aria-pressed={action === 'edit-old'}
                  onClick={() => setActions(prev => ({ ...prev, [key]: 'edit-old' }))}>编辑词库那条</button>
              </div>
              {action === 'edit-old' && (
                <div className="tc-edit">
                  <TagFormFields key={`${key}::edit`} initial={existing} isCard={isCard}
                    onChange={patch => setEdited(prev => ({ ...prev, [key]: { ...(prev[key] || existing), ...patch } }))} />
                  <TagImages entry={{ group, tag: editedTag, index: conflict.existingIndex }}
                    onImportImages={onImportImages} onClearImages={onClearImages} />
                </div>
              )}
            </section>
          );
        })}
      </div>
    </Modal>
  );
}
