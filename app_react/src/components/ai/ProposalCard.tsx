import { useState } from 'react';
import { AlertTriangle, ImagePlus, Play } from 'lucide-react';
import { useAi } from '../../store/ai';
import { diffTags } from '../../lib/proposal';
import type { AiActionReceipt, AiProposal, AiProposalEdit, AiProposalRecord } from '../../../electron/lib/ai/types';

// P3：修改提案卡片。只展示与等待确认：
// 「应用修改」由主进程校验 revision + 逐段 before 后写回 genSettings；「授权并生成」走一次性票据 + 现有 gen:run。
// 确认前不改任何数据；解析失败的文本不会进到这里（MessageStream 回落原文）。

const TARGET_LABEL: Record<AiProposalEdit['target'], string> = { prompt: '正面分段', negative: '负面分段' };
const FIELD_LABEL: Record<AiProposalEdit['field'], string> = { text: '正文', name: '名称', enabled: '启用状态' };

function EditBlock({ edit }: { edit: AiProposalEdit }) {
  const heading = `${TARGET_LABEL[edit.target]} · ${edit.segmentId} · ${FIELD_LABEL[edit.field]}`;
  if (edit.field === 'enabled') {
    return (
      <section className="ai-proposal-edit">
        <header><strong>{heading}</strong></header>
        <p className="ai-proposal-line">
          <span className="ai-diff-chip is-del">− {edit.before ? '启用' : '停用'}</span>
          <span className="ai-diff-chip is-add">+ {edit.after ? '启用' : '停用'}</span>
        </p>
      </section>
    );
  }
  const before = String(edit.before ?? '');
  const after = String(edit.after ?? '');
  const diff = edit.field === 'text' ? diffTags(before, after) : { removed: [], added: [] };
  return (
    <section className="ai-proposal-edit">
      <header><strong>{heading}</strong></header>
      {(diff.removed.length > 0 || diff.added.length > 0) ? (
        <div className="ai-proposal-diff">
          {diff.removed.map((token, index) => (
            <span className="ai-diff-chip is-del" key={`r-${index}`} title="删除的词条">− {token}</span>
          ))}
          {diff.added.map((token, index) => (
            <span className="ai-diff-chip is-add" key={`a-${index}`} title="新增的词条">+ {token}</span>
          ))}
        </div>
      ) : (
        <p className="muted small-text">顺序或标点有调整，词条增删见下方改前/改后。</p>
      )}
      <details className="ai-proposal-more">
        <summary>查看改前 / 改后</summary>
        <p className="ai-proposal-before">{before || '（空）'}</p>
        <p className="ai-proposal-after">{after || '（空）'}</p>
      </details>
    </section>
  );
}

function ReceiptLine({ receipt }: { receipt: AiActionReceipt }) {
  if (receipt.status === 'ok') {
    return (
      <p className="ai-proposal-receipt is-ok">
        已授权并生成{receipt.recordId ? ` · 记录 ${receipt.recordId}` : ''}
        {receipt.files?.length ? ` · ${receipt.files.length} 张` : ''}
        {receipt.model ? ` · ${receipt.model}` : ''}
      </p>
    );
  }
  if (receipt.status === 'cancelled') return <p className="ai-proposal-receipt">已取消，未生成。</p>;
  return (
    <p className="ai-proposal-receipt is-error">
      生成失败{receipt.error ? `：${receipt.error}` : ''}
    </p>
  );
}

