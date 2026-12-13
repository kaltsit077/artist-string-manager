import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  Crop, Download, ImagePlus, PanelRightClose, PanelRightOpen, RotateCcw, Type
} from 'lucide-react';
import {
  CROP_RATIOS, fitRatio, fullCrop, layerInCrop, pointInCrop,
  type CropRatio, type CropRect
} from '../../lib/image-edit';
import {
  blobToDataUrl, downloadUrl, historyImageDataUrl, readImage, useComicDrop, useComicHistory,
  useHistoryThumbMenu, type ComicPreview
} from './useComicShared';
import { renderImageDoc, type ComicTextLayer } from './render';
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
  const [src, setSrc] = useState('');
  const [natural, setNatural] = useState({ w: 0, h: 0 });
  const [crop, setCrop] = useState<CropRect | null>(null);
  const [ratioKey, setRatioKey] = useState('free');
  const [tool, setTool] = useState<Tool>('crop');
  const [layers, setLayers] = useState<ComicTextLayer[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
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

  /** 换图：尺寸、裁剪、比例、涂抹一起重置；文字图层按百分比保留（换图后仍落在相同的相对位置）。 */
  const applyImage = useCallback((next: string) => {
    if (!next) return;
    setSrc(next);
    setMarks([]);
    const probe = new Image();
    probe.onload = () => {
      setNatural({ w: probe.naturalWidth, h: probe.naturalHeight });
      setCrop(fullCrop(probe.naturalWidth, probe.naturalHeight));
      setRatioKey('free');
    };
    probe.src = next;
  }, []);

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
  const full = ready ? fullCrop(natural.w, natural.h) : null;
  // 裁剪时看整张图（才能选到任意范围）；文字时看裁剪后的取景窗口。
  const view = tool === 'crop' || !crop ? full : crop;
  const shownScale = view && frameW ? frameW / view.w : 1;
  const ratio = CROP_RATIOS.find(item => item.key === ratioKey)?.value ?? null;
  const cropped = Boolean(ready && crop && (crop.x > 0 || crop.y > 0 || crop.w < natural.w || crop.h < natural.h));

  /** 文字模式的画布 = 取景窗口（原图像素）：文字按原图百分比落位，字号也是原图像素，
      所以预览直接显示尺寸、导出乘倍率，两边都是同一个 paintScene。 */
  const imageScene = view
    ? createScene({
      width: view.w,
      height: view.h,
      pictures: [{ src, crop: view }],
      texts: layers.map(layer => ({ ...layer })),
      marks
    })
    : null;

  const chooseRatio = (item: CropRatio) => {
    setRatioKey(item.key);
    if (crop && item.value) setCrop(fitRatio(crop, item.value, natural.w, natural.h));
  };
  const resetCrop = () => { setRatioKey('free'); setCrop(full); };

  const addText = () => {
    // 字号按原图像素存，取取景宽度的 5%：大图小图、裁前裁后都不会一上来就过大或看不见。
    const base = crop && crop.w > 8 ? crop.w : natural.w || 840;
    const fontSize = Math.max(12, Math.min(600, Math.round(base * 0.05)));
    // 默认落点跟着当前取景框走：裁到右下角再添加文字，文字也不会跑出可见范围。
    const at = crop && ready
      ? { x: ((crop.x + crop.w * 0.08) / natural.w) * 100, y: ((crop.y + crop.h * 0.12) / natural.h) * 100 }
      : { x: 8, y: 12 };
    const layer: ComicTextLayer = {
      id: crypto.randomUUID(), text: '输入文字', x: at.x, y: at.y, fontSize,
      color: '#ff4038', outline: '#ffffff', outlineWidth: 3, bold: true, vertical: true
    };
    setLayers(old => [...old, layer]);
    setSelected(layer.id);
  };

  const openPreview = async () => {
    if (!src || !crop) return;
    const { blob, width, height } = await renderImageDoc(src, crop, layers, multiplier, marks);
    setPreview({ src: await blobToDataUrl(blob), blob, fileName: 'image-tool.png', width, height });
  };

  const sendTo = async (target: 'comic' | 'textcard') => {
    if (!src || !crop || !onSend || sending) return;
    setSending(target);
    try {
      // 只发裁剪画面：图层留在这边，进卡片后由同一套编辑器再加，避免文字被烤成像素。
      const { blob } = await renderImageDoc(src, crop, [], 1);
      onSend({ image: await blobToDataUrl(blob), width: crop.w, height: crop.h }, target);
    } finally {
      setSending('');
    }
  };

  return <div className="comic-page image-tool-page" style={active ? undefined : { display: 'none' }}>
    <aside className="comic-editor">
      <div className="comic-heading">
        <div><small>图片创作 / 图片工具</small><h1>图片工具</h1></div>
        <button className="primary" disabled={!src || !crop} onClick={() => void openPreview()}><Download size={15}/> 导出 PNG</button>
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
          <p className="comic-hint">拖动框内移动取景，拖四个角或四条边改大小；选比例后锁住宽高比。裁剪不破坏原图，重置即可回到整张。</p>
        </section>
      ) : (
        <>
          <TextLayerPanel
            layers={layers} selectedId={selected}
            onSelect={setSelected}
            onPatch={patchLayer}
            onRemove={id => {
              setLayers(old => old.filter(item => item.id !== id));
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
          <button type="button" className="ghost" disabled={!src || !crop || Boolean(sending)} onClick={() => void sendTo('comic')}>
            {sending === 'comic' ? '正在生成…' : '用作漫画主图'}
          </button>
          <button type="button" className="ghost" disabled={!src || !crop || Boolean(sending)} onClick={() => void sendTo('textcard')}>
            {sending === 'textcard' ? '正在生成…' : '用作文字卡片配图'}
          </button>
        </div>
        <p className="comic-hint">只传裁剪框内的画面；文字图层不烘焙，进卡片后仍可用同一套编辑器继续加。</p>
      </section>}

      <section className="comic-fields">
        <h2>导出</h2>
        <div className="comic-inline">
          <label>尺寸档位<select value={multiplier} onChange={e => setMultiplier(Number(e.target.value) as 1 | 2 | 4)}>
            <option value={1}>1× 原尺寸</option><option value={2}>2×</option><option value={4}>4×</option>
          </select></label>
          <label>输出像素<input readOnly value={crop ? `${crop.w * multiplier} × ${crop.h * multiplier}` : '—'}/></label>
        </div>
        <p className="comic-hint">{cropped ? '只导出裁剪框内的画面；框外的图层不会出现在成品里。' : '导出当前取景窗口（未裁剪时就是整张图）。'}</p>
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
          onMoveText={(id, x, y) => {
            // canvas 给的是「取景窗口的百分比」，写回数据要换算成原图百分比。
            if (crop) patchLayer(id, pointInCrop(x / 100, y / 100, crop, natural.w, natural.h));
          }} />}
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

    <Modal open={Boolean(preview)} title="导出预览" subtitle={`${cropped ? '裁剪后成像' : '完整画面'} · ${preview?.width ?? 0} × ${preview?.height ?? 0} px`}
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
