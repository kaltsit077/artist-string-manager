import { useCallback, useMemo, useState } from 'react';
import { useArtFonts } from '../../lib/art-font-store';
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Copy, Pencil, Plus, Trash2, User, UserPlus } from 'lucide-react';
import type { ComicTextStyle, SceneText, TextAlign } from './scene';
import { BUBBLE_PRESETS, clampFontSize, duplicateTextLayer, newTextLayer, textStyleOf } from './scene';
import type { ComicPerson } from './PersonField';
import { FreeTextarea } from '../ui/FreeTextarea';
import { NumberInput } from '../ui/NumberInput';
import { FormDialog } from '../ui/Modal';
import { confirmAction } from '../ui/Confirm';

/**
 * 图上文字图层的共享编辑件（三处图片工具共用同一份）：
 * 漫画动态卡片、图片工具、文字卡片都用 `useTextLayers` + `TextLayerPanel`，
 * 字段、样式、拖动 / 缩放 / 旋转、原位编辑与打码都走同一条 `paintScene` 链路。
 *
 * 样式跟着「人物」走（与发布者 / 评论者同一份人物库）：同一个人物下可以放多个文字框，
 * 颜色、字号、字体、描边、阴影、气泡等样式存在人物身上，改一次该人物下所有文字框一起变。
 */

/** 文字图层状态与动作的唯一实现：新增、复制、改写、删除、选中、原位编辑。 */
export function useTextLayers() {
  const [layers, setLayers] = useState<SceneText[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);

  const select = useCallback((id: string | null) => {
    setSelectedId(id);
    // 选到别的框 / 点空白：收起原位编辑框，避免两个输入框同时改不同文字框。
    setEditingId(current => (current && current !== id ? null : current));
  }, []);
  const patch = useCallback((id: string, next: Partial<SceneText>) => {
    setLayers(old => old.map(layer => layer.id === id ? { ...layer, ...next } : layer));
  }, []);
  const add = useCallback((canvasWidth: number, seed?: Partial<SceneText>) => {
    const layer = newTextLayer(canvasWidth, seed);
    setLayers(old => [...old, layer]);
    setSelectedId(layer.id);
    setEditingId(null);
    return layer;
  }, []);
  const duplicate = useCallback((id: string) => {
    setLayers(old => {
      const source = old.find(layer => layer.id === id);
      if (!source) return old;
      const copy = duplicateTextLayer(source);
      setSelectedId(copy.id);
      setEditingId(null);
      return [...old, copy];
    });
  }, []);
  const remove = useCallback((id: string) => {
    setLayers(old => old.filter(layer => layer.id !== id));
    setSelectedId(current => (current === id ? null : current));
    setEditingId(current => (current === id ? null : current));
  }, []);
  return {
    layers, setLayers, selectedId, setSelectedId, select,
    editingId, setEditingId, patch, add, duplicate, remove
  };
}

/**
 * 文字图层与「人物文字样式」的接线（漫画卡 / 图片工具 / 文字卡 / 漫画分镜共用同一套规则）：
 * - 改样式：框属于人物时写回人物样式（`ComicPerson.text`）并同步该人物下所有文字框；未归属的只改本框；
 * - 绑定 / 新建人物：新建时把当前框的样式存给人物，这个人物再加文字框时沿用同一套；
 * - 加文字框：顺着该人物已有的文字框错开落点。
 */
