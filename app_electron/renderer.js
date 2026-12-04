const api = window.artistApp;
const $ = s => document.querySelector(s);
const FOLDERS_KEY = 'artist-string-manager.sidebar.v1';
// 「整串」是最高层结构：每次粘贴的完整提示词都作为一个整串记录留档，其它分类都是它解析出来的下游结果。
const TOP_GROUPS = ['整合串'];
const HISTORY_GROUP = '__combo_history__';
const state = {
  groups: {}, sections: [], current: null, items: [], history: [], cards: [], filtered: [],
  thumbs: new Map(), toastTimer: null, listCollapsed: false, folders: new Set(),
  hoveredThumb: null, lastPointer: null, virtualKey: null, comboDragFrom: null,
  dict: { loaded: false, count: 0, source: '', fileName: '', importedAt: '' },
  dictAutoTried: false,
  layout: { side: 230, combo: 420, comboCollapsed: true },
  module: 'library',
  gen: { settings: null, options: null, history: [], busy: false },
  selecting: false, selected: new Set(), undo: [], groupDragFrom: null, tagDragFrom: null, usesTimer: null,
  lastRetranslate: null
};
const SORT_MODES = ['asc', 'desc', 'uses', 'fav'];
const SORT_ALIAS = { manual: 'asc', name_asc: 'asc', name_desc: 'desc', weight_asc: 'asc', weight_desc: 'desc', shuffle: 'asc' };
function normalizeSort(mode) { return SORT_MODES.includes(mode) ? mode : (SORT_ALIAS[mode] || 'asc'); }
function tagUses(tag) { const n = Number(tag && tag.uses); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; }

function esc(s = '') { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function num(v) { const n = Number(v ?? 1); return Number.isFinite(n) ? (Math.round(n * 100) / 100).toString() : '1'; }
// 与 prompt-parser 的 normalizeTextKey 一致：大小写、下划线、多余空格都不算差异。
function normKey(text) { return String(text || '').trim().toLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' '); }
// 段落标记（<画风> / ＜画师＞）不是 tag，渲染层再兜一层过滤。
const SECTION_MARKER_TEXT = /^[<＜〈]\s*[^<>＜＞〈〉]{1,24}\s*[>＞〉]$/;
function isSectionMarkerText(text) { return SECTION_MARKER_TEXT.test(String(text || '').trim()); }
function announce(s) { const t = $('#toast'); t.textContent = s; t.classList.add('show'); clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => t.classList.remove('show'), 2800); }

// 按分类着色：颜色跟着词条所在的分类走（左侧分组就是分类），和参考项目的「Tag 按分类变色」等价。
const CAT_CLASS = {
  '画师': 'artist', '画师/2D': 'artist', '画师/油画': 'artist',
  '画质': 'quality', '画风': 'style', '肌肤与材质': 'material', '光影': 'light', '色彩': 'color',
  '人物与角色': 'character', '动作与姿势': 'action', '服装': 'clothing', '表情': 'expression',
  '背景': 'background', '构图与镜头': 'composition', '其他': 'other', '整合串': 'merge'
};
function catClass(group) { return `cat-${CAT_CLASS[group] || 'other'}`; }
const DICT_URL = 'https://cdn.jsdelivr.net/gh/LBEILC/NovelAIPromptStudio@main/electron/data/dso-dictionary.json';
function dictStatusText() {
  const d = state.dict || {};
  if (d.loaded) return `已载入 ${Number(d.count || 0).toLocaleString('en-US')} 条${d.fileName ? ` · ${d.fileName}` : ''}${d.importedAt ? ` · ${d.importedAt}` : ''}`;
  return '还没有载入词典。导入 dso-dictionary.json（约 5.2 万条，2 MB）后，导入解析、中文补全和翻译都会用它。';
}

// 有前后缀的分类（画师串）按 权重+前缀+词条+后缀 输出；其余分类输出合法 NAI 权重语法 0.8::词条::，负数权重同样保留。
// 画师词条只存名字本身：分组前缀没带 artist: 时统一补上，避免复制出去缺前缀。
function format(group, tag) {
  const g = state.groups[group] || {};
  const p = (g.prefix || '').replaceAll('：', ':'), s = (g.suffix || '').replaceAll('：', ':'), w = num(tag.weight);
  let text = tag.text || '';
  if (isArtistGroup(group) && !/artist/i.test(p) && !/^\s*artist\s*[:：]/i.test(text)) text = `artist:${text}`;
  if (p || s) return `${w}${p}${text}${s}`;
  return Number(tag.weight ?? 1) === 1 ? text : `${w}::${text}::`;
}
function groupLayout(name) { return state.groups[name]?.layout === 'compact' ? 'compact' : 'cards'; }
function isParentGroup(name) { return Object.keys(state.groups).some(k => state.groups[k].parent === name); }
function categoryOptions() {
  return Object.entries(state.groups)
    .filter(([name]) => name !== '整合串' && !isParentGroup(name))
    .map(([name]) => ({ key: name, label: groupLabel(name) }));
}
function serialize() { return JSON.parse(JSON.stringify(state.groups)); }
async function persist(options = {}) {
  try { await api.save(serialize()); } catch (e) { announce(`保存失败：${e.message}`); }
  // 已经先本地渲染过的操作用 render:false，避免重复重绘造成卡顿。
  if (options.render !== false) { refreshGroups(); renderCards(true); renderCombo(); }
}
function currentGroup() { return state.groups[state.current]; }
function matches(t, q) { return [t.text, t.display_name, t.link, t.note, ...(t.labels || [])].some(v => String(v || '').toLocaleLowerCase().includes(q)); }
function allTags() { return Object.entries(state.groups).flatMap(([g, d]) => (d.tags || []).map(tag => ({ group: g, tag }))); }
function clearThumbCache(...folders) { for (const folder of folders) if (folder) for (const key of state.thumbs.keys()) if (key === folder || key.startsWith(`${folder}\n`)) state.thumbs.delete(key); }
function firstImageCached(folder, preferred = '') { if (!folder) return Promise.resolve(null); const key = `${folder}\n${preferred}`; if (!state.thumbs.has(key)) { const request = api.firstImage(folder, preferred).catch(() => { state.thumbs.delete(key); return null; }); state.thumbs.set(key, request); } return state.thumbs.get(key); }
async function importImagesForTag(group, tag, files = null, notify = false) { const selected = files ?? await api.pickImages(true); if (!selected.length) return null; const result = await api.importImages(group, tag, selected); clearThumbCache(tag.folder, result.folder); tag.folder = result.folder; await persist(); if (notify) announce(`已导入 ${result.count} 张图片`); return result; }
function groupLabel(name) { return state.groups[name]?.label || name; }
function groupTotal(name, seen = new Set()) {
  const g = state.groups[name];
  if (!g || seen.has(name)) return 0;
  seen.add(name);
  let total = (g.tags || []).length;
  for (const [key, child] of Object.entries(state.groups)) if (child.parent === name) total += groupTotal(key, seen);
  return total;
}
function pickCurrent() {
  if (state.groups['整合串']) return '整合串';
  const keys = Object.keys(state.groups);
  return keys.find(k => (state.groups[k].tags || []).length) || keys.find(k => !isParentGroup(k)) || keys[0] || null;
}
// 父分类（如「画师」）选中时聚合自身与所有后代词条，避免父节点看起来是空的。
function currentItems() {
  const name = state.current, g = state.groups[name];
  if (!g) return [];
  const list = (g.tags || []).map(tag => ({ group: name, tag }));
  const walk = parent => {
    for (const [key, child] of Object.entries(state.groups)) {
      if (child.parent !== parent || key === parent) continue;
      for (const tag of child.tags || []) list.push({ group: key, tag });
      walk(key);
    }
  };
  walk(name);
  return list;
}
function hasChildren(name) { return Object.keys(state.groups).some(k => state.groups[k].parent === name); }
function currentHasChildren() { return hasChildren(state.current); }

// 「粘贴」不是一个动作：入口决定样式。整串永远可粘（归档 + 解析）；当前分组是画师就按画师串粘，
// 是别的分类就按质量词粘——整段直接进当前分组，不再自动分类。
const PASTE_MODE_LABEL = { merge: '粘贴整串', artist: '粘贴画师串', tag: '粘贴质量词' };
const IMPORT_MODES = [
  ['merge', '整串', '按顶层逗号/换行拆开，逐条自动分类，识别不了的留给你确认；可以只留档不解析。'],
  ['artist', '画师', '整段都当画师名：自动去掉 artist: 前缀、保留权重，按目标分组的「权重+前缀+名字+后缀」格式输出。'],
  ['tag', '质量词', '整段都当词条：保留权重，直接进入目标分组，不再自动分类。']
];
function isArtistGroup(name) {
  const g = state.groups[name];
  if (!g) return false;
  return String(name).startsWith('画师') || /artist/i.test(g.prefix || '') || /artist/i.test(g.suffix || '');
}
function pasteModeFor(name = state.current) {
  if (!name || name === '整合串') return 'merge';
  if (isArtistGroup(name)) return 'artist';
  if (hasChildren(name)) return 'merge';
  return 'tag';
}
function groupTargetOptions(kind) {
  return Object.entries(state.groups)
    .filter(([n]) => n !== '整合串' && !hasChildren(n) && (kind === 'artist' ? isArtistGroup(n) : !isArtistGroup(n)))
    .map(([n]) => ({ key: n, label: groupLabel(n) }));
}
function defaultTargetFor(mode, current = state.current) {
  if (mode === 'merge') return '';
  const list = groupTargetOptions(mode);
  return list.some(o => o.key === current) ? current : (list[0]?.key || '');
}
function withTargetOptions(opts, target) {
  return target && !opts.some(o => o.key === target) ? [...opts, { key: target, label: groupLabel(target) }] : opts;
}

function loadSidebarState() {
  try {
    const raw = JSON.parse(localStorage.getItem(FOLDERS_KEY) || 'null');
    if (raw && Array.isArray(raw.expanded)) state.folders = new Set(raw.expanded);
    if (raw && typeof raw.listCollapsed === 'boolean') state.listCollapsed = raw.listCollapsed;
  } catch {}
}
function saveSidebarState() {
  try { localStorage.setItem(FOLDERS_KEY, JSON.stringify({ expanded: [...state.folders], listCollapsed: state.listCollapsed })); } catch {}
}

