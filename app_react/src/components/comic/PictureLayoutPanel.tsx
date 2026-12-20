import { pictureRects, type Scene, type Size } from './scene';
import { transformFromBox, type PictureTransform } from './picture-transform';

export function PictureLayoutPanel({ scene, sizes, index, onSelect, onTransform, onMove, onCrop, onRemove }: {
  scene: Scene; sizes: Size[]; index: number; onSelect: (index: number) => void;
  onTransform: (index: number, transform: PictureTransform) => void;
  onMove: (index: number, delta: -1 | 1) => void; onCrop: (index: number) => void; onRemove: (index: number) => void;
}) {
  const boxes = pictureRects(scene, sizes);
  const picture = scene.pictures[index];
  const transform = picture?.transform || (boxes[index] ? transformFromBox(boxes[index], scene.width, scene.height) : null);
  return <section className="comic-fields">
    <div className="comic-section-title"><h2>自由拼接</h2></div>
    {scene.pictures.map((p, i) => <div className="comic-image-item" key={i}>
      <button type="button" className={i === index ? 'primary small' : 'ghost small'} onClick={() => onSelect(i)}>
        第 {i + 1} 层
      </button>
      <img src={p.src} alt={`图片图层 ${i + 1}`}/>
      <div className="comic-image-actions">
        <button type="button" className="ghost small" disabled={!i} onClick={() => onMove(i, -1)}>上移顺序</button>
        <button type="button" className="ghost small" disabled={i === scene.pictures.length - 1} onClick={() => onMove(i, 1)}>下移顺序</button>
        <button type="button" className="ghost small" onClick={() => onCrop(i)}>裁剪</button>
        <button type="button" className="ghost small" onClick={() => onRemove(i)}>移除</button>
      </div>
    </div>)}
    {transform && <div className="comic-inline">
      {([['x', '中心 X'], ['y', '中心 Y'], ['w', '宽度'], ['h', '高度'], ['rotate', '旋转 °']] as const).map(([key, label]) =>
        <label key={key}>{label}<input type="number" step="0.1" min={key === 'w' || key === 'h' ? 0.5 : undefined}
          value={Math.round(transform[key] * 10) / 10} onChange={e => {
            const value = Number(e.target.value);
            if (!Number.isFinite(value)) return;
            onTransform(index, { ...transform, [key]: key === 'w' || key === 'h' ? Math.max(.5, value) : value });
          }}/></label>)}
    </div>}
    <p className="comic-hint">拖动图片移动，拖角点调整宽高，顶部圆点旋转。吸附可在工具栏关闭。</p>
  </section>;
}
