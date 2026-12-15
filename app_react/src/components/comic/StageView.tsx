import { useCallback, useState } from 'react';
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import {
  DEFAULT_STAGE_VIEW, VIEW_ZOOM_MAX, VIEW_ZOOM_MIN, VIEW_ZOOM_STEP, clampViewZoom, type StageView
} from '../../lib/image-edit';

/**
 * 画布视图缩放（只改「看」的大小与平移，不改 Scene、不进导出）。
 * 三处图片工具共用同一个状态 hook 与同一组工具条按钮；
 * Ctrl/⌘ + 滚轮缩放视图、中键拖动平移由 CanvasStage 统一处理，这里只提供入口。
 */
export function useStageView() {
  const [view, setView] = useState<StageView>(DEFAULT_STAGE_VIEW);
  const resetView = useCallback(() => setView(DEFAULT_STAGE_VIEW), []);
  const setZoom = useCallback((nextZoom: number) => {
    setView(current => {
      const zoom = clampViewZoom(nextZoom);
      const ratio = zoom / Math.max(0.01, current.zoom);
      // 以视口中心为锚点缩放：视图中心的内容保持不动。
      return { zoom, panX: current.panX * ratio, panY: current.panY * ratio };
    });
  }, []);
  return { view, setView, setZoom, resetView };
}

export function StageZoomControls({ view, onChange, disabled }: {
  view: StageView;
  onChange: (next: StageView) => void;
  disabled?: boolean;
}) {
  const stepZoom = (delta: number) => {
    const zoom = clampViewZoom(view.zoom + delta);
    const ratio = zoom / Math.max(0.01, view.zoom);
    onChange({ zoom, panX: view.panX * ratio, panY: view.panY * ratio });
  };
  const fitted = view.zoom === DEFAULT_STAGE_VIEW.zoom && view.panX === 0 && view.panY === 0;
  return <div className="comic-image-tools stage-zoom" role="group" aria-label="画布视图缩放">
    <button type="button" className="ghost small" aria-label="缩小画布视图" title="缩小画布视图（只改查看比例）"
      disabled={disabled || view.zoom <= VIEW_ZOOM_MIN} onClick={() => stepZoom(-VIEW_ZOOM_STEP)}><ZoomOut size={15}/></button>
    <span title="画布视图缩放（不影响导出）">{Math.round(view.zoom * 100)}%</span>
    <button type="button" className="ghost small" aria-label="放大画布视图" title="放大画布视图（只改查看比例）"
      disabled={disabled || view.zoom >= VIEW_ZOOM_MAX} onClick={() => stepZoom(VIEW_ZOOM_STEP)}><ZoomIn size={15}/></button>
    <button type="button" className="ghost small" aria-label="画布视图恢复 100%" title="画布视图恢复 100% 并居中"
      disabled={disabled || fitted} onClick={() => onChange(DEFAULT_STAGE_VIEW)}><RotateCcw size={14}/> 适应</button>
  </div>;
}
