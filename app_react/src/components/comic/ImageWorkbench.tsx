import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check, Crop, Download, ImagePlus, PanelRightClose, PanelRightOpen, RotateCcw, Type,
  ZoomIn, ZoomOut
} from 'lucide-react';
import {
  CROP_RATIOS, fitRatio, fullCrop, layerInCrop,
  type CropRatio, type CropRect
} from '../../lib/image-edit';
import {
  blobToDataUrl, downloadUrl, historyImageDataUrl, readImage, useComicDrop, useComicHistory,
  useHistoryThumbMenu, type ComicPreview
} from './useComicShared';
import { renderImageDoc, type ComicTextLayer } from './render';
import { usePictureEditor, nudgeScale } from './usePictureEditor';
import { TextLayerOverlay, TextLayerPanel } from './TextLayers';
import { BRUSH_DEFAULT_PERCENT, BrushMarksPanel, brushWidthOf } from './MosaicBrush';
import { CanvasStage } from './CanvasStage';
import { createScene, type SceneMark } from './scene';
import { CropStage } from './CropStage';
import { ContextMenu, Modal } from '../ui/Modal';

type Tool = 'crop' | 'text';

/**
 * 图片工具：一张图一份文档。
 * 文档 = 原图 + 裁剪窗口 + 文字图层，裁剪只改「取景窗口」，不重写图片，也不重写图层坐标；
 * 所以裁剪与文字是同一套坐标系的两种编辑，导出时一次成像，不再各做一套导出。
 */
