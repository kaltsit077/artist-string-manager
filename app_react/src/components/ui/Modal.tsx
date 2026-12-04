import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// 通用弹窗外壳：遮罩 + Esc 关闭 + 焦点回到触发点，替代旧版的 <dialog>.showModal。
export function Modal(props: {
  open: boolean;
  title?: ReactNode;
  subtitle?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'wide';
}) {
  const { open, title, subtitle, onClose, children, footer, size = 'md' } = props;
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
    };
    document.addEventListener('keydown', onKey);
    boxRef.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="modal-mask" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className={`modal-box modal-${size}`} ref={boxRef} tabIndex={-1} role="dialog" aria-modal="true">
        {title && (
          <header className="modal-head">
            <div>
              <h2>{title}</h2>
              {subtitle && <p className="modal-sub">{subtitle}</p>}
            </div>
            <button type="button" className="ghost small" onClick={onClose} aria-label="关闭">×</button>
          </header>
        )}
        <div className="modal-body">{children}</div>
        {footer && <footer className="modal-foot">{footer}</footer>}
      </div>
    </div>
  );
}

export type FormField = {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'select' | 'number' | 'password';
  options?: Array<{ key: string; label: string }>;
  placeholder?: string;
  required?: boolean;
  hint?: string;
  rows?: number;
};

// 表单弹窗：字段声明式驱动，提交时返回字符串字典（与旧 formDialog 的返回值一致）。
export function FormDialog(props: {
  open: boolean;
  title: string;
  fields: FormField[];
  initial?: Record<string, string>;
  submitLabel?: string;
  hint?: string;
  onCancel: () => void;
  onSubmit: (values: Record<string, string>) => void;
}) {
  const { open, title, fields, initial = {}, submitLabel = '确定', hint, onCancel, onSubmit } = props;
  const [values, setValues] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    const next: Record<string, string> = {};
    for (const field of fields) next[field.name] = String(initial[field.name] ?? '');
    setValues(next);
    // fields 是每次渲染的新数组，只在打开时重置，避免输入被覆盖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = () => {
    for (const field of fields) {
      if (field.required && !String(values[field.name] || '').trim()) return;
    }
    onSubmit(values);
  };

  return (
    <Modal
      open={open}
      title={title}
      subtitle={hint}
      onClose={onCancel}
      size="sm"
      footer={(
        <>
          <button type="button" className="ghost" onClick={onCancel}>取消</button>
          <button type="button" className="primary" onClick={submit}>{submitLabel}</button>
        </>
      )}
    >
      <div className="form-grid">
        {fields.map(field => (
          <label key={field.name} className="form-row">
            <span className="form-label">{field.label}{field.required && <em> *</em>}</span>
            {field.type === 'select' ? (
              <select
                value={values[field.name] ?? ''}
                onChange={event => setValues(prev => ({ ...prev, [field.name]: event.target.value }))}
              >
                {field.options?.map(option => (
                  <option key={option.key} value={option.key}>{option.label}</option>
                ))}
              </select>
            ) : field.type === 'textarea' ? (
              <textarea
                rows={field.rows || 5}
                value={values[field.name] ?? ''}
                placeholder={field.placeholder}
                onChange={event => setValues(prev => ({ ...prev, [field.name]: event.target.value }))}
              />
            ) : (
              <input
                type={field.type || 'text'}
                value={values[field.name] ?? ''}
                placeholder={field.placeholder}
                onChange={event => setValues(prev => ({ ...prev, [field.name]: event.target.value }))}
                onKeyDown={event => { if (event.key === 'Enter' && field.type !== 'textarea') submit(); }}
              />
            )}
            {field.hint && <span className="form-hint">{field.hint}</span>}
          </label>
        ))}
      </div>
    </Modal>
  );
}

export type MenuItem = { key: string; label: string; danger?: boolean; disabled?: boolean; separator?: boolean };

// 右键菜单：渲染层自绘，避免依赖原生菜单在不同平台的差异。
export function ContextMenu(props: {
  open: boolean;
  x: number;
  y: number;
  items: MenuItem[];
  onPick: (key: string) => void;
  onClose: () => void;
}) {
  const { open, x, y, items, onPick, onClose } = props;
  const ref = useRef<HTMLDivElement>(null);
  // 菜单宽度由实际文案决定，不能用写死的 220px 估算；下面按真实尺寸夹回视口内。
  const [at, setAt] = useState({ left: x, top: y });

  // 只从原始 clientX/Y 计算一次夹取结果。拆成两个 effect 会互相覆盖：
  // 第一个写入 x/y 后，第二个仍拿旧的 at(=0,0) 夹到 (8,8)，把菜单钉在左上角。
  useLayoutEffect(() => {
    if (!open) return;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
    const top = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
    setAt({ left, top });
  }, [open, x, y, items.length]);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) onClose(); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;
  // 画布窗口在 transform 容器里，position:fixed 会以该容器为基准，clientX/Y 就会错位。
  // 挂到 body 上才能按视口坐标定位，同时也避免被窗口层级/裁切影响。
  return createPortal(
    <div className="ctx-menu" ref={ref} style={{ left: at.left, top: at.top }} role="menu">
      {items.map((item, index) => item.separator
        ? <div key={`sep-${index}`} className="ctx-sep" />
        : (
          <button
            key={item.key}
            type="button"
            role="menuitem"
            className={`ctx-item${item.danger ? ' danger' : ''}`}
            disabled={item.disabled}
            onClick={() => { onClose(); onPick(item.key); }}
          >{item.label}</button>
        ))}
    </div>,
    document.body
  );
}

export function Toast({ message }: { message: string }) {
  return <div className={`toast${message ? ' show' : ''}`}>{message}</div>;
}
