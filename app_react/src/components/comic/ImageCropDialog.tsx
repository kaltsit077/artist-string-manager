import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { CROP_RATIOS, clampCrop, fitRatio, fullCrop, type CropRatio, type CropRect } from '../../lib/image-edit';
import { CropStage, useNaturalSize } from './CropStage';
import { Modal } from '../ui/Modal';

/**
 * 裁剪弹窗：卡片上的「裁剪」入口只开这一个框。
 * 卡片是固定版式的窗口，不在预览里塞一个裁剪框（那会和卡片的缩放/位移抢同一块指针），
 * 所以裁剪单独放大到弹窗里做，确认后把矩形交回去，由调用方决定怎么落进卡片。
 */
export function ImageCropDialog({ open, src, crop, title = '裁剪画面', subtitle, defaultRatio = 'free', circular = false, onCancel, onApply }: {
  open: boolean;
  src: string;
  /** 这张图上次用的裁剪矩形；有就沿用，开弹窗时能接着改。 */
  crop?: CropRect | null;
  title?: string;
  subtitle?: string;
  /** 打开时默认锁定的比例键；圆形头像固定 1:1。 */
  defaultRatio?: string;
  /** 圆形头像：按 1:1 取景，框显示为圆形，预览与导出按圆形裁。 */
  circular?: boolean;
  onCancel: () => void;
  onApply: (rect: CropRect) => void;
}) {
  const size = useNaturalSize(open ? src : '');
  const [draft, setDraft] = useState<CropRect | null>(null);
  const [ratioKey, setRatioKey] = useState(defaultRatio);

  // 每次打开都回到这张图自己的矩形；换了图（src 变）也重来一遍。
  useEffect(() => {
    if (!open) return;
    setRatioKey(circular ? '1:1' : defaultRatio);
    setDraft(crop ?? null);
  }, [open, src, crop, circular, defaultRatio]);

  // 原图尺寸要等解码：拿到之后再铺满（圆形头像取最大内接正方形），避免先按 0×0 算出空框。
  useEffect(() => {
    if (!open || draft || !size.w || !size.h) return;
    const full = fullCrop(size.w, size.h);
    setDraft(circular ? fitRatio(full, 1, size.w, size.h) : full);
  }, [open, draft, size.w, size.h, circular]);

  const ratio = CROP_RATIOS.find(item => item.key === (circular ? '1:1' : ratioKey))?.value ?? null;
  const chooseRatio = (item: CropRatio) => {
    if (circular) return;
    setRatioKey(item.key);
    if (draft && item.value && size.w) setDraft(fitRatio(draft, item.value, size.w, size.h));
  };
  const reset = () => {
    if (!size.w || !size.h) return;
    const full = fullCrop(size.w, size.h);
    setRatioKey(circular ? '1:1' : 'free');
    setDraft(circular ? fitRatio(full, 1, size.w, size.h) : full);
  };

  return <Modal open={open} title={title} subtitle={subtitle} onClose={onCancel} size="lg"
    footer={<>
      <button type="button" className="ghost" disabled={!size.w} onClick={reset}><RotateCcw size={14}/> 重置为整张</button>
      <button type="button" className="ghost" onClick={onCancel}>取消</button>
      <button type="button" className="primary" disabled={!draft || !size.w}
        onClick={() => { if (draft && size.w) onApply(clampCrop(draft, size.w, size.h)); }}>应用裁剪</button>
    </>}>
    <div className="image-crop-dialog">
      <div className="image-ratio-row" role="group" aria-label="裁剪比例">
        {CROP_RATIOS.map(item => <button type="button" key={item.key} className={(circular ? '1:1' : ratioKey) === item.key ? 'is-active' : ''}
          aria-pressed={(circular ? '1:1' : ratioKey) === item.key} disabled={circular && item.key !== '1:1'}
          onClick={() => chooseRatio(item)}>{item.label}</button>)}
      </div>
      <div className="image-crop-dialog-stage">
        <CropStage src={src} natural={size} crop={draft} ratio={ratio} circular={circular} onChange={setDraft}/>
      </div>
      <p className="comic-hint">
        拖动框内移动取景，拖四个角或四条边改大小，选比例会锁住宽高比。
        {draft ? `当前 ${draft.w} × ${draft.h} px` : '正在读取图片…'}
      </p>
    </div>
  </Modal>;
}
