import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useArtFonts } from '../../lib/art-font-store';
import {
  AlignCenter, AlignJustify, AlignLeft, AlignRight, ChevronDown, ChevronUp, Copy, Pencil,
  Plus, RefreshCw, Trash2
} from 'lucide-react';
import type { ComicTextStyle, SceneText, TextAlign } from './scene';
import { BUBBLE_PRESETS, clampFontSize, duplicateTextLayer, newTextLayer, textStyleOf } from './scene';
import type { ComicPerson } from './PersonField';
import { FreeTextarea } from '../ui/FreeTextarea';
import { NumberInput } from '../ui/NumberInput';
import { FormDialog } from '../ui/Modal';
import { confirmAction } from '../ui/Confirm';
import { RowDragHandle, useRowDrag } from '../ui/useRowDrag';

/**
 * 图上文字图层的共享编辑件（三处图片工具共用同一份）：
 * 漫画动态卡片、图片工具、文字卡片都用 `useTextLayers` + `TextLayerPanel`，
 * 字段、样式、拖动 / 缩放 / 旋转、原位编辑与打码都走同一条 `paintScene` 链路。
 *
 * 样式跟着「角色」走（与发布者 / 评论者同一份人物库）：同一个角色下可以放多个文字框，
 * 颜色、字号、字体、描边、阴影、气泡等样式存在角色身上，改一次该角色下所有文字框一起变。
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
 * 文字图层与「角色文字样式」的接线（漫画卡 / 图片工具 / 文字卡 / 漫画分镜共用同一套规则）：
 * - 改样式：框属于角色时写回角色样式（`ComicPerson.text`）并同步该角色下所有文字框；未归属的只改本框；
 * - 绑定 / 新建角色：新建时把当前框的样式存给角色，这个角色再加文字框时沿用同一套；
 * - 加文字框：顺着该角色已有的文字框错开落点。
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

  /** 删除角色：名下的文字框保留在画面上（样式不回退），只解除归属。 */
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

  /** 画布上拖四角改文字大小：字号跟着角色样式走（同角色所有框同步），横竖排仍是这个框自己的。 */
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

/** 角色颜色点 / 卡片左侧竖条：按名字哈希到固定色板，不落盘，同一角色永远同一色。 */
const PERSON_COLORS = ['#7f9b4e', '#d5a033', '#c0604d', '#4f7fb0', '#8b6cb0', '#3f9a8c', '#b6784c', '#64748b'];
function personColor(name: string): string {
  if (!name) return '#a8a29a';
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return PERSON_COLORS[hash % PERSON_COLORS.length];
}

const ALL_FILTER = '__all__';
const FREE_FILTER = '__free__';

