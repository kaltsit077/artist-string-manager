import { ImagePlus, X } from 'lucide-react';
import { getApi } from '../../lib/api';
import { useAi } from '../../store/ai';

// 引用条（S2.8）：空态提示拖图或点加图；有图显示缩略图、名称、尺寸、移除。
// 拖拽只把 File 交给 preload 的 filePath，绝不把绝对路径做成手输输入框。

export function RefBar() {
  const { current, providers, addRef, removeRef, sending, setNotice } = useAi();
  const models = providers?.models || [];
  const model = models.find(item => item.id === current?.modelId);
  const vision = Boolean(model?.caps.vision);
  const ref = (current?.refs || [])[0];

  const onDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (sending) return;
    const file = event.dataTransfer.files?.[0];
    if (!file) return;
    const api = getApi();
    if (!api) return;
    void addRef({ kind: 'drop', path: api.filePath(file), name: file.name });
  };

  const openDialog = () => { if (!sending) void addRef({ kind: 'dialog' }); };

  if (!vision) {
    return (
      <div className="ai-refbar is-disabled">
        <ImagePlus size={13} />
        <span className="muted small-text">当前模型不支持视觉输入；换一个有「视觉」能力的模型才能加图。</span>
      </div>
    );
  }

  return (
    <div className={`ai-refbar${ref ? ' has-ref' : ''}`}
      onDragOver={event => event.preventDefault()} onDrop={onDrop}>
      {!ref ? (
        <>
          <ImagePlus size={13} />
          <span className="muted small-text">拖一张图进来，或</span>
          <button type="button" className="ghost xs" disabled={sending} onClick={openDialog}>加图</button>
          <span className="muted small-text">（阶段 2 只支持单图）</span>
        </>
      ) : (
        <>
          <strong className="ai-refbar-name">{ref.label}</strong>
          <span className="muted small-text">{ref.width}×{ref.height} · 约 {Math.max(200, Math.min(2000, Math.round(ref.width * ref.height / 900)))} tokens</span>
          <span className="grow" />
          <button type="button" className="quiet xs" disabled={sending} title="移除这张图"
            onClick={() => { void removeRef(ref.id); setNotice(''); }}>
            <X size={12} /> 移除
          </button>
        </>
      )}
    </div>
  );
}