export function useTextPersonStyles(opts: {
  texts: ReturnType<typeof useTextLayers>;
  /** 新文字框的基准画布宽度（字号默认值按它算）。 */
  canvasWidth: number;
  people: ComicPerson[];
  upsertPerson: (person: ComicPerson) => void;
  /** 只删人物本身；清文字框归属由本 hook 一并做（见 removePerson）。 */
  removePerson: (name: string) => void;
}) {
  const { texts, canvasWidth, people, upsertPerson, removePerson } = opts;

  const patchStyle = (id: string, patch: Partial<ComicTextStyle>) => {
    const layer = texts.layers.find(item => item.id === id);
    if (!layer) return;
    const name = layer.person || '';
    const person = name ? people.find(item => item.name === name) : undefined;
    if (!person) { texts.patch(id, patch); return; }
    upsertPerson({ ...person, text: { ...textStyleOf(layer), ...patch } });
    texts.setLayers(old => old.map(item => (item.person === name ? { ...item, ...patch } : item)));
  };

  const bindPerson = (id: string, personName: string) => {
    const layer = texts.layers.find(item => item.id === id);
    if (!layer) return;
    if (!personName) { texts.patch(id, { person: undefined }); return; }
    const person = people.find(item => item.name === personName);
    if (!person) return;
    const style = person.text ? textStyleOf(person.text) : textStyleOf(layer);
    if (!person.text) upsertPerson({ ...person, text: style });
    texts.setLayers(old => old.map(item => {
      if (item.id === id) return { ...item, ...style, person: personName };
      return item.person === personName ? { ...item, ...style } : item;
    }));
  };

  const createPerson = (name: string, layerId?: string) => {
    const target = name.trim();
    if (!target) return;
    const existing = people.find(item => item.name === target);
    if (existing) { if (layerId) bindPerson(layerId, target); return; }
    const layer = layerId ? texts.layers.find(item => item.id === layerId) : undefined;
    const style = layer ? textStyleOf(layer) : null;
    upsertPerson({ name: target, avatar: '', ...(style ? { text: style } : {}) });
    if (layer && style) {
      texts.setLayers(old => old.map(item => (item.id === layer.id ? { ...item, ...style, person: target } : item)));
    }
  };

  /** 删除人物：名下的文字框保留在画面上（样式不回退），只解除归属。 */
  const removePersonAndClear = (name: string) => {
    removePerson(name);
    texts.setLayers(old => old.map(item => (item.person === name ? { ...item, person: undefined } : item)));
  };

  const addBox = (personName?: string) => {
    const person = personName ? people.find(item => item.name === personName) : undefined;
    const siblings = personName ? texts.layers.filter(item => item.person === personName) : [];
    const style = person?.text ? textStyleOf(person.text) : null;
    const seed: Partial<SceneText> = {
      ...(style || {}),
      ...(personName ? { person: personName } : {}),
      ...(style ? { fontSize: clampFontSize(style.fontSize, canvasWidth) } : {}),
      x: Math.min(88, 8 + siblings.length * 6),
      y: Math.min(88, 12 + siblings.length * 6)
    };
    texts.add(canvasWidth, seed);
  };

  /** 画布上拖四角改文字大小：字号跟着人物样式走（同人物所有框同步），横竖排仍是这个框自己的。 */
  const resize = (id: string, fontSize: number, vertical: boolean) => {
    patchStyle(id, { fontSize });
    texts.patch(id, { vertical });
  };

  return { patchStyle, bindPerson, createPerson, removePerson: removePersonAndClear, addBox, resize };
}

const ALIGN_ICONS: Record<TextAlign, typeof AlignLeft> = {
  left: AlignLeft, center: AlignCenter, right: AlignRight, justify: AlignJustify
};

/** 颜色输入框只接受 #rrggbb；旧数据里的其它写法退回默认色，避免受控输入报警。 */
function colorInput(value: string, fallback: string): string {
  return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? value : fallback;
}