export function ProposalCard({ messageId, proposal, record, receipt }: {
  messageId: string;
  proposal: AiProposal;
  record?: AiProposalRecord;
  receipt?: AiActionReceipt;
}) {
  const { acting, applyProposal, rejectProposal, runAction } = useAi();
  const [busy, setBusy] = useState(false);

  const status = record?.status;
  const applied = status === 'applied';
  const conflict = status === 'conflict';
  const rejected = status === 'rejected';
  const hasEdits = proposal.edits.length > 0 || (proposal.paramEdits?.length || 0) > 0;
  const action = proposal.action;
  const badgeText = applied ? '已应用' : conflict ? '已失效' : rejected ? '已忽略' : '待确认';
  const badgeClass = applied ? 'is-ok' : conflict ? 'is-error' : rejected ? 'is-muted' : 'is-warn';
  const actionDone = receipt?.status === 'ok';

  return (
    <div className={`ai-proposal${conflict ? ' is-conflict' : ''}`}>
      <header className="ai-proposal-head">
        <strong>修改提案</strong>
        <span className={`ai-badge ${badgeClass}`}>{badgeText}</span>
        <span className="grow" />
        {applied && record?.at && (
          <span className="muted small-text">已应用 {record.applied?.length || 0} 处分段改动{record.paramKeys?.length ? `、${record.paramKeys.length} 项参数` : ''}</span>
        )}
      </header>

      {proposal.summary && <p className="ai-proposal-summary">{proposal.summary}</p>}

      {conflict && (
        <p className="ai-warn"><AlertTriangle size={13} /> {record?.reason || '提示词在确认前已改动，这张提案已失效，请让 AI 重新生成。'}</p>
      )}
      {rejected && <p className="muted small-text">这张提案已被忽略，生图设置没有改动。</p>}

      {proposal.edits.length > 0 && (
        <div className="ai-proposal-edits">
          {proposal.edits.map((edit, index) => (
            <EditBlock edit={edit} key={`${edit.target}-${edit.segmentId}-${edit.field}-${index}`} />
          ))}
        </div>
      )}

      {!!proposal.paramEdits?.length && (
        <section className="ai-proposal-edit">
          <header><strong>参数改动</strong></header>
          <div className="ai-proposal-diff">
            {proposal.paramEdits.map(edit => (
              <span className="ai-diff-chip is-param" key={edit.key}>
                {edit.key === 'steps' ? '步数' : '模型'}：{String(edit.before)} → {String(edit.after)}
              </span>
            ))}
          </div>
        </section>
      )}

      {!!proposal.artistSuggestions?.length && (
        <section className="ai-proposal-edit">
          <header><strong>画师串建议（不改你的分段）</strong></header>
          <ul>
            {proposal.artistSuggestions.map(item => (
              <li key={item.name}><strong>{item.name}</strong>{item.reason ? `：${item.reason}` : ''}</li>
            ))}
          </ul>
        </section>
      )}

      {proposal.note && <p className="muted small-text ai-proposal-note">{proposal.note}</p>}

      {hasEdits && !applied && !conflict && !rejected && (
        <div className="ai-proposal-actions">
          <button type="button" className="primary small" disabled={busy || acting}
            onClick={async () => {
              if (busy) return;
              setBusy(true);
              try { await applyProposal(messageId); } finally { setBusy(false); }
            }}>
            {busy ? '正在写回…' : '应用修改'}
          </button>
          <button type="button" className="ghost small" disabled={busy || acting}
            onClick={() => { void rejectProposal(messageId); }}>
            忽略
          </button>
          <span className="muted small-text">只改上面列出的分段字段与参数；其它分段、停用段原样保留。写回前会再核对一次当前数据。</span>
        </div>
      )}

      {action && (
        <section className={`ai-approval${actionDone ? ' is-done' : ''}`}>
          <header className="ai-approval-head">
            <ImagePlus size={14} />
            <strong>请求生成图片（需要你授权）</strong>
            <span className="grow" />
            {actionDone && receipt && <span className="ai-badge is-ok">已执行</span>}
          </header>
          <dl className="ai-approval-args">
            <dt>提示词</dt>
            <dd className="ai-approval-prompt">{action.args.prompt || '（空）'}</dd>
            {action.args.negative && (<><dt>负面</dt><dd>{action.args.negative}</dd></>)}
            <dt>参数</dt>
            <dd>
              {[
                action.args.model || '当前模型',
                action.args.steps != null ? `${action.args.steps} 步` : null,
                action.args.width && action.args.height ? `${action.args.width}×${action.args.height}` : null,
                action.args.sampler || null,
                action.args.seedMode === 'random' ? '随机种子' : (action.args.seed != null ? `种子 ${action.args.seed}` : null)
              ].filter(Boolean).join(' · ')}
            </dd>
          </dl>
          <p className="muted small-text">
            上面就是授权后原样发送的提示词与参数；走出图页同一条生图链路，历史照常记录。授权票据 5 分钟内有效且只能用一次。
          </p>
          {receipt && <ReceiptLine receipt={receipt} />}
          {!actionDone && (
            <div className="ai-proposal-actions">
              <button type="button" className="primary small" disabled={acting}
                onClick={() => { void runAction(messageId); }}>
                <Play size={12} /> {acting ? '生成中…' : receipt?.status === 'error' ? '重新授权生成' : '授权并生成'}
              </button>
              <span className="muted small-text">会消耗 NovelAI 额度（Anlas）。</span>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
