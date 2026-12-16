import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { getApi } from '../../lib/api';
import type { CompiledPrompt } from '../../../electron/lib/ai/types';

// P2：Prompt Compiler 的结果卡片。只展示与复制，不写回编辑器（写回属于 P3）。

function CopyButton({ label, text }: { label: string; text: string }) {
  const api = getApi();
  const [copied, setCopied] = useState(false);
  if (!text) return null;
  return (
    <button
      type="button"
      className="quiet xs"
      title={`复制${label}`}
      onClick={() => {
        void api?.copy(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        });
      }}
    >
      {copied ? <Check size={12} /> : <Copy size={12} />}
    </button>
  );
}

export function CompiledCard({ result }: { result: CompiledPrompt }) {
  return (
    <div className="ai-compiled">
      <section className="ai-compiled-block">
        <header>
          <strong>基础提示词</strong>
          <span className="grow" />
          <CopyButton label="基础提示词" text={result.basePrompt} />
        </header>
        <p>{result.basePrompt}</p>
      </section>

      {result.characterPrompts.map((item, index) => (
        <section className="ai-compiled-block" key={`${item.name}-${index}`}>
          <header>
            <strong>角色 · {item.name}</strong>
            {item.position && (
              <span className="muted small-text">
                位置 {Math.round(item.position.x * 100)}% / {Math.round(item.position.y * 100)}%
              </span>
            )}
            <span className="grow" />
            <CopyButton label={`角色「${item.name}」`} text={item.prompt} />
          </header>
          <p>{item.prompt}</p>
          {item.undesiredContent && <p className="muted small-text">负面：{item.undesiredContent}</p>}
        </section>
      ))}

      {result.undesiredContent && (
        <section className="ai-compiled-block">
          <header>
            <strong>建议负面</strong>
            <span className="grow" />
            <CopyButton label="建议负面" text={result.undesiredContent} />
          </header>
          <p>{result.undesiredContent}</p>
        </section>
      )}

      {!!result.artistSuggestions?.length && (
        <section className="ai-compiled-block">
          <header><strong>画师串推荐</strong></header>
          <ul>
            {result.artistSuggestions.map(item => (
              <li key={item.name}><strong>{item.name}</strong>{item.reason ? `：${item.reason}` : ''}</li>
            ))}
          </ul>
        </section>
      )}

      {result.explanation && (
        <section className="ai-compiled-block">
          <header><strong>编译说明</strong></header>
          <p className="muted">{result.explanation}</p>
        </section>
      )}
    </div>
  );
}
