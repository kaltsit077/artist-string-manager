import { useState, type InputHTMLAttributes } from 'react';

export type NumberInputProps<T extends number | null = number> =
  Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange' | 'type'> & {
    value: T;
    onChange: (value: T) => void;
    /** 数值合法时钳制边界；输入过程中绝不据此改写正在打的字。 */
    min?: number | string;
    max?: number | string;
    /** 清空或输入非法后失焦时提交的值；不传则保持原值不变。 */
    emptyValue?: T;
  };

const bound = (v: number | string | undefined): number | undefined => {
  if (v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

const clamp = (n: number, min?: number, max?: number) =>
  Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));

/**
 * 全项目数字输入的唯一实现。
 *
 * 规范：输入框永远可被全选、清空、重新输入。输入过程中只维护原文草稿，
 * 不把 min/max 或「空值兜底」写回可见文本（否则删空即弹回默认值、打 1600 会被锁死）；
 * 已解析出合法数字时同步上报，让预览可以实时跟着变；
 * 失焦 / 回车时再按 min/max 钳制，空值或非法输入回落到原值或 emptyValue。
 */
export function NumberInput<T extends number | null = number>({
  value, onChange, min, max, emptyValue, onFocus, onBlur, onKeyDown, ...rest
}: NumberInputProps<T>) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? (value == null ? '' : String(value));
  const minNum = bound(min);
  const maxNum = bound(max);

  const commit = (raw: string, badInput: boolean) => {
    const text = raw.trim();
    if (text === '' || badInput) {
      setDraft(null);
      if (emptyValue !== undefined) onChange(emptyValue);
      return;
    }
    const n = Number(text);
    if (!Number.isFinite(n)) {
      setDraft(null);
      if (emptyValue !== undefined) onChange(emptyValue);
      return;
    }
    const next = clamp(n, minNum, maxNum);
    setDraft(null);
    if (next !== value) onChange(next as T);
  };

  return <input
    {...rest}
    type="number"
    min={min}
    max={max}
    value={shown}
    onFocus={event => { setDraft(shown); onFocus?.(event); }}
    onChange={event => {
      const target = event.target;
      // "1." / "-" 这类中间态在 type=number 下 value 为空且 badInput=true：
      // 不碰草稿，让原始输入留在 DOM 里，等用户继续打完。
      if (target.validity.badInput) return;
      const raw = target.value;
      setDraft(raw);
      if (raw.trim() === '') return;
      const n = Number(raw);
      if (Number.isFinite(n)) {
        const next = clamp(n, minNum, maxNum);
        if (next !== value) onChange(next as T);
      }
    }}
    onBlur={event => { commit(shown, event.target.validity.badInput); onBlur?.(event); }}
    onKeyDown={event => {
      if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
      onKeyDown?.(event);
    }}
  />;
}