export function ImageWorkbench({ active = true, onSend }: {
  active?: boolean;
  /** 把裁剪后的画面交给卡片工具：只传图，不烘焙文字，卡片里仍可继续编辑。 */
  onSend?: (payload: { image: string; width: number; height: number }, target: 'comic' | 'textcard') => void;
}) {
  // 一张图 = 当前画面（裁过就是新图）+ 缩放 + 位置；裁剪框是「待确定」的取景，确定后才烘焙成新画面。
  const editor = usePictureEditor();
  const { picture, natural, scale, position } = editor;
  const src = picture.src;
  const [crop, setCrop] = useState<CropRect | null>(null);
  const [ratioKey, setRatioKey] = useState('free');
  const [tool, setTool] = useState<Tool>('crop');
  const [layers, setLayers] = useState<ComicTextLayer[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  /** 双击画面文字进入原位编辑时指向该图层；null = 不编辑。 */
  const [editing, setEditing] = useState<string | null>(null);
  /** 涂抹打码：笔迹按取景窗口的百分比存，与文字图层同一套语义。 */
  const [marks, setMarks] = useState<SceneMark[]>([]);
  const [brushing, setBrushing] = useState(false);
  const [brush, setBrush] = useState(BRUSH_DEFAULT_PERCENT);
  const [multiplier, setMultiplier] = useState<1 | 2 | 4>(2);
  const [preview, setPreview] = useState<ComicPreview | null>(null);
  const [historyOpen, setHistoryOpen] = useState(true);
  /** 发送到卡片要现成成像，大图解码需要几百毫秒：按钮上给出进度，避免连点与「没反应」。 */
  const [sending, setSending] = useState<'comic' | 'textcard' | ''>('');
  const [frameW, setFrameW] = useState(0);
  const { images: historyImages } = useComicHistory(active);
  const thumbMenu = useHistoryThumbMenu();
  const drop = useComicDrop();
  const uploadRef = useRef<HTMLInputElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);

  const patchLayer = (id: string, patch: Partial<ComicTextLayer>) =>
    setLayers(old => old.map(layer => layer.id === id ? { ...layer, ...patch } : layer));

  /** 换图：尺寸、裁剪、缩放、位置、涂抹一起重置；文字图层按百分比保留（换图后仍落在相同的相对位置）。 */
  const applyImage = useCallback((next: string) => {
    if (!next) return;
    setMarks([]);
    const probe = new Image();
    probe.onload = () => {
      const w = probe.naturalWidth, h = probe.naturalHeight;
      editor.setImage(next, w, h);
      setCrop(fullCrop(w, h));
      setRatioKey('free');
    };
    probe.src = next;
  }, [editor]);

  const openFile = (file?: File) => { if (file) void readImage(file).then(applyImage); };
  const chooseHistoryImage = async (file: string) => {
    const data = await historyImageDataUrl(file);
    if (data) applyImage(data);
  };

  // 舞台宽度实测：裁剪框、字号都按「显示宽度 / 取景宽度」换算，预览与导出的比例一致。
  useLayoutEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const measure = () => setFrameW(el.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [active, tool, natural.w, natural.h]);

  const ready = natural.w > 0 && natural.h > 0;
  const full = useMemo(() => (ready ? fullCrop(natural.w, natural.h) : null), [ready, natural.w, natural.h]);
  // 裁剪时看整张当前画面（才能选到任意范围）；文字/导出时看整张当前画面（裁过的就是新图）。
  // scale/position 作用在整张画面上，与漫画卡同款：预览与导出都把同一份 transform 交给 scene。
  const view = full;
  const shownScale = view && frameW ? frameW / view.w : 1;
  const ratio = CROP_RATIOS.find(item => item.key === ratioKey)?.value ?? null;
  const cropDraft = Boolean(ready && crop && full && (crop.x > 0 || crop.y > 0 || crop.w < natural.w || crop.h < natural.h));
  const transform = { fit: 'cover' as const, scale, x: position.x, y: position.y };

  /** 文字模式的画布 = 整张当前画面：文字按画面百分比落位，字号是画面像素，预览与导出同一个 paintScene。 */
  const imageScene = useMemo(() => view
    ? createScene({
      width: view.w,
      height: view.h,
      pictures: [{ src, crop: null }],
      texts: layers.map(layer => ({ ...layer })),
      marks,
      fit: transform.fit, scale: transform.scale, x: transform.x, y: transform.y
    })
    : null, [view, src, layers, marks, transform.fit, transform.scale, transform.x, transform.y]);

  const chooseRatio = (item: CropRatio) => {
    setRatioKey(item.key);
    if (crop && item.value) setCrop(fitRatio(crop, item.value, natural.w, natural.h));
  };
  const resetCrop = () => { setRatioKey('free'); setCrop(full); };

  /** 裁剪坐标 → 新画面百分比：原图上的点换算到裁剪框内的相对位置，供文字/笔迹跟随裁剪。 */
  const intoCrop = (xPercent: number, yPercent: number, rect: CropRect) => ({
    x: ((xPercent / 100 * natural.w - rect.x) / rect.w) * 100,
    y: ((yPercent / 100 * natural.h - rect.y) / rect.h) * 100
  });

  /** 裁剪前的快照：撤销时连画面、原图标记、文字/笔迹、尺寸、取景框一起还原。 */
  const [undoSnap, setUndoSnap] = useState<{
    picture: typeof picture; layers: ComicTextLayer[]; marks: SceneMark[]; crop: CropRect | null; natural: typeof natural;
  } | null>(null);

  /** 确定裁剪：把取景框烘焙成新图，原图留住可撤销；文字/笔迹按框换算到新画面坐标系。 */
  const confirmCrop = async () => {
    if (!src || !cropDraft || !crop) return;
    const rect = { ...crop };
    setUndoSnap({ picture, layers, marks, crop: { ...crop }, natural: { ...natural } });
    const movedLayers = layers.map(layer => ({ ...layer, ...intoCrop(layer.x, layer.y, rect) }));
    const movedMarks = marks.map(mark => ({
      ...mark, points: mark.points.map(point => intoCrop(point.x, point.y, rect))
    }));
    await editor.crop(rect);
    setLayers(movedLayers);
    setMarks(movedMarks);
    setCrop(fullCrop(rect.w, rect.h));
    setRatioKey('free');
    setTool('text');
  };

  /** 撤销裁剪：回到烘焙前的整图，文字/笔迹坐标按快照还原。 */
  const undoCropNow = () => {
    if (!undoSnap) return;
    editor.setDoc(undoSnap.picture, undoSnap.natural.w, undoSnap.natural.h);
    setLayers(undoSnap.layers);
    setMarks(undoSnap.marks);
    setCrop(undoSnap.crop);
    setUndoSnap(null);
    setTool('crop');
  };

  const addText = () => {
    // 字号按当前画面的 5%：大图小图、裁前裁后都不会一上来就过大或看不见。
    const base = natural.w > 8 ? natural.w : 840;
    const fontSize = Math.max(12, Math.min(600, Math.round(base * 0.05)));
    // 默认落在画面左上角一点，坐标系恒为整张当前画面。
    const at = { x: 8, y: 12 };
    const layer: ComicTextLayer = {
      id: crypto.randomUUID(), text: '输入文字', x: at.x, y: at.y, fontSize,
      color: '#ff4038', outline: '#ffffff', outlineWidth: 3, bold: true, vertical: true
    };
    setLayers(old => [...old, layer]);
    setSelected(layer.id);
  };
  /** 复制文字图层：新 id、字段照搬、略错开落点；原图层不动。 */
  const duplicateLayer = (id: string) => {
    const source = layers.find(layer => layer.id === id);
    if (!source) return;
    const copy: ComicTextLayer = { ...source, id: crypto.randomUUID(), x: source.x + 3, y: source.y + 3 };
    setLayers(old => [...old, copy]);
    setSelected(copy.id);
  };

  const openPreview = async () => {
    if (!src || !view) return;
    // 当前画面已含裁剪结果，整张导出；transform 与预览同一份，保证所见即所得。
    const { blob, width, height } = await renderImageDoc(src, null, layers, multiplier, marks, transform);
    setPreview({ src: await blobToDataUrl(blob), blob, fileName: 'image-tool.png', width, height });
  };

  const sendTo = async (target: 'comic' | 'textcard') => {
    if (!src || !view || !onSend || sending) return;
    setSending(target);
    try {
      // 只发当前画面：图层留在这边，进卡片后由同一套编辑器再加，避免文字被烤成像素。
      const { blob, width, height } = await renderImageDoc(src, null, [], 1, [], transform);
      onSend({ image: await blobToDataUrl(blob), width, height }, target);
    } finally {
      setSending('');
    }
  };

  return <div className="comic-page image-tool-page" style={active ? undefined : { display: 'none' }}>
    <aside className="comic-editor">
      <div className="comic-heading">
        <div><small>图片创作 / 图片工具</small><h1>图片工具</h1></div>
        <button className="primary" disabled={!src || !view} onClick={() => void openPreview()}><Download size={15}/> 导出 PNG</button>
      </div>
      <label className="comic-upload">
        <input ref={uploadRef} type="file" accept="image/*" onChange={e => openFile(e.target.files?.[0])}/>
        <ImagePlus size={20}/>
        <span><b>{src ? '更换图片' : '上传图片'}</b><small>点击选择，或直接拖到右侧画布</small></span>
      </label>
      <button type="button" className="ghost small comic-history-trigger" onClick={() => setHistoryOpen(true)}>从生成历史选图片</button>

      <section className="comic-fields">
        <div className="comic-section-title"><h2>工具</h2></div>
        <div className="image-tool-switch" role="tablist" aria-label="图片编辑工具">
          <button type="button" role="tab" aria-selected={tool === 'crop'} className={tool === 'crop' ? 'is-active' : ''} onClick={() => setTool('crop')}>
            <Crop size={14}/> 裁剪
          </button>
          <button type="button" role="tab" aria-selected={tool === 'text'} className={tool === 'text' ? 'is-active' : ''} onClick={() => setTool('text')} disabled={!src}>
            <Type size={14}/> 文字
          </button>
        </div>
        <p className="comic-hint">同一张图、同一份导出：裁剪定取景，文字叠在图上，两者互不覆盖，随时切换。</p>
      </section>

      {tool === 'crop' ? (
        <section className="comic-fields">
          <h2>裁剪范围</h2>
          <div className="image-ratio-row" role="group" aria-label="裁剪比例">
            {CROP_RATIOS.map(item => (
              <button type="button" key={item.key} className={ratioKey === item.key ? 'is-active' : ''}
                aria-pressed={ratioKey === item.key} onClick={() => chooseRatio(item)}>{item.label}</button>
            ))}
          </div>
          <div className="image-crop-meta">
            <span>{crop ? `${crop.w} × ${crop.h} px` : '等待图片'}</span>
            <button type="button" className="ghost small" disabled={!crop} onClick={resetCrop}><RotateCcw size={14}/> 重置</button>
          </div>
          <div className="image-crop-actions">
            <button type="button" className="primary" disabled={!cropDraft} onClick={() => void confirmCrop()}><Check size={15}/> 确定裁剪</button>
            {undoSnap && <button type="button" className="ghost" onClick={undoCropNow}><RotateCcw size={14}/> 撤销裁剪</button>}
          </div>
          <p className="comic-hint">拖动框内移动取景，拖四个角或四条边改大小；选比例后锁住宽高比。点「确定裁剪」把框内画面裁成新图，原图留住可随时撤销；已有的文字/打码会跟着画面一起裁。</p>
        </section>
      ) : (
        <>
          <section className="comic-fields">
            <div className="comic-section-title"><h2>画面缩放</h2></div>
            <div className="comic-inline">
              <label>缩放 {scale.toFixed(1)}×<input type="range" min="1" max="2.5" step="0.1" value={scale}
                onChange={e => editor.setScale(Number(e.target.value))}/></label>
            </div>
            <div className="comic-image-tools">
              <button type="button" className="ghost small" aria-label="缩小图片" title="缩小图片" disabled={scale <= 1}
                onClick={() => editor.nudge(-0.1)}><ZoomOut size={15}/></button>
              <span>{scale.toFixed(1)}×</span>
              <button type="button" className="ghost small" aria-label="放大图片" title="放大图片" disabled={scale >= 2.5}
                onClick={() => editor.nudge(0.1)}><ZoomIn size={15}/></button>
              <button type="button" className="ghost small" onClick={editor.resetView}><RotateCcw size={14}/> 重置</button>
            </div>
            <div className="comic-inline">
              <label>水平位置<input type="range" min="0" max="100" value={position.x}
                onChange={e => editor.setPosition({ x: Number(e.target.value) })}/></label>
              <label>垂直位置<input type="range" min="0" max="100" value={position.y}
                onChange={e => editor.setPosition({ y: Number(e.target.value) })}/></label>
            </div>
            <p className="comic-hint">放大后可在画面上直接拖动图片调整位置；导出与预览用同一份缩放和位置。</p>
          </section>
          <TextLayerPanel
            layers={layers} selectedId={selected}
            onSelect={setSelected}
            onPatch={patchLayer}
            onDuplicate={duplicateLayer}
            onRemove={id => {
              setLayers(old => old.filter(item => item.id !== id));
              if (editing === id) setEditing(null);
              if (selected === id) setSelected(null);
            }}
            onAdd={addText} addDisabled={!src}
            emptyHint={src
              ? '还没有文字图层，点右上角「添加文字」；文字可直接在画面上拖动定位。'
              : '上传图片后可以添加文字（竖排、描边均可拖动定位），也可以直接用画笔涂抹打码。'}
            outside={layer => Boolean(ready && crop) && (
              layer.x / 100 * natural.w < crop!.x || layer.x / 100 * natural.w > crop!.x + crop!.w
              || layer.y / 100 * natural.h < crop!.y || layer.y / 100 * natural.h > crop!.y + crop!.h
            )}
          />
          <BrushMarksPanel
            marks={marks} brush={brush} canvasWidth={view?.w ?? 0}
            painting={brushing} disabled={!src}
            onBrush={setBrush}
            onToggle={() => setBrushing(value => !value)}
            onUndo={() => setMarks(old => old.slice(0, -1))}
            onClear={() => setMarks([])}
          />
        </>
      )}

      {onSend && <section className="comic-fields">
        <h2>用到卡片</h2>
        <div className="image-send-row">
          <button type="button" className="ghost" disabled={!src || !view || Boolean(sending)} onClick={() => void sendTo('comic')}>
            {sending === 'comic' ? '正在生成…' : '用作漫画主图'}
          </button>
          <button type="button" className="ghost" disabled={!src || !view || Boolean(sending)} onClick={() => void sendTo('textcard')}>
            {sending === 'textcard' ? '正在生成…' : '用作文字卡片配图'}
          </button>
        </div>
        <p className="comic-hint">传当前画面（含裁剪与缩放）；文字图层不烘焙，进卡片后仍可用同一套编辑器继续加。</p>
      </section>}

      <section className="comic-fields">
        <h2>导出</h2>
        <div className="comic-inline">
          <label>尺寸档位<select value={multiplier} onChange={e => setMultiplier(Number(e.target.value) as 1 | 2 | 4)}>
            <option value={1}>1× 原尺寸</option><option value={2}>2×</option><option value={4}>4×</option>
          </select></label>
          <label>输出像素<input readOnly value={view ? `${Math.round(view.w) * multiplier} × ${Math.round(view.h) * multiplier}` : '—'}/></label>
        </div>
        <p className="comic-hint">{editor.cropped ? '导出裁剪后的画面（含缩放与位置）；撤销裁剪可回到整张原图。' : '导出当前画面（未裁剪时就是整张图）。'}</p>
      </section>
    </aside>

    <main className={`comic-preview-area image-tool-preview${historyOpen ? ' has-history' : ''}`}>
      {/* 工具栏与舞台共用一列：宽度由同一份比例算式给出，按钮不会飘到舞台之外。 */}
      <div className="image-tool-column" style={{
        width: `min(100%, 980px, calc(${((view?.w ?? 3) / (view?.h ?? 4)).toFixed(4)} * (100vh - 236px)))`
      }}>
        <div className="comic-preview-toolbar">
          <span>{tool === 'crop' ? '拖动裁剪框选定取景范围' : '拖动文字调整位置'}</span>
          {tool === 'text' && <button type="button" className="ghost small" onClick={() => setTool('crop')}><Crop size={13}/> 重新裁剪</button>}
          <span className="grow" />
          <button type="button" className="ghost small" onClick={() => setHistoryOpen(value => !value)}
            aria-label={historyOpen ? '收起生成历史' : '展开生成历史'} title={historyOpen ? '收起生成历史' : '展开生成历史'}>
            {historyOpen ? <PanelRightClose size={15}/> : <PanelRightOpen size={15}/>} 历史
          </button>
        </div>

        <div ref={frameRef} className={`image-stage${drop.target === 'image' ? ' is-drag-over' : ''}`}
          style={view ? { aspectRatio: `${view.w} / ${view.h}` } : { aspectRatio: '3 / 4' }}
          onDragOver={e => drop.over(e, 'image')}
          onDragLeave={e => drop.leave(e, 'image')}
          onDrop={e => drop.drop(e, 'image', files => openFile(files[0]))}>
        {!src && <div className="comic-empty-image"><button type="button" onClick={() => uploadRef.current?.click()}><ImagePlus size={18}/><span>选择图片，或拖入图片</span></button></div>}
        {src && !ready && <div className="image-stage-loading">正在读取图片…</div>}
        {/* 裁剪时看整图，框与压暗交给共享的裁剪舞台；文字时看裁剪窗口，只需把图按取景窗口偏移。 */}
        {src && tool === 'crop' && <CropStage src={src} natural={natural} crop={crop} ratio={ratio} onChange={setCrop} className="is-absolute"/>}
        {src && imageScene && tool === 'text' && <CanvasStage className="image-tool-scene"
          scene={imageScene}
          selectedId={selected}
          painting={brushing}
          brushWidth={brushWidthOf(imageScene.width, brush)}
          onStroke={mark => setMarks(old => [...old, mark])}
          onSelectText={setSelected}
          onMoveText={(id, x, y) => patchLayer(id, { x, y })}
          onResizeText={(id, fontSize) => patchLayer(id, { fontSize })}
          editingId={editing}
          onEditText={id => { setSelected(id); setEditing(id); }}
          onTextChange={(id, text) => patchLayer(id, { text })}
          onEndEdit={() => setEditing(null)}
          onMoveImage={(dx, dy) => editor.setPosition({
            x: position.x - dx / Math.max(1, imageScene.width) * 220,
            y: position.y - dy / Math.max(1, imageScene.height) * 220
          })} />}
        {/* 裁剪视图只选范围：底图由 CropStage 画（contain），文字层退成只读参考。 */}
        {src && view && tool === 'crop' && <TextLayerOverlay
          layers={layers}
          positionOf={layer => layerInCrop(layer, view, natural.w, natural.h)}
          scale={shownScale}
          selectedId={null}
          interactive={false}
        />}
        </div>
      </div>

      {historyOpen && <aside className="comic-history-rail">
        <b>生成历史</b><small>点击图片用作待编辑底图</small>
        <div className="comic-history-list">{historyImages.map(item => <button type="button" key={item.key} title={item.label}
          onClick={() => void chooseHistoryImage(item.file)}
          onContextMenu={event => thumbMenu.open(event, item.file)}>
          <img src={item.url} alt="生成历史" loading="lazy"/><span>{item.label}</span>
        </button>)}{!historyImages.length && <p className="comic-hint">暂无生成历史图片</p>}</div>
      </aside>}
    </main>

    <Modal open={Boolean(preview)} title="导出预览" subtitle={`${editor.cropped ? '裁剪后成像' : '完整画面'} · ${preview?.width ?? 0} × ${preview?.height ?? 0} px`}
      onClose={() => setPreview(null)} size="md"
      footer={<>
        <button type="button" className="ghost" onClick={() => setPreview(null)}>关闭</button>
        <button type="button" className="primary" disabled={!preview} onClick={() => {
          if (!preview) return;
          const url = URL.createObjectURL(preview.blob);
          downloadUrl(url, preview.fileName);
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}><Download size={15}/> 下载 PNG</button>
      </>}>
      {preview && <div className="comic-export-preview image-export"><img src={preview.src} alt="导出预览"/></div>}
    </Modal>

    <ContextMenu open={Boolean(thumbMenu.menu)} x={thumbMenu.menu?.x ?? 0} y={thumbMenu.menu?.y ?? 0}
      items={[{ key: 'folder', label: '打开所在文件夹' }]}
      onPick={thumbMenu.pick} onClose={thumbMenu.close} />
  </div>;
}