export type TextLayerPanelProps = {
  layers: SceneText[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** 改单个文字框自己的字段：正文、位置、横竖排、对齐、旋转、归属角色。 */
  onPatchLayer: (id: string, patch: Partial<SceneText>) => void;
  /** 改文字样式：有角色时写回角色样式并同步该角色下所有文字框；未归属角色的框只改自己。 */
  onPatchStyle: (id: string, patch: Partial<ComicTextStyle>) => void;
  /** 已创建角色（与发布者 / 评论者同一份人物库）。 */
  people: ComicPerson[];
  /** 文字框归属到已有角色；'' = 解除归属（保留当前样式）。 */
  onBindPerson: (id: string, person: string) => void;
  /** 新建角色并存下文字样式；layerId 给了就把这个文字框归到新角色。 */
  onCreatePerson: (name: string, layerId?: string) => void;
  onRenamePerson: (from: string, to: string) => void;
  onRemovePerson: (name: string) => void;
  /** 给某个角色（'' = 未归属）添加一个文字框。 */
  onAdd: (person?: string) => void;
  onDuplicate?: (id: string) => void;
  onRemove: (id: string) => void;
  /** 同角色内拖动改文本框顺序（按 id 移动）；不给就不显示拖动手柄。 */
  onReorderLayers?: (fromId: string, toId: string) => void;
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
    onReorderLayers, title = '文字图层', addDisabled, emptyHint
  } = props;
  const [dialog, setDialog] = useState<{ kind: 'create' | 'rename'; layerId?: string; from?: string } | null>(null);
  const [filter, setFilter] = useState(ALL_FILTER);
  const [filterMenu, setFilterMenu] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({});
  const [expandedBoxes, setExpandedBoxes] = useState<Set<string>>(() => new Set(selectedId ? [selectedId] : []));
  const [syncedId, setSyncedId] = useState<string | null>(null);
  const filterWrapRef = useRef<HTMLDivElement>(null);
  const syncTimer = useRef<number | null>(null);
  useEffect(() => () => { if (syncTimer.current !== null) window.clearTimeout(syncTimer.current); }, []);

  const selected = layers.find(layer => layer.id === selectedId) || null;
  const style = useMemo(() => (selected ? textStyleOf(selected) : null), [selected]);
  const ownerName = selected?.person || '';
  const siblingCount = ownerName ? layers.filter(layer => layer.person === ownerName).length : 0;

  // 按角色分组：同一角色的多个文字框放在一组；未归属角色的旧文字框单独放最后。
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

  const layersRef = useRef(layers);
  layersRef.current = layers;
  const filterRef = useRef(filter);
  filterRef.current = filter;

  // 画布 / 外面临时选中某个文本框：自动展开它、展开所属角色组；筛选藏了别的角色时回到「全部」。
  useEffect(() => {
    if (!selectedId) return;
    const layer = layersRef.current.find(item => item.id === selectedId);
    if (!layer) return;
    setExpandedBoxes(prev => (prev.has(selectedId) ? prev : new Set(prev).add(selectedId)));
    const key = layer.person || FREE_FILTER;
    setCollapsedGroups(prev => (prev[key] ? { ...prev, [key]: false } : prev));
    const currentFilter = filterRef.current;
    if (currentFilter !== ALL_FILTER && currentFilter !== FREE_FILTER && currentFilter !== key) setFilter(ALL_FILTER);
  }, [selectedId]);

  // 筛选的角色被删 / 改名后不存在了就回到「全部」。
  useEffect(() => {
    if (filter === ALL_FILTER || filter === FREE_FILTER) return;
    if (!people.some(person => person.name === filter) && !layers.some(layer => layer.person === filter)) setFilter(ALL_FILTER);
  }, [filter, people, layers]);

  // 「+ 添加筛选」小菜单：点外面收起。
  useEffect(() => {
    if (!filterMenu) return;
    const onDown = (event: PointerEvent) => {
      if (!filterWrapRef.current?.contains(event.target as Node)) setFilterMenu(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [filterMenu]);

  const filterOptions = useMemo(() => people.map(person => ({
    name: person.name,
    color: personColor(person.name),
    count: layers.filter(layer => layer.person === person.name).length
  })), [people, layers]);

  const visibleGroups = useMemo(() => {
    if (filter === ALL_FILTER) return groups;
    if (filter === FREE_FILTER) return groups.filter(group => !group.person);
    const found = groups.filter(group => group.person === filter);
    if (found.length) return found;
    // 选中的角色还没有文本框：给一个空组，里面能直接点「+ 文本框」。
    if (people.some(person => person.name === filter)) return [{ person: filter, items: [] as SceneText[] }];
    return [];
  }, [groups, filter, people]);

  const toggleGroup = (key: string) => setCollapsedGroups(prev => ({ ...prev, [key]: !prev[key] }));
  const toggleBox = (id: string) => setExpandedBoxes(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const syncStyle = (layer: SceneText) => {
    onPatchStyle(layer.id, textStyleOf(layer));
    setSyncedId(layer.id);
    if (syncTimer.current !== null) window.clearTimeout(syncTimer.current);
    syncTimer.current = window.setTimeout(() => setSyncedId(null), 1400);
  };
  const requestRemovePerson = async (name: string, count: number) => {
    const ok = await confirmAction({
      title: '删除角色',
      message: `删除角色「${name}」后，它名下的 ${count} 个文本框会保留在画面上（样式不回退），但不再归属这个角色。`,
      confirmText: '删除',
      danger: true
    });
    if (ok) onRemovePerson(name);
  };

  const submitPerson = (name: string) => {
    const next = name.trim();
    if (!next) return;
    if (dialog?.kind === 'rename' && dialog.from) {
      if (next !== dialog.from) onRenamePerson(dialog.from, next);
    } else if (dialog?.layerId) {
      onCreatePerson(next, dialog.layerId);
    } else {
      // 顶部「+ 新建角色」：建完直接给这个角色放第一个文本框，马上能打字。
      onCreatePerson(next);
      if (!addDisabled) onAdd(next);
    }
    setDialog(null);
  };

  const patchStyle = (patch: Partial<ComicTextStyle>) => {
    if (selected) onPatchStyle(selected.id, patch);
  };

  return <>
    <section className="comic-fields comic-text-layers">
      <div className="comic-section-title comic-text-title">
        <h2>{title} <span className="comic-text-count">({layers.length})</span></h2>
        <button type="button" className="ghost small" disabled={addDisabled}
          title="新建一个角色并加一个文本框（角色与发布者 / 评论者共用同一份人物库）"
          onClick={() => setDialog({ kind: 'create' })}><Plus size={13}/> 新建角色</button>
      </div>
      {!layers.length && emptyHint && <p className="comic-hint">{emptyHint}</p>}
      {(layers.length > 0 || people.length > 0) && <div className="comic-text-filters" role="group" aria-label="按角色筛选文字图层">
        <button type="button" className={`comic-text-filter${filter === ALL_FILTER ? ' is-on' : ''}`} aria-pressed={filter === ALL_FILTER}
          onClick={() => setFilter(ALL_FILTER)}>全部 <small>{layers.length}</small></button>
        {groups.filter(group => group.person).map(group => (
          <button type="button" key={group.person}
            className={`comic-text-filter${filter === group.person ? ' is-on' : ''}`} aria-pressed={filter === group.person}
            style={{ '--person-color': personColor(group.person) } as CSSProperties}
            onClick={() => setFilter(group.person)}>
            <span className="comic-text-dot" aria-hidden="true"/>{group.person} <small>{group.items.length}</small>
          </button>
        ))}
        {groups.some(group => !group.person) && (
          <button type="button" className={`comic-text-filter${filter === FREE_FILTER ? ' is-on' : ''}`}
            aria-pressed={filter === FREE_FILTER} onClick={() => setFilter(FREE_FILTER)}>
            未归属 <small>{layers.filter(layer => !layer.person).length}</small>
          </button>
        )}
        <div className="comic-text-filter-wrap" ref={filterWrapRef}>
          <button type="button" className="comic-text-filter-add" aria-expanded={filterMenu}
            title="按角色筛选：选一个角色" onClick={() => setFilterMenu(value => !value)}>
            <Plus size={12}/> 添加筛选
          </button>
          {filterMenu && <div className="comic-text-filter-menu" role="menu">
            {filterOptions.map(option => (
              <button type="button" key={option.name} role="menuitem" className={filter === option.name ? 'is-on' : ''}
                onClick={() => { setFilter(option.name); setFilterMenu(false); }}>
                <span className="comic-text-dot" style={{ background: option.color }} aria-hidden="true"/>
                <span>{option.name}</span><small>{option.count}</small>
              </button>
            ))}
            {!filterOptions.length && <p className="comic-hint">还没有角色，先新建一个。</p>}
            <button type="button" role="menuitem" className="comic-text-filter-new"
              onClick={() => { setFilterMenu(false); setDialog({ kind: 'create' }); }}>
              <Plus size={12}/> 新建角色…
            </button>
          </div>}
        </div>
      </div>}
      {visibleGroups.map(group => {
        const key = group.person || FREE_FILTER;
        return <TextGroupCard key={key} person={group.person} items={group.items} people={people}
          selectedId={selectedId} expanded={expandedBoxes} collapsed={!!collapsedGroups[key]}
          syncedId={syncedId} addDisabled={addDisabled} onReorderLayers={onReorderLayers}
          onToggleCollapsed={() => toggleGroup(key)} onToggleBox={toggleBox} onSelect={onSelect}
          onPatchLayer={onPatchLayer} onBindPerson={onBindPerson} onSyncStyle={syncStyle}
          onAdd={onAdd} onDuplicate={onDuplicate} onRemove={onRemove}
          onRename={name => setDialog({ kind: 'rename', from: name })}
          onRemovePerson={(name, count) => void requestRemovePerson(name, count)}
          onNewPerson={layerId => setDialog({ kind: 'create', layerId })}/>;
      })}
      {layers.length > 0 && visibleGroups.length === 0 && <p className="comic-hint">当前筛选下没有文字图层。</p>}
    </section>

    {selected && style && <>
      <section className="comic-fields">
        <div className="comic-section-title"><h2>字体与排版</h2></div>
        {ownerName && <p className="comic-hint">样式跟随角色「{ownerName}」：{siblingCount} 个文本框共用这一套，改一次全部同步。</p>}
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
      title={dialog?.kind === 'rename' ? '修改角色名称' : '新建角色'}
      fields={[{ name: 'name', label: '角色名称', required: true, placeholder: '例如：角色 A' }]}
      initial={{ name: dialog?.kind === 'rename' ? (dialog.from || '') : '' }}
      submitLabel={dialog?.kind === 'rename' ? '保存' : '创建'}
      hint={dialog?.kind === 'rename'
        ? '改名后，这个角色下的文本框跟着换名字，卡片与评论里的人物引用也一起换。'
        : dialog?.layerId
          ? '角色和发布者 / 评论者共用一份人物库；新建时会把当前文本框的样式（颜色、字号、描边、气泡…）保存到这个角色上，之后给它再加文本框都用同一套样式。'
          : '角色和发布者 / 评论者共用一份人物库；创建后直接加一个「台词 1」文本框，马上可以在画面上打字。'}
      onCancel={() => setDialog(null)}
      onSubmit={values => submitPerson(values.name || '')} />
  </>;
}

/** 一个角色组卡：头部（色点 / 名字 / 数量 / +文本框 / 折叠）+ 展开的文本框卡列表（可拖动排序与折叠）。 */
function TextGroupCard(props: {
  person: string;
  items: SceneText[];
  people: ComicPerson[];
  selectedId: string | null;
  expanded: Set<string>;
  collapsed: boolean;
  syncedId: string | null;
  addDisabled?: boolean;
  onReorderLayers?: (fromId: string, toId: string) => void;
  onToggleCollapsed: () => void;
  onToggleBox: (id: string) => void;
  onSelect: (id: string | null) => void;
  onPatchLayer: (id: string, patch: Partial<SceneText>) => void;
  onBindPerson: (id: string, person: string) => void;
  onSyncStyle: (layer: SceneText) => void;
  onAdd: (person?: string) => void;
  onDuplicate?: (id: string) => void;
  onRemove: (id: string) => void;
  onRename: (name: string) => void;
  onRemovePerson: (name: string, count: number) => void;
  onNewPerson: (layerId: string) => void;
}) {
  const {
    person, items, people, selectedId, expanded, collapsed, syncedId, addDisabled,
    onReorderLayers, onToggleCollapsed, onToggleBox, onSelect, onPatchLayer, onBindPerson,
    onSyncStyle, onAdd, onDuplicate, onRemove, onRename, onRemovePerson, onNewPerson
  } = props;
  const drag = useRowDrag<HTMLDivElement>((from, to) => {
    const fromId = items[from]?.id;
    const toId = items[to]?.id;
    if (fromId && toId) onReorderLayers?.(fromId, toId);
  }, undefined, { threshold: 5, axis: 'y' });
  const color = person ? personColor(person) : '#a8a29a';
  const label = person || '未归属角色';

  return <section className={`comic-text-group${collapsed ? ' is-collapsed' : ''}`}
    style={{ '--person-color': color } as CSSProperties}>
    <div className="comic-text-group-head">
      <button type="button" className="comic-text-group-toggle" aria-expanded={!collapsed}
        title={collapsed ? `展开「${label}」` : `收起「${label}」`} onClick={onToggleCollapsed}>
        <span className="comic-text-dot" aria-hidden="true"/>
        <span className="comic-text-group-name">{label}</span>
        <small>{items.length} 个文本框</small>
        {collapsed ? <ChevronDown size={13}/> : <ChevronUp size={13}/>}
      </button>
      <div className="comic-text-group-actions">
        <button type="button" className="ghost small" disabled={addDisabled}
          title={person ? `给「${person}」再加一个文本框（样式共用）` : '添加一个未归属角色的文本框'}
          onClick={() => onAdd(person)}><Plus size={12}/> 文本框</button>
        {person && <>
          <button type="button" className="ghost small comic-text-person-tool" title="修改角色名称" aria-label={`修改${person}名称`}
            onClick={() => onRename(person)}><Pencil size={12}/></button>
          <button type="button" className="ghost small comic-text-person-tool" title="删除这个角色" aria-label={`删除角色${person}`}
            onClick={() => onRemovePerson(person, items.length)}><Trash2 size={12}/></button>
        </>}
      </div>
    </div>
    {!collapsed && <div className="comic-text-group-body" ref={drag.listRef}>
      {!items.length && <p className="comic-hint">这个角色还没有文本框，点右上「+ 文本框」添加。</p>}
      {items.map((layer, localIndex) => {
        const open = expanded.has(layer.id);
        const preview = layer.text.replace(/\s+/g, ' ').trim();
        const isSelected = selectedId === layer.id;
        return <article key={layer.id}
          className={`comic-text-edit${isSelected ? ' is-selected' : ''}${open ? ' is-open' : ' is-folded'}`}
          {...drag.rowProps(localIndex)}
          onFocusCapture={() => onSelect(layer.id)}>
          <div className="comic-text-edit-head">
            {onReorderLayers && <RowDragHandle drag={drag} index={localIndex} label={`拖动台词 ${localIndex + 1} 调整顺序`}/>}
            <button type="button" className="comic-text-edit-title" aria-expanded={open}
              title={open ? `台词 ${localIndex + 1}` : `展开台词 ${localIndex + 1}`}
              onClick={() => { onSelect(layer.id); if (!open) onToggleBox(layer.id); }}>
              <b>台词 {localIndex + 1}</b>
              {!open && <span className="comic-text-preview">{preview || '（空）'}</span>}
            </button>
            {open && <>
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
                  const alignLabel = key === 'left' ? '左对齐' : key === 'center' ? '居中' : key === 'right' ? '右对齐' : '两端对齐';
                  return <button type="button" key={key} className={`ghost small${active ? ' is-on' : ''}`}
                    aria-pressed={active} aria-label={`文字${alignLabel}`} title={alignLabel}
                    onClick={() => onPatchLayer(layer.id, { align: key })}><Icon size={13}/></button>;
                })}
              </span>
            </>}
            <span className="comic-text-actions">
              {onDuplicate && <button type="button" className="ghost small" aria-label="复制文字图层" title="复制这个文本框"
                onClick={() => onDuplicate(layer.id)}><Copy size={13}/></button>}
              <button type="button" className="ghost small" aria-label="删除文字图层" title="删除这个文本框"
                onClick={() => onRemove(layer.id)}><Trash2 size={13}/></button>
              <button type="button" className="ghost small" aria-label={open ? `收起台词 ${localIndex + 1}` : `展开台词 ${localIndex + 1}`}
                aria-expanded={open} title={open ? '收起' : '展开编辑'}
                onClick={() => { if (!open) onSelect(layer.id); onToggleBox(layer.id); }}>
                {open ? <ChevronUp size={13}/> : <ChevronDown size={13}/>}
              </button>
            </span>
          </div>
          {open && <>
            <FreeTextarea className="comic-text-input" rows={3} value={layer.text} aria-label="图片文字"
              storageKey={`comic-text-layer-${layer.id}`} minHeight={72}
              onFocus={() => onSelect(layer.id)} onChange={value => onPatchLayer(layer.id, { text: value })}/>
            <div className="comic-text-tail">
              {person ? <button type="button" className={`comic-text-sync${syncedId === layer.id ? ' is-done' : ''}`}
                title={`把当前文本框的样式同步到「${person}」全部 ${items.length} 个文本框`}
                onClick={() => onSyncStyle(layer)}>
                <RefreshCw size={12}/> {syncedId === layer.id ? `已同步到「${person}」` : `同步样式到「${person}」全部 ${items.length} 个文本框`}
              </button> : <span className="comic-text-sync-note">未归属角色：样式只作用于这个文本框</span>}
              <label className="comic-text-person">角色
                <select value={layer.person || ''} aria-label="这个文本框归属的角色"
                  onChange={event => {
                    const value = event.target.value;
                    if (value === '__new') { onNewPerson(layer.id); return; }
                    onBindPerson(layer.id, value);
                  }}>
                  <option value="">未归属</option>
                  {people.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
                  <option value="__new">＋ 新建角色…</option>
                </select>
              </label>
            </div>
          </>}
        </article>;
      })}
    </div>}
  </section>;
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
