import { useEffect, useRef, useState } from 'react';
import { Send, Square } from 'lucide-react';
import { useAi } from '../../store/ai';
import { RefBar } from './RefBar';

// 输入区：Enter 发送、Shift+Enter 换行；生成中显示「停止」，发送按钮禁用。
// 阶段 2 加引用条：反推任务没有图时发送按钮置灰并说清原因，不静默失败。

export function Composer() {
  const { current, sending, send, stop, error } = useAi();
  const [text, setText] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);

  // 切会话时清空草稿：草稿属于这一次输入，不跟着会话串到别处。
  useEffect(() => { setText(''); }, [current?.id]);

  const refs = current?.refs || [];
  const needImage = current?.task === 'reverse' && !refs.length;
  const canSend = Boolean(text.trim()) && !sending && !needImage;

  const submit = async () => {
    if (!canSend) return;
    const value = text;
    setText('');
    await send(value, refs.map(item => item.id));
    ref.current?.focus();
  };

  return (
    <div className="ai-composer">
      {(error || current?.status === 'error') && (
        <p className="ai-composer-error">{error || '上一次请求失败了，可以直接重发。'}</p>
      )}
      <RefBar />
      {needImage && <p className="muted small-text ai-composer-hint">图片反推需要先加一张图，发送按钮暂时不可用。</p>}
      <div className="ai-composer-box">
        <textarea
          ref={ref}
          className="ai-input"
          rows={3}
          value={text}
          placeholder="和模型聊创作：画风、构图、提示词、参数都行。Enter 发送，Shift+Enter 换行。"
          onChange={event => setText(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <div className="ai-composer-foot">
          <span className="muted small-text">{refs.length ? '将上传 1 张图' : '纯文本 / 可附图对话'}</span>
          <span className="grow" />
          {sending ? (
            <button type="button" className="ghost small" onClick={() => { void stop(); }} title="停止这次回答">
              <Square size={12} /> 停止
            </button>
          ) : (
            <button type="button" className="primary" onClick={() => { void submit(); }} disabled={!canSend}>
              <Send size={13} /> 发送
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
