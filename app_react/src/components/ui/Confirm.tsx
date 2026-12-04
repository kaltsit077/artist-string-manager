// 应用内确认框：替代 window.confirm 的原生对话框（标题是 Electron 包名、样式跟界面无关）。
// 用法：if (!await confirmAction({ ... })) return;  —— 全站共用这一种样式。
// 需要三选（例如删除文件夹：只删壳 / 连内容删 / 取消）时用 chooseAction，返回被点动作的 key。

import { useEffect, useRef, useState } from 'react';

export type ConfirmAction = {
  key: string;
  label: string;
  variant?: 'primary' | 'danger' | 'ghost';
};

export type ConfirmOptions = {
  title?: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  actions?: ConfirmAction[];
};

type Pending = ConfirmOptions & { id: number; resolve: (value: any) => void };

let dispatch: ((next: Pending | null) => void) | null = null;
let seq = 0;

function ask<T>(options: ConfirmOptions | string, pick: (value: any) => T): Promise<T> {
  const opts = typeof options === 'string' ? { message: options } : options;
  return new Promise(resolve => {
    // 宿主挂在 App 根部；万一没挂，宁可当作取消也不弹原生框，保证全站只有一种确认样式。
    if (!dispatch) { console.warn('ConfirmHost 未挂载，确认请求被忽略', opts.message); resolve(pick(false)); return; }
    dispatch({ ...opts, id: ++seq, resolve: value => resolve(pick(value)) });
  });
}

export function confirmAction(options: ConfirmOptions | string): Promise<boolean> {
  return ask(options, value => value === true);
}

// 多动作确认：返回点中的 key；取消 / Esc / 点遮罩返回 ''。
export function chooseAction(options: ConfirmOptions & { actions: ConfirmAction[] }): Promise<string> {
  return ask(options, value => (typeof value === 'string' ? value : ''));
}

export function ConfirmHost() {
  const [pending, setPending] = useState<Pending | null>(null);
  const current = useRef<Pending | null>(null);

  useEffect(() => {
    // 新的确认到达时，把还没回答的旧确认按「取消」收尾，避免调用方永远 await 不到结果。
    dispatch = next => {
      if (current.current && current.current !== next) current.current.resolve(false);
      current.current = next;
      setPending(next);
    };
    return () => { dispatch = null; };
  }, []);

  const close = (value: boolean | string) => {
    const active = current.current;
    current.current = null;
    setPending(null);
    active?.resolve(value);
  };

  useEffect(() => {
    if (!pending) return;
    const onKey = (event: KeyboardEvent) => {
      // Esc 取消；回车交给当前聚焦的按钮（危险操作默认聚焦「取消」，不会手滑回车就删）。
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(false); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [pending]);

  if (!pending) return null;

  const actions = pending.actions || [];
  // 焦点给第一个「非危险」动作；全是危险动作时给取消，保证回车不会误删。
  const safeIndex = actions.findIndex(action => action.variant !== 'danger');

  return (
    <div
      className="confirm-mask"
      onMouseDown={event => { if (event.target === event.currentTarget) close(false); }}
    >
      <div className="confirm-box" role="dialog" aria-modal="true" aria-label={pending.title || '确认操作'}>
        <div className="confirm-head">
          <span className={`confirm-dot${pending.danger ? ' is-danger' : ''}`} />
          <h2>{pending.title || '确认操作'}</h2>
        </div>
        <div className="confirm-body">{pending.message}</div>
        {actions.length ? (
          <div className="confirm-foot">
            <button type="button" className="ghost small" onClick={() => close('')} autoFocus={safeIndex < 0}>
              {pending.cancelText || '取消'}
            </button>
            {actions.map((action, index) => (
              <button
                key={action.key}
                type="button"
                className={`small ${action.variant === 'danger' ? 'danger' : action.variant === 'ghost' ? 'ghost' : 'primary'}`}
                onClick={() => close(action.key)}
                autoFocus={index === safeIndex}
              >
                {action.label}
              </button>
            ))}
          </div>
        ) : (
          <div className="confirm-foot">
            <button type="button" className="ghost small" onClick={() => close(false)} autoFocus={Boolean(pending.danger)}>
              {pending.cancelText || '取消'}
            </button>
            <button
              type="button"
              className={`${pending.danger ? 'danger' : 'primary'} small`}
              onClick={() => close(true)}
              autoFocus={!pending.danger}
            >
              {pending.confirmText || '确定'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