// ===== 布局：左右两栏都能拖宽，右侧组合面板能收起，全部记在 localStorage =====
const LAYOUT_KEY = 'artist-string-manager.layout.v2';
function loadLayout() {
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null');
    if (raw) state.layout = {
      side: Math.min(360, Math.max(170, Number(raw.side) || 230)),
      combo: Math.min(760, Math.max(280, Number(raw.combo) || 420)),
      comboCollapsed: Boolean(raw.comboCollapsed)
    };
  } catch {}
}
function saveLayout() { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(state.layout)); } catch {} }
function applyLayout() {
  const style = document.documentElement.style;
  style.setProperty('--side-w', `${state.layout.side}px`);
  style.setProperty('--combo-w', `${state.layout.combo}px`);
  $('.app-shell').classList.toggle('combo-collapsed', state.layout.comboCollapsed);
  const toggle = $('#combo-toggle');
  toggle.textContent = state.layout.comboCollapsed ? '⟨' : '⟩';
  toggle.title = state.layout.comboCollapsed ? '展开组合面板' : '收起组合面板';
}
function setComboCollapsed(collapsed) {
  state.layout.comboCollapsed = collapsed;
  saveLayout(); applyLayout(); renderCards(true);
}
// 拖分隔条改宽度；松手才落盘，拖动过程中只改 CSS 变量，避免频繁重排。
function setupResizers() {
  document.querySelectorAll('.split-handle').forEach(handle => {
    handle.addEventListener('pointerdown', event => {
      if (state.layout.comboCollapsed && handle.dataset.side === 'combo') return;
      event.preventDefault();
      const shell = $('.app-shell');
      const startX = event.clientX;
      const target = handle.dataset.side === 'side' ? shell.querySelector('.sidebar') : shell.querySelector('.combo-panel');
      const startWidth = target.getBoundingClientRect().width;
      const min = handle.dataset.side === 'side' ? 170 : 280;
      const max = handle.dataset.side === 'side' ? 360 : 760;
      handle.classList.add('active');
      const move = e => {
        const dx = e.clientX - startX;
        const next = Math.round(Math.min(max, Math.max(min, startWidth + (handle.dataset.side === 'side' ? dx : -dx))));
        if (handle.dataset.side === 'side') state.layout.side = next; else state.layout.combo = next;
        document.documentElement.style.setProperty(handle.dataset.side === 'side' ? '--side-w' : '--combo-w', `${next}px`);
      };
      const up = () => {
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', up);
        handle.classList.remove('active');
        state.layout.side = Math.round(shell.querySelector('.sidebar').getBoundingClientRect().width) || state.layout.side;
        state.layout.combo = Math.round(shell.querySelector('.combo-panel').getBoundingClientRect().width) || state.layout.combo;
        saveLayout(); renderCards(true);
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', up);
    });
  });
}
function topLevelGroups() {
  return Object.keys(state.groups).filter(name => {
    const group = state.groups[name];
    if (!group || TOP_GROUPS.includes(name)) return false;
    if (name === group.parent) return false;
    return !group.parent || !state.groups[group.parent];
  });
}
// 目录是可自定义实体（state.sections）。分组归属存在 group.section，不再靠名字猜。
function sectionLabel(key) { return state.sections.find(s => s.key === key)?.label || key || '未归档'; }
// 沿 parent 链找到顶级根，返回其归属目录 key（子分组的归属跟着根走）。
function rootSectionOf(name) {
  let current = name, guard = 0;
  while (state.groups[current]?.parent && guard++ < 30) current = state.groups[current].parent;
  return state.groups[current]?.section || '';
}
// 完整分组路径，如「画师 / 2D」，用于搜索结果显示词条到底在哪。
function groupFullPath(name) {
  const parts = [];
  let current = name, guard = 0;
  while (current && state.groups[current] && guard++ < 30) { parts.unshift(groupLabel(current)); current = state.groups[current].parent; }
  const section = rootSectionOf(name);
  if (section) parts.unshift(sectionLabel(section));
  return parts.join(' / ') || groupLabel(name);
}
// 没有归属的顶级分组：作为独立根行显示在目录之后，不再塞进任何一个目录。
function unsectionedGroups() {
  return topLevelGroups().filter(name => !state.groups[name]?.section || !state.sections.some(s => s.key === state.groups[name].section));
}
function groupRow(name, depth = 0) {
  const children = Object.keys(state.groups)
    .filter(key => state.groups[key]?.parent === name && key !== name)
    .map(key => groupRow(key, depth + 1));
  return { name, label: groupLabel(name), count: groupTotal(name), children, depth };
}
const UNSECTIONED_KEY = '__unsectioned__';
// 目录行按 group.section 过滤顶级根，再按 parent 递归展开子级。
// 这样分组归属是数据、可随时改，新建分组选了目录就一定进去，不需要动代码。
function folderRows(sectionKey) {
  const roots = sectionKey === UNSECTIONED_KEY
    ? unsectionedGroups()
    : state.sections.some(s => s.key === sectionKey)
      ? topLevelGroups().filter(name => state.groups[name]?.section === sectionKey)
      : [];
  if (sectionKey !== UNSECTIONED_KEY && !state.sections.some(s => s.key === sectionKey)) return [];
  const rows = [];
  for (const name of roots) {
    const children = Object.keys(state.groups).filter(key => state.groups[key]?.parent === name && key !== name);
    // 与目录同名的分类直接展开子分类，不再多一层同名行（如「画师」目录下直接列 2D/油画）。
    if (children.length && name === sectionKey) rows.push(...children.map(key => groupRow(key)));
    else rows.push(groupRow(name));
  }
  return rows;
}
function folderCount(sectionKey) { return folderRows(sectionKey).reduce((n, row) => n + row.count, 0); }

function isDescendantGroup(name, ancestor) {
  let current = state.groups[name], guard = 0;
  while (current?.parent && guard++ < 20) {
    if (current.parent === ancestor) return true;
    current = state.groups[current.parent];
  }
  return false;
}
// 拖拽分组：拖到另一个分组上 = 变成它的子分组；拖到空白处 = 移到顶级。
function syncGroupKeys(keys) {
  for (const key of keys) {
    const group = state.groups[key];
    if (!group) continue;
    if (key.includes('/')) {
      group.parent = key.slice(0, key.lastIndexOf('/'));
      group.label = key.slice(key.lastIndexOf('/') + 1);
    } else {
      delete group.parent;
      delete group.label;
    }
  }
}
async function moveGroupTo(source, target) {
  if (!source || !state.groups[source]) return;
  if (target && (target === source || isDescendantGroup(target, source))) return announce('不能移动到自己的子分组里');
  const label = source.split('/').pop() || groupLabel(source);
  const newKey = target ? `${target}/${label}` : label;
  if (newKey === source) return;
  if (state.groups[newKey] && !newKey.startsWith(`${source}/`)) return announce(`目标下已经有「${label}」`);
  // 连同子分组一起改 key，避免出现 2D/2D/油画 这类拼接坏键。
  const renames = new Map([[source, newKey]]);
  const prefix = `${source}/`;
  for (const key of Object.keys(state.groups)) if (key.startsWith(prefix)) renames.set(key, newKey + key.slice(source.length));
  const moved = [];
  for (const [from, to] of renames) {
    const group = state.groups[from];
    if (!group) continue;
    delete state.groups[from];
    state.groups[to] = group;
    moved.push([from, to]);
  }
  syncGroupKeys(moved.map(([, to]) => to));
  state.items = state.items.map(item => { const next = renames.get(item.group); return next ? { ...item, group: next } : item; });
  state.current = newKey;
  if (target) expandGroupPath(newKey);
  await persist();
  pushUndo(`移动分组「${label}」`, async () => {
    for (const [from, to] of [...moved].reverse()) {
      const group = state.groups[to];
      if (!group) continue;
      delete state.groups[to];
      state.groups[from] = group;
    }
    syncGroupKeys(moved.map(([from]) => from));
    const reverse = new Map(moved.map(([from, to]) => [to, from]));
    state.items = state.items.map(item => { const next = reverse.get(item.group); return next ? { ...item, group: next } : item; });
    state.current = source;
    await persist();
  });
  announce(`已把「${label}」移到${target ? `「${groupLabel(target)}」下` : '顶级'}`);
}
function bindGroupDrag(element, name) {
  element.draggable = true;
  element.ondragstart = event => {
    state.groupDragFrom = name;
    event.dataTransfer.effectAllowed = 'move';
    try { event.dataTransfer.setData('text/plain', name); } catch {}
  };
  element.ondragend = () => {
    state.groupDragFrom = null;
    document.querySelectorAll('.drop-target').forEach(node => node.classList.remove('drop-target'));
  };
  element.ondragover = event => {
    if (state.tagDragFrom) {
      if (state.tagDragFrom.group === name) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      element.classList.add('drop-target');
      return;
    }
    if (!state.groupDragFrom || state.groupDragFrom === name) return;
    if (isDescendantGroup(name, state.groupDragFrom)) return;
    event.preventDefault();
    element.classList.add('drop-target');
  };
  element.ondragleave = () => element.classList.remove('drop-target');
  element.ondrop = async event => {
    event.preventDefault();
    event.stopPropagation();
    element.classList.remove('drop-target');
    if (state.tagDragFrom) {
      const source = state.tagDragFrom;
      state.tagDragFrom = null;
      if (source.group !== name) await moveEntriesToGroup([{ group: source.group, tag: source.tag }], name);
      return;
    }
    await moveGroupTo(state.groupDragFrom, name);
  };
}
function refreshGroups() {
  const nav = $('#group-list');
  nav.innerHTML = '';
  nav.hidden = state.listCollapsed;
  nav.ondragover = event => { if (state.groupDragFrom) event.preventDefault(); };
  nav.ondrop = async event => { if (!state.groupDragFrom) return; event.preventDefault(); await moveGroupTo(state.groupDragFrom, null); };
  nav.oncontextmenu = event => {
    if (event.target.closest('.group-item, .group-folder, .group-row')) return;
    groupContextMenu(event, null);
  };
  $('#groups-toggle').textContent = state.listCollapsed ? '›' : '⌄';
  $('#groups-toggle').title = state.listCollapsed ? '展开分组列表' : '收起分组列表';
  $('#groups-expand-all').textContent = state.folders.size ? '▾' : '▸';
  $('#groups-expand-all').title = state.folders.size ? '全部折叠' : '全部展开';
  if (!state.listCollapsed) {
    const topGroup = TOP_GROUPS.find(name => state.groups[name]);
    if (topGroup) {
      const caption = document.createElement('div');
      caption.className = 'side-subtitle';
      caption.textContent = '最高层 · 整串总览';
      nav.append(caption);
      const item = document.createElement('button');
      item.className = `group-item top-item ${topGroup === state.current ? 'selected' : ''}`;
      item.innerHTML = `<span class="group-name">📦 整串与导入时间线</span><span class="group-count">${groupTotal(topGroup)}</span>`;
      item.onclick = () => selectGroup(topGroup);
      nav.append(item);
      const subCaption = document.createElement('div');
      subCaption.className = 'side-subtitle';
      subCaption.textContent = '下层 · 拆解分类词库（折叠）';
      nav.append(subCaption);
    }
    const addGroupRow = (row, depth = 0) => {
      const hasChildren = row.children.length > 0;
      const groupOpen = state.folders.has(`group:${row.name}`);
      const line = document.createElement('div');
      line.className = 'group-row';
      line.dataset.depth = String(depth);
      line.style.setProperty('--row-depth', String(depth));
      const arrow = document.createElement('button');
      arrow.className = `row-arrow ${hasChildren ? '' : 'empty'}`;
      arrow.textContent = hasChildren ? (groupOpen ? '▾' : '▸') : '';
      if (hasChildren) arrow.onclick = e => { e.stopPropagation(); const id = `group:${row.name}`; if (state.folders.has(id)) state.folders.delete(id); else state.folders.add(id); saveSidebarState(); refreshGroups(); };
      const item = document.createElement('button');
      item.className = `group-item ${row.name === state.current ? 'selected' : ''}`;
      item.innerHTML = `<span class="group-name">${esc(row.label)}</span><span class="group-count">${row.count}</span>`;
      item.onclick = () => selectGroup(row.name);
      item.oncontextmenu = event => groupContextMenu(event, row.name);
      bindGroupDrag(item, row.name);
      line.append(arrow, item);
      nav.append(line);
      if (hasChildren && groupOpen) for (const child of row.children) addGroupRow(child, depth + 1);
    };
    const addFolder = (key, label) => {
      const rows = folderRows(key);
      const open = state.folders.has(`folder:${key}`);
      const folder = document.createElement('button');
      folder.className = `group-folder ${open ? 'open' : ''}`;
      folder.innerHTML = `<span class="arrow">${open ? '▾' : '▸'}</span><span class="folder-label">${esc(label)}</span><span class="folder-count">${folderCount(key)}</span>`;
      folder.onclick = () => { const id = `folder:${key}`; if (state.folders.has(id)) state.folders.delete(id); else state.folders.add(id); saveSidebarState(); refreshGroups(); };
      folder.oncontextmenu = event => groupContextMenu(event, state.groups[key] ? key : null);
      // 目录是实体：把分组拖到目录标题上归入该目录；词条拖到同名分组上则移进去。
      folder.title = `拖动分组到这里，归入「${label}」目录`;
      folder.ondragover = event => {
        if (state.tagDragFrom) {
          if (!state.groups[key] || state.tagDragFrom.group === key) return;
          event.preventDefault(); event.dataTransfer.dropEffect = 'move'; folder.classList.add('drop-target');
          return;
        }
        if (!state.groupDragFrom || state.groups[state.groupDragFrom]?.parent) return;
        if (state.groups[state.groupDragFrom]?.section === key) return;
        event.preventDefault(); event.dataTransfer.dropEffect = 'move'; folder.classList.add('drop-target');
      };
      folder.ondragleave = () => folder.classList.remove('drop-target');
      folder.ondrop = async event => {
        folder.classList.remove('drop-target');
        if (state.tagDragFrom) {
          event.preventDefault(); event.stopPropagation();
          const source = state.tagDragFrom;
          state.tagDragFrom = null;
          if (state.groups[key] && source.group !== key) await moveEntriesToGroup([{ group: source.group, tag: source.tag }], key);
          return;
        }
        if (!state.groupDragFrom) return;
        event.preventDefault(); event.stopPropagation();
        const name = state.groupDragFrom;
        state.groupDragFrom = null;
        await assignGroupToSection(name, key);
      };
      nav.append(folder);
      if (!open) return;
      for (const row of rows) addGroupRow(row);
    };
    for (const section of state.sections) addFolder(section.key, section.label);
    // 没有归属的顶级分组按真实层级平铺在列表底部，不再塞进任何目录。
    for (const name of unsectionedGroups()) addGroupRow(groupRow(name));
  }
  const g = currentGroup();
  $('#group-title').textContent = state.current ? groupLabel(state.current) : '还没有分组';
  if (!g) $('#group-subtitle').textContent = '点击左下角「新建分类」开始';
  else if (state.current === '整合串') $('#group-subtitle').textContent = '最高层：每次粘贴的完整原文都留档在这里；点卡片「块视图」可按分类调块、调权重、再复制或存档。';
  else if (currentHasChildren()) $('#group-subtitle').textContent = `父分类：聚合显示子分类词条（共 ${groupTotal(state.current)} 条）；新增词条请先选择子分类`;
  else if (!g.parent && !g.section) $('#group-subtitle').textContent = `独立顶级分类：右键可「更改归属目录」，或拖到目录标题上归入。前缀 "${g.prefix || ''}"    后缀 "${g.suffix || ''}"`;
  else $('#group-subtitle').textContent = `前缀 "${g.prefix || ''}"    后缀 "${g.suffix || ''}"    输出示例：1.0${g.prefix || ''}画师串${g.suffix || ''}`;
  $('#sort').value = normalizeSort(g?.sort_mode);
  const aggregate = currentHasChildren();
  for (const id of ['edit-group', 'delete-group']) $('#' + id).disabled = !g;
  refreshPasteButtons();
}
// 工具栏主按钮跟着「当前分组」变：整合串→粘贴整串，画师→粘贴画师串，其他分类→粘贴质量词。
function refreshPasteButtons() {
  const mode = pasteModeFor();
  const primary = $('#paste-prompt');
  primary.textContent = PASTE_MODE_LABEL[mode];
  primary.title = mode === 'merge'
    ? '从剪贴板读取整串提示词，先匹配库内词条（可加入组合或转入库）；剪贴板为空时打开手动输入 (Ctrl+Shift+V)'
    : `从剪贴板读取${mode === 'artist' ? '画师串' : '质量词'}，先匹配库内${mode === 'artist' ? '画师' : '词条'}（可加入组合或转入库）；剪贴板为空时打开手动输入 (Ctrl+Shift+V)`;
}
function selectGroup(name) { state.current = name; $('#search').value = ''; refreshGroups(); renderCards(true); }
function currentSortMode() { return normalizeSort(currentGroup()?.sort_mode); }
function sortCards(items) {
  const mode = currentSortMode();
  const copy = [...items];
  const nameOf = item => String(item.tag.display_name || item.tag.text || '').toLocaleLowerCase();
  const byName = (a, b) => nameOf(a).localeCompare(nameOf(b), 'zh-Hans-CN');
  const byUses = (a, b) => tagUses(b.tag) - tagUses(a.tag);
  if (mode === 'desc') copy.sort((a, b) => byName(b, a));
  else if (mode === 'uses') copy.sort((a, b) => byUses(a, b) || byName(a, b));
  else if (mode === 'fav') {
    // 「我的偏好」只看收藏；收藏内按使用次数、再按名称。
    const favs = copy.filter(item => Boolean(item.tag.favorite));
    favs.sort((a, b) => byUses(a, b) || byName(a, b));
    return favs;
  } else copy.sort(byName);
  return copy;
}
function hash(s) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0).toString(16); }
function rowMetrics(mode) {
  const width = ($('#cards-viewport')?.clientWidth || 900) - 24;
  if (mode === 'compact') return { cols: Math.max(1, Math.min(6, Math.floor(width / 250))), height: 46 };
  return { cols: matchMedia('(max-width: 760px)').matches ? 1 : 2, height: 134 };
}
function renderCards(force = false) {
  const q = $('#search').value.trim().toLocaleLowerCase();
  const favOnly = currentSortMode() === 'fav';
  const sections = q
    ? [
        ...Object.entries(state.groups).map(([group, data]) => ({ group, items: (data.tags || []).filter(tag => matches(tag, q) && (!favOnly || tag.favorite)).map(tag => ({ group, tag })) })).filter(section => section.items.length),
        // 统一搜索：保存的组合记录（整串留档本身是普通词条，已在上面覆盖）。
        ...(state.history?.length ? [{ group: HISTORY_GROUP, items: state.history.filter(h => {
          const hay = `${h.title || ''} ${h.text || ''} ${h.created || ''}`.toLocaleLowerCase();
          return hay.includes(q);
        }).map(h => ({ group: HISTORY_GROUP, history: h })) }] : []).filter(section => section.items.length)
      ]
    : [{ group: state.current, items: state.current ? sortCards(currentItems()) : [] }];
  const total = sections.reduce((n, s) => n + s.items.length, 0);
  state.filtered = sections.flatMap(s => s.items).filter(item => item.tag);
  $('#count').textContent = q ? `${total} 条 · 全部分组` : `${total} 条`;
  const rows = [];
  for (const section of sections) {
    const isHistory = section.group === HISTORY_GROUP;
    const mode = isHistory ? 'history' : groupLayout(section.group), metrics = isHistory ? { cols: 1, height: 84 } : rowMetrics(mode);
    if (q) rows.push({ type: 'heading', group: section.group, count: section.items.length, height: 32 });
    for (let i = 0; i < section.items.length; i += metrics.cols) rows.push({ type: mode, items: section.items.slice(i, i + metrics.cols), height: metrics.height, cols: metrics.cols });
  }
  const view = $('#cards-viewport'), spacer = $('#cards-spacer'), grid = $('#cards-grid');
  if (!total) {
    spacer.style.setProperty('--spacer-h', '64px'); grid.innerHTML = '';
    const hint = document.createElement('div');
    hint.className = 'empty-hint';
    hint.textContent = q ? '没有匹配的词条' : (favOnly ? '还没有收藏。点卡片左上角的 ☆ 收藏，或右键词条 → ☆ 收藏。' : '该分类还没有词条。点「导入提示词」粘贴一整段 NAI5 提示词试试。');
    grid.append(hint); state.virtualKey = null; return;
  }
  const offsets = [0]; for (const row of rows) offsets.push(offsets[offsets.length - 1] + row.height);
  spacer.style.setProperty('--spacer-h', `${offsets[offsets.length - 1] + 20}px`);
  const findRow = y => { let lo = 0, hi = rows.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (offsets[mid + 1] < y) lo = mid + 1; else hi = mid; } return lo; };
  const first = rows.length ? findRow(view.scrollTop) : 0, last = rows.length ? findRow(view.scrollTop + view.clientHeight) : 0;
  const start = Math.max(0, first - 3), end = Math.min(rows.length, last + 4);
  const key = `${state.current}:${q}:${view.clientWidth}:${start}:${end}:${total}`;
  if (!force && state.virtualKey === key) return;
  state.virtualKey = key; if (state.hoveredThumb) hidePreview(); grid.innerHTML = '';
  for (let row = start; row < end; row++) {
    const entry = rows[row], top = offsets[row] + 10;
    if (entry.type === 'heading') {
      const heading = document.createElement(entry.group === HISTORY_GROUP || !state.groups[entry.group] ? 'div' : 'button');
      heading.className = 'group-heading'; heading.style.setProperty('--top', `${top}px`);
      const isHistory = entry.group === HISTORY_GROUP;
      heading.textContent = `${isHistory ? '组合记录' : (q ? groupFullPath(entry.group) : groupLabel(entry.group))}（${entry.count}）${!isHistory && q && state.groups[entry.group] ? '  ↗' : ''}`;
      if (heading.tagName === 'BUTTON') {
        heading.title = '点击跳转到该分组';
        heading.onclick = () => { $('#search').value = ''; selectGroup(entry.group); };
      }
      grid.append(heading); continue;
    }
    const line = document.createElement('div');
    line.className = 'list-row';
    line.style.setProperty('--top', `${top}px`);
    line.style.setProperty('--row-h', `${entry.height - 8}px`);
    line.style.setProperty('--cols', String(entry.cols));
    for (const item of entry.items) line.append(entry.type === 'history' ? makeHistoryCard(item.history) : entry.type === 'compact' ? makeChip(item) : makeCard(item));
    grid.append(line);
  }
}
// 统一搜索里的「组合记录」卡片：点击载入到右侧组合输出框，并提示如何复制/应用。
function makeHistoryCard(record) {
  const el = document.createElement('article');
  el.className = 'tag-card history-card';
  const preview = String(record.text || '').replace(/\s+/g, ' ').slice(0, 120);
  el.innerHTML = `<div class="tag-name">${esc(record.title || '组合记录')}</div><div class="tags"><span class="pill">${esc(record.created || '')}</span></div><div class="tag-meta" title="${esc(record.text || '')}">${esc(preview)}</div>`;
  el.onclick = () => {
    $('#output').value = record.text || '';
    $('#selected-count').textContent = '已载入搜索到的组合记录';
    announce('已载入组合记录到右侧输出框，可复制或应用到生图');
  };
  return el;
}
function makeCard({ group, tag }) {
  const card = document.createElement('article'); card.className = `tag-card ${catClass(group)}`;
  if (state.selected.has(tag)) card.classList.add('selected');
  const name = tag.display_name?.trim() || tag.text;
  // 没有图片的卡片给一个分类色的首字占位，避免 Chrome 的「碎图」图标。
  const thumb = document.createElement(tag.folder ? 'img' : 'div');
  thumb.className = tag.folder ? 'thumb' : 'thumb thumb-empty';
  if (tag.folder) { thumb.alt = ''; thumb.src = ''; thumb.draggable = false; }
  else thumb.textContent = group === '整合串' ? '整' : String(name || '?').trim().slice(0, 1).toUpperCase();
  thumb.title = tag.folder ? '点击选择并设置预览图；右键菜单可打开图片文件夹' : '点击导入图片';
  thumb.onpointerenter = e => { state.hoveredThumb = thumb; if (thumb.dataset.previewSrc) showPreview(thumb.dataset.previewSrc, e, thumb); else if (tag.folder) firstImageCached(tag.folder, tag.preview_file).then(src => { if (src && state.hoveredThumb === thumb && thumb.isConnected) showPreview(src, state.lastPointer || e, thumb); }); };
  thumb.onpointerleave = () => { if (state.hoveredThumb === thumb) hidePreview(); };
  thumb.oncontextmenu = e => {
    e.preventDefault(); e.stopPropagation();
    if (tag.folder) api.openFolder(tag.folder).then(result => { if (result) announce(`已打开图片文件夹：${tag.folder}`); else announce('无法打开图片文件夹'); }).catch(error => announce(`打开图片文件夹失败：${error.message}`));
    else announce('该词条还没有图片文件夹');
  };
  thumb.onerror = () => {
    if (!tag.folder || thumb.dataset.retriedImage === '1') return;
    thumb.dataset.retriedImage = '1';
    clearThumbCache(tag.folder);
    firstImageCached(tag.folder).then(src => {
      if (src && thumb.isConnected) { thumb.dataset.previewSrc = src; thumb.src = src; }
      else { thumb.className = 'thumb thumb-empty'; thumb.alt = ''; thumb.src = ''; thumb.textContent = String(name || '?').trim().slice(0, 1).toUpperCase(); }
    });
  };
  thumb.onclick = async () => {
    if (!tag.folder) return importImagesForTag(group, tag);
    const files = await api.pickImages(true);
    if (!files.length) return;
    const result = await api.importImages(group, tag, files);
    if (result.files?.length) {
      const selected = await api.setPreviewImage(result.folder, result.files[0]);
      if (selected) tag.preview_file = result.files[0];
    }
    clearThumbCache(tag.folder, result.folder);
    await persist();
    announce(`已导入 ${result.count} 张图片并设置预览图`);
  };
  card.ondragover = e => { e.preventDefault(); card.classList.add('drag-over'); };
  card.ondragleave = () => card.classList.remove('drag-over');
  card.ondrop = async e => { e.preventDefault(); card.classList.remove('drag-over'); const files = [...e.dataTransfer.files].filter(f => /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name)).map(f => api.filePath(f)); if (files.length) await importImagesForTag(group, tag, files, true); };
  const content = document.createElement('div'); content.className = 'tag-content';
  const uses = tagUses(tag);
  const wPill = Number(tag.weight ?? 1) !== 1 ? `<span class="pill weight-pill">${num(tag.weight)}</span>` : '';
  const usePill = uses ? `<span class="pill use-pill" title="加入组合 ${uses} 次">用 ${uses}</span>` : '';
  content.innerHTML = `<div class="tag-name" title="${esc(name)}">${esc(name)}</div><div class="tags">${wPill}${usePill}${(tag.labels || []).slice(0, 3).map(x => `<span class="pill">${esc(x)}</span>`).join('')}</div>${tag.note ? `<div class="tag-meta" title="${esc(tag.note)}">${esc(tag.note)}</div>` : ''}${tag.link ? `<div class="tag-link" title="${esc(tag.link)}">↗ ${esc(tag.link.replace(/^https?:\/\/(www\.)?/i, ''))}</div>` : ''}`;
  content.querySelector('.tag-name').onclick = () => handleTagClick(group, tag);
  const link = content.querySelector('.tag-link'); if (link) link.onclick = () => api.openLink(/^https?:\/\//i.test(tag.link) ? tag.link : `https://${tag.link}`);
  if (state.selecting) {
    card.classList.add('selecting');
    const pick = document.createElement('label'); pick.className = 'pick';
    pick.innerHTML = `<input type="checkbox" ${state.selected.has(tag) ? 'checked' : ''}>`;
    pick.querySelector('input').onchange = () => toggleSelect(tag);
    content.prepend(pick);
    content.querySelector('.tag-name').onclick = null;
    thumb.onclick = e => { e.stopPropagation(); toggleSelect(tag); };
    card.onclick = e => { if (e.target.closest('button, input, label, .tag-link')) return; toggleSelect(tag); };
  }
  const actions = document.createElement('div'); actions.className = 'card-actions';
  const add = document.createElement('button'); add.className = 'primary'; add.textContent = '＋ 组合'; add.onclick = () => addCombo(group, tag);
  const more = document.createElement('button'); more.textContent = '更多…'; more.onclick = e => tagMenu(group, tag, e.currentTarget);
  const primaryActions = document.createElement('div'); primaryActions.className = 'card-primary-actions';
  primaryActions.append(add);
  if (group === '整合串') {
    const view = document.createElement('button'); view.textContent = '块视图'; view.onclick = () => openBlockEditor(group, tag);
    actions.append(primaryActions, view, more);
  } else actions.append(primaryActions, more);
  const fav = document.createElement('button');
  fav.type = 'button'; fav.className = `card-fav${tag.favorite ? ' faved' : ''}`;
  fav.textContent = tag.favorite ? '★' : '☆';
  fav.title = tag.favorite ? '取消收藏（我的偏好）' : '收藏（我的偏好）';
  fav.onclick = e => { e.stopPropagation(); toggleFavorite(group, tag); };
  primaryActions.append(fav);
  card.append(thumb, content, actions);
  bindTagDrag(card, group, tag);
  if (tag.folder) firstImageCached(tag.folder, tag.preview_file).then(p => { if (p && thumb.isConnected) { thumb.src = p; thumb.dataset.previewSrc = p; if (state.hoveredThumb === thumb) showPreview(p, state.lastPointer || { clientX: thumb.getBoundingClientRect().left, clientY: thumb.getBoundingClientRect().top }, thumb); } });
  return card;
}
function makeChip({ group, tag }) {
  const chip = document.createElement('div'); chip.className = `chip ${catClass(group)}`;
  if (state.selected.has(tag)) chip.classList.add('selected');
  const w = Number(tag.weight ?? 1);
  const label = tag.display_name?.trim() || tag.text || '';
  const zh = tag.note?.trim() || '';
  const uses = tagUses(tag);
  chip.title = [zh ? `${label}\n中文：${zh}` : label, uses ? `加入组合 ${uses} 次` : '', tag.favorite ? '已收藏（我的偏好）' : ''].filter(Boolean).join('\n');
  chip.innerHTML = `<span class="chip-weight${w === 1 ? ' dim' : ''}">${num(tag.weight)}</span><span class="chip-body"><span class="chip-text">${esc(label)}</span>${zh ? `<span class="chip-zh">${esc(zh)}</span>` : ''}</span>${uses ? `<span class="chip-uses" title="加入组合 ${uses} 次">${uses}</span>` : ''}<button class="chip-fav${tag.favorite ? ' faved' : ''}" title="${tag.favorite ? '取消收藏（我的偏好）' : '收藏（我的偏好）'}">${tag.favorite ? '★' : '☆'}</button><button class="chip-add" title="加入组合">＋</button><button class="chip-more" title="更多">⋯</button>`;
  chip.querySelector('.chip-body').onclick = () => handleTagClick(group, tag);
  chip.querySelector('.chip-fav').onclick = e => { e.stopPropagation(); toggleFavorite(group, tag); };
  chip.querySelector('.chip-add').onclick = e => { e.stopPropagation(); addCombo(group, tag); };
  chip.querySelector('.chip-more').onclick = e => { e.stopPropagation(); tagMenu(group, tag, e.currentTarget); };
  bindTagDrag(chip, group, tag);
  if (state.selecting) {
    chip.classList.add('selecting');
    const pick = document.createElement('label'); pick.className = 'pick';
    pick.innerHTML = `<input type="checkbox" ${state.selected.has(tag) ? 'checked' : ''}>`;
    pick.querySelector('input').onchange = () => toggleSelect(tag);
    chip.prepend(pick);
    chip.querySelector('.chip-body').onclick = null;
    chip.onclick = e => { if (e.target.closest('button, input, label')) return; toggleSelect(tag); };
  }
  chip.ondblclick = e => { if (e.target.closest('button')) return; editTag(group, tag); };
  chip.oncontextmenu = e => { e.preventDefault(); tagMenu(group, tag, chip); };
  return chip;
}
function showPreview(src, event, target) {
  if (!target?.isConnected || !src) return;
  let preview = $('#preview');
  if (!preview) {
    preview = document.createElement('div'); preview.id = 'preview';
    preview.innerHTML = '<img class="preview-img" alt="">';
    document.body.append(preview);
  }
  preview.querySelector('img').src = src;
  preview.querySelector('img').onerror = hidePreview;
  const move = e => {
    const rect = target.getBoundingClientRect();
    if (!target.isConnected || e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) { hidePreview(); return; }
    preview.style.setProperty('--x', `${Math.max(8, Math.min(e.clientX + 16, innerWidth - 316))}px`);
    preview.style.setProperty('--y', `${Math.max(8, Math.min(e.clientY + 16, innerHeight - 316))}px`);
  };
  state.previewMove = move; move(event); document.addEventListener('pointermove', move);
}
function hidePreview() { if (state.previewMove) document.removeEventListener('pointermove', state.previewMove); state.previewMove = null; state.hoveredThumb = null; $('#preview')?.remove(); }
function weight(v) { return Math.max(-10, Math.min(10, Math.round(Number(v) * 100) / 100)); }
function formDialog(title, fields, initial = {}) {
  return new Promise(resolve => {
    const d = $('#modal');
    d.innerHTML = `<form method="dialog" class="form"><h2>${esc(title)}</h2>${fields.map(f => `<label>${esc(f.label)}${f.type === 'textarea' ? `<textarea name="${f.name}" ${f.required ? 'required' : ''}>${esc(initial[f.name] ?? f.value ?? '')}</textarea>` : f.type === 'select' ? `<select name="${f.name}">${f.options.map(([v, l]) => `<option value="${esc(v)}" ${String(initial[f.name] ?? f.value) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>` : `<input name="${f.name}" type="${f.type || 'text'}" value="${esc(initial[f.name] ?? f.value ?? '')}" ${f.required ? 'required' : ''} ${f.min !== undefined ? `min="${f.min}" max="${f.max}" step="${f.step}"` : ''}>`}</label>`).join('')}<div class="form-buttons"><button type="button" class="form-cancel">取消</button><button class="primary" value="ok">确定</button></div></form>`;
    d.onclose = () => {
      if (d.returnValue !== 'ok') return resolve(null);
      resolve(Object.fromEntries(new FormData(d.querySelector('form')).entries()));
    };
    // <dialog> 的 returnValue 不会自动清空：上次点过「确定」后再按 Esc 会被误判成 OK。
    d.returnValue = '';
    d.showModal();
    // 取消用普通按钮：不提交表单就不会触发 required 的「请填写此字段」，Enter 仍然走「确定」。
    const cancelButton = d.querySelector('.form-cancel');
    if (cancelButton) cancelButton.onclick = () => d.close();
    // 打开就聚焦第一个输入框，避免「看起来不能输入」；输入时不触发全局快捷键。
    const firstField = d.querySelector('input:not([type="checkbox"]),textarea,select');
    if (firstField) setTimeout(() => { firstField.focus(); if (firstField.tagName === 'INPUT') firstField.select(); }, 0);
    d.addEventListener('keydown', event => event.stopPropagation());
  });
}
// 改名时同步子分组的 key / parent / label，避免只改父名后子级键还指向旧路径。
async function renameGroup(oldName, newName) {
  if (!oldName || !newName || oldName === newName || !state.groups[oldName]) return false;
  if (state.groups[newName]) { announce('分组名重复'); return false; }
  const prefix = `${oldName}/`;
  const renames = new Map([[oldName, newName]]);
  for (const key of Object.keys(state.groups)) if (key.startsWith(prefix)) renames.set(key, newName + key.slice(oldName.length));
  for (const to of renames.values()) if (state.groups[to] && !renames.has(to)) { announce(`目标分组「${to}」已存在`); return false; }
  const moved = [];
  for (const [from, to] of renames) if (state.groups[from]) moved.push([from, to, state.groups[from]]);
  for (const [from] of moved) delete state.groups[from];
  for (const [, to, group] of moved) state.groups[to] = group;
  syncGroupKeys([...renames.values()]);
  state.items = state.items.map(item => renames.has(item.group) ? { ...item, group: renames.get(item.group) } : item);
  if (renames.has(state.current)) state.current = renames.get(state.current);
  await persist();
  return true;
}
async function editGroup(name = null) {
  const g = name ? state.groups[name] : { prefix: '', suffix: '' };
  const isTop = name ? !g.parent && name !== '整合串' : true;
  const fields = [{ name: 'name', label: '分组名称', required: true }, { name: 'prefix', label: '固定前缀（拼在权重之后）' }, { name: 'suffix', label: '固定后缀' }];
  if (isTop) fields.push({ name: 'section', label: '归属目录', type: 'select', options: sectionOptions() });
  const result = await formDialog(name ? '编辑分组' : '新建分组', fields, { name: name || '', section: g.section || '', ...g });
  if (!result) return;
  const n = result.name.trim();
  if (!n) return announce('分组名称不能为空');
  if (name && n !== name) { if (!await renameGroup(name, n)) return; }
  else if (!name && state.groups[n]) return announce('分组名重复');
  state.groups[n] ??= { tags: [], sort_mode: 'asc', dir: '' };
  Object.assign(state.groups[n], { prefix: result.prefix, suffix: result.suffix });
  if (isTop) {
    const next = result.section && state.sections.some(s => s.key === result.section) ? result.section : '';
    if (next) state.groups[n].section = next; else delete state.groups[n].section;
  }
  if (!state.current) state.current = n;
  await persist();
}
// 新建后把父级目录展开，否则收起状态下看不到刚建的分组。
function expandGroupPath(key) {
  const chain = key.split('/');
  const rootSection = state.groups[chain[0]]?.section;
  if (rootSection && state.sections.some(s => s.key === rootSection)) state.folders.add(`folder:${rootSection}`);
  for (let i = 1; i < chain.length - 1; i++) state.folders.add(`group:${chain.slice(0, i + 1).join('/')}`);
  saveSidebarState();
}
// 归属目录的下拉项：额外加一项「独立顶级」，让新分组不再默认堆进某个目录。
function sectionOptions() { return [...state.sections.map(s => [s.key, s.label]), ['', '独立顶级（不归入目录）']]; }
// 目录管理：改名只动 label（key 稳定），删除后其下分组变独立顶级，数据不丢。
async function openSectionsManager() {
  const dlg = $('#modal');
  dlg.onclose = null;
  const draft = state.sections.map(s => ({ ...s }));
  const render = () => {
    dlg.innerHTML = `<div class="form"><h2>管理目录</h2><p class="pi-hint">改名不影响归入的分组；删除目录后，组内分组会变成「独立顶级」，不会丢数据。</p><div class="section-rows">${draft.map((s, i) => `<div class="section-row" data-i="${i}"><input class="section-label" value="${esc(s.label)}" maxlength="40" aria-label="目录名称"><button type="button" class="section-up icon-button" title="上移" ${i === 0 ? 'disabled' : ''}>↑</button><button type="button" class="section-down icon-button" title="下移" ${i === draft.length - 1 ? 'disabled' : ''}>↓</button><button type="button" class="section-del icon-button danger" title="删除目录">×</button></div>`).join('')}</div><div class="form-buttons"><button type="button" class="section-add">＋ 新增目录</button><span class="grow"></span><button type="button" class="section-cancel">取消</button><button type="button" class="section-save primary">保存</button></div></div>`;
    const rows = dlg.querySelector('.section-rows');
    [...rows.querySelectorAll('.section-row')].forEach(row => {
      const i = Number(row.dataset.i);
      row.querySelector('.section-label').oninput = e => { draft[i].label = e.target.value; };
      row.querySelector('.section-up').onclick = () => { if (i > 0) { [draft[i - 1], draft[i]] = [draft[i], draft[i - 1]]; render(); } };
      row.querySelector('.section-down').onclick = () => { if (i < draft.length - 1) { [draft[i + 1], draft[i]] = [draft[i], draft[i + 1]]; render(); } };
      row.querySelector('.section-del').onclick = () => { draft.splice(i, 1); render(); };
    });
    dlg.querySelector('.section-add').onclick = () => { draft.push({ key: newSectionKey(), label: '新目录' }); render(); };
    dlg.querySelector('.section-cancel').onclick = () => dlg.close();
    dlg.querySelector('.section-save').onclick = save;
  };
  const newSectionKey = () => {
    let n = draft.length + 1, key;
    do { key = `section_${n++}`; } while (draft.some(s => s.key === key));
    return key;
  };
  const save = async () => {
    const clean = [];
    const seen = new Set();
    for (const s of draft) {
      const label = String(s.label || '').trim();
      if (!label || seen.has(label)) continue;
      seen.add(label);
      clean.push({ key: s.key, label });
    }
    if (!clean.length) return announce('至少保留一个目录');
    const removed = state.sections.filter(s => !clean.some(c => c.key === s.key)).map(s => s.key);
    const snap = await api.saveSections(clean);
    state.sections = snap.sections || clean;
    if (removed.length) {
      for (const group of Object.values(state.groups)) if (removed.includes(group.section)) delete group.section;
      await persist();
    }
    dlg.close();
    refreshGroups();
    announce(`已保存 ${state.sections.length} 个目录${removed.length ? `，删除 ${removed.length} 个目录` : ''}`);
  };
  dlg.returnValue = '';
  render();
  dlg.showModal();
}
async function createGroupUnder(parent) {
  if (parent && !state.groups[parent]) return announce('父分组不存在');
  const parentSection = parent ? rootSectionOf(parent) : '';
  const fields = [{ name: 'name', label: parent ? '子分类名称' : '分组名称', required: true }];
  // 只有顶级分组需要选归属；子分组自动跟随根所属的目录。
  if (!parent) fields.push({ name: 'section', label: '归属目录', type: 'select', options: sectionOptions() });
  const initial = { name: '' };
  if (!parent) initial.section = parentSection || (state.sections[0]?.key ?? '');
  const out = await formDialog(parent ? `在「${groupLabel(parent)}」下新建子分类` : '新建顶级分组', fields, initial);
  if (!out) return;
  const label = String(out.name || '').trim();
  if (!label) return announce('分类名称不能为空');
  const key = parent ? `${parent}/${label}` : label;
  if (state.groups[key]) return announce('该分类已存在');
  const group = { prefix: '', suffix: '', sort_mode: 'asc', dir: '', tags: [] };
  if (parent) { group.parent = parent; group.label = label; }
  else if (out.section && state.sections.some(s => s.key === out.section)) group.section = out.section;
  state.groups[key] = group;
  state.current = key;
  expandGroupPath(key);
  await persist();
  if (!parent) announce(`已新建「${label}」到${group.section ? `「${sectionLabel(group.section)}」` : '独立顶级'}`);
}
async function changeSectionDialog(name) {
  const group = state.groups[name];
  if (!group || group.parent) return;
  const out = await formDialog(`「${groupLabel(name)}」的归属目录`, [{ name: 'section', label: '归属目录', type: 'select', options: sectionOptions() }], { section: group.section || '' });
  if (!out) return;
  const next = out.section && state.sections.some(s => s.key === out.section) ? out.section : '';
  if (next === (group.section || '')) return;
  if (next) group.section = next; else delete group.section;
  await persist();
  expandGroupPath(name);
  announce(next ? `已归入「${sectionLabel(next)}」` : '已改为独立顶级分组');
}
async function assignGroupToSection(name, sectionKey) {
  const group = state.groups[name];
  if (!group || group.parent || !state.sections.some(s => s.key === sectionKey)) return;
  if (group.section === sectionKey) return;
  group.section = sectionKey;
  await persist();
  expandGroupPath(name);
  announce(`已把「${groupLabel(name)}」归入「${sectionLabel(sectionKey)}」`);
}
async function createSubgroup() {
  if (!state.current) return announce('请先选择一个父分类');
  if (state.current === '整合串') return announce('「整合串」下不能建子分类');
  return createGroupUnder(state.current);
}
async function moveGroupDialog(source) {
  if (!source || !state.groups[source]) return;
  const target = await chooseTargetGroup(`移动分组「${groupLabel(source)}」`);
  if (target) await moveGroupTo(source, target);
}
async function deleteGroup(target = state.current) {
  const old = target;
  if (!old || !state.groups[old]) return;
  const label = groupLabel(old);
  const names = [old, ...Object.keys(state.groups).filter(key => key.startsWith(`${old}/`))];
  const extra = names.length - 1;
  if (!confirm(`确定删除分组【${label}】${extra ? `及其 ${extra} 个子分类` : ''}？图片会先进回收站，可以撤回。`)) return;
  const snapshots = names.map(name => ({ name, data: JSON.parse(JSON.stringify(state.groups[name] || {})), trash: '' }));
  for (const item of snapshots) {
    try { const result = await api.deleteGroup(item.name); item.trash = result?.trash || ''; }
    catch (e) { announce(`删除「${item.name}」失败：${e.message}`); }
    delete state.groups[item.name];
  }
  state.items = state.items.filter(item => !names.includes(item.group));
  if (!state.groups[state.current]) state.current = pickCurrent();
  refreshGroups(); renderCards(true); renderCombo();
  pushUndo(`删除分组「${label}」`, async () => {
    for (const item of snapshots) {
      state.groups[item.name] = item.data;
      if (item.trash) await api.trashRestore(item.trash, `images/${item.data.dir}`);
    }
    state.current = old;
    await persist();
  });
  announce(`已删除分组「${label}」${extra ? `及 ${extra} 个子分类` : ''}（可撤回）`);
}
async function importLegacyData() {
  try {
    const result = await api.importLegacy();
    if (!result) return;
    state.groups = result.snapshot.groups;
    state.current = state.current && state.groups[state.current] ? state.current : pickCurrent();
    refreshGroups(); renderCards(true);
    announce(`已导入 ${result.addedGroups} 个分组、${result.addedTags} 条记录`);
  } catch (e) { alert(`导入失败：${e.message}`); }
}
function exportLibrary() { api.exportData().then(ok => ok && announce('数据已导出')); }

// ===== 模块切换：词库 / 生图（两个模块各自独立，生图走 gen:* IPC） =====
const MODULE_KEY = 'artist-string-manager.module.v1';
function loadModule() {
  try { const value = localStorage.getItem(MODULE_KEY); if (value === 'library' || value === 'generate') state.module = value; } catch {}
}
function saveModule() { try { localStorage.setItem(MODULE_KEY, state.module); } catch {} }
function applyModule() {
  const generate = state.module === 'generate';
  $('#library-view').hidden = generate;
  $('#generate-view').hidden = !generate;
  $('#library-side').hidden = generate;
  $('#generate-side').hidden = !generate;
  $('.app-shell').classList.toggle('module-generate', generate);
  document.querySelectorAll('.module-tabs button').forEach(button => button.classList.toggle('active', button.dataset.module === state.module));
  closeDictDrawer();
  if (generate) loadGenerate(); else renderCards(true);
}
function setModule(name) {
  if (name !== 'library' && name !== 'generate') return;
  state.module = name; saveModule(); applyModule();
}
function modelLabel(key) {
  return (state.gen.options?.models || []).find(item => item.key === key)?.label || key || '';
}
async function loadGenerate() {
  if (!state.gen.options) {
    try { state.gen.options = await api.genOptions(); }
    catch (e) { $('#gen-status').textContent = `生图模块加载失败：${e.message}`; return; }
    $('#gen-model').innerHTML = state.gen.options.models.map(item => `<option value="${esc(item.key)}">${esc(item.label)}</option>`).join('');
    $('#gen-size').innerHTML = state.gen.options.sizes.map(item => `<option value="${esc(item.key)}">${esc(item.label)}</option>`).join('');
    $('#gen-sampler').innerHTML = state.gen.options.samplers.map(item => `<option value="${esc(item)}">${esc(item)}</option>`).join('');
    $('#gen-size').value = '832x1216';
  }
  try { state.gen.settings = await api.genSettings(); } catch {}
  if (state.gen.settings?.model) $('#gen-model').value = state.gen.settings.model;
  renderGenStatus();
  await refreshGenHistory();
}
function renderGenStatus() {
  const settings = state.gen.settings;
  $('#gen-status').textContent = settings?.hasKey
    ? `NovelAI · 已连接（key …${settings.keyTail || '****'}）`
    : 'NovelAI · 未连接，点「连接设置」填 API Key';
  const run = $('#gen-run');
  run.disabled = !settings?.hasKey || state.gen.busy;
  run.title = settings?.hasKey ? '' : '先填 API Key';
}
async function openGenSettings() {
  if (!state.gen.options) await loadGenerate();
  const settings = state.gen.settings || { hasKey: false, model: '', endpoint: '' };
  const models = state.gen.options?.models || [];
  const out = await formDialog('连接设置', [
    { name: 'apiKey', label: `NovelAI API Key${settings.hasKey ? '（当前已保存，留空不改）' : ''}`, type: 'password' },
    { name: 'model', label: '默认模型', type: 'select', options: models.map(item => [item.key, item.label]) },
    { name: 'endpoint', label: '接口地址（留空用官方）' }
  ], { apiKey: '', model: settings.model || models[0]?.key || '', endpoint: settings.endpoint || '' });
  if (!out) return;
  try {
    state.gen.settings = await api.genSave({ apiKey: out.apiKey, model: out.model, endpoint: out.endpoint });
    renderGenStatus();
    announce(state.gen.settings.hasKey ? `API Key 已保存（尾号 ${state.gen.settings.keyTail || '****'}）` : '设置已保存，但还没填 API Key');
  } catch (e) { alert(`保存设置失败：${e.message}`); }
}
async function refreshGenHistory() {
  try { state.gen.history = await api.genHistory(); }
  catch { state.gen.history = []; }
  renderGenGallery();
}
function renderGenGallery() {
  const box = $('#gen-gallery');
  box.innerHTML = '';
  const list = state.gen.history;
  $('#gen-count-label').textContent = list.length ? `${list.length} 次生成` : '';
  if (!list.length) {
    box.innerHTML = '<div class="empty-hint">还没有生成结果。写好提示词点「生成」，或在词库组合好之后点「带入组合」。</div>';
    return;
  }
  for (const record of list.slice(0, 60)) {
    const card = document.createElement('article');
    card.className = 'gen-card';
    const first = record.images?.[0];
    card.innerHTML = `<img class="gen-thumb" src="${esc(first ? first.url : '')}" alt="" loading="lazy"><div class="gen-meta"><span>${esc(modelLabel(record.model))}</span><span>${esc(record.createdAt)}</span></div><div class="gen-prompt" title="${esc(record.prompt)}">${esc(record.prompt)}</div>`;
    card.onclick = () => openGenPreview(record);
    box.append(card);
  }
}
function openGenPreview(record) {
  const dlg = $('#modal');
  dlg.onclose = null;
  const images = (record.images || []).map(image => `<img class="gen-preview-img" src="${esc(image.url)}" alt="">`).join('');
  const params = record.params || {};
  dlg.innerHTML = `<div class="import-step gen-preview"><h2>生成结果 <small class="pi-sum">${esc(record.createdAt)} · ${esc(modelLabel(record.model))}</small></h2><div class="gen-preview-imgs">${images}</div><p class="pi-hint">${esc(String(params.width || ''))}×${esc(String(params.height || ''))} · 步数 ${esc(String(params.steps || ''))} · CFG ${esc(String(params.scale || ''))} · ${esc(String(params.sampler || ''))} · seed ${esc(String(params.seed || ''))}</p><label class="pi-field">提示词<textarea class="import-raw" readonly>${esc(record.prompt)}</textarea></label><div class="form-buttons"><button id="gen-pv-copy">复制提示词</button><button id="gen-pv-again">用这套参数再生成</button><button id="gen-pv-delete">删除</button><button class="primary" id="gen-pv-close">关闭</button></div></div>`;
  dlg.showModal();
  $('#gen-pv-copy').onclick = () => { api.copy(record.prompt); announce('提示词已复制'); };
  $('#gen-pv-again').onclick = () => { dlg.close(); applyGenRecord(record); announce('参数已带入，按需改一下再生成'); };
  $('#gen-pv-delete').onclick = async () => {
    if (!confirm('删除这次生成的图片？')) return;
    await api.genDelete(record.id);
    dlg.close(); await refreshGenHistory(); announce('已删除');
  };
  $('#gen-pv-close').onclick = () => dlg.close();
}
function applyGenRecord(record) {
  $('#gen-prompt').value = record.prompt || '';
  $('#gen-negative').value = record.negative || '';
  const params = record.params || {};
  $('#gen-model').value = record.model || $('#gen-model').value;
  const size = (state.gen.options?.sizes || []).find(item => item.width === params.width && item.height === params.height);
  if (size) $('#gen-size').value = size.key;
  if (params.sampler) $('#gen-sampler').value = params.sampler;
  if (params.steps) $('#gen-steps').value = params.steps;
  if (params.scale) $('#gen-scale').value = params.scale;
  if (params.seed) $('#gen-seed').value = params.seed;
}
async function runGenerate() {
  if (state.gen.busy) return;
  if (!state.gen.settings?.hasKey) return announce('先在「连接设置」里填 NovelAI API Key');
  const prompt = $('#gen-prompt').value.trim();
  if (!prompt) return announce('先写提示词');
  const sizes = state.gen.options?.sizes || [];
  const size = sizes.find(item => item.key === $('#gen-size').value) || sizes[0] || { width: 832, height: 1216 };
  const payload = {
    prompt, negative: $('#gen-negative').value.trim(),
    model: $('#gen-model').value, sampler: $('#gen-sampler').value,
    width: size.width, height: size.height,
    steps: Number($('#gen-steps').value) || 28, scale: Number($('#gen-scale').value) || 5,
    seed: Number($('#gen-seed').value) || 0, count: Number($('#gen-count').value) || 1
  };
  state.gen.busy = true;
  const button = $('#gen-run');
  button.disabled = true; button.textContent = '生成中…';
  $('#gen-hint').textContent = '请求 NovelAI，通常 10–30 秒…';
  try {
    const result = await api.genRun(payload);
    $('#gen-hint').textContent = `完成：${result.record.images.length} 张`;
    await refreshGenHistory();
  } catch (e) {
    $('#gen-hint').textContent = `失败：${e.message}`;
    alert(`生成失败：${e.message}`);
  } finally {
    state.gen.busy = false; button.textContent = '生成'; renderGenStatus();
  }
}
async function suggestedTranslation(group, tag) {
  if (!tag?.text) return '';
  try { const result = await api.translate(tag.text, group); return result?.zh && result.zh !== tag.text ? result.zh : ''; } catch { return ''; }
}
async function localTranslation(group, tag) {
  if (!tag?.text || isArtistGroup(group)) return '';
  const result = await api.translate(tag.text, group).catch(() => null);
  const zh = String(result?.zh || '').trim();
  if (!zh || zh === tag.text || /^英:\s*/.test(zh) || /^画师:\s*/.test(zh)) return '';
  return zh;
}
async function translateTagNote(group, tag) {
  if (String(tag?.note || '').trim()) return 'exists';
  const local = await localTranslation(group, tag);
  if (local) { tag.note = local; await persist(); return 'local'; }
  const status = await api.translationStatus();
  if (!status.configured) { await openTranslationSettings(); return 'settings'; }
  const [google] = await api.translateGoogle([tag.text]);
  if (!google || google === tag.text) return 'missing';
  tag.note = google; await persist(); return 'google';
}
async function openTranslationSettings() {
  const status = await api.translationStatus();
  const dlg = $('#translation-modal');
  dlg.innerHTML = `<div class="import-step"><h2>在线翻译设置</h2><p class="pi-hint">${status.configured ? 'Google Cloud Translation 已配置。' : '尚未配置 Google Cloud API Key。'} 翻译内容会发送给 Google；API 可能产生费用，请留意 Cloud Billing。</p><label class="pi-field">API Key<input id="translation-key" type="password" autocomplete="new-password" placeholder="${status.configured ? '已保存；输入新密钥可替换' : '粘贴新创建的密钥'}"></label><p class="pi-hint">密钥只保存在本机系统安全存储中，不会写入词库或仓库。请勿把密钥发到聊天或截图里。</p><div class="form-buttons"><button id="translation-cancel">取消</button>${status.configured ? '<button id="translation-clear">清除密钥</button>' : ''}<button id="translation-save" class="primary">保存密钥</button></div></div>`;
  dlg.showModal();
  dlg.querySelector('#translation-cancel').onclick = () => dlg.close();
  dlg.querySelector('#translation-save').onclick = async () => {
    const key = dlg.querySelector('#translation-key').value.trim();
    if (!key) return announce('请输入新的 API Key');
    try { await api.translationSave(key); dlg.close(); announce('Google 翻译密钥已加密保存到本机'); }
    catch (e) { announce(`保存失败：${e.message}`); }
  };
  dlg.querySelector('#translation-clear')?.addEventListener('click', async () => {
    try { await api.translationSave(''); dlg.close(); announce('已清除本机翻译密钥'); }
    catch (e) { announce(`清除失败：${e.message}`); }
  });
}
async function translateGoogleBatch(texts) {
  const translated = [];
  for (let index = 0; index < texts.length; index += 128) translated.push(...await api.translateGoogle(texts.slice(index, index + 128)));
  return translated;
}
async function editTag(group, tag = null) {
  const value = tag || { text: '', link: '', weight: 1, display_name: '', labels: [], note: '' };
  let note = value.note || '';
  if (!note) note = await suggestedTranslation(group, value);
  const out = await formDialog(tag ? '编辑记录' : '新增记录', [
    { name: 'display_name', label: '显示名称（可选）' },
    { name: 'labels', label: '组内标签（逗号分隔）' },
    { name: 'note', label: '中文说明 / 翻译（可选）' },
    { name: 'text', label: '词条内容（画师串或提示词）', type: 'textarea', required: true },
    { name: 'link', label: '画师链接（可选）' },
    { name: 'weight', label: '默认权重', type: 'number', min: -10, max: 10, step: 0.1 }
  ], { ...value, note, labels: (value.labels || []).join(', ') });
  if (!out) return;
  const t = { ...value, text: out.text, link: out.link.trim(), weight: weight(out.weight), display_name: out.display_name.trim(), labels: [...new Set(out.labels.replaceAll('，', ',').split(',').map(x => x.trim().replace(/^#/, '')).filter(Boolean))], note: out.note.trim() };
  if (!t.text.trim()) return announce('画师串不能为空');
  if (tag) Object.assign(tag, t); else currentGroup().tags.push(t);
  await persist();
}
async function batchAdd() {
  const out = await formDialog('批量添加（一行一条）', [{ name: 'lines', label: '每行一个画师串，空行会忽略', type: 'textarea', required: true }]);
  if (!out) return;
  const lines = out.lines.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (!lines.length) return;
  const seen = new Set((currentGroup()?.tags || []).map(tag => String(tag.text || '').trim()));
  const unique = [], duplicates = [];
  for (const text of lines) { if (seen.has(text)) { duplicates.push(text); continue; } seen.add(text); unique.push(text); }
  let selected = lines;
  if (duplicates.length) {
    const names = [...new Set(duplicates)];
    const shown = names.slice(0, 10).map(name => `• ${name}`).join('\n');
    const more = names.length > 10 ? `\n……另有 ${names.length - 10} 个重复名称` : '';
    const skip = confirm(`发现 ${duplicates.length} 条重复画师串（与当前分组重复或本批次重复）：\n\n${shown}${more}\n\n点击“确定”跳过重复项；点击“取消”仍全部导入。`);
    if (skip) selected = unique;
  }
  if (!selected.length) return announce(`重复项已全部跳过（${duplicates.length} 条）`);
  currentGroup().tags.push(...selected.map(text => ({ text, weight: 1, link: '', folder: '', display_name: '', labels: [], note: '' })));
  await persist();
  const skipped = lines.length - selected.length;
  announce(skipped ? `已添加 ${selected.length} 条，跳过重复项 ${skipped} 条` : `已添加 ${selected.length} 条`);
}
function closeMoreMenu() { document.querySelector('.more-menu')?.remove(); if (state.moreMenuOutside) document.removeEventListener('pointerdown', state.moreMenuOutside); if (state.moreMenuKey) document.removeEventListener('keydown', state.moreMenuKey); state.moreMenuOutside = null; state.moreMenuKey = null; }
// 新增入口收成一个菜单：新增记录 / 批量添加，工具栏少占一格。
function openPopover(anchor, items, point = null, host = null) {
  if (anchor && anchor.disabled) return;
  closeMoreMenu();
  const menu = document.createElement('div'); menu.className = 'more-menu'; menu.setAttribute('role', 'menu');
  for (const [label, action, disabled, danger] of items) {
    const button = document.createElement('button');
    button.type = 'button'; button.setAttribute('role', 'menuitem'); button.textContent = label;
    if (disabled) button.disabled = true;
    if (danger) button.classList.add('danger-item');
    button.onclick = () => { closeMoreMenu(); action(); };
    menu.append(button);
  }
  (host || document.body).append(menu);
  const rect = anchor?.getBoundingClientRect?.() || { left: 0, top: 0, right: 0, bottom: 0 };
  const width = menu.offsetWidth, height = menu.offsetHeight;
  const rawX = point ? point.x : rect.right - width;
  const rawY = point ? point.y : (rect.bottom + 4 + height > innerHeight ? Math.max(8, rect.top - height - 4) : rect.bottom + 4);
  menu.style.setProperty('--x', `${Math.max(8, Math.min(rawX, innerWidth - width - 8))}px`);
  menu.style.setProperty('--y', `${Math.max(8, Math.min(rawY, innerHeight - height - 8))}px`);
  state.moreMenuOutside = e => { if (!menu.contains(e.target) && !(anchor && !point && anchor.contains(e.target))) closeMoreMenu(); };
  state.moreMenuKey = e => { if (e.key === 'Escape') { closeMoreMenu(); if (anchor && anchor.focus) anchor.focus(); } };
  setTimeout(() => { document.addEventListener('pointerdown', state.moreMenuOutside); document.addEventListener('keydown', state.moreMenuKey); }, 0);
}
// 输入框右键菜单：不依赖 Electron 原生菜单（部分环境右键不出现编辑项），
// 统一提供撤销/剪切/复制/粘贴/全选，剪贴板走 preload 暴露的窄 API。
function textEditMenuItems(el) {
  const value = String(el.value ?? '');
  const start = Number.isInteger(el.selectionStart) ? el.selectionStart : value.length;
  const end = Number.isInteger(el.selectionEnd) ? el.selectionEnd : value.length;
  const hasSelection = end > start;
  const readOnly = Boolean(el.readOnly || el.disabled);
  const replaceRange = (text, from, to) => {
    el.value = value.slice(0, from) + text + value.slice(to);
    const caret = from + text.length;
    if (typeof el.setSelectionRange === 'function') { try { el.setSelectionRange(caret, caret); } catch {} }
    if (typeof el.dispatchEvent === 'function' && typeof Event === 'function') el.dispatchEvent(new Event('input', { bubbles: true }));
    if (typeof el.focus === 'function') el.focus();
  };
  const copyText = () => { const text = hasSelection ? value.slice(start, end) : value; api.copy(text); return text; };
  return [
    ['撤销', () => { if (typeof el.focus === 'function') el.focus(); try { document.execCommand('undo'); } catch {} }, readOnly],
    ['剪切', () => { const text = copyText(); if (!readOnly) replaceRange('', hasSelection ? start : 0, hasSelection ? end : value.length); }, readOnly],
    ['复制', copyText, false],
    ['粘贴', async () => { if (readOnly) return; const text = String(await api.readClipboard() || ''); if (text) replaceRange(text, start, end); }, readOnly],
    ['全选', () => { if (typeof el.focus === 'function') el.focus(); if (typeof el.select === 'function') el.select(); }, !value]
  ];
}
function installInputContextMenu() {
  document.addEventListener('contextmenu', event => {
    const el = event.target;
    if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return;
    if (['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(el.type)) return;
    event.preventDefault(); event.stopPropagation();
    // 弹窗(<dialog>)处于 top layer、抽屉层级也高于普通菜单：菜单必须挂到同一容器才不会被遮挡。
    const host = el.closest?.('dialog[open]') || el.closest?.('#drawer:not([hidden])') || document.body;
    openPopover(null, textEditMenuItems(el), { x: event.clientX, y: event.clientY }, host);
  }, true);
}
// 侧栏右键菜单：分组上可直接新建子分组/同级分组、改名、移动、删除；空白处新建顶级分组。
function groupContextMenu(event, name) {
  event.preventDefault();
  event.stopPropagation();
  const group = name ? state.groups[name] : null;
  const items = [];
  if (group) {
    items.push(['新建子分组…', () => createGroupUnder(name)]);
    const parent = group.parent;
    items.push([parent ? `新建同级分组（在「${groupLabel(parent)}」下）…` : '新建顶级分组…', () => createGroupUnder(parent || null)]);
    items.push(['重命名分组…', () => editGroup(name)]);
    if (!String(name).startsWith('画师') && name !== '整合串') items.push(['批量修正译名…', () => retranslateGroupNotes(name)]);
    if (!parent && name !== '整合串') items.push(['更改归属目录…', () => changeSectionDialog(name)]);
    items.push(['移动到分组…', () => moveGroupDialog(name)]);
    if (parent) items.push(['移到顶级', () => moveGroupTo(name, null)]);
    items.push(['删除分组', () => deleteGroup(name), false, true]);
  } else {
    items.push(['新建顶级分组…', () => createGroupUnder(null)]);
    if (state.current && state.current !== '整合串') items.push([`新建子分组（在「${groupLabel(state.current)}」下）…`, () => createSubgroup()]);
  }
  openPopover(null, items, { x: event.clientX, y: event.clientY });
}
function tagMenu(group, tag, anchor) {
  closeMoreMenu();
  const menu = document.createElement('div'); menu.className = 'more-menu'; menu.setAttribute('role', 'menu');
  const names = Object.keys(state.groups).filter(n => n !== group);
  const artist = isArtistGroup(group);
  const choices = [['combo', '加入组合'], ['fav', tag.favorite ? '★ 取消收藏' : '☆ 收藏（我的偏好）'], [artist ? 'danbooru' : 'dictSearch', artist ? '搜索该画师的作品' : '在 Danbooru 标签词典中查找'], ['copyZh', '复制中文说明'], ...(!artist ? [['translate', '补全中文说明（本地优先，缺失时用 Google）']] : []), ['edit', '编辑记录'], ['images', '导入图片'], ['open', '打开图片文件夹'], ['move', '移动到分组'], ['copy', '复制到分组'], ['clear', '清除图片'], ['delete', '删除记录']];
  if (group === '整合串') choices.splice(1, 0, ['viewRaw', '块视图 / 重新解析']);
  for (const [action, label] of choices) {
    const button = document.createElement('button');
    button.type = 'button'; button.setAttribute('role', 'menuitem'); button.textContent = label;
    if (action === 'delete') button.classList.add('danger-item');
    if ((action === 'open' || action === 'clear') && !tag.folder) button.disabled = true;
    if (['copyZh', 'translate', 'danbooru', 'dictSearch'].includes(action)) button.disabled = !tag.text;
    if ((action === 'move' || action === 'copy') && !names.length) button.disabled = true;
    button.onclick = () => { closeMoreMenu(); performTagAction(group, tag, action); };
    menu.append(button);
  }
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect(); const width = menu.offsetWidth, height = menu.offsetHeight;
  menu.style.setProperty('--x', `${Math.max(8, Math.min(rect.right - width, innerWidth - width - 8))}px`);
  menu.style.setProperty('--y', `${rect.bottom + 4 + height > innerHeight ? Math.max(8, rect.top - height - 4) : rect.bottom + 4}px`);
  state.moreMenuOutside = e => { if (!menu.contains(e.target) && !anchor.contains(e.target)) closeMoreMenu(); };
  state.moreMenuKey = e => { if (e.key === 'Escape') { closeMoreMenu(); anchor.focus(); } };
  setTimeout(() => { document.addEventListener('pointerdown', state.moreMenuOutside); document.addEventListener('keydown', state.moreMenuKey); }, 0);
  menu.querySelector('button:not(:disabled)')?.focus();
}
async function performTagAction(group, tag, action) {
  if (action === 'combo') return addCombo(group, tag);
  if (action === 'fav') return toggleFavorite(group, tag);
  if (action === 'viewRaw') return openBlockEditor(group, tag);
  if (action === 'danbooru') return openDanbooruDrawer(String(tag.text).replace(/^artist\s*[:：]\s*/i, ''), { group, tag });
  if (action === 'dictSearch') return openDictDrawer({ title: `Danbooru 标签词典 · ${tag.text}`, query: tag.text, onAdd: item => { if (normKey(item.tag) !== normKey(tag.text)) return announce('请点选完全匹配的词条以写入释义'); tag.note = item.zh || ''; persist().then(() => announce(tag.note ? '已从 Danbooru 词典更新中文说明' : '这个词条没有词典释义')); } });
  if (action === 'edit') return editTag(group, tag);
  if (action === 'images') return importImagesForTag(group, tag, null, true);
  if (action === 'open') return api.openFolder(tag.folder);
  if (action === 'copyZh') { const zh = tag.note?.trim() || await suggestedTranslation(group, tag); if (!zh) return announce('没有可用的中文翻译'); api.copy(zh); return announce('中文翻译已复制'); }
  if (action === 'translate') {
    try {
      const source = await translateTagNote(group, tag);
      announce(source === 'exists' ? '已有中文说明，请通过「编辑记录」修改' : source === 'local' ? '已使用本地词典补全中文说明' : source === 'google' ? '本地词典未覆盖，已用 Google 翻译补全' : source === 'missing' ? '没有可用的翻译结果' : '先配置 Google 翻译后可补全词典未覆盖的词条');
    } catch (e) { announce(`翻译失败：${e.message}`); }
    return;
  }
  if (action === 'move' || action === 'copy') {
    const target = await chooseTargetGroup(action === 'move' ? '移动到分组' : '复制到分组');
    if (!target) return;
    if (action === 'move') {
      const oldFolder = tag.folder;
      state.groups[group].tags = state.groups[group].tags.filter(t => t !== tag);
      if (tag.folder) tag.folder = await api.moveImages(tag.folder, target, false);
      clearThumbCache(oldFolder, tag.folder);
      state.groups[target].tags.push(tag);
      state.items = state.items.map(x => x.tag === tag ? { ...x, group: target } : x);
    } else {
      const copied = { ...tag, folder: '' };
      if (tag.folder) copied.folder = await api.moveImages(tag.folder, target, true);
      clearThumbCache(copied.folder);
      state.groups[target].tags.push(copied);
    }
    await persist(); return;
  }
  if (action === 'delete' && confirm('删除该条记录及其图片？')) {
    state.groups[group].tags = state.groups[group].tags.filter(t => t !== tag);
    state.items = state.items.filter(x => x.tag !== tag);
    if (tag.folder) { clearThumbCache(tag.folder); await api.clearImages(tag.folder); }
    await persist(); return;
  }
  if (action === 'clear' && tag.folder && confirm('清除该记录的图片？')) { clearThumbCache(tag.folder); await api.clearImages(tag.folder); tag.folder = ''; await persist(); }
}
function copyTag(g, t) { api.copy(format(g, t)); announce(`已复制 ${num(t.weight)} ${(t.text || '').slice(0, 20)}`); }
function copyCurrentGroup() {
  const items = currentItems();
  if (!items.length) return announce('当前分组没有词条');
  const sep = $('#separator').value.replaceAll('\\n', '\n');
  api.copy(items.map(({ group, tag }) => format(group, tag)).join(sep));
  announce(`已复制「${groupLabel(state.current)}」的 ${items.length} 条词条`);
}
function bindTagDrag(element, group, tag) {
  element.draggable = !state.selecting;
  element.ondragstart = event => {
    if (state.selecting || !state.groups[group]) { event.preventDefault(); return; }
    state.tagDragFrom = { group, tag };
    element.classList.add('drag-source');
    event.dataTransfer.effectAllowed = 'move';
    try { event.dataTransfer.setData('text/plain', 'artist-tag-move'); } catch {}
  };
  element.ondragend = () => {
    state.tagDragFrom = null;
    element.classList.remove('drag-source');
    document.querySelectorAll('.drop-target').forEach(node => node.classList.remove('drop-target'));
  };
}
// 使用次数只在「成功加入组合」时 +1；点名字复制不算。
function bumpUses(tag) {
  tag.uses = tagUses(tag) + 1;
  clearTimeout(state.usesTimer);
  state.usesTimer = setTimeout(() => {
    const mode = normalizeSort(currentGroup()?.sort_mode);
    if (mode === 'uses' || mode === 'fav') renderCards(true);
    persist({ render: false });
  }, 350);
  return tag.uses;
}
function toggleFavorite(group, tag) {
  tag.favorite = !tag.favorite;
  announce(tag.favorite ? `已收藏「${tag.display_name || tag.text}」` : `已取消收藏「${tag.display_name || tag.text}」`);
  persist();
}
function addCombo(group, tag) {
  if (!state.items.some(x => x.group === group && x.tag === tag)) {
    state.items.push({ group, tag });
    bumpUses(tag);
  }
  // 组合面板初始收起，第一次加条目时自动滑出。
  if (state.layout.comboCollapsed) setComboCollapsed(false);
  renderCombo();
  announce('已加入提示词组合');
}
// 组合按来源分组输出：先写一行 <分组>，再列该组的词条，方便直接喂给生图/解析。
// ===== 撤回：只保留最近 10 步；删除分组会把图片挪到回收站再恢复 =====
function pushUndo(label, run) {
  state.undo.push({ label, run });
  if (state.undo.length > 10) state.undo.shift();
  renderUndo();
}
function renderUndo() {
  const button = $('#undo-btn');
  if (!button) return;
  const last = state.undo[state.undo.length - 1];
  button.disabled = !last;
  button.title = last ? `撤回：${last.label}` : '没有可撤回的操作';
}
async function runUndo() {
  const entry = state.undo.pop();
  if (!entry) return;
  try { await entry.run(); announce(`已撤回：${entry.label}`); }
  catch (e) { state.undo.push(entry); announce(`撤回失败：${e.message}`); }
  renderUndo();
}

// ===== 批量选择 =====
function setSelecting(on) {
  state.selecting = Boolean(on);
  if (!state.selecting) state.selected.clear();
  $('#select-bar').hidden = !state.selecting;
  renderCards(true);
  renderSelectionBar();
  if (state.selecting) announce('批量模式：点卡片或词条勾选，底部可以移动或删除');
}
function toggleSelect(tag) {
  if (state.selected.has(tag)) state.selected.delete(tag); else state.selected.add(tag);
  renderCards(true);
  renderSelectionBar();
}
function handleTagClick(group, tag) {
  if (state.selecting) return toggleSelect(tag);
  copyTag(group, tag);
}
function renderSelectionBar() {
  $('#select-count').textContent = `已选 ${state.selected.size} 条`;
  $('#select-move').disabled = !state.selected.size;
  $('#select-new-subgroup').disabled = !state.selected.size || !state.current || state.current === '整合串';
  $('#select-translate').disabled = !selectedEntries().some(({ group }) => !String(group).startsWith('画师'));
  $('#select-delete').disabled = !state.selected.size;
}
async function createSubgroupAndMoveSelected() {
  const items = selectedEntries();
  if (!items.length || !state.current || state.current === '整合串') return;
  const parent = state.current;
  const out = await formDialog(`将 ${items.length} 条移入「${groupLabel(parent)}」的新子组`, [{ name: 'name', label: '子组名称', required: true }]);
  if (!out) return;
  const label = out.name.trim();
  if (!label) return announce('子组名称不能为空');
  const key = `${parent}/${label}`;
  if (state.groups[key]) return announce(`「${label}」子组已存在`);
  state.groups[key] = { prefix: '', suffix: '', sort_mode: 'asc', dir: '', tags: [], parent, label };
  state.current = key;
  expandGroupPath(key);
  await persist();
  await moveSelected(key);
}
// 按分组批量修正译名：词典优先、Google 补漏、强制覆盖；覆盖前主进程已备份，这里记录撤回凭据。
async function retranslateGroupNotes(group = state.current) {
  const data = group ? state.groups[group] : null;
  if (!data || !Array.isArray(data.tags) || !data.tags.length) return announce('请先选择一个有词条的分组');
  if (String(group).startsWith('画师') || group === '整合串') return announce('画师分组和整串留档不做译名修正');
  const count = data.tags.filter(t => t && String(t.text || '').trim()).length;
  if (!count) return announce('该分组没有可修正的词条');
  const confirmDialog = await new Promise(resolve => {
    const dlg = $('#modal');
    dlg.onclose = null;
    dlg.returnValue = '';
    dlg.innerHTML = `<div class="form"><h2>批量修正译名</h2><p class="pi-hint">将重译「${esc(groupLabel(group))}」的 <b>${count}</b> 条词条：词典优先、Google 补漏，<b>覆盖现有中文说明</b>。修正前会自动备份，完成后可一键撤回。翻译内容会发送给 Google（如词典未覆盖），请留意费用。</p><div class="form-buttons"><button type="button" class="form-cancel">取消</button><button type="button" class="primary rt-confirm">开始修正</button></div></div>`;
    dlg.querySelector('.form-cancel').onclick = () => { dlg.close(); resolve(false); };
    dlg.querySelector('.rt-confirm').onclick = () => { dlg.close(); resolve(true); };
    dlg.showModal();
  });
  if (!confirmDialog) return;
  announce('正在修正译名…');
  try {
    const result = await api.retranslateGroup(group);
    if (result?.changed) {
      state.lastRetranslate = { backup: result.backup, group, notes: result.notes };
      await reloadAfterImport();
      announce(`已修正 ${result.changed} 条（词典 ${result.byDictionary} · Google ${result.byGoogle}），可点「⋯ → 撤回上次译名修正」回退`);
    } else announce('没有需要修正的译名');
  } catch (e) { announce(`修正失败：${e.message}`); }
}
async function undoRetranslateNotes() {
  const last = state.lastRetranslate;
  if (!last) return announce('本次会话还没有可撤回的译名修正');
  try {
    const result = await api.undoRetranslate(last);
    state.lastRetranslate = null;
    await reloadAfterImport();
    announce(`已撤回 ${result.restored} 条译名`);
  } catch (e) { announce(`撤回失败：${e.message}`); }
}
async function translateSelectedNotes() {
  const items = selectedEntries().filter(({ group }) => !String(group).startsWith('画师'));
  if (!items.length) return announce('所选记录中没有可翻译的提示词');
  const button = $('#select-translate'); button.disabled = true; button.textContent = '翻译中…';
  try {
    const pending = [];
    for (let start = 0; start < items.length; start += 16) {
      const batch = items.slice(start, start + 16);
      const local = await Promise.all(batch.map(({ group, tag }) => tag.note ? '' : localTranslation(group, tag)));
      local.forEach((zh, index) => { if (zh) items[start + index].tag.note = zh; else if (!items[start + index].tag.note) pending.push(items[start + index]); });
    }
    let onlineCount = 0;
    if (pending.length) {
      const status = await api.translationStatus();
      if (!status.configured) { await persist(); await openTranslationSettings(); return; }
      const translated = await translateGoogleBatch(pending.map(({ tag }) => tag.text));
      pending.forEach(({ tag }, index) => { if (translated[index] && translated[index] !== tag.text) { tag.note = translated[index]; onlineCount++; } });
    }
    await persist();
    announce(`已补全 ${items.filter(({ tag }) => Boolean(tag.note)).length} 条说明（Google 在线 ${onlineCount} 条）`);
  } catch (e) { announce(`在线翻译失败：${e.message}`); }
  finally { button.disabled = false; button.textContent = '翻译说明'; }
}
// 两级选择：先选大分类，再选它下面的小分类（没有子分类时就用大分类本身）。
// 逐级级联：先选顶层分类（画师/画面与风格/…），选了才出现下一级，有几层就出几个下拉。
function childrenOfGroup(name) {
  return Object.keys(state.groups)
    .filter(key => state.groups[key].parent === name)
    .map(key => ({ name: key, label: groupLabel(key) }));
}
function expandGroupNode(node, depth = 0) {
  if (depth > 6) return node;
  const children = childrenOfGroup(node.name);
  if (children.length) node.children = children.map(child => expandGroupNode(child, depth + 1));
  return node;
}
function folderTree(folderKey) {
  return folderRows(folderKey).map(row => expandGroupNode({ name: row.name, label: row.label }));
}
function chooseTargetGroup(title) {
  return new Promise(resolve => {
    const dlg = $('#modal');
    dlg.onclose = null;
    const folders = state.sections
      .filter(section => folderRows(section.key).length)
      .map(section => ({ key: section.key, label: section.label }));
    if (unsectionedGroups().length) folders.push({ key: UNSECTIONED_KEY, label: '独立顶级' });
    if (!folders.length) return resolve(null);
    dlg.innerHTML = `<form method="dialog" class="form"><h2>${esc(title)}</h2><div class="mv-levels"></div><div class="form-buttons"><button type="button" class="mv-cancel">取消</button><button value="ok" class="primary" disabled>确定</button></div></form>`;
    const levels = dlg.querySelector('.mv-levels');
    const confirmButton = dlg.querySelector('button[value="ok"]');
    let target = '';
    const removeFrom = index => { [...levels.children].forEach((element, i) => { if (i >= index) element.remove(); }); };
    const addSelect = (level, options, label, onPick) => {
      const wrapper = document.createElement('label');
      wrapper.className = 'mv-level';
      wrapper.innerHTML = `${esc(label)}<select class="mv-select">${options.map(([value, text]) => `<option value="${esc(value)}">${esc(text)}</option>`).join('')}</select>`;
      levels.append(wrapper);
      const select = wrapper.querySelector('select');
      select.onchange = () => onPick(select.value);
      return select;
    };
    const showGroups = (level, nodes) => {
      removeFrom(level);
      if (!nodes.length) { target = ''; confirmButton.disabled = true; return; }
      const select = addSelect(level, nodes.map(node => [node.name, node.label]), level === 1 ? '子分类' : '更下一层', value => {
        removeFrom(level + 1);
        const node = nodes.find(item => item.name === value);
        target = value;
        confirmButton.disabled = false;
        if (node?.children?.length) showGroups(level + 1, node.children);
      });
      select.onchange();
    };
    const folderSelect = addSelect(0, folders.map(folder => [folder.key, folder.label]), '分类', () => {
      removeFrom(1);
      target = '';
      confirmButton.disabled = true;
      const key = folderSelect.value;
      const nodes = folderTree(key);
      // 父分类本身也是合法目标（例如把分组直接移到「画师」下），排在子分类前面。
      if (state.groups[key] && !nodes.some(node => node.name === key)) nodes.unshift({ name: key, label: `${groupLabel(key)}（整个分组）`, children: [] });
      showGroups(1, nodes);
    });
    folderSelect.onchange();
    const cancelButton = dlg.querySelector('.mv-cancel');
    if (cancelButton) cancelButton.onclick = () => dlg.close();
    dlg.onclose = () => resolve(dlg.returnValue === 'ok' ? target : null);
    // 每次打开都清空 returnValue，否则上一次点过「确定」后，这次按 Esc 会带着旧值被当成确认。
    dlg.returnValue = '';
    dlg.showModal();
  });
}
// 选择集里存的是 tag 对象，这里反查它当前所属的分组，避免结构不一致。
function selectedEntries() {
  const entries = [];
  for (const [group, data] of Object.entries(state.groups)) {
    for (const tag of data.tags || []) if (state.selected.has(tag)) entries.push({ group, tag });
  }
  return entries;
}
async function moveEntriesToGroup(items, target, { exitSelecting = false } = {}) {
  if (!state.groups[target]) return announce('目标分组不存在');
  const pending = items.filter(item => item.group !== target && state.groups[item.group]?.tags?.includes(item.tag));
  if (!pending.length) return;
  // 一次 IPC 批量搬图；单条拖放和批量移动共用同一条落盘、图片迁移与撤回路径。
  const withFolder = pending.filter(item => item.tag.folder);
  let mapping = new Map();
  if (withFolder.length) {
    try {
      const results = await api.moveImagesMany(withFolder.map(item => ({ rel: item.tag.folder, target })));
      mapping = new Map(results.map(result => [result.rel, result.moved]));
    } catch (e) { announce(`搬图失败：${e.message}`); }
  }
  const moved = [];
  for (const item of pending) {
    const list = state.groups[item.group]?.tags || [];
    const index = list.indexOf(item.tag);
    if (index < 0) continue;
    list.splice(index, 1);
    const oldFolder = item.tag.folder;
    const newFolder = oldFolder ? (mapping.get(oldFolder) || oldFolder) : '';
    item.tag.folder = newFolder;
    clearThumbCache(oldFolder, newFolder);
    state.groups[target].tags.push(item.tag);
    moved.push({ tag: item.tag, from: item.group, to: target, index, oldFolder, newFolder });
  }
  if (!moved.length) return;
  state.items = state.items.map(entry => {
    const movedEntry = moved.find(item => item.tag === entry.tag);
    return movedEntry ? { ...entry, group: target } : entry;
  });
  if (exitSelecting) setSelecting(false);
  announce(`已移动 ${moved.length} 条到「${groupLabel(target)}」（可撤回）`);
  pushUndo(`移动 ${moved.length} 条词条`, async () => {
    const back = moved.filter(entry => entry.newFolder && entry.newFolder !== entry.oldFolder);
    let backMap = new Map();
    if (back.length) {
      try {
        const results = await api.moveImagesMany(back.map(entry => ({ rel: entry.newFolder, target: entry.from })));
        backMap = new Map(results.map(result => [result.rel, result.moved]));
      } catch {}
    }
    for (const entry of [...moved].reverse()) {
      const toList = state.groups[entry.to]?.tags || [];
      const at = toList.indexOf(entry.tag);
      if (at >= 0) toList.splice(at, 1);
      if (entry.newFolder && backMap.get(entry.newFolder)) entry.tag.folder = backMap.get(entry.newFolder);
      clearThumbCache(entry.newFolder, entry.tag.folder);
      const fromList = state.groups[entry.from]?.tags;
      if (fromList) fromList.splice(Math.min(entry.index, fromList.length), 0, entry.tag);
    }
    state.items = state.items.map(entry => {
      const movedEntry = moved.find(item => item.tag === entry.tag);
      return movedEntry ? { ...entry, group: movedEntry.from } : entry;
    });
    await persist();
  });
  await persist({ render: !exitSelecting });
}
async function moveSelected(targetOverride = null) {
  const items = selectedEntries();
  if (!items.length) return;
  // 只有有效的分组名才作为显式目标，否则走目标分组选单。
  const explicit = typeof targetOverride === 'string' && state.groups[targetOverride] ? targetOverride : '';
  const target = explicit || await chooseTargetGroup(`移动 ${items.length} 条词条`);
  if (!target) return;
  const button = $('#select-move');
  button.disabled = true; button.textContent = '移动中…';
  try { await moveEntriesToGroup(items, target, { exitSelecting: true }); }
  finally { button.disabled = false; button.textContent = '移动到…'; }
}
async function deleteSelected() {
  const items = selectedEntries();
  if (!items.length || !confirm(`删除选中的 ${items.length} 条词条？图片先放进回收站，可撤回。`)) return;
  const withFolder = items.filter(item => item.tag.folder);
  let trashMap = new Map();
  if (withFolder.length) {
    try {
      const results = await api.trashImagesMany(withFolder.map(item => item.tag.folder));
      trashMap = new Map(results.map(result => [result.rel, result.trash]));
    } catch (e) { announce(`回收图片失败：${e.message}`); }
  }
  const removed = [];
  for (const item of items) {
    const list = state.groups[item.group]?.tags || [];
    const index = list.indexOf(item.tag);
    if (index < 0) continue;
    list.splice(index, 1);
    removed.push({ tag: item.tag, group: item.group, index, folder: item.tag.folder, trash: trashMap.get(item.tag.folder) || '' });
  }
  setSelecting(false);
  announce(`已删除 ${removed.length} 条（可撤回）`);
  pushUndo(`删除 ${removed.length} 条词条`, async () => {
    for (const entry of [...removed].reverse()) {
      const list = state.groups[entry.group]?.tags;
      if (list) list.splice(Math.min(entry.index, list.length), 0, entry.tag);
      if (entry.trash && entry.folder) await api.trashRestore(entry.trash, entry.folder);
    }
    await persist();
  });
  await persist({ render: false });
}

function comboGroupName(group) {
  return String(group).startsWith('画师') ? '画师' : groupLabel(group);
}
function comboGroups() {
  const order = [], map = new Map();
  for (const item of state.items) {
    if (!map.has(item.group)) { map.set(item.group, []); order.push(item.group); }
    map.get(item.group).push(item);
  }
  return order.map(group => ({ group, items: map.get(group) }));
}
function getOutput() {
  const sep = $('#separator').value.replaceAll('\\n', '\n');
  return comboGroups().map(({ group, items }) => `<${comboGroupName(group)}>\n${items.map(x => format(x.group, x.tag)).join(sep)}`).join('\n');
}
// 送生图时去掉 <分组> 标记，只留合法 tag。
function comboPrompt() {
  const sep = $('#separator').value.replaceAll('\\n', '\n');
  return comboGroups().map(({ items }) => items.map(x => format(x.group, x.tag)).join(sep)).join(sep);
}
function renderCombo() {
  const box = $('#combo-scroll');
  box.innerHTML = '<div class="combo-section">当前组合</div>';
  if (!state.items.length) box.insertAdjacentHTML('beforeend', '<div class="combo-section">组合列表为空<br>从中间列表添加画师串</div>');
  const indexOf = new Map(state.items.map((item, index) => [item, index]));
  for (const { group, items } of comboGroups()) {
    const head = document.createElement('div');
    head.className = 'combo-group';
    head.textContent = comboGroupName(group);
    box.append(head);
    for (const item of items) {
      const i = indexOf.get(item);
      const row = document.createElement('div'); row.className = `combo-row ${catClass(item.group)}`;
      const zh = item.tag.note?.trim() ? ` · ${item.tag.note.trim()}` : '';
      row.innerHTML = `<span title="${esc(item.tag.text + zh)}">${String(i + 1).padStart(2, '0')} &nbsp;${esc(item.tag.text)}</span><button aria-label="移除">×</button>`;
      row.querySelector('button').onclick = () => { state.items.splice(i, 1); renderCombo(); };
      row.draggable = true;
      row.ondragstart = e => { state.comboDragFrom = i; row.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; try { e.dataTransfer.setData('text/plain', 'move'); } catch {} };
      row.ondragend = () => { state.comboDragFrom = null; row.classList.remove('dragging'); };
      row.ondragover = e => { if (state.comboDragFrom === null || state.comboDragFrom === i) return; e.preventDefault(); row.classList.add('drop-over'); };
      row.ondragleave = () => row.classList.remove('drop-over');
      row.ondrop = e => {
        e.preventDefault(); row.classList.remove('drop-over');
        const from = state.comboDragFrom;
        if (from === null || from === i) return;
        const [moved] = state.items.splice(from, 1);
        state.items.splice(i, 0, moved);
        state.comboDragFrom = null; renderCombo();
      };
      box.append(row);
    }
  }
  box.insertAdjacentHTML('beforeend', '<div class="combo-section">已记录组合</div>');
  for (const r of [...state.history].reverse()) {
    const row = document.createElement('div'); row.className = 'combo-row';
    row.innerHTML = `<span>${esc(r.title || r.created || '组合记录')}</span><button title="删除">×</button>`;
    row.querySelector('span').onclick = () => { $('#output').value = r.text; $('#selected-count').textContent = '已载入记录'; };
    row.querySelector('button').onclick = async () => { state.history = state.history.filter(x => x !== r); await api.saveHistory(state.history); renderCombo(); };
    box.append(row);
  }
  $('#output').value = getOutput();
  $('#selected-count').textContent = `已选择 ${state.items.length} 项`;
}
async function openComboEditor() {
  if (!state.items.length) return announce('请先添加画师串');
  const out = await formDialog('编辑组合（每行一个画师串，调整顺序后应用）', [{ name: 'items', label: '组合顺序', type: 'textarea', required: true }], { items: state.items.map(x => x.tag.text).join('\n') });
  if (!out) return;
  const names = out.items.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const pool = [...state.items];
  state.items = names.map(n => { const i = pool.findIndex(x => x.tag.text === n); return i >= 0 ? pool.splice(i, 1)[0] : null; }).filter(Boolean);
  renderCombo();
}
function piOptions(selected, opts) { return ['<option value="">待选择…</option>', ...opts.map(o => `<option value="${esc(o.key)}"${o.key === selected ? ' selected' : ''}>${esc(o.label)}</option>`)].join(''); }
// ===== 整串块视图：按分类分块、拖拽换块/换序、文本模式对照 =====
let beState = null;
function beSep() { return ($('#be-sep')?.value || ', ').replaceAll('\\n', '\n'); }
function beWeightOf(tag) { const n = Number(tag.weight); return Number.isFinite(n) ? n : 1; }
function beFormat(tag) { const w = beWeightOf(tag); return Math.abs(w - 1) < 0.001 ? tag.text : `${num(w)}::${tag.text}::`; }
function beText() { return beState.blocks.flatMap(block => block.tags).map(beFormat).join(beSep()); }
function beEntryBlocks(entries) {
  const blocks = [], index = new Map();
  for (const entry of entries) {
    const cat = entry.suggested || '未分类';
    if (!index.has(cat)) { index.set(cat, { cat, tags: [] }); blocks.push(index.get(cat)); }
    index.get(cat).tags.push({ text: entry.text, weight: Number(entry.weight ?? 1), zh: entry.zh || '' });
  }
  return blocks;
}
function beCount() { return beState.blocks.reduce((n, block) => n + block.tags.length, 0); }
function beRefreshStats() {
  if (!beState) return;
  const text = beText();
  $('#be-stats').textContent = `${beState.blocks.length} 块 · ${beCount()} 条 · ${text.length} 字符`;
  $('#be-count').textContent = `共 ${beCount()} 条`;
  if (beState.mode === 'blocks') $('#be-text').value = text;
}
function renderBlockEditor() {
  const box = $('#be-blocks');
  box.innerHTML = '';
  beState.blocks.forEach((block, bi) => {
    const el = document.createElement('section');
    el.className = `be-block ${catClass(block.cat)}`;
    el.dataset.bi = bi;
    const title = block.cat === '未分类' ? '未分类' : groupLabel(block.cat);
    el.innerHTML = `<header class="be-head" draggable="true" title="拖动换顺序"><span class="be-grip">⋮⋮</span><span class="be-title">${esc(title)}</span><span class="be-n">${block.tags.length}</span><span class="be-tools"><button class="be-scale" data-f="0.9" title="整块权重 ×0.9">−10%</button><button class="be-scale" data-f="1.1" title="整块权重 ×1.1">+10%</button><button class="be-block-add" title="用词典加词">＋</button><button class="be-block-del" title="从输出里移除这个块">×</button></span></header><div class="be-tags"></div>`;
    const body = el.querySelector('.be-tags');
    if (!block.tags.length) body.innerHTML = '<span class="be-empty">拖动词条到这里，或点右上角 ＋ 用词典加</span>';
    block.tags.forEach((tag, ti) => {
      const chip = document.createElement('span');
      chip.className = 'be-tag';
      chip.dataset.ti = ti;
      chip.draggable = true;
      chip.title = tag.zh ? `${tag.text}\n中文：${tag.zh}` : tag.text;
      chip.innerHTML = `<input class="be-w" type="number" step="0.1" min="-10" max="10" value="${num(tag.weight)}" title="权重"><span class="be-name">${esc(tag.text)}</span>${tag.zh ? `<span class="be-zh">${esc(tag.zh)}</span>` : ''}<button class="be-del" title="移除">×</button>`;
      chip.querySelector('.be-w').onchange = e => { tag.weight = weight(e.target.value); beRefreshStats(); };
      chip.querySelector('.be-del').onclick = e => { e.stopPropagation(); block.tags.splice(ti, 1); renderBlockEditor(); };
      body.append(chip);
    });
    el.querySelectorAll('.be-scale').forEach(button => {
      button.onclick = () => scaleBlock(bi, Number(button.dataset.f));
    });
    el.querySelector('.be-block-add').onclick = () => openBlockDrawer(bi);
    el.querySelector('.be-block-del').onclick = () => {
      if (!confirm(`把「${title}」整块从输出里移除（${block.tags.length} 条）？`)) return;
      beState.blocks.splice(bi, 1);
      const drawer = $('#be-drawer');
      if (drawer) drawer.hidden = true;
      renderBlockEditor();
    };
    box.append(el);
  });
  beRefreshStats();
}
function beMoveTag(fromBi, fromTi, toBi, toTi, after) {
  const source = beState.blocks[fromBi], target = beState.blocks[toBi];
  if (!source || !target) return;
  let index = toTi === null || toTi === undefined ? target.tags.length : toTi + (after ? 1 : 0);
  if (fromBi === toBi && fromTi < index) index--;
  if (source === target && fromTi === index) return;
  const [tag] = source.tags.splice(fromTi, 1);
  if (!tag) return;
  target.tags.splice(index, 0, tag);
  renderBlockEditor();
}
function beMoveBlock(fromBi, toBi, after) {
  let index = toBi + (after ? 1 : 0);
  if (fromBi < index) index--;
  if (index === fromBi) return;
  const [block] = beState.blocks.splice(fromBi, 1);
  if (!block) return;
  beState.blocks.splice(index, 0, block);
  renderBlockEditor();
}
function beBindDrag() {
  const box = $('#be-blocks');
  let drag = null;
  const clear = () => box.querySelectorAll('.dragging,.drop-over').forEach(el => el.classList.remove('dragging', 'drop-over'));
  box.addEventListener('dragstart', e => {
    const tagEl = e.target.closest('.be-tag');
    const blockEl = e.target.closest('.be-block');
    if (tagEl) { drag = { kind: 'tag', bi: +blockEl.dataset.bi, ti: +tagEl.dataset.ti }; tagEl.classList.add('dragging'); }
    else if (blockEl) { drag = { kind: 'block', bi: +blockEl.dataset.bi }; blockEl.classList.add('dragging'); }
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', 'move'); } catch {}
  });
  box.addEventListener('dragend', () => { drag = null; clear(); });
  box.addEventListener('dragover', e => {
    if (!drag) return;
    const over = e.target.closest('.be-block');
    if (!over) return;
    e.preventDefault();
    if (!over.classList.contains('drop-over')) { clear(); over.classList.add('drop-over'); }
  });
  box.addEventListener('drop', e => {
    if (!drag) return;
    const overBlock = e.target.closest('.be-block');
    if (!overBlock) return;
    e.preventDefault();
    const rect = overBlock.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    const toBi = +overBlock.dataset.bi;
    const overTag = e.target.closest('.be-tag');
    if (drag.kind === 'tag') beMoveTag(drag.bi, drag.ti, toBi, overTag ? +overTag.dataset.ti : null, after);
    else beMoveBlock(drag.bi, toBi, after);
    drag = null; clear();
  });
}
async function beToggleMode() {
  if (!beState) return;
  const blocksEl = $('#be-blocks'), textEl = $('#be-text'), button = $('#be-mode');
  if (beState.mode === 'blocks') {
    textEl.value = beText();
    beState.mode = 'text';
    blocksEl.hidden = true; textEl.hidden = false;
    button.textContent = '块模式'; button.setAttribute('aria-pressed', 'true');
  } else {
    let parsed;
    try { parsed = await api.promptParse(textEl.value); }
    catch (e) { return announce(`解析失败：${e.message}`); }
    beState.blocks = beEntryBlocks(parsed.entries);
    beState.mode = 'blocks';
    textEl.hidden = true; blocksEl.hidden = false;
    button.textContent = '文本模式'; button.setAttribute('aria-pressed', 'false');
    renderBlockEditor();
  }
}
function beStamp() { return new Date().toLocaleString('zh-CN', { hour12: false }); }
// 块级权重：整块 ×0.9 / ×1.1，逐条 clamp，不改变块内顺序。
function scaleBlock(bi, factor) {
  if (!beState) return;
  const block = beState.blocks[bi];
  if (!block || !Number.isFinite(factor)) return;
  block.tags.forEach(tag => { tag.weight = weight(Number(tag.weight || 1) * factor); });
  renderBlockEditor();
  announce(`「${block.cat === '未分类' ? '未分类' : groupLabel(block.cat)}」权重 ×${factor}`);
}
// 块内词典抽屉：点块右上角 ＋ 在块视图右侧滑出，点结果直接加进这个块。
function openBlockDrawer(bi) {
  if (!beState) return;
  const block = beState.blocks[bi];
  if (!block) return;
  const drawer = $('#be-drawer');
  if (!drawer) return;
  const title = block.cat === '未分类' ? '未分类' : groupLabel(block.cat);
  drawer.hidden = false;
  renderDictPanel(drawer, {
    label: `加入「${title}」`,
    onClose: () => { drawer.hidden = true; },
    onAdd: item => {
      block.tags.push({ text: item.tag, weight: 1, zh: item.zh || '' });
      renderBlockEditor();
      announce(`已加入「${title}」：${item.tag}`);
    }
  });
}
// 整串是最高层记录：块视图里看结构、调权重、换分类，再复制或覆盖/另存。
async function openBlockEditor(group, tag) {
  const dlg = $('#modal');
  let parsed;
  try { parsed = await api.promptParse(String(tag.text || '')); }
  catch (e) { return alert(`打开块视图失败：${e.message}`); }
  beState = { dlg, tag, group, blocks: beEntryBlocks(parsed.entries), mode: 'blocks' };
  dlg.onclose = () => { beState = null; };
  dlg.innerHTML = `<div class="import-step block-step"><h2>整串块视图 <small class="pi-sum">${esc(tag.display_name || '未命名导入')}</small></h2><div class="be-body"><div class="be-main"><div class="be-toolbar"><button id="be-mode" aria-pressed="false" title="Ctrl+E 切换文本 / 块">文本模式</button><span id="be-stats" class="be-stats"></span><label class="be-sep">分隔符 <input id="be-sep" value=", " maxlength="6"></label><span class="be-hint">拖词条换分类，拖块标题换顺序</span></div><div id="be-blocks" class="be-blocks"></div><textarea id="be-text" class="import-raw" spellcheck="false" hidden></textarea></div><aside id="be-drawer" class="be-drawer" hidden></aside></div><div class="be-footer"><span id="be-count" class="be-count"></span><div class="form-buttons"><button id="be-copy">复制</button><button id="be-reparse">重新解析入库</button><button id="be-saveas">另存新整串</button><button class="primary" id="be-overwrite">覆盖保存</button><button id="be-close">关闭</button></div></div></div>`;
  dlg.showModal();
  beBindDrag();
  renderBlockEditor();
  $('#be-sep').oninput = () => { beRefreshStats(); if (beState && beState.mode === 'blocks') $('#be-text').value = beText(); };
  $('#be-mode').onclick = beToggleMode;
  $('#be-close').onclick = () => dlg.close();
  $('#be-copy').onclick = () => { api.copy(beText()); announce('已复制块视图输出'); };
  $('#be-reparse').onclick = () => { const text = beText(); dlg.close(); openPromptImport({ raw: text, name: tag.display_name || '', mode: 'merge', save: false }); };
  $('#be-saveas').onclick = async () => {
    const text = beText().trim();
    if (!text) return announce('没有可保存的内容');
    state.groups['整合串']?.tags.unshift({ text, weight: 1, link: '', folder: '', display_name: `${tag.display_name || '整串'} · 编辑`, labels: ['整串', `${beCount()}词`], note: `${beStamp()} · 块视图另存` });
    dlg.close();
    await persist();
    announce('已另存为新的整串');
  };
  $('#be-overwrite').onclick = async () => {
    const text = beText().trim();
    if (!text) return announce('没有可保存的内容');
    tag.text = text;
    tag.labels = ['整串', `${beCount()}词`];
    tag.note = `${beStamp()} · 块视图编辑`;
    dlg.close();
    await persist();
    announce('整串已按块视图覆盖保存');
  };
  dlg.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'e') { e.preventDefault(); beToggleMode(); }
  });
}
// 所有「入库」都走这里：整串粘贴的确认、Danbooru 整组加入共用同一条 prompt:commit 管线。
async function commitImport(payload) {
  const result = await api.promptCommit(payload);
  await reloadAfterImport();
  return result;
}

async function reloadAfterImport() {
  const snap = await api.snapshot();
  state.groups = snap.groups;
  if (snap.sections) state.sections = snap.sections;
  state.current = state.current && state.groups[state.current] ? state.current : pickCurrent();
  state.virtualKey = null;
  refreshGroups(); renderCards(true); renderCombo();
}
// 画师 / 质量词模式下没有分类歧义：整段直接钉到目标分组，只留权重和翻译可改。
function pinParsedEntries(parsed, mode, target) {
  if (mode === 'merge') return parsed;
  for (const e of parsed.entries) {
    e.suggested = target;
    delete e.alt;
    if (mode === 'artist') {
      e.text = String(e.text || '').replace(/^artist\s*[:：]\s*/i, '').trim();
      e.isArtistPrefix = false;
      e.zh = '';
      e.enSuggestion = '';
    }
  }
  return parsed;
}
async function pasteAndImport(mode = pasteModeFor()) {
  try {
    const text = String(await api.readClipboard() || '').trim();
    if (!text) {
      // 只有一个粘贴入口：剪贴板为空时直接落到同一个手动输入面板，而不是再放一个工具栏按钮。
      announce('剪贴板里没有文本，已打开手动输入');
      openPromptImport({ mode, target: defaultTargetFor(mode) });
      return;
    }
    await openPasteMatch({ raw: text, mode, target: defaultTargetFor(mode) });
  } catch (e) { announce(`读取剪贴板失败：${e.message}`); }
}
// 粘贴匹配：上半部分是解析后的词条块，下面是库内命中的词条卡片（有图就显示预览图）。
// 命中项默认全选，点卡片取消；可以直接加入右侧组合，也可以转去原来的入库确认。
// 粘贴串里的权重优先于库内权重：生成一个副本进组合，避免把 0.7 变成 1。
function matchedComboTag(match) {
  const pasted = Number(match.entry?.weight ?? 1);
  const own = Number(match.tag.weight ?? 1);
  return Number.isFinite(pasted) && Math.abs(pasted - own) > 0.001 ? { ...match.tag, weight: pasted } : match.tag;
}
function findLibraryMatches(entries) {  const index = new Map();
  for (const [group, data] of Object.entries(state.groups)) {
    if (group === '整合串') continue;
    for (const tag of data.tags || []) {
      if (isSectionMarkerText(tag.text)) continue;
      const key = normKey(String(tag.text || '').replace(/^artist\s*[:：]\s*/i, ''));
      if (!key) continue;
      if (!index.has(key)) index.set(key, []);
      index.get(key).push({ group, tag });
    }
  }
  const matches = [], unmatched = [], seen = new Set();
  for (const entry of entries) {
    const key = normKey(String(entry.text || '').replace(/^artist\s*[:：]\s*/i, ''));
    const hits = index.get(key) || [];
    if (!hits.length) { unmatched.push(entry); continue; }
    const hit = hits.find(item => isArtistGroup(item.group)) || hits[0];
    const id = `${hit.group}\u0000${hit.tag.text}`;
    if (seen.has(id)) continue;
    seen.add(id);
    matches.push({ group: hit.group, tag: hit.tag, entry });
  }
  return { matches, unmatched };
}
async function openPasteMatch(prefill = {}) {
  const raw = String(prefill.raw || '').trim();
  if (!raw) return announce('没有可匹配的内容');
  let parsed;
  try { parsed = await api.promptParse(raw); }
  catch (e) { return announce(`解析失败：${e.message}`); }
  const allEntries = (parsed.entries || []).filter(entry => entry.text && !isSectionMarkerText(entry.text)).slice(0, 300);
  const negativeCount = allEntries.filter(entry => entry.negative).length;
  const entries = allEntries.filter(entry => !entry.negative);
  if (!entries.length) return announce(negativeCount ? '只解析到负面提示词，已忽略' : '没有解析到词条');
  const { matches, unmatched } = findLibraryMatches(entries);
  const directTarget = String(prefill.target || state.current || '');
  const canQuickImport = Boolean(directTarget && state.groups[directTarget] && !unmatched.length && matches.length === entries.length && matches.every(match => match.group === directTarget));
  // 按分类分块：解析结果更像图 2 的 tag 块，而不是一整片 chips。
  const entryGroups = new Map();
  for (const entry of entries) {
    const cat = entry.suggested || '未分类';
    if (!entryGroups.has(cat)) entryGroups.set(cat, []);
    entryGroups.get(cat).push(entry);
  }
  const chipOf = entry => {
    const w = Number(entry.weight ?? 1);
    return `<span class="pm-chip ${catClass(entry.suggested || state.current)}" title="${esc(entry.zh || entry.text)}"><span class="chip-weight${w === 1 ? ' dim' : ''}">${num(entry.weight)}</span><span class="pm-name">${esc(entry.text)}</span>${entry.zh ? `<span class="pm-zh">${esc(entry.zh)}</span>` : ''}</span>`;
  };
  const blocks = [...entryGroups.entries()].map(([cat, list]) => `<section class="pm-block ${catClass(cat)}"><header><span class="pm-block-title">${esc(cat === '未分类' ? '未分类' : groupLabel(cat))}</span><span class="pm-block-count">${list.length}</span></header><div class="pm-chip-wrap">${list.map(chipOf).join('')}</div></section>`).join('');
  // 库内匹配按来源分组；卡片用全局 matches 下标，保证「加入组合」仍按粘贴顺序。
  const matchGroups = new Map();
  matches.forEach((match, index) => {
    if (!matchGroups.has(match.group)) matchGroups.set(match.group, []);
    matchGroups.get(match.group).push({ match, index });
  });
  const cardOf = (match, index) => `<article class="pm-card selected ${catClass(match.group)}" data-i="${index}" title="${esc(match.tag.text + (match.tag.note ? `\n${match.tag.note}` : ''))}"><span class="pm-thumb pm-thumb-empty">${esc(String(match.tag.display_name || match.tag.text || '?').slice(0, 1).toUpperCase())}</span><div class="pm-body"><div class="pm-title">${esc(match.tag.display_name || match.tag.text)}</div>${match.tag.note ? `<div class="pm-zh">${esc(match.tag.note)}</div>` : ''}<div class="pm-group">${esc(groupLabel(match.group))}${Number(match.tag.weight ?? 1) !== 1 ? ` · 库权重 ${num(match.tag.weight)}` : ''}${Number(match.entry.weight ?? 1) !== Number(match.tag.weight ?? 1) ? ` · 粘贴权重 ${num(match.entry.weight)}` : ''}</div></div></article>`;
  const matchBlocks = [...matchGroups.entries()].map(([group, list]) => `<section class="pm-match-group ${catClass(group)}"><header><span>${esc(groupLabel(group))}</span><span class="pm-block-count">${list.length}</span></header><div class="pm-grid">${list.map(({ match, index }) => cardOf(match, index)).join('')}</div></section>`).join('');
  const missing = unmatched.map(entry => `<span class="pm-chip ghost" title="库内没有：${esc(entry.text)}"><span class="pm-name">${esc(entry.text)}</span></span>`).join('');
  const dlg = $('#modal');
  dlg.onclose = null;
  dlg.innerHTML = `<div class="import-step paste-match"><h2>粘贴匹配 <small class="pi-sum">${entries.length} 条 · 库内匹配 ${matches.length} 条 · 未匹配 ${unmatched.length} 条${negativeCount ? ` · 已忽略负面 ${negativeCount} 条` : ''}</small></h2><p class="pi-hint">上面是解析后的词条（按分类分块）；下面是库里已有（带图会显示预览图）的条目。点卡片可取消，选中项可以加入组合或入库。</p><section class="pm-pane"><div class="pm-pane-head"><span>解析结果</span><span class="pm-count">${entries.length} 条 · ${entryGroups.size} 类</span></div><div class="pm-blocks">${blocks}</div></section>${matches.length ? `<section class="pm-pane"><div class="pm-pane-head"><span>库内匹配</span><span class="pm-count">${matches.length} 条 · ${matchGroups.size} 组</span><span class="pm-grow"></span><button type="button" class="pm-mini" id="pm-select-all">全选</button><button type="button" class="pm-mini" id="pm-select-none">全不选</button></div><div class="pm-match-blocks">${matchBlocks}</div></section>` : '<div class="empty-hint">库里没有匹配的条目，可以直接入库。</div>'}${unmatched.length ? `<details class="pm-missing-box"><summary>库内没有（${unmatched.length}）</summary><div class="pm-chip-wrap">${missing}</div></details>` : ''}<div class="pm-footer"><span id="pm-state"></span><div class="form-buttons"><button id="pm-close">关闭</button><button id="pm-copy">复制匹配</button>${canQuickImport ? '<button id="pm-quick-import" class="primary">确认当前分组</button>' : ''}<button id="pm-import">去入库确认…</button><button class="primary" id="pm-combo">加入组合</button></div></div></div>`;
  dlg.showModal();
  const cardsEl = [...dlg.querySelectorAll('.pm-card')];
  const selectedIndexes = () => new Set(cardsEl.filter(card => card.classList.contains('selected')).map(card => Number(card.dataset.i)));
  const pickedMatches = () => {
    const selected = selectedIndexes();
    return matches.filter((_, index) => selected.has(index));
  };
  const updateState = () => {
    const picked = selectedIndexes().size;
    dlg.querySelector('#pm-state').textContent = `已选 ${picked}/${matches.length} 条匹配`;
    dlg.querySelector('#pm-combo').disabled = picked === 0;
  };
  cardsEl.forEach(card => {
    card.onclick = () => { card.classList.toggle('selected'); updateState(); };
    const match = matches[Number(card.dataset.i)];
    const thumb = card.querySelector('.pm-thumb');
    if (!match.tag.folder || !thumb) return;
    firstImageCached(match.tag.folder).then(src => {
      if (!src || !thumb.isConnected) return;
      if (thumb.tagName === 'IMG') { thumb.src = src; return; }
      const img = document.createElement('img');
      img.className = 'pm-thumb'; img.alt = ''; img.src = src;
      if (thumb.replaceWith) thumb.replaceWith(img);
      else if (thumb.parentNode) thumb.parentNode.replaceChild(img, thumb);
    });
  });
  updateState();
  const setAll = value => { cardsEl.forEach(card => card.classList.toggle('selected', value)); updateState(); };
  const selectAll = dlg.querySelector('#pm-select-all');
  if (selectAll) selectAll.onclick = () => setAll(true);
  const selectNone = dlg.querySelector('#pm-select-none');
  if (selectNone) selectNone.onclick = () => setAll(false);
  dlg.querySelector('#pm-close').onclick = () => dlg.close();
  dlg.querySelector('#pm-copy').onclick = () => {
    const picked = pickedMatches();
    if (!picked.length) return announce('先选择要复制的条目');
    api.copy(picked.map(match => format(match.group, matchedComboTag(match))).join(', '));
    announce(`已复制 ${picked.length} 条匹配词条`);
  };
  dlg.querySelector('#pm-import').onclick = () => {
    dlg.close();
    openPromptImport({ raw, mode: prefill.mode, target: prefill.target, save: prefill.save });
  };
  const quickImport = dlg.querySelector('#pm-quick-import');
  if (quickImport) quickImport.onclick = async () => {
    quickImport.disabled = true;
    try {
      const result = await commitImport({
        name: '', raw: '', mode: prefill.mode || 'merge', saveRaw: false, skipDuplicates: true,
        entries: entries.map(entry => ({ ...entry, target: directTarget }))
      });
      dlg.close();
      announce(result.added ? `已加入「${groupLabel(directTarget)}」${result.added} 条词条` : `这些词条已在「${groupLabel(directTarget)}」中，无需重复入库`);
    } catch (error) {
      quickImport.disabled = false;
      announce(`入库失败：${error.message}`);
    }
  };
  dlg.querySelector('#pm-combo').onclick = () => {
    const picked = pickedMatches();
    if (!picked.length) return announce('先选择要加入组合的条目');
    let added = 0;
    for (const match of picked) {
      const tag = matchedComboTag(match);
      if (state.items.some(item => item.group === match.group && normKey(item.tag.text) === normKey(tag.text))) continue;
      state.items.push({ group: match.group, tag });
      bumpUses(match.tag);
      added++;
    }
    dlg.close();
    if (!added) return announce('这些词条已经在组合里了');
    setComboCollapsed(false);
    renderCombo();
    announce(`已加入组合 ${added} 条匹配词条`);
  };
}
function openPromptImport(prefill = {}) {
  const dlg = $('#modal');
  let mode = IMPORT_MODES.some(([key]) => key === prefill.mode) ? prefill.mode : pasteModeFor();
  let target = prefill.target && state.groups[prefill.target] ? prefill.target : defaultTargetFor(mode);
  dlg.onclose = null;
  const modes = IMPORT_MODES.map(([key, label]) => `<button type="button" class="pi-mode" data-mode="${key}">${esc(label)}</button>`).join('');
  dlg.innerHTML = `<div class="import-step"><h2>导入提示词 <small class="pi-sum">先选样式，再决定「解析」还是「留档」</small></h2><div class="pi-modes" id="pi-modes">${modes}</div><p class="pi-hint" id="pi-mode-hint"></p><label class="pi-field">这次导入的名称（可选）<input id="pi-name" value="${esc(prefill.name || '')}" placeholder="例如 3d油腻 1112"></label><div class="pi-inline"><button type="button" id="pi-from-png" title="从 NovelAI / WebUI 生成的 PNG 里读提示词">从图片读取…</button><span id="pi-png-hint" class="pi-hint"></span></div><label class="pi-field" id="pi-target-field">归到分组<select id="pi-target-group"></select></label><label class="pi-field pi-dropzone" id="pi-dropzone">粘贴提示词，或把 PNG / TXT / JSON 文件拖到这里<textarea id="pi-raw" class="import-raw" spellcheck="false" placeholder="masterpiece, best quality, -2::artist collaboration::, 1.3::artist:xxx::">${esc(prefill.raw || '')}</textarea></label><div class="pi-actions"><label class="pi-check"><input type="checkbox" id="pi-do-parse"> 解析并确认入库</label><label class="pi-check"><input type="checkbox" id="pi-do-save"> 保存原文到「整合串」留档</label></div><p class="pi-hint">粘贴 ≠ 保存：可以只解析入库、只留档、或者两个都勾。</p><div class="form-buttons"><button id="pi-cancel">取消</button><button class="primary" id="pi-next">下一步</button></div></div>`;
  dlg.showModal();
  const fillTargets = () => {
    const list = groupTargetOptions(mode);
    if (!list.some(o => o.key === target)) target = list[0]?.key || '';
    dlg.querySelector('#pi-target-group').innerHTML = list.map(o => `<option value="${esc(o.key)}"${o.key === target ? ' selected' : ''}>${esc(o.label)}</option>`).join('');
  };
  const applyMode = () => {
    dlg.querySelector('#pi-mode-hint').textContent = IMPORT_MODES.find(([key]) => key === mode)[2];
    dlg.querySelectorAll('.pi-mode').forEach(btn => btn.classList.toggle('active', btn.dataset.mode === mode));
    dlg.querySelector('#pi-target-field').hidden = mode === 'merge';
    dlg.querySelector('#pi-do-save').checked = mode === 'merge';
    if (mode !== 'merge') fillTargets();
  };
  dlg.querySelectorAll('.pi-mode').forEach(btn => btn.onclick = () => { mode = btn.dataset.mode; target = defaultTargetFor(mode); applyMode(); });
  dlg.querySelector('#pi-target-group').onchange = e => { target = e.target.value; };
  dlg.querySelector('#pi-do-parse').checked = prefill.parse !== false;
  applyMode();
  if (prefill.save !== undefined) dlg.querySelector('#pi-do-save').checked = prefill.save;
  dlg.querySelector('#pi-cancel').onclick = () => dlg.close();
  dlg.querySelector('#pi-from-png').onclick = async () => {
    try {
      const result = await api.pngRead();
      if (!result) return;
      dlg.querySelector('#pi-raw').value = result.prompt;
      const nameInput = dlg.querySelector('#pi-name');
      if (!nameInput.value.trim()) nameInput.value = String(result.fileName || '').replace(/\.png$/i, '').slice(0, 40);
      dlg.querySelector('#pi-png-hint').textContent = `已读取${result.source === 'nai' ? ' NovelAI ' : result.source === 'a1111' ? ' WebUI ' : ''}参数${result.negative ? '（负面提示词未导入）' : ''}`;
      announce('已从图片读取提示词');
    } catch (e) { alert(`读取图片失败：${e.message}`); }
  };
  const dropzone = dlg.querySelector('#pi-dropzone');
  dropzone.ondragover = event => { event.preventDefault(); dropzone.classList.add('drop-active'); };
  dropzone.ondragleave = event => { if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove('drop-active'); };
  dropzone.ondrop = async event => {
    event.preventDefault(); dropzone.classList.remove('drop-active');
    const file = event.dataTransfer.files?.[0];
    if (!file) { const text = event.dataTransfer.getData('text/plain'); if (text) dlg.querySelector('#pi-raw').value = text; return; }
    const filePath = api.filePath(file);
    try {
      if (/\.png$/i.test(file.name)) {
        const result = await api.pngRead(filePath);
        dlg.querySelector('#pi-raw').value = result.prompt;
        dlg.querySelector('#pi-png-hint').textContent = `已读取 ${file.name} 中的提示词${result.negative ? '（负面提示词未导入）' : ''}`;
      } else {
        const result = await api.promptReadFile(filePath);
        dlg.querySelector('#pi-raw').value = result.text;
        dlg.querySelector('#pi-png-hint').textContent = `已读取 ${result.fileName}`;
      }
      if (!dlg.querySelector('#pi-name').value.trim()) dlg.querySelector('#pi-name').value = file.name.replace(/\.[^.]+$/, '').slice(0, 40);
    } catch (e) { announce(`读取失败：${e.message}`); }
  };
  dlg.querySelector('#pi-next').onclick = async () => {
    const raw = dlg.querySelector('#pi-raw').value.trim();
    const name = dlg.querySelector('#pi-name').value.trim();
    const doParse = dlg.querySelector('#pi-do-parse').checked;
    const doSave = dlg.querySelector('#pi-do-save').checked;
    if (!raw) return announce('先粘贴提示词');
    if (!doParse && !doSave) return announce('至少勾选「解析并确认入库」或「保存原文留档」');
    if (doParse && mode !== 'merge' && !target) return announce('先选择要归到的分组');
    const button = dlg.querySelector('#pi-next');
    button.disabled = true;
    try {
      if (!doParse) {
        const result = await api.promptCommit({ name, raw, entries: [], saveRaw: true, mode });
        dlg.close();
        await reloadAfterImport();
        return announce(result.mergeSaved ? '已留档到「整合串」，没有解析入库' : '没有可保存的内容');
      }
      const parsed = pinParsedEntries(await api.promptParse(raw), mode, target);
      if (!parsed.entries.length) return announce('没有解析到词条');
      showPromptReview({ name, raw, mode, target, saveRaw: doSave }, parsed, withTargetOptions(categoryOptions(), target));
    } catch (e) { alert(`解析失败：${e.message}`); }
    finally { if (button.isConnected) button.disabled = false; }
  };
}
async function addDictTag(entry) {
  const name = state.current;
  if (!name || name === '整合串' || hasChildren(name)) return announce('先在左侧选一个具体分组（不能是整合串或父分类）');
  const g = state.groups[name];
  if ((g.tags || []).some(t => String(t.text).trim().toLowerCase() === entry.tag)) return announce('当前分组里已经有这个 tag');
  const artist = isArtistGroup(name);
  g.tags.push({ text: entry.tag, weight: 1, link: '', folder: '', display_name: '', labels: [], note: artist ? '' : (entry.zh || '') });
  await persist();
  announce(`已加入「${groupLabel(name)}」：${entry.tag}`);
}
function defaultDictCopy(item) { api.copy(item.tag); announce(`已复制 ${item.tag}`); }
// 临时组合文本：按勾选顺序拼接，分隔符沿用组合面板的设置。纯函数便于测试。
function tempComboText(picked, separator) {
  const sep = separator === undefined ? ', ' : String(separator).replaceAll('\\n', '\n');
  return (picked || []).map(item => String(item?.tag || '').trim()).filter(Boolean).join(sep);
}
function renderDictResults(list, box, handlers = {}) {
  box.innerHTML = '';
  if (!list.length) { box.innerHTML = '<div class="empty-hint">没有匹配的 tag</div>'; return; }
  for (const item of list) {
    const row = document.createElement('div');
    row.className = `dict-row ${catClass(item.cat)}`;
    const picked = Boolean(handlers.isPicked?.(item));
    row.innerHTML = `${handlers.pick ? `<input type="checkbox" class="dict-pick" ${picked ? 'checked' : ''} title="勾选到临时组合">` : ''}<span class="dict-tag">${esc(item.tag)}</span><span class="dict-zh">${esc(item.zh || '')}</span><span class="dict-cat">${esc(item.cat || '')}</span><button class="dict-add" title="加入">＋</button><button class="dict-copy" title="复制 tag">⧉</button>`;
    const pick = row.querySelector('.dict-pick');
    if (pick) {
      pick.onclick = e => e.stopPropagation();
      pick.onchange = e => handlers.pick(item, e.target.checked);
    }
    row.querySelector('.dict-add').onclick = e => { e.stopPropagation(); (handlers.add || defaultDictCopy)(item); };
    row.querySelector('.dict-copy').onclick = e => { e.stopPropagation(); defaultDictCopy(item); };
    row.onclick = () => (handlers.add || defaultDictCopy)(item);
    box.append(row);
  }
}
// 可复用的词典面板：全局右侧抽屉和块视图里的小抽屉共用同一套检索 UI。
function renderDictPanel(host, options = {}) {
  const { label = '', onAdd, onClose, showTitle = true, onBatchCreate = null } = options;
  host.innerHTML = `<div class="dict-panel">${showTitle ? `<div class="dict-panel-head"><span class="dict-panel-title">${esc(label || 'Danbooru 词典')}</span>${onClose ? '<button class="dict-close icon-button" title="关闭">×</button>' : ''}</div>` : ''}<input class="dict-input" placeholder="输入中文或英文：长发 / long hair / 猫耳" autocomplete="off"><div class="dict-status-line"><p class="pi-hint dict-status"></p>${onBatchCreate ? '<button class="dict-make-group primary" title="把当前搜索结果整体建成一个新分组">用搜索结果建组</button>' : ''}</div><div class="dict-list"></div><div class="dict-temp" hidden><div class="dict-temp-head"><span>临时组合（<span class="dict-temp-count">0</span>）</span><button class="dict-temp-clear" title="清空勾选">清空</button></div><textarea class="dict-temp-text" rows="2" spellcheck="false" title="可直接编辑顺序、权重"></textarea><div class="dict-temp-foot"><span class="pi-hint">可直接改顺序/权重，不入词库</span><button class="dict-temp-copy primary">复制组合</button></div></div><div class="dict-panel-foot"><button class="dict-download">下载词典</button><button class="dict-import">导入文件</button><button class="dict-copy-url">复制地址</button><button class="dict-translate-settings">Google 翻译设置</button></div></div>`;
  const input = host.querySelector('.dict-input');
  const list = host.querySelector('.dict-list');
  const status = host.querySelector('.dict-status');
  status.textContent = dictStatusText();
  let timer = null, token = 0, downloading = false, currentResults = [], currentQuery = '', picked = [];
  const sep = () => { const el = $('#separator'); return el ? String(el.value || ', ').replaceAll('\\n', '\n') : ', '; };
  const tempBox = host.querySelector('.dict-temp'), tempText = host.querySelector('.dict-temp-text'), tempCount = host.querySelector('.dict-temp-count');
  const refreshTemp = () => {
    tempBox.hidden = !picked.length;
    tempCount.textContent = String(picked.length);
    if (picked.length) tempText.value = tempComboText(picked, sep());
  };
  const pickItem = (item, checked) => {
    const exists = picked.some(x => x.tag === item.tag);
    if (checked && !exists) picked.push(item);
    else if (!checked && exists) picked = picked.filter(x => x.tag !== item.tag);
    refreshTemp();
  };
  const run = async () => {
    const q = input.value.trim(), mine = ++token;
    currentQuery = q;
    if (!q) { currentResults = []; list.innerHTML = ''; status.textContent = dictStatusText(); return; }
    try {
      const results = await api.dictSearch(q, 30);
      if (mine !== token) return;
      currentResults = results;
      renderDictResults(results, list, { add: onAdd, pick: pickItem, isPicked: item => picked.some(x => x.tag === item.tag) });
      status.textContent = `${results.length} 条匹配 · 点一行加入，⧉ 复制，☑ 临时组合${onBatchCreate ? '，或「用搜索结果建组」' : ''}`;
    } catch (e) { if (mine === token) status.textContent = `检索失败：${e.message}`; }
  };
  // 本地没有词典时自动下载一次；失败后不再每次打开都重试（4 个镜像逐个试很慢），留给按钮手动重试。
  const downloadDictionary = async () => {
    if (downloading) return;
    downloading = true;
    status.textContent = '正在下载词典（约 2 MB / 5.2 万条，会依次尝试 CDN 与镜像）…';
    try {
      const result = await api.dictDownload();
      state.dict = result;
      status.textContent = dictStatusText();
      await reloadAfterImport();
      let from = '';
      try { from = result.sourceUrl ? `（${new URL(result.sourceUrl).hostname}）` : ''; } catch {}
      announce(`词典已下载 ${Number(result.count).toLocaleString('en-US')} 条${from}${result.filled ? `，补全了 ${result.filled} 条中文说明` : ''}`);
      await run();
    } catch (e) {
      const detail = String(e.message || '').replace(/^Error invoking remote method '[^']+':\s*/, '');
      const short = detail.length > 220 ? `${detail.slice(0, 220)}…` : detail;
      status.textContent = `自动下载失败：${short} 可点「下载词典」重试，或「复制地址」用浏览器下载后点「导入文件」。`;
      status.title = detail;
      announce('词典下载失败，可以重试或手动导入');
    } finally { downloading = false; }
  };
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 120); });
  host.querySelector('.dict-temp-clear').onclick = () => { picked = []; for (const el of list.querySelectorAll('.dict-pick')) el.checked = false; refreshTemp(); };
  host.querySelector('.dict-temp-copy').onclick = () => {
    const text = String(tempText.value || '').trim();
    if (!text) return announce('临时组合是空的');
    api.copy(text);
    announce(`已复制临时组合（${picked.length} 条），未写入词库`);
  };
  const makeGroupButton = host.querySelector('.dict-make-group');
  if (makeGroupButton) makeGroupButton.onclick = () => {
    if (!currentQuery) return announce('先输入搜索词，再把结果建成分组');
    if (!currentResults.length) return announce('当前没有搜索结果，无法建组');
    onBatchCreate(currentQuery, currentResults.slice());
  };
  host.querySelector('.dict-download').onclick = downloadDictionary;
  host.querySelector('.dict-translate-settings').onclick = openTranslationSettings;
  host.querySelector('.dict-copy-url').onclick = async () => {
    const urls = api.dictUrls ? await api.dictUrls().catch(() => [DICT_URL]) : [DICT_URL];
    api.copy((urls?.length ? urls : [DICT_URL]).join('\n'));
    announce('下载地址（含镜像）已复制');
  };
  host.querySelector('.dict-import').onclick = async () => {
    try {
      const result = await api.dictImport();
      if (!result) return;
      state.dict = result;
      status.textContent = dictStatusText();
      await reloadAfterImport();
      announce(`词典已载入 ${Number(result.count).toLocaleString('en-US')} 条${result.filled ? `，补全了 ${result.filled} 条中文说明` : ''}`);
      await run();
    } catch (e) { alert(`导入词典失败：${e.message}`); }
  };
  const closeButton = host.querySelector('.dict-close');
  if (onClose && closeButton) closeButton.onclick = onClose;
  if (!state.dict?.loaded && !state.dictAutoTried) { state.dictAutoTried = true; downloadDictionary(); }
  setTimeout(() => input.focus(), 30);
  return { run, input };
}
// Danbooru 在线搜索：结果放右侧抽屉；图片由主进程缓存后给本地路径，点卡片看大图与标签。
async function loadDanbooruThumbs(jobs) {
  const queue = jobs.slice();
  let failed = 0;
  const worker = async () => {
    while (queue.length) {
      const job = queue.shift();
      try {
        const local = await api.danbooruImage(job.url);
        if (job.img.isConnected) job.img.src = local;
      } catch { failed++; job.img.classList.add('broken'); }
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return failed;
}
function dbTagGroup(title, tags, zhMap, kind) {
  if (!tags || !tags.length) return '';
  return `<section class="db-group"><header><span>${esc(title)}（${tags.length}）</span><button class="db-add-group" data-kind="${esc(kind)}" data-tags="${esc(tags.join(' '))}">整组加入</button></header><div class="db-chips">${tags.map(tag => `<span class="db-chip" data-tag="${esc(tag)}" title="${esc(zhMap?.get(tag) ? `${tag} · ${zhMap.get(tag)}` : tag)}">${esc(tag)}${zhMap?.get(tag) ? `<span class="db-zh">${esc(zhMap.get(tag))}</span>` : ''}<button class="db-add" data-tag="${esc(tag)}" data-kind="${esc(kind)}" title="按分类加入">＋</button></span>`).join('')}</div></section>`;
}
function artistTargetGroup() {
  return Object.keys(state.groups).find(key => key.startsWith('画师') && !hasChildren(key)) || '画师/2D';
}
// 按 Danbooru 段落 + 本地分类规则，决定每个 tag 该进哪个分组。
async function resolveDanbooruTargets(tags, kind) {
  const map = new Map();
  const list = (tags || []).filter(Boolean);
  if (!list.length) return map;
  if (kind === 'artist') {
    const artist = artistTargetGroup();
    for (const tag of list) map.set(tag, artist);
    return map;
  }
  let entries = [];
  try { entries = (await api.promptParse(list.join(', '))).entries || []; } catch {}
  const fallback = kind === 'character' || kind === 'copyright' ? '人物与角色' : '其他';
  list.forEach((tag, index) => {
    const suggested = entries[index]?.suggested;
    const target = suggested && state.groups[suggested] ? suggested : (state.groups[fallback] ? fallback : '');
    if (target) map.set(tag, target);
  });
  return map;
}
function addTargetOptions() {
  return Object.entries(state.groups)
    .filter(([name]) => name !== '整合串' && !hasChildren(name))
    .map(([name]) => ({ key: name, label: groupLabel(name) }));
}
function announceImported(result, prefix) {
  const where = Object.entries(result.breakdown || {}).map(([group, count]) => `${groupLabel(group)} ${count}`).join('、');
  announce(result.added ? `${prefix} ${result.added} 条${where ? `：${where}` : ''}${result.skipped ? `（跳过重复 ${result.skipped} 条）` : ''}` : '没有新增（都已存在）');
}
// 加入前先确认：每条 tag 显示要进的分组，可改、可取消勾选；库中已存在的默认不勾。
async function reviewDanbooruEntries(entries, title) {
  let zhs = [];
  try { zhs = await api.dictLookup(entries.map(entry => entry.text)); } catch {}
  return new Promise(resolve => {
    const dlg = $('#modal');
    const optionsSource = addTargetOptions();
    const rows = entries.map((entry, i) => {
      const existing = (state.groups[entry.target]?.tags || []).some(tag => normKey(tag.text) === normKey(entry.text));
      const zh = zhs[i] || entry.zh || '';
      const options = entry.target && !optionsSource.some(option => option.key === entry.target)
        ? [...optionsSource, { key: entry.target, label: groupLabel(entry.target) }]
        : optionsSource;
      return `<label class="ar-row${existing ? ' dup' : ''}" data-i="${i}"><input type="checkbox" class="ar-pick" ${existing ? '' : 'checked'}><span class="ar-main"><span class="ar-tag">${esc(entry.text)}</span>${zh ? `<span class="ar-zh">${esc(zh)}</span>` : ''}${existing ? '<span class="ar-dup">已在库中</span>' : ''}</span><select class="ar-target">${options.map(option => `<option value="${esc(option.key)}"${option.key === entry.target ? ' selected' : ''}>${esc(option.label)}</option>`).join('')}</select></label>`;
    }).join('');
    dlg.onclose = null;
    dlg.innerHTML = `<div class="import-step add-review"><h2>${esc(title)} <small class="pi-sum">${entries.length} 条</small></h2><p class="pi-hint">右侧是加入的分组，可以改；不勾选的不会加入。带「已在库中」的默认不勾选。</p><div class="ar-list">${rows}</div><div class="pi-footer"><span id="ar-state"></span><div class="form-buttons"><button id="ar-cancel">取消</button><button class="primary" id="ar-ok">确认加入</button></div></div></div>`;
    const rowEls = [...dlg.querySelectorAll('.ar-row')];
    const pickedEntries = () => rowEls.filter(row => row.querySelector('.ar-pick').checked).map(row => {
      const entry = entries[Number(row.dataset.i)];
      return { text: entry.text, weight: 1, zh: zhs[Number(row.dataset.i)] || entry.zh || '', section: '', target: row.querySelector('.ar-target').value, isArtistPrefix: false };
    });
    const refresh = () => {
      const picked = pickedEntries();
      const counts = new Map();
      for (const entry of picked) counts.set(entry.target, (counts.get(entry.target) || 0) + 1);
      const where = [...counts.entries()].map(([group, count]) => `${groupLabel(group)} ${count}`).join('、');
      dlg.querySelector('#ar-state').textContent = `已选 ${picked.length} 条${where ? ` · ${where}` : ''}`;
      dlg.querySelector('#ar-ok').disabled = !picked.length;
    };
    rowEls.forEach(row => {
      row.querySelector('.ar-pick').onchange = refresh;
      row.querySelector('.ar-target').onchange = refresh;
    });
    const close = value => { dlg.onclose = null; dlg.close(); resolve(value); };
    dlg.querySelector('#ar-cancel').onclick = () => close(null);
    dlg.querySelector('#ar-ok').onclick = () => {
      const picked = pickedEntries();
      if (!picked.length) return announce('至少选择一条');
      close(picked);
    };
    dlg.onclose = () => resolve(null);
    dlg.showModal();
    refresh();
  });
}
async function addDanbooruTags(tags, kind, silent = false) {
  const list = (tags || []).filter(Boolean);
  if (!list.length) return { added: 0, skipped: 0 };
  // 分类复用 prompt:parse；写入复用它和整串粘贴共同的 prompt:commit（去重/artist 归一/写中文都在那边）。
  const targets = await resolveDanbooruTargets(list, kind);
  const entries = list.filter(tag => targets.has(tag)).map(tag => ({ text: tag, weight: 1, zh: '', section: '', target: targets.get(tag), isArtistPrefix: false }));
  if (!entries.length) return { added: 0, skipped: 0 };
  if (silent) return commitImport({ name: `Danbooru ${kind}`, raw: '', mode: 'merge', saveRaw: false, skipDuplicates: true, entries });
  const picked = await reviewDanbooruEntries(entries, `加入 ${entries.length} 个 tag`);
  if (!picked) return { added: 0, skipped: 0 };
  const result = await commitImport({ name: `Danbooru ${kind}`, raw: '', mode: 'merge', saveRaw: false, skipDuplicates: true, entries: picked });
  announceImported(result, '已加入');
  return result;
}
async function openDanbooruDrawer(query = '', source = null) {
  const drawer = $('#drawer'), backdrop = $('#drawer-backdrop');
  clearTimeout(drawerTimer);
  const initialQuery = String(query || '').replace(/^artist\s*[:：]\s*/i, '').trim().replaceAll(' ', '_');
  // 搜索结果是图墙，用比词典更宽的抽屉，缩略图才有空间放大。
  drawer.classList.add('db-wide');
  $('#drawer-title').textContent = 'Danbooru 画师作品搜索';
  $('#drawer-body').innerHTML = `<div class="db-panel"><div class="db-search"><input class="db-input" placeholder="画师 tag 名，例如 chrysa_(sa0ru)" value="${esc(initialQuery)}"><button class="primary db-go">搜索画师作品</button></div><p class="pi-hint db-status">按 Danbooru 画师 tag 名搜索作品；普通 tag 请用标签词典查找。</p><div class="db-grid"></div></div>`;
  backdrop.hidden = false; drawer.hidden = false;
  requestAnimationFrame(() => { drawer.classList.add('open'); backdrop.classList.add('open'); });
  const body = $('#drawer-body');
  const input = body.querySelector('.db-input');
  const grid = body.querySelector('.db-grid');
  const status = body.querySelector('.db-status');
  let currentPosts = [];
  const renderGrid = posts => {
    grid.innerHTML = '';
    if (!posts.length) { grid.innerHTML = '<div class="empty-hint">没有结果</div>'; return; }
    const jobs = [];
    for (const post of posts) {
      const card = document.createElement('button');
      card.type = 'button'; card.className = 'db-card';
      card.title = `${post.tagString || ''}${post.width ? `\n${post.width}×${post.height}` : ''}`;
      card.innerHTML = `<img class="db-thumb" alt="" loading="lazy"><span class="db-meta">${esc(post.artist || (post.generalTags || [])[0] || '')}</span>`;
      const img = card.querySelector('.db-thumb');
      card.onclick = () => openDanbooruDetail(post, () => { body.innerHTML = ''; body.append(panel); renderGrid(currentPosts); }, source);
      // 大图优先（Danbooru 的 150px 预览放大后很糊），失败时回落到小预览。
      jobs.push({ img, url: post.thumb || post.large || post.file || post.preview });
      grid.append(card);
    }
    loadDanbooruThumbs(jobs).then(failed => {
      if (failed) status.textContent = `${currentPosts.length} 个结果 · ${failed} 张图片加载失败（CDN 可能拦截了请求）`;
    });
  };
  const panel = body.querySelector('.db-panel');
  const search = async () => {
    let keyword = input.value.trim().replace(/^artist\s*[:：]\s*/i, '').trim();
    if (!keyword) return;
    keyword = keyword.replaceAll(' ', '_');
    status.textContent = '搜索中…';
    try {
      const posts = await api.danbooruSearch(keyword, 24);
      currentPosts = posts;
      status.textContent = `${posts.length} 个结果 · 点卡片看大图与标签`;
      renderGrid(posts);
    } catch (e) { status.textContent = `搜索失败：${e.message}`; announce(`Danbooru 搜索失败：${e.message}`); }
  };
  body.querySelector('.db-go').onclick = search;
  input.addEventListener('keydown', event => { if (event.key === 'Enter') search(); });
  setTimeout(() => input.focus(), 30);
  if (query) search();
}
async function openDanbooruDetail(post, onBack, source = null) {
  const body = $('#drawer-body');
  const sections = [
    ['画师', post.artistTags || [], 'artist'],
    ['作品', post.copyrightTags || [], 'copyright'],
    ['角色', post.characterTags || [], 'character'],
    ['通用', post.generalTags || [], 'general'],
    ['meta', post.metaTags || [], 'meta']
  ];
  const allTags = [...new Set(sections.flatMap(([, tags]) => tags))];
  let zhs = [];
  try { zhs = await api.dictLookup(allTags); } catch {}
  const zhMap = new Map(allTags.map((tag, index) => [tag, zhs[index] || '']));
  const groups = sections.map(([title, tags, kind]) => dbTagGroup(title, tags, zhMap, kind)).join('');
  body.innerHTML = `<div class="db-detail"><button class="db-back">← 返回结果</button><div class="db-detail-img"><img class="db-large" alt=""></div><div class="db-detail-body"><h3 class="db-title">${esc(post.artist || '未标注画师')}</h3><p class="pi-hint">${post.width || '?'}×${post.height || '?'} · post #${post.id}</p><label class="pi-field">提示词<textarea class="db-tags" readonly>${esc(post.tagString)}</textarea></label><div class="db-actions"><button class="db-copy">复制提示词</button><button class="db-apply">应用到生图</button>${source ? `<button class="db-set-preview">设为「${esc(source.tag.text)}」预览图</button>` : ''}<button class="db-add-all">按分类加入全部</button><button class="db-open">打开原帖</button></div>${groups}</div></div>`;
  const large = body.querySelector('.db-large');
  try { large.src = await api.danbooruImage(post.file || post.preview); }
  catch (e) { large.classList.add('broken'); announce(`大图加载失败：${e.message}`); }
  body.querySelector('.db-back').onclick = onBack;
  body.querySelector('.db-copy').onclick = () => { api.copy(post.tagString); announce('已复制提示词'); };
  body.querySelector('.db-apply').onclick = () => { setModule('generate'); $('#gen-prompt').value = post.tagString; announce('已应用到生图提示词'); };
  body.querySelector('.db-open').onclick = () => api.openLink(post.url);
  if (source) {
    const previewButton = body.querySelector('.db-set-preview');
    previewButton.onclick = async () => {
      previewButton.disabled = true;
      try {
        const result = await api.danbooruImport({ group: source.group, tag: { text: source.tag.text }, url: post.file || post.preview });
        source.tag.folder = result.folder;
        // Main 已经把新文件设为 preview_file；同步到 renderer，避免紧接着 persist() 用旧值覆盖。
        source.tag.preview_file = result.file;
        clearThumbCache(result.folder);
        await persist();
        announce(`已设为「${source.tag.text}」的预览图`);
      } catch (e) {
        announce(`设置预览图失败：${e.message}`);
      } finally {
        previewButton.disabled = false;
      }
    };
  }
  body.querySelectorAll('.db-chip').forEach(chip => { chip.onclick = () => { api.copy(chip.dataset.tag); announce(`已复制 ${chip.dataset.tag}`); }; });
  body.querySelectorAll('.db-add').forEach(button => {
    button.onclick = event => { event.stopPropagation(); addDanbooruTags([button.dataset.tag], button.dataset.kind); };
  });
  body.querySelectorAll('.db-add-group').forEach(button => {
    button.onclick = () => addDanbooruTags(button.dataset.tags.split(' ').filter(Boolean), button.dataset.kind);
  });
  body.querySelector('.db-add-all').onclick = async () => {
    // 全部加入也走同一个 commit，一次事务写完，不逐组刷库；先弹确认，让用户看到每类会进哪个分组。
    const entries = [];
    for (const [, tags, kind] of sections) {
      const targets = await resolveDanbooruTargets(tags, kind);
      for (const tag of tags) if (targets.has(tag)) entries.push({ text: tag, weight: 1, zh: '', section: '', target: targets.get(tag), isArtistPrefix: false });
    }
    if (!entries.length) return announce('没有可加入的 tag');
    const picked = await reviewDanbooruEntries(entries, '按分类加入全部');
    if (!picked) return;
    const result = await commitImport({ name: 'Danbooru 全部', raw: '', mode: 'merge', saveRaw: false, skipDuplicates: true, entries: picked });
    announceImported(result, '已按分类加入');
  };
}

// 全局词典抽屉：从页面右侧滑出，主界面不被弹窗盖住。
let drawerTimer = null;
// 词典搜索结果 → 词库词条：按 tag 大小写不敏感去重，中文说明写入 note。纯函数便于测试。
function dictResultsToTags(results) {
  const seen = new Set(), tags = [];
  for (const item of results || []) {
    const text = String(item?.tag || '').trim();
    if (!text || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    tags.push({ text, weight: 1, link: '', folder: '', display_name: '', labels: [], note: String(item.zh || '').trim() });
  }
  return tags;
}
// 把词典搜索结果整体建成一个新分组：组名默认用搜索词，可改；归属目录可选；词条带词典中文说明。
async function createGroupFromDictSearch(query, results) {
  const out = await formDialog('用搜索结果建组', [
    { name: 'name', label: '分组名称', required: true },
    { name: 'section', label: '归属目录', type: 'select', options: sectionOptions() }
  ], { name: String(query || '').trim().slice(0, 60), section: state.sections[0]?.key || '' });
  if (!out) return;
  const name = String(out.name || '').trim();
  if (!name) return announce('分组名称不能为空');
  if (name === '整合串' || state.groups[name]) return announce('该分组名已存在，请换一个');
  const group = { prefix: '', suffix: '', sort_mode: 'asc', dir: '', tags: [] };
  if (out.section && state.sections.some(s => s.key === out.section)) group.section = out.section;
  const tags = dictResultsToTags(results);
  if (!tags.length) return announce('搜索结果里没有可写入的词条');
  group.tags = tags;
  state.groups[name] = group;
  state.current = name;
  await persist();
  expandGroupPath(name);
  closeDictDrawer();
  announce(`已建分组「${name}」，写入 ${tags.length} 条词条`);
}
function openDictDrawer(options = {}) {
  const drawer = $('#drawer'), backdrop = $('#drawer-backdrop');
  clearTimeout(drawerTimer);
  drawer.classList.remove('db-wide');
  $('#drawer-title').textContent = options.title || 'Danbooru 词典';
  const panel = renderDictPanel($('#drawer-body'), { showTitle: false, onAdd: options.onAdd || (item => addDictTag(item)), onClose: closeDictDrawer, onBatchCreate: (query, results) => createGroupFromDictSearch(query, results) });
  backdrop.hidden = false; drawer.hidden = false;
  requestAnimationFrame(() => { drawer.classList.add('open'); backdrop.classList.add('open'); });
  if (options.query) { panel.input.value = options.query; panel.run(); }
}
function closeDictDrawer() {
  const drawer = $('#drawer'), backdrop = $('#drawer-backdrop');
  if (!drawer || drawer.hidden) return;
  drawer.classList.remove('open'); backdrop.classList.remove('open');
  clearTimeout(drawerTimer);
  drawerTimer = setTimeout(() => { drawer.hidden = true; backdrop.hidden = true; $('#drawer-body').innerHTML = ''; }, 220);
}
function showPromptReview(payload, parsed, opts) {
  // 画师 / 质量词模式：目标分组已钉死，界面只留权重、翻译和「跳过已存在」。
  const pinned = payload.mode && payload.mode !== 'merge' ? payload.target : '';
  parsed.entries.forEach(e => {
    if (isSectionMarkerText(e.text)) { e.suggested = ''; return; }
    if (e.suggested && !opts.some(o => o.key === e.suggested)) e.suggested = '';
    if (e.alt && !opts.some(o => o.key === e.alt)) delete e.alt;
  });
  // 已存在的词条直接从确认列表里拿掉，不再让用户勾来勾去（勾不勾都会被跳过）。
  const negativeCount = parsed.entries.filter(e => e.text && e.negative).length;
  const all = parsed.entries.filter(e => e.text && !e.negative && !isSectionMarkerText(e.text));
  const existing = [];
  const entries = all.filter(e => {
    const target = pinned || e.suggested || '';
    if (!target) return true;
    const tags = state.groups[target]?.tags || [];
    const key = normKey(e.text);
    if (tags.some(tag => normKey(tag.text) === key)) { existing.push(e); return false; }
    return true;
  });
  const dlg = $('#modal'), total = all.length;
  const auto = entries.filter(e => e.suggested).length;
  const rows = entries.map((e, i) => {
    const en = e.enSuggestion ? `<button type="button" class="pi-en" data-i="${i}" title="改用英文提示词建议">→ ${esc(e.enSuggestion)}</button>` : '';
    return `<div class="pi-row" data-i="${i}"><input type="checkbox" class="pi-pick" aria-label="选择该词条"><input class="pi-weight" type="number" step="0.1" min="-10" max="10" value="${num(e.weight)}"><div class="pi-main"><div class="pi-text" title="${esc(e.text)}">${esc(e.text)}</div><div class="pi-sub"><span class="pi-note"></span>${en}</div></div><input class="pi-zh" value="${esc(e.zh || '')}" placeholder="本地释义 / Google 译文（可编辑）"><button type="button" class="pi-translate-one" title="明确调用 Google 在线翻译并替换当前译文">Google</button><select class="pi-target"${pinned ? ' disabled' : ''}>${piOptions(e.suggested, opts)}</select></div>`;
  }).join('');
  const list = rows || `<div class="empty-hint">${existing.length} 条词条都已在目标分组里，无需重复入库。</div>`;
  dlg.innerHTML = `<div class="import-step"><h2>确认入库${pinned ? ` <span class="pi-pinned">→ ${esc(groupLabel(pinned))}</span>` : ''} <small class="pi-sum"></small></h2><div class="pi-toolbar${pinned ? ' pinned' : ''}"><span class="pi-toolbar-extra"><label class="pi-check"><input type="checkbox" id="pi-filter-unmatched"> 只看待归类</label></span><span class="pi-excluded" title="这些词条在目标分组里已经存在，已从列表排除">已自动排除库中已存在 ${existing.length} 条</span><span class="pi-toolbar-extra"><span class="pi-batch"><select id="pi-batch-target">${piOptions('', opts)}</select><button type="button" id="pi-batch-apply">归类所选</button></span><button type="button" id="pi-pick-pending">选中待归类</button><button type="button" id="pi-translate-selected">翻译所选</button><button type="button" id="pi-translation-settings" title="配置 Google Cloud Translation">翻译设置</button></span><label class="pi-check"><input type="checkbox" id="pi-pick-all"> 全选可见</label><button type="button" id="pi-en-all" hidden>中文词条改用英文</button></div><div class="pi-list">${list}</div><div class="pi-footer${pinned ? ' pinned' : ''}"><span id="pi-state"></span><div class="form-buttons"><button id="pi-back">返回</button><span class="pi-footer-extra"><button id="pi-alt">冲突改用关键词</button><button id="pi-all-other">待确认→其他</button></span><button class="primary" id="pi-commit">确认入库</button></div></div></div>`;
  const rowsEl = [...dlg.querySelectorAll('.pi-row')];
  const picks = rowsEl.map(row => row.querySelector('.pi-pick'));
  const selects = rowsEl.map(row => row.querySelector('.pi-target'));
  rowsEl.forEach((row, i) => { row.querySelector('.pi-translate-one').onclick = async event => {
    const button = event.currentTarget; button.disabled = true;
    try {
      const status = await api.translationStatus();
      if (!status.configured) { await openTranslationSettings(); return; }
      const [translated] = await api.translateGoogle([entries[i].text]);
      if (translated) row.querySelector('.pi-zh').value = translated;
    }
    catch (e) { announce(`在线翻译失败：${e.message}`); }
    finally { button.disabled = false; }
  }; });
  const applyFilter = () => {
    const onlyPending = dlg.querySelector('#pi-filter-unmatched').checked;
    rowsEl.forEach(row => row.classList.toggle('filtered-out', onlyPending && Boolean(row.querySelector('.pi-target').value)));
  };
  const syncPickAll = () => {
    const visible = rowsEl.filter(row => !row.classList.contains('filtered-out'));
    const allVisible = visible.length > 0 && visible.every(row => row.querySelector('.pi-pick').checked);
    const box = dlg.querySelector('#pi-pick-all');
    box.checked = allVisible; box.indeterminate = !allVisible && visible.some(row => row.querySelector('.pi-pick').checked);
  };
  const refresh = () => {
    let pending = 0, picked = 0;
    rowsEl.forEach((row, i) => {
      const entry = entries[i];
      const target = selects[i].value;
      const rawWeight = Number(row.querySelector('.pi-weight').value);
      if (Number.isFinite(rawWeight)) entry.weight = weight(rawWeight);
      const note = row.querySelector('.pi-note');
      note.textContent = ''; note.className = 'pi-note';
      row.classList.toggle('unmatched', !target);
      if (!target) pending++;
      else {
        if (entry.alt && target !== entry.alt) { note.textContent = `关键词建议：${groupLabel(entry.alt)}`; note.classList.add('conflict'); }
        const tags = state.groups[target]?.tags || [];
        if (tags.some(tag => normKey(tag.text) === normKey(entry.text))) {
          note.textContent = note.textContent ? `${note.textContent} · 目标分组已有（会跳过）` : '目标分组已有（会跳过）';
          note.classList.add('dup');
        }
      }
      if (picks[i].checked) picked++;
    });
    dlg.querySelector('.pi-sum').textContent = `${total} 条 · 自动识别 ${auto} · 待确认 ${pending} · 已排除 ${existing.length}${negativeCount ? ` · 已忽略负面 ${negativeCount}` : ''}`;
    dlg.querySelector('#pi-state').textContent = `待确认 ${pending} 条 · 已选 ${picked} 条 · 已排除 ${existing.length} 条（库中已存在）${negativeCount ? ` · 已忽略负面 ${negativeCount} 条` : ''}`;
    // 词条全被排除时仍然允许「只留档」：payload.saveRaw 勾选时提交空 entries 也能把原文写进整合串。
    const canCommit = entries.length > 0 || (payload.saveRaw !== false && Boolean(String(payload.raw || '').trim()));
    dlg.querySelector('#pi-commit').disabled = pending > 0 || !canCommit;
    dlg.querySelector('#pi-pick-pending').disabled = pending === 0;
    applyFilter(); syncPickAll();
  };
  picks.forEach(pick => pick.onchange = () => { syncPickAll(); refresh(); });
  selects.forEach(select => { select.onchange = () => { applyFilter(); refresh(); }; });
  dlg.querySelector('#pi-filter-unmatched').onchange = () => { applyFilter(); syncPickAll(); };
  dlg.querySelector('#pi-pick-all').onchange = e => {
    const visible = rowsEl.filter(row => !row.classList.contains('filtered-out'));
    visible.forEach(row => { row.querySelector('.pi-pick').checked = e.target.checked; });
    refresh();
  };
  dlg.querySelector('#pi-pick-pending').onclick = () => { rowsEl.forEach((row, i) => { if (!selects[i].value) picks[i].checked = true; }); refresh(); };
  dlg.querySelector('#pi-translation-settings').onclick = openTranslationSettings;
  dlg.querySelector('#pi-translate-selected').textContent = 'Google 翻译所选';
  dlg.querySelector('#pi-translate-selected').onclick = async () => {
    const indexes = rowsEl.map((row, i) => picks[i].checked ? i : -1).filter(i => i >= 0);
    if (!indexes.length) return announce('先勾选要翻译的词条');
    const status = await api.translationStatus();
    if (!status.configured) return openTranslationSettings();
    const button = dlg.querySelector('#pi-translate-selected'); button.disabled = true; button.textContent = '翻译中…';
    try {
      const translated = await translateGoogleBatch(indexes.map(i => entries[i].text));
      indexes.forEach((i, n) => { if (translated[n]) rowsEl[i].querySelector('.pi-zh').value = translated[n]; });
      announce(`已翻译 ${translated.filter(Boolean).length} 条`);
    } catch (e) { announce(`在线翻译失败：${e.message}`); }
    finally { if (button.isConnected) { button.disabled = false; button.textContent = 'Google 翻译所选'; } }
  };
  dlg.querySelector('#pi-batch-apply').onclick = () => {
    const target = dlg.querySelector('#pi-batch-target').value;
    if (!target) return announce('先选择批量归类目标');
    const picked = rowsEl.filter((row, i) => picks[i].checked);
    if (!picked.length) return announce('先勾选需要归类的词条');
    picked.forEach(row => { row.querySelector('.pi-target').value = target; });
    picks.forEach(pick => pick.checked = false);
    refresh();
  };
  const conflicts = entries.filter(e => e.alt).length;
  const altBtn = dlg.querySelector('#pi-alt');
  altBtn.hidden = !conflicts; altBtn.textContent = `冲突 ${conflicts} 条改用关键词`;
  altBtn.onclick = () => { entries.forEach((e, i) => { if (e.alt) selects[i].value = e.alt; }); refresh(); };
  dlg.querySelector('#pi-all-other').onclick = () => { selects.forEach(select => { if (!select.value) select.value = '其他'; }); refresh(); };
  const enBtn = dlg.querySelector('#pi-en-all');
  const enRows = entries.filter(e => e.enSuggestion);
  enBtn.hidden = !enRows.length;
  enBtn.onclick = () => {
    entries.forEach((e, i) => {
      if (!e.enSuggestion) return;
      e.text = e.enSuggestion;
      rowsEl[i].querySelector('.pi-text').textContent = e.enSuggestion;
      rowsEl[i].querySelector('.pi-en')?.remove();
    });
    enBtn.hidden = true;
    refresh();
    announce('中文词条已替换为英文提示词');
  };
  dlg.querySelector('#pi-back').onclick = () => { dlg.close(); openPromptImport({ ...payload, save: payload.saveRaw !== false }); };
  dlg.querySelector('#pi-commit').onclick = async () => {
    const button = dlg.querySelector('#pi-commit');
    button.disabled = true;
    const outgoing = rowsEl.map((row, i) => {
      const e = entries[i];
      return { text: e.text, weight: e.weight, zh: row.querySelector('.pi-zh').value.trim(), section: e.section, target: selects[i].value, isArtistPrefix: Boolean(e.isArtistPrefix) && !/^artist\s*[:：]/i.test(e.text) };
    });
    try {
      // 已存在的已经在列表里排除；这里再兜一层 skipDuplicates，目标被改到已有分组时也不会重复写。
      const request = { name: payload.name, raw: payload.raw, mode: payload.mode, saveRaw: payload.saveRaw !== false, entries: outgoing, skipDuplicates: true };
      dlg.close();
      const result = await commitImport(request);
      const cats = Object.keys(result.breakdown || {}).length;
      const where = pinned ? `到「${groupLabel(pinned)}」` : `到 ${cats} 个分类`;
      announce(`已导入 ${result.added} 条${where}${result.mergeSaved ? '，整串已留档' : '，未留档'}${result.skipped ? `，跳过 ${result.skipped} 条` : ''}${existing.length ? `，已排除 ${existing.length} 条库中已存在` : ''}`);
    } catch (e) { alert(`入库失败：${e.message}`); button.disabled = false; }
  };
  refresh();
}
async function init() {
  window.addEventListener('error', e => announce(`出错了：${e.message || '未知错误'}`));
  window.addEventListener('unhandledrejection', e => announce(`出错了：${e.reason?.message || e.reason || '未知错误'}`));
  loadSidebarState();
  loadLayout();
  loadModule();
  const snap = await api.snapshot();
  state.groups = snap.groups;
  state.sections = snap.sections || [];
  if (snap.migrated) announce('已自动合并重复分组（原文件已备份为 .before-*.bak）');
  state.current = pickCurrent();
  state.history = await api.loadHistory();
  try { state.dict = await api.dictStatus(); } catch {}
  applyLayout();
  setupResizers();
  refreshGroups(); renderCards(true); renderCombo();
  applyModule();
  installInputContextMenu();
  document.addEventListener('pointermove', e => { state.lastPointer = { clientX: e.clientX, clientY: e.clientY }; }, { passive: true });
  window.addEventListener('blur', hidePreview);
  document.addEventListener('visibilitychange', () => { if (document.hidden) hidePreview(); });
  $('#cards-viewport').addEventListener('scroll', () => { hidePreview(); closeMoreMenu(); renderCards(); }, { passive: true });
  $('#search').addEventListener('input', () => renderCards(true));
  $('#sort').onchange = async e => { if (currentGroup()) { currentGroup().sort_mode = normalizeSort(e.target.value); await persist(); } };
  $('#new-group').onclick = e => openPopover(e.currentTarget, [['新建子分组（当前分组下）…', () => createSubgroup(), !state.current || state.current === '整合串'], ['新建顶级分组…', () => createGroupUnder(null)]]);
  $('#data-menu').onclick = e => openPopover(e.currentTarget, [['导入旧数据…', () => importLegacyData()], ['导出数据…', () => exportLibrary()]]);
  const groupTitle = $('#group-title');
  groupTitle.title = '点击复制当前分组的全部词条';
  groupTitle.setAttribute('role', 'button');
  groupTitle.tabIndex = 0;
  groupTitle.onclick = copyCurrentGroup;
  groupTitle.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); copyCurrentGroup(); } };
  $('#edit-group').onclick = () => editGroup(state.current);
  $('#delete-group').onclick = () => deleteGroup();
  $('#more-actions').onclick = e => openPopover(e.currentTarget, [['手动输入 / 从图片…', () => openPromptImport()], ['新增记录', () => editTag(state.current), !state.current || currentHasChildren()], ['批量添加', () => batchAdd(), !state.current || currentHasChildren()], ['批量选择', () => setSelecting(true)], ['批量修正译名…', () => retranslateGroupNotes(state.current), !state.current || String(state.current).startsWith('画师') || state.current === '整合串'], ['撤回上次译名修正', () => undoRetranslateNotes(), !state.lastRetranslate]]);
  $('#dict-open').onclick = () => {
    try {
      openDictDrawer();
      announce(state.dict?.loaded ? `词典已打开（${Number(state.dict.count).toLocaleString('en-US')} 条）` : '词典还没导入：点「复制下载地址」下载后，用面板里的「导入词典文件…」');
    } catch (e) { announce(`词典打开失败：${e.message}`); }
  };
  $('#drawer-close').onclick = closeDictDrawer;
  $('#drawer-backdrop').onclick = closeDictDrawer;
  $('#paste-prompt').onclick = () => pasteAndImport();
  $('#combo-toggle').onclick = () => setComboCollapsed(!state.layout.comboCollapsed);
  $('#combo-collapse').onclick = () => setComboCollapsed(true);
  $('#combo-to-gen').onclick = () => {
    if (!state.items.length) return announce('组合还是空的，先加几条词条');
    setModule('generate');
    $('#gen-prompt').value = comboPrompt();
    announce('已应用到生图提示词（分组标记已去掉）');
  };
  $('#undo-btn').onclick = runUndo;
  renderUndo();
  $('#select-all').onclick = () => {
    for (const item of state.filtered) state.selected.add(item.tag);
    renderCards(true); renderSelectionBar();
  };
  $('#select-move').onclick = () => moveSelected();
  $('#select-new-subgroup').onclick = createSubgroupAndMoveSelected;
  $('#select-translate').onclick = translateSelectedNotes;
  $('#select-delete').onclick = deleteSelected;
  $('#select-clear').onclick = () => setSelecting(false);
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#drawer').hidden) closeDictDrawer();
    if ($('#modal').open) return;
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteAndImport(); }
    else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'i') { e.preventDefault(); openPromptImport(); }
  });
  $('#sections-manage').onclick = () => openSectionsManager();
  $('#groups-toggle').onclick = () => { state.listCollapsed = !state.listCollapsed; saveSidebarState(); refreshGroups(); };
  $('#groups-expand-all').onclick = () => {
    if (state.folders.size) state.folders.clear();
    else {
      for (const section of state.sections) state.folders.add(`folder:${section.key}`);
      for (const [name, g] of Object.entries(state.groups)) if (Object.values(state.groups).some(x => x.parent === name)) state.folders.add(`group:${name}`);
    }
    saveSidebarState(); refreshGroups();
  };
  $('#topmost').onchange = e => api.topmost(e.target.checked);
  $('#quick-palette-open').onclick = () => api.openQuickPalette();
  document.querySelectorAll('.module-tabs button').forEach(button => button.onclick = () => setModule(button.dataset.module));
  $('#gen-settings').onclick = openGenSettings;
  $('#gen-settings-2').onclick = openGenSettings;
  $('#gen-test').onclick = () => api.genTest().then(() => announce('连接测试通过')).catch(e => announce(`连接测试失败：${e.message}`));
  $('#gen-open-folder').onclick = () => api.genOpenFolder();
  $('#gen-run').onclick = runGenerate;
  $('#gen-refresh').onclick = refreshGenHistory;
  $('#gen-from-combo').onclick = () => {
    const text = $('#output').value.trim();
    if (!text) return announce('右侧组合还是空的，先去词库加几条');
    $('#gen-prompt').value = text;
    announce('已带入组合提示词');
  };
  $('#gen-clear').onclick = () => { $('#gen-prompt').value = ''; $('#gen-negative').value = ''; $('#gen-hint').textContent = ''; };
  $('#separator').oninput = renderCombo;
  $('#select-group').onclick = () => { for (const t of currentGroup()?.tags || []) if (!state.items.some(x => x.group === state.current && x.tag === t)) state.items.push({ group: state.current, tag: t }); renderCombo(); };
  $('#clear-combo').onclick = () => { state.items = []; renderCombo(); };
  $('#copy-combo').onclick = () => { const text = $('#output').value; if (text) { api.copy(text); announce('组合已复制'); } };
  $('#save-combo').onclick = async () => {
    const text = $('#output').value.trim();
    if (!text) return announce('先添加画师串，再记录组合');
    const created = new Date().toLocaleString('zh-CN', { hour12: false });
    state.history.push({ created, title: `组合 ${created}`, text });
    await api.saveHistory(state.history); renderCombo(); announce('组合已记录');
  };
  $('#edit-combo').onclick = openComboEditor;
  window.addEventListener('resize', () => renderCards(true));
}
init().catch(e => alert(`启动失败：${e.message}`));





























