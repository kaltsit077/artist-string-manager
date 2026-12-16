import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Loader2, Square } from 'lucide-react';
import { getApi } from '../../lib/api';
import { messageText } from '../../store/ai';
import { parseCompiledPrompt } from '../../lib/compiled';
import { parseProposal } from '../../lib/proposal';
import { CompiledCard } from './CompiledCard';
import { ProposalCard } from './ProposalCard';
import type { AiMessage, AiSession, AiTask } from '../../../electron/lib/ai/types';

// 消息流：用户消息靠右窄块，助手消息占满；流式时显示光标，停止/失败各自留痕。
// 不渲染 reasoning 与工具调用——阶段 1 没有这两类内容，等有了再加，不做空壳占位。

function UsageLine({ message }: { message: AiMessage }) {
  if (!message.usage) return null;
  const { input, output, estimated } = message.usage;
  return (
    <span className="ai-usage" title={estimated ? '本地字符估算，不是服务商账单' : '服务商返回的用量'}>
      {input} / {output} tokens{estimated ? '（估算）' : ''}
    </span>
  );
}

function MessageBlock({ message, task, session }: { message: AiMessage; task: AiTask; session: AiSession }) {
  const api = getApi();
  const [copied, setCopied] = useState(false);
  const text = messageText(message);
  const streaming = message.status === 'streaming';
  const isUser = message.role === 'user';
  // P2：compile 任务的回答若可解析成 CompiledPrompt，就渲染结构卡片；否则回落原文。
  const compiled = !isUser && !streaming && task === 'compile' ? parseCompiledPrompt(text) : null;
  // P3：propose 任务的回答解析成修改提案卡片；回执（应用/忽略/冲突、授权生成）来自会话。
  const proposal = !isUser && !streaming && task === 'propose' ? parseProposal(text) : null;
  const record = proposal ? (session.proposals || []).find(item => item.messageId === message.id) : undefined;
  const receipt = proposal
    ? [...(session.actions || [])].reverse().find(item => item.messageId === message.id)
    : undefined;

  const copy = async () => {
    if (!text) return;
    await api?.copy(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  const imageRefs = (message.parts || []).filter((part): part is { type: 'image'; refId: string } => part?.type === 'image');

  return (
    <article className={`ai-msg${isUser ? ' is-user' : ''}${message.status === 'error' ? ' is-error' : ''}`}>
      <header className="ai-msg-head">
        <span className="ai-msg-role">{isUser ? '你' : '模型'}</span>
        {!isUser && message.modelId && <span className="ai-msg-model">{message.modelId}</span>}
        <span className="grow" />
        {!streaming && text && (
          <button type="button" className="quiet xs ai-msg-copy" onClick={() => { void copy(); }} title="复制这段内容">
            {copied ? <Check size={12} /> : <Copy size={12} />}
          </button>
        )}
      </header>
      {imageRefs.length > 0 && (
        <p className="ai-msg-images">（这条消息引用了 {imageRefs.length} 张图）</p>
      )}
      {compiled ? (
        <CompiledCard result={compiled} />
      ) : proposal ? (
        <ProposalCard messageId={message.id} proposal={proposal} record={record} receipt={receipt} />
      ) : (
        <div className="ai-msg-body">
          {text || (streaming ? <span className="ai-caret" aria-label="正在输入" /> : <span className="muted small-text">（空）</span>)}
          {streaming && text && <span className="ai-caret" aria-label="正在输入" />}
        </div>
      )}
      {message.status === 'aborted' && <p className="ai-msg-note">已停止，这条回答不完整。</p>}
      {message.status === 'error' && <p className="ai-msg-note is-error">{message.error || '请求失败'}</p>}
      {!isUser && !streaming && <UsageLine message={message} />}
    </article>
  );
}

export function MessageStream({ session, sending }: { session: AiSession | null; sending: boolean }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  // 贴底滚动：用户往回翻看时不打断（只有滚动到底部附近才自动跟随）。
  const onScroll = () => {
    const box = boxRef.current;
    if (!box) return;
    stickRef.current = box.scrollHeight - box.scrollTop - box.clientHeight < 48;
  };

  useEffect(() => {
    const box = boxRef.current;
    if (!box || !stickRef.current) return;
    box.scrollTop = box.scrollHeight;
  }, [session?.messages, session?.id]);

  // 窗口变矮/变宽时容器高度会变，但消息没变——上面的 effect 不会跑，画面就停在半截。
  // 用 ResizeObserver 盯容器尺寸：只要之前贴在底部，就继续贴住，窗口缩小不会把回答切掉。
  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (stickRef.current) box.scrollTop = box.scrollHeight;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [session?.id]);

  if (!session) {
    return (
      <div className="ai-stream ai-empty">
        <p className="muted">还没有会话。</p>
        <p className="muted small-text">点左上角「新建会话」，先在「模型与连接」里配好服务商和模型。</p>
      </div>
    );
  }

  if (!session.messages.length) {
    return (
      <div className="ai-stream ai-empty">
        <p className="muted">这个会话还没开始。</p>
        <p className="muted small-text">下面写第一句就行；图片反推、提示词编译与修改提案可在右栏「任务模式」里切换。</p>
      </div>
    );
  }

  return (
    <div className="ai-stream" ref={boxRef} onScroll={onScroll}>
      {session.messages.map(message => (
        <MessageBlock key={message.id} message={message} task={session.task} session={session} />
      ))}
      {sending && !session.messages.some(message => message.status === 'streaming') && (
        <p className="ai-waiting"><Loader2 size={13} className="ai-spin" /> 正在等待响应…</p>
      )}
      {session.status === 'running' && (
        <p className="ai-waiting-hint"><Square size={11} /> 生成中，可随时点右下角「停止」</p>
      )}
    </div>
  );
}
