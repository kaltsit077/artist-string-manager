import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronRight } from 'lucide-react';
import { GroupSelect } from '../library/GroupSelect';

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
  // onClose 常是调用方每次渲染新建的函数；若把它放进依赖，输入一个字就会重跑 effect，
  // 把焦点从输入框抢回弹窗容器，表现就是「只能打进一个字符」。这里只让焦点跟随 open。
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.stopPropagation(); closeRef.current(); }
    };
    document.addEventListener('keydown', onKey);
    boxRef.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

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
  /** group = 目标分组：统一渲染 GroupSelect（可搜索、带完整路径、只列可写分组）。 */
  type?: 'text' | 'textarea' | 'select' | 'number' | 'password' | 'group';
  /** 下拉选项；传函数时按当前填写值实时计算（如「目录」决定「文件夹」列哪些）。 */
  options?: Array<{ key: string; label: string }> | ((values: Record<string, string>) => Array<{ key: string; label: string }>);
  placeholder?: string;
  required?: boolean;
  hint?: string;
  rows?: number;
  /** 只在满足条件时显示；隐藏的字段不参与必填校验。 */
  when?: (values: Record<string, string>) => boolean;
};

// 表单弹窗：字段声明式驱动，提交时返回字符串字典（与旧 formDialog 的返回值一致）。
export function FormDialog(props: {
  open: boolean;
  title: string;
  fields: FormField[];
  initial?: Record<string, string>;
  submitLabel?: string;
  hint?: string;
  /** 弹窗宽度：默认窄（sm）。字段多、正文框长时传 md，避免正文挤成一条缝。 */
  size?: 'sm' | 'md' | 'wide';
  onCancel: () => void;
  onSubmit: (values: Record<string, string>) => void;
}) {
  const { open, title, fields, initial = {}, submitLabel = '确定', hint, size = 'sm', onCancel, onSubmit } = props;
  const [values, setValues] = useState<Record<string, string>>({});
  const [missing, setMissing] = useState('');

  useEffect(() => {
    if (!open) return;
    const next: Record<string, string> = {};
    for (const field of fields) next[field.name] = String(initial[field.name] ?? '');
    setValues(next);
    setMissing('');
    // fields 是每次渲染的新数组，只在打开时重置，避免输入被覆盖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const optionsOf = (field: FormField, values: Record<string, string>) =>
    typeof field.options === 'function' ? field.options(values) : (field.options || []);

  const submit = () => {
    for (const field of fields) {
      if (field.when && !field.when(values)) continue;
      if (field.required && !String(values[field.name] || '').trim()) {
        setMissing(`请先填写「${field.label}」`);
        return;
      }
    }
    setMissing('');
    onSubmit(values);
  };

  // 改一个下拉时，依赖它的下拉跟着收敛：旧值不在新选项里就落到第一项，避免选到已不存在的文件夹。
  const changeValue = (field: FormField, value: string) => {
    setMissing('');
    setValues(prev => {
      const draft = { ...prev, [field.name]: value };
      for (const other of fields) {
        if (other.name === field.name || typeof other.options !== 'function') continue;
        const list = other.options(draft);
        if (list.length && !list.some(option => option.key === draft[other.name])) draft[other.name] = list[0].key;
      }
      return draft;
    });
  };

  return (
    <Modal
      open={open}
      title={title}
      subtitle={hint}
      onClose={onCancel}
      size={size}
      footer={(
        <>
          <button type="button" className="ghost" onClick={onCancel}>取消</button>
          <button type="button" className="primary" onClick={submit}>{submitLabel}</button>
        </>
      )}
    >
      <div className="form-grid">
        {fields.filter(field => !field.when || field.when(values)).map(field => (
          <label key={field.name} className="form-row">
            <span className="form-label">{field.label}{field.required && <em> *</em>}</span>
            {field.type === 'group' ? (
              <GroupSelect
                value={values[field.name] ?? ''}
                onChange={key => changeValue(field, key)}
                placeholder={field.placeholder || '选择目标分组…'}
                ariaLabel={field.label}
              />
            ) : field.type === 'select' ? (
              <select
                value={values[field.name] ?? ''}
                onChange={event => changeValue(field, event.target.value)}
              >
                {optionsOf(field, values).map(option => (
                  <option key={option.key} value={option.key}>{option.label}</option>
                ))}
              </select>
            ) : field.type === 'textarea' ? (
              <textarea
                rows={field.rows || 5}
                value={values[field.name] ?? ''}
                placeholder={field.placeholder}
                onChange={event => { setMissing(''); setValues(prev => ({ ...prev, [field.name]: event.target.value })); }}
              />
            ) : (
              <input
                type={field.type || 'text'}
                value={values[field.name] ?? ''}
                placeholder={field.placeholder}
                onChange={event => { setMissing(''); setValues(prev => ({ ...prev, [field.name]: event.target.value })); }}
                onKeyDown={event => { if (event.key === 'Enter' && field.type !== 'textarea') submit(); }}
              />
            )}
            {field.hint && <span className="form-hint">{field.hint}</span>}
          </label>
        ))}
        {missing && <p className="form-missing" role="alert">{missing}</p>}
      </div>
    </Modal>
  );
}

export type MenuItem = {
  key: string;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  separator?: boolean;
  /** 二级菜单：父项只负责展开，点选子项仍回到同一个 onPick（key 由子项自己带）。目前只支持一层。 */
  children?: MenuItem[];
};

// 二级菜单：按父项的实测矩形用 fixed 坐标定位（和主菜单同一套算法），
// 右侧放不下就翻到左侧，上下夹回视口。用 CSS 的 left:100% 会以父项的内容盒为基准，
// 实测会压在主菜单上，所以这里全部走实测值。
function SubMenu({ items, anchor, onPick, onClose, onEnter, onLeave }: { items: MenuItem[]; anchor: { left: number; right: number; top: number }; onPick: (key: string) => void; onClose: () => void; onEnter: () => void; onLeave: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: anchor.right + 6, top: anchor.top - 4 });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 8;
    let left = anchor.right + 6;
    if (left + rect.width > window.innerWidth - pad) left = Math.max(pad, anchor.left - 6 - rect.width);
    const top = Math.max(pad, Math.min(anchor.top - 4, window.innerHeight - pad - rect.height));
    setAt(prev => (prev.left === left && prev.top === top ? prev : { left, top }));
  }, [anchor.left, anchor.right, anchor.top, items.length]);

  return (
    <div ref={ref} role="menu" className="ctx-menu ctx-submenu"
      style={{ position: 'fixed', left: at.left, top: at.top }}
      onMouseEnter={onEnter} onMouseLeave={onLeave}>
      {items.map((item, index) => item.separator
        ? <div key={`sub-sep-${index}`} className="ctx-sep" />
        : (
          <button key={item.key} type="button" role="menuitem"
            className={`ctx-item${item.danger ? ' danger' : ''}`}
            disabled={item.disabled}
            onClick={() => { onClose(); onPick(item.key); }}
          >{item.label}</button>
        ))}
    </div>
  );
}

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
  // 只允许展开一个二级菜单；换父项或关菜单都收起。anchor 取父项的实测矩形，避免相对定位漂移。
  const [openSub, setOpenSub] = useState<{ key: string; anchor: { left: number; right: number; top: number } } | null>(null);
  // 父项与浮层子菜单之间有 6px 空隙，鼠标平移过去会先离开父项；如果立刻收起，光标就永远到不了右侧子菜单。
  // 延后一点收起，进入子菜单时取消；整菜单关闭/组件卸载时清掉定时器。
  const hideTimer = useRef<number | null>(null);
  const cancelHide = () => {
    if (hideTimer.current !== null) { window.clearTimeout(hideTimer.current); hideTimer.current = null; }
  };
  const scheduleHide = (key: string) => {
    cancelHide();
    hideTimer.current = window.setTimeout(() => {
      hideTimer.current = null;
      setOpenSub(current => (current?.key === key ? null : current));
    }, 220);
  };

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
    if (!open) { cancelHide(); setOpenSub(null); }
  }, [open]);

  useEffect(() => () => {
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
  }, []);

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
      {items.map((item, index) => {
        if (item.separator) return <div key={`sep-${index}`} className="ctx-sep" />;
        if (item.children?.length) {
          const expanded = openSub?.key === item.key;
          const openAt = (el: HTMLElement) => {
            const rect = el.getBoundingClientRect();
            setOpenSub({ key: item.key, anchor: { left: rect.left, right: rect.right, top: rect.top } });
          };
          return (
            <div key={item.key} className="ctx-sub-wrap"
              onMouseEnter={event => { cancelHide(); openAt(event.currentTarget.firstElementChild as HTMLElement); }}
              onMouseLeave={() => scheduleHide(item.key)}>
              <button
                type="button"
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={expanded}
                className="ctx-item is-sub"
                disabled={item.disabled}
                onClick={event => {
                  cancelHide();
                  const rect = event.currentTarget.getBoundingClientRect();
                  setOpenSub(current => (current?.key === item.key
                    ? null
                    : { key: item.key, anchor: { left: rect.left, right: rect.right, top: rect.top } }));
                }}
              >
                <span>{item.label}</span>
                <ChevronRight size={13} aria-hidden="true" />
              </button>
              {expanded && openSub && <SubMenu items={item.children} anchor={openSub.anchor} onPick={onPick} onClose={onClose}
                onEnter={cancelHide} onLeave={() => scheduleHide(item.key)} />}
            </div>
          );
        }
        return (
          <button
            key={item.key}
            type="button"
            role="menuitem"
            className={`ctx-item${item.danger ? ' danger' : ''}`}
            disabled={item.disabled}
            onClick={() => { onClose(); onPick(item.key); }}
          >{item.label}</button>
        );
      })}
    </div>,
    document.body
  );
}

export function Toast({ message }: { message: string }) {
  return <div className={`toast${message ? ' show' : ''}`}>{message}</div>;
}
