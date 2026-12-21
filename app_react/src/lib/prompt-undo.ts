// 提示词输入框的撤回 / 重做登记表。
// 受控 textarea 的值由 React 回写（右键加权、翻译、规范化、标点规范化、差异条追加、
// 联想带入），每次写入都会重置浏览器原生撤销栈，Ctrl+Z 因此不再生效。
// 每个提示词输入框在挂载时登记自己的撤回控制器：输入框内部用 Ctrl+Z / Ctrl+Y 触发，
// 输入框右键菜单也通过这张表读取可撤销状态，不另写第二套撤销逻辑。

export type PromptUndoHandles = {
  undo: () => boolean;
  redo: () => boolean;
  canUndo: () => boolean;
  canRedo: () => boolean;
};

const handles = new WeakMap<HTMLTextAreaElement, PromptUndoHandles>();

export function registerPromptUndo(el: HTMLTextAreaElement, next: PromptUndoHandles): () => void {
  handles.set(el, next);
  return () => {
    if (handles.get(el) === next) handles.delete(el);
  };
}

export function promptUndoOf(el: HTMLTextAreaElement | null): PromptUndoHandles | null {
  return el ? handles.get(el) || null : null;
}