export type TextLayerPanelProps = {
  layers: SceneText[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** 改单个文字框自己的字段：正文、位置、横竖排、对齐、旋转、归属人物。 */
  onPatchLayer: (id: string, patch: Partial<SceneText>) => void;
  /** 改文字样式：有人物时写回人物样式并同步该人物下所有文字框；未归属人物的框只改自己。 */
  onPatchStyle: (id: string, patch: Partial<ComicTextStyle>) => void;
  /** 已创建人物（与发布者 / 评论者同一份人物库）。 */
  people: ComicPerson[];
  /** 文字框归属到已有人物；'' = 解除归属（保留当前样式）。 */
  onBindPerson: (id: string, person: string) => void;
  /** 新建人物并存下文字样式；layerId 给了就把这个文字框归到新人物。 */
  onCreatePerson: (name: string, layerId?: string) => void;
  onRenamePerson: (from: string, to: string) => void;
  onRemovePerson: (name: string) => void;
  /** 给某个人物（'' = 未归属）添加一个文字框。 */
  onAdd: (person?: string) => void;
  onDuplicate?: (id: string) => void;
  onRemove: (id: string) => void;
  title?: string;
  addLabel?: string;
  addDisabled?: boolean;
  emptyHint?: string;
  /** 选项行尾的补充说明（提示可直接在画面上拖动 / 缩放 / 旋转）。 */
  optionsHint?: string;
};

export function TextLayerPanel(props: TextLayerPanelProps) {
  const {
    layers, selectedId, onSelect, onPatchLayer, onPatchStyle, people, onBindPerson,
    onCreatePerson, onRenamePerson, onRemovePerson, onAdd, onDuplicate, onRemove,
    title = '文字图层', addLabel = '添加文字', addDisabled, emptyHint, optionsHint
  } = props;
  const [dialog, setDialog] = useState<{ kind: 'create' | 'rename'; layerId?: string; from?: string } | null>(null);

  const selected = layers.find(layer => layer.id === selectedId) || null;
  const style = useMemo(() => (selected ? textStyleOf(selected) : null), [selected]);

  // 按人物分组：同一个人物下的多个文字框放在一组；未归属人物的旧文字框单独放最后。
  const groups = useMemo(() => {
    const list: Array<{ person: string; items: SceneText[] }> = [];
    layers.forEach(layer => {
      const person = layer.person || '';
      const found = list.find(group => group.person === person);
      if (found) found.items.push(layer);
      else list.push({ person, items: [layer] });
    });
    return list.sort((a, b) => Number(!a.person) - Number(!b.person));
  }, [layers]);

  const submitPerson = (name: string) => {
    const next = name.trim();
    if (!next) return;
    if (dialog?.kind === 'rename' && dialog.from) {
      if (next !== dialog.from) onRenamePerson(dialog.from, next);
    } else {
      onCreatePerson(next, dialog?.layerId);
    }
    setDialog(null);
  };

  const patchStyle = (patch: Partial<ComicTextStyle>) => {
    if (selected) onPatchStyle(selected.id, patch);
  };

  const ownerName = selected?.person || '';
  const siblingCount = ownerName ? layers.filter(layer => layer.person === ownerName).length : 0;

  return <>
    <section className="comic-fields comic-text-layers">
      <div className="comic-section-title">
        <h2>{title}</h2>
        <button type="button" className="ghost small" disabled={addDisabled}
          title="给当前人物（没选人物时放到未归属）添加一个文字框"
          onClick={() => onAdd(selected?.person || '')}><Plus size={14}/> {addLabel}</button>
      </div>
      {!layers.length && emptyHint && <p className="comic-hint">{emptyHint}</p>}
      {groups.map(group => (
        <div className="comic-text-group" key={group.person || '__free'}>
          <div className="comic-text-group-head">
            <span className="comic-text-group-name">
              {group.person ? <><User size={13}/> {group.person}</> : '未归属人物'}
            </span>
            <small>{group.items.length} 个文字框</small>
            <span className="grow" />
            {group.person && <>
              <button type="button" className="ghost small" aria-label={`修改${group.person}名称`} title="修改人物名称"
                onClick={() => setDialog({ kind: 'rename', from: group.person })}><Pencil size={13}/></button>
              <button type="button" className="ghost small" aria-label={`删除人物${group.person}`}
                title="删除这个人物"
                onClick={async () => {
                  const ok = await confirmAction({
                    title: '删除人物',
                    message: `删除人物「${group.person}」后，它名下的 ${group.items.length} 个文字框会保留在画面上（样式不回退），但不再归属这个人物。`,
                    confirmText: '删除',
                    danger: true
                  });
                  if (ok) onRemovePerson(group.person);
                }}><Trash2 size={13}/></button>
            </>}
            <button type="button" className="ghost small" disabled={addDisabled}
              title={group.person ? `给「${group.person}」再加一个文字框（样式共用）` : '添加一个未归属人物的文字框'}
              onClick={() => onAdd(group.person)}><UserPlus size={13}/> 文字框</button>
          </div>
          {group.items.map(layer => {
            const index = layers.indexOf(layer);
            return <div className={`comic-text-edit${selectedId === layer.id ? ' is-selected' : ''}`} key={layer.id}
              onFocusCapture={() => onSelect(layer.id)}>
              <div className="comic-section-title">
                <b>文字 {index + 1}</b>
                <span className="comic-text-actions">
                  <span className="comic-text-direction" role="group" aria-label="文字方向">
                    <button type="button" className={`ghost xs${!layer.vertical ? ' is-on' : ''}`} aria-pressed={!layer.vertical}
                      title="横排" onClick={() => onPatchLayer(layer.id, { vertical: false })}>横排</button>
                    <button type="button" className={`ghost xs${layer.vertical ? ' is-on' : ''}`} aria-pressed={layer.vertical}
                      title="竖排" onClick={() => onPatchLayer(layer.id, { vertical: true })}>竖排</button>
                  </span>
                  <span className="comic-text-align" role="group" aria-label="文字块内部对齐">
                    {(['left', 'center', 'right', 'justify'] as TextAlign[]).map(key => {
                      const Icon = ALIGN_ICONS[key];
                      const active = (layer.align || 'left') === key;
                      const label = key === 'left' ? '左对齐' : key === 'center' ? '居中' : key === 'right' ? '右对齐' : '两端对齐';
                      return <button type="button" key={key} className={`ghost small${active ? ' is-on' : ''}`}
                        aria-pressed={active} aria-label={`文字${label}`} title={label}
                        onClick={() => onPatchLayer(layer.id, { align: key })}><Icon size={13}/></button>;
                    })}
                  </span>
                  {onDuplicate && <button type="button" className="ghost small" aria-label="复制文字图层" title="复制这个文字框"
                    onClick={() => onDuplicate(layer.id)}><Copy size={14}/></button>}
                  <button type="button" className="ghost small" aria-label="删除文字图层" title="删除这个文字框"
                    onClick={() => onRemove(layer.id)}><Trash2 size={14}/></button>
                </span>
              </div>
              <FreeTextarea className="comic-text-input" rows={4} value={layer.text} aria-label="图片文字"
                storageKey={`comic-text-layer-${layer.id}`} minHeight={80}
                onFocus={() => onSelect(layer.id)} onChange={value => onPatchLayer(layer.id, { text: value })}/>
              <div className="comic-text-options">
                <label className="comic-text-person">人物
                  <select value={layer.person || ''} aria-label="这个文字框归属的人物"
                    onChange={event => {
                      const value = event.target.value;
                      if (value === '__new') { setDialog({ kind: 'create', layerId: layer.id }); return; }
                      onBindPerson(layer.id, value);
                    }}>
                    <option value="">不归属人物</option>
                    {people.map(person => <option key={person.name} value={person.name}>{person.name}</option>)}
                    <option value="__new">＋ 新建人物…</option>
                  </select>
                </label>
                {optionsHint && <small>{optionsHint}</small>}
              </div>
            </div>;
          })}
        </div>
      ))}
    </section>

    {selected && style && <>
      <section className="comic-fields">
        <div className="comic-section-title"><h2>字体与排版</h2></div>
        {ownerName && <p className="comic-hint">样式跟随人物「{ownerName}」：{siblingCount} 个文字框共用这一套，改一次全部同步。</p>}
        <div className="comic-inline">
          <ArtFontRow value={style.fontFamily} onChange={family => patchStyle({ fontFamily: family })} />
          <label className="comic-text-check"><input type="checkbox" checked={style.bold}
            onChange={event => patchStyle({ bold: event.target.checked })}/> 粗体</label>
        </div>
        <div className="comic-inline">
          <label>字号 px<NumberInput min={8} max={600} step={1} value={Math.round(style.fontSize)}
            onChange={value => patchStyle({ fontSize: value })}/></label>
          <label>字距 px<NumberInput min={-100} max={300} step={0.5} value={style.letterSpacing}
            onChange={value => patchStyle({ letterSpacing: value })}/></label>
          <label>行高<NumberInput min={0.6} max={4} step={0.1} value={style.lineHeight}
            onChange={value => patchStyle({ lineHeight: value })}/></label>
          <label>旋转 °<NumberInput min={-180} max={180} step={1} value={Math.round(selected.rotate ?? 0)}
            onChange={value => onPatchLayer(selected.id, { rotate: value })}/></label>
        </div>
      </section>

      <section className="comic-fields">
        <div className="comic-section-title"><h2>外观与效果</h2></div>
        <div className="comic-inline">
          <label>文字填充<input type="color" value={colorInput(style.color, '#ff4038')}
            onChange={event => patchStyle({ color: event.target.value })}/></label>
          <label>不透明度 %<NumberInput min={0} max={100} step={1} value={style.opacity}
            onChange={value => patchStyle({ opacity: value })}/></label>
        </div>
        <div className="comic-inline">
          <label>描边色<input type="color" value={colorInput(style.outline, '#ffffff')}
            onChange={event => patchStyle({ outline: event.target.value })}/></label>
          <label>描边粗细 px<NumberInput min={0} max={40} step={0.5} value={style.outlineWidth}
            onChange={value => patchStyle({ outlineWidth: value })}/></label>
        </div>
        <div className="comic-inline">
          <label className="comic-text-check"><input type="checkbox" checked={style.shadow}
            onChange={event => patchStyle({ shadow: event.target.checked })}/> 文字阴影</label>
          <label>模糊<NumberInput min={0} max={40} step={1} value={style.shadowBlur}
            onChange={value => patchStyle({ shadowBlur: value })}/></label>
          <label>偏移<NumberInput min={-20} max={20} step={1} value={style.shadowOffset}
            onChange={value => patchStyle({ shadowOffset: value })}/></label>
        </div>
      </section>

      <section className="comic-fields">
        <div className="comic-section-title"><h2>漫画气泡预设</h2></div>
        <div className="comic-bubble-presets" role="group" aria-label="漫画气泡预设">
          {BUBBLE_PRESETS.map(preset => {
            const active = style.bubble === preset.bubble && style.fill === preset.fill;
            return <button type="button" key={preset.key} className={`comic-bubble-preset${active ? ' is-on' : ''}`}
              aria-pressed={active} title={`${preset.label}（${preset.hint}）`}
              onClick={() => patchStyle({ bubble: preset.bubble, fill: preset.fill })}>
              <span className={`comic-bubble-sample is-${preset.key}`} aria-hidden="true"><i/></span>
              <span>{preset.label}</span>
            </button>;
          })}
        </div>
      </section>
    </>}

    <FormDialog open={dialog !== null}
      title={dialog?.kind === 'rename' ? '修改人物名称' : '新建人物'}
      fields={[{ name: 'name', label: '人物名称', required: true, placeholder: '例如：角色 A' }]}
      initial={{ name: dialog?.kind === 'rename' ? (dialog.from || '') : '' }}
      submitLabel={dialog?.kind === 'rename' ? '保存' : '创建'}
      hint={dialog?.kind === 'rename'
        ? '改名后，这个人物下的文字框跟着换名字，卡片与评论里的人物引用也一起换。'
        : '人物和发布者 / 评论者共用一份；新建时会把这个文字框的样式（颜色、字号、描边、气泡…）保存到这个人物上，之后给它再加文字框都用同一套样式。'}
      onCancel={() => setDialog(null)}
      onSubmit={values => submitPerson(values.name || '')} />
  </>;
}

/** 字体行：已下载的字体可选，未下载的就地拉取；三处图片工具共用这一个实现。 */
function ArtFontRow(props: { value: string | undefined; onChange: (family: string | undefined) => void }) {
  const { fonts, loading, error, download } = useArtFonts();
  const downloaded = fonts.filter(font => font.downloaded);
  return <div className="comic-art-font">
    <label className="comic-bubble-field">字体<select value={props.value || ''}
      onChange={event => props.onChange(event.target.value || undefined)}>
      <option value="">系统默认</option>
      {downloaded.map(font => <option key={font.id} value={font.family}>{font.label}</option>)}
    </select></label>
    {fonts.filter(font => !font.downloaded).map(font => <button type="button" key={font.id}
      className="ghost small" disabled={loading} title={error || `下载 ${font.label}（约 14MB）`}
      onClick={() => { void download(font.id); }}>↓ {font.label}</button>)}
    {!fonts.length && <small className="comic-hint">字体清单加载失败：{error || '请稍后重试'}</small>}
  </div>;
}
