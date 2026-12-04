'use strict';

const api = window.artistQuickApp;
const groupSelect = document.querySelector('#quick-group');
const groupOptions = document.querySelector('#quick-group-options');
const searchInput = document.querySelector('#quick-search');
const results = document.querySelector('#quick-results');
const topmost = document.querySelector('#quick-topmost');
const refreshButton = document.querySelector('#quick-refresh');
let groups = {};

function normalize(value) {
  return String(value || '').trim().toLocaleLowerCase().replace(/_/g, ' ').replace(/\s+/g, ' ');
}

function displayGroup(name, group) { return String(group.label || name); }
function groupTitleText(name, group) { return `${name} ${displayGroup(name, group)}`; }
function eligibleGroups() {
  return Object.entries(groups).filter(([name, group]) => group.category && name !== '整合串' && !name.startsWith('画师/'));
}

function setupGroupOptions() {
  const fragment = document.createDocumentFragment();
  groupOptions.replaceChildren();
  for (const [name, group] of eligibleGroups()) {
    if (name === '画师') continue;
    const option = document.createElement('option');
    option.value = name;
    option.label = displayGroup(name, group);
    fragment.append(option);
  }
  groupOptions.append(fragment);
}

function topicFor(groupName, tag) {
  const labels = Array.isArray(tag.labels) ? tag.labels.map(x => String(x || '').trim()).filter(Boolean) : [];
  const text = normalize([tag.text, tag.display_name, tag.note].join(' '));
  if (groupName === '服装') {
    if (labels[0]) return labels[0];
    if (/\b(hairpin|hair ornament|hairband|hair ribbon|bow|ribbon|pendant|bracelet|crown|coronet|ornament|accessor(y|ies))\b|发饰|发簪|发带|头饰|玉佩|手镯|凤冠/.test(text)) return '配饰 & 发型';
    if (/\b(hairstyle|bun|braid|ponytail|twintail|coiled hair|updo|long hair|short hair)\b|发型|盘发|发髻|披发/.test(text)) return '发型';
    return '服装类';
  }
  return labels[0] || displayGroup(groupName, groups[groupName] || {});
}

function matchesTag(tag, query) {
  return [tag.text, tag.display_name, tag.note, tag.link, ...(Array.isArray(tag.labels) ? tag.labels : [])]
    .some(value => normalize(value).includes(query));
}

function copyValue(groupName, tag) {
  const group = groups[groupName] || {};
  const weight = Number(tag.weight ?? 1);
  let value = tag.text || '';
  // 画师名只存名字本身：分组前缀没带 artist: 时这里补上，复制出去才完整。
  const artistGroup = String(groupName).startsWith('画师') || /artist/i.test(group.prefix || '') || /artist/i.test(group.suffix || '');
  if (artistGroup && !/artist/i.test(group.prefix || '') && !/^\s*artist\s*[:：]/i.test(value)) value = `artist:${value}`;
  if (group.prefix || group.suffix) {
    return `${Number.isFinite(weight) ? weight : 1}${String(group.prefix || '').replaceAll('：', ':')}${value}${String(group.suffix || '').replaceAll('：', ':')}`;
  }
  return Number.isFinite(weight) && weight !== 1 ? `${weight}::${value}::` : value;
}

function addTagRow(container, groupName, tag) {
  const row = document.createElement('div');
  row.className = 'prompt-row';
  const content = document.createElement('div');
  content.className = 'prompt-copy';
  content.textContent = tag.display_name?.trim() || tag.text || '';
  if (tag.note?.trim()) {
    const note = document.createElement('span');
    note.className = 'prompt-note';
    note.textContent = tag.note.trim();
    content.append(note);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'copy-button';
  button.textContent = '复制';
  button.title = '复制提示词到剪贴板';
  button.onclick = async () => {
    await api.copy(copyValue(groupName, tag));
    button.textContent = '已复制';
    setTimeout(() => { if (button.isConnected) button.textContent = '复制'; }, 900);
  };
  const actions = document.createElement('div');
  actions.className = 'prompt-actions';
  const edit = document.createElement('button'); edit.type = 'button'; edit.textContent = '编辑'; edit.onclick = () => editTag(groupName, tag);
  const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'danger'; remove.textContent = '删除'; remove.onclick = () => deleteTag(groupName, tag);
  actions.append(edit, remove, button);
  row.append(content, actions);
  container.append(row);
}

function renderGroup(container, groupName, query, groupTitleMatch) {
  const group = groups[groupName];
  const tags = Array.isArray(group.tags) ? group.tags : [];
  const topics = new Map();
  for (const tag of tags) {
    const topic = topicFor(groupName, tag);
    if (!topics.has(topic)) topics.set(topic, []);
    topics.get(topic).push(tag);
  }
  const groupBlock = document.createElement('section');
  groupBlock.className = 'group-block';
  const heading = document.createElement('h2');
  heading.className = 'group-heading';
  heading.textContent = displayGroup(groupName, group);
  groupBlock.append(heading);

  let visibleCount = 0;
  for (const [topic, topicTags] of topics) {
    const topicMatch = query && normalize(topic).includes(query);
    const visibleTags = !query || groupTitleMatch || topicMatch ? topicTags : topicTags.filter(tag => matchesTag(tag, query));
    if (!visibleTags.length) continue;
    const topicBlock = document.createElement('section');
    topicBlock.className = 'topic-block';
    const topicHeading = document.createElement('h3');
    topicHeading.className = 'topic-heading';
    topicHeading.textContent = topic;
    topicBlock.append(topicHeading);
    visibleTags.forEach(tag => addTagRow(topicBlock, groupName, tag));
    groupBlock.append(topicBlock);
    visibleCount += visibleTags.length;
  }
  if (visibleCount) container.append(groupBlock);
  return visibleCount;
}

function render() {
  results.replaceChildren();
  const query = normalize(searchInput.value);
  const selected = groupSelect.value;
  if (!selected && !query) {
    results.innerHTML = '<div class="quick-empty">选择一个分组，查看其中的主题和词条。</div>';
    return;
  }
  const candidates = selected ? [[selected, groups[selected]]] : eligibleGroups();
  let count = 0;
  for (const [name, group] of candidates) {
    if (!group) continue;
    const titleMatch = Boolean(query && normalize(groupTitleText(name, group)).includes(query));
    if (query && !titleMatch && !(group.tags || []).some(tag => matchesTag(tag, query) || normalize(topicFor(name, tag)).includes(query))) continue;
    count += renderGroup(results, name, query, titleMatch);
  }
  if (!count) {
    const empty = document.createElement('div');
    empty.className = 'quick-empty';
    empty.textContent = '没有匹配的词条。';
    results.append(empty);
  }
}

async function refreshSnapshot() {
  const snapshot = await api.snapshot();
  groups = snapshot.groups || {};
  groupOptions.replaceChildren();
  setupGroupOptions();
  render();
}

// 输入框右键菜单：与主窗口一致，不依赖 Electron 原生编辑菜单。
function installInputContextMenu() {
  document.addEventListener('contextmenu', event => {
    const el = event.target;
    if (!el || (el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA')) return;
    if (['checkbox', 'radio', 'button', 'submit', 'reset'].includes(el.type)) return;
    event.preventDefault(); event.stopPropagation();
    const value = String(el.value ?? '');
    const start = Number.isInteger(el.selectionStart) ? el.selectionStart : value.length;
    const end = Number.isInteger(el.selectionEnd) ? el.selectionEnd : value.length;
    const hasSelection = end > start;
    const readOnly = Boolean(el.readOnly || el.disabled);
    const replaceRange = (text, from, to) => {
      el.value = value.slice(0, from) + text + value.slice(to);
      const caret = from + text.length;
      if (typeof el.setSelectionRange === 'function') { try { el.setSelectionRange(caret, caret); } catch {} }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.focus();
    };
    const copyText = () => { api.copy(hasSelection ? value.slice(start, end) : value); };
    const items = [
      ['撤销', () => { el.focus(); try { document.execCommand('undo'); } catch {} }, readOnly],
      ['剪切', () => { copyText(); if (!readOnly) replaceRange('', hasSelection ? start : 0, hasSelection ? end : value.length); }, readOnly],
      ['复制', copyText, false],
      ['粘贴', async () => { if (readOnly) return; const text = String(await api.readClipboard() || ''); if (text) replaceRange(text, start, end); }, readOnly],
      ['全选', () => { el.focus(); el.select(); }, !value]
    ];
    const menu = document.createElement('div'); menu.className = 'more-menu'; menu.setAttribute('role', 'menu');
    for (const [label, action, disabled] of items) {
      const button = document.createElement('button'); button.type = 'button'; button.setAttribute('role', 'menuitem'); button.textContent = label;
      if (disabled) button.disabled = true;
      button._action = action;
      menu.append(button);
    }
    // <dialog> 处于 top layer，菜单挂到同一容器才不会被遮挡。
    const host = el.closest?.('dialog[open]') || document.body;
    host.append(menu);
    const width = menu.offsetWidth, height = menu.offsetHeight;
    menu.style.setProperty('--x', `${Math.max(8, Math.min(event.clientX, innerWidth - width - 8))}px`);
    menu.style.setProperty('--y', `${Math.max(8, Math.min(event.clientY, innerHeight - height - 8))}px`);
    const dismiss = () => { menu.remove(); document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', onKey); };
    for (const button of menu.querySelectorAll('button')) button.onclick = () => { const action = button._action; dismiss(); action(); };
    const outside = e => { if (!menu.contains(e.target)) dismiss(); };
    const onKey = e => { if (e.key === 'Escape') { dismiss(); el.focus?.(); } };
    setTimeout(() => { document.addEventListener('pointerdown', outside); document.addEventListener('keydown', onKey); }, 0);
  }, true);
}

async function init() {
  await refreshSnapshot();
  installInputContextMenu();
  groupSelect.oninput = render;
  searchInput.oninput = render;
  topmost.onchange = () => api.topmost(topmost.checked);
  refreshButton.onclick = () => refreshSnapshot();
  document.querySelector('#quick-add-group').onclick = addGroup;
  document.querySelector('#quick-edit-group').onclick = renameGroup;
  document.querySelector('#quick-delete-group').onclick = deleteGroup;
  document.querySelector('#quick-add-tag').onclick = () => addTag(groupSelect.value);
  document.querySelector('#quick-form').addEventListener('submit', event => { if (event.submitter?.id !== 'quick-submit') return; event.preventDefault(); });
  searchInput.focus();
}

function selectedGroup() { const name = groupSelect.value.trim(); return groups[name] ? name : ''; }
function askFields(title, fields, onSave) {
  const dialog = document.querySelector('#quick-dialog'), holder = document.querySelector('#quick-fields'), form = document.querySelector('#quick-form');
  document.querySelector('#quick-dialog-title').textContent = title;
  const message = document.querySelector('#quick-dialog-message');
  message.hidden = true; message.textContent = '';
  document.querySelector('#quick-submit').textContent = '保存';
  holder.replaceChildren();
  for (const field of fields) {
    const label = document.createElement('label'); label.className = 'quick-field'; label.textContent = field.label;
    const input = document.createElement(field.multiline ? 'textarea' : 'input'); input.name = field.name; input.value = field.value || ''; input.required = Boolean(field.required); if (!field.multiline) input.type = 'text';
    label.append(input); holder.append(label);
  }
  form.onsubmit = async event => { event.preventDefault(); const data = Object.fromEntries(new FormData(form)); try { await onSave(data); dialog.close(); } catch (error) { status(error.message); } };
  dialog.showModal(); holder.querySelector('input,textarea')?.focus();
}
// 小窗内的确认框：复用 #quick-dialog，避免弹出系统原生确认框（样式与主窗一致）。
function askConfirm(message, confirmText = '确定') {
  const dialog = document.querySelector('#quick-dialog');
  const form = document.querySelector('#quick-form');
  const holder = document.querySelector('#quick-fields');
  const box = document.querySelector('#quick-dialog-message');
  const submit = document.querySelector('#quick-submit');
  document.querySelector('#quick-dialog-title').textContent = '确认操作';
  holder.replaceChildren();
  box.textContent = message;
  box.hidden = false;
  submit.textContent = confirmText;
  submit.classList.add('danger');
  form.onsubmit = null;
  return new Promise(resolve => {
    const done = () => {
      dialog.removeEventListener('close', done);
      box.hidden = true;
      box.textContent = '';
      submit.textContent = '保存';
      submit.classList.remove('danger');
      resolve(dialog.returnValue === 'default');
    };
    dialog.addEventListener('close', done);
    dialog.showModal();
    // 危险操作默认聚焦「取消」，回车不会直接删。
    dialog.querySelector('.quick-dialog-actions button[value="cancel"]')?.focus();
  });
}
function status(message) { const el = document.querySelector('#quick-status'); el.textContent = message; setTimeout(() => { if (el.textContent === message) el.textContent = ''; }, 2400); }
async function persist(message) { const snapshot = await api.saveGroups(groups); groups = snapshot.groups || groups; setupGroupOptions(); render(); status(message); }
function addGroup() { askFields('新建分组', [{ name: 'name', label: '分组名称', required: true }], async ({ name }) => { name = name.trim(); if (!name || groups[name]) throw new Error('分组名称不能为空且不能重复'); groups[name] = { category: name, tags: [] }; groupSelect.value = name; await persist('分组已创建'); }); }
function renameGroup() { const name = selectedGroup(); if (!name) return status('请先输入或选择已有分组'); askFields('重命名分组', [{ name: 'name', label: '新分组名称', value: name, required: true }], async ({ name: next }) => { next = next.trim(); const descendants = Object.keys(groups).filter(key => key.startsWith(`${name}/`)); if (!next || (next !== name && (groups[next] || descendants.some(key => groups[`${next}${key.slice(name.length)}`])))) throw new Error('分组名称不能为空且不能与已有分组冲突'); if (next !== name) { const moved = Object.fromEntries([[next, groups[name]], ...descendants.map(key => [`${next}${key.slice(name.length)}`, groups[key]])]); for (const key of [name, ...descendants]) delete groups[key]; Object.assign(groups, moved); groupSelect.value = next; await persist('分组及子分组已重命名'); } }); }
async function deleteGroup() { const name = selectedGroup(); if (!name) return status('请先输入或选择已有分组'); const keys = Object.keys(groups).filter(key => key === name || key.startsWith(`${name}/`)); if (!await askConfirm(`删除分组「${name}」及其 ${keys.length - 1} 个子分组和全部词条？\n\n图片不删除，可在主窗撤回。`, '删除分组')) return; for (const key of keys) delete groups[key]; groupSelect.value = ''; await persist('分组及子分组已删除'); }
function addTag(groupName) { if (!groupName || !groups[groupName]) return status('请先输入或选择已有分组'); askFields('添加词条', [{ name: 'text', label: '提示词', required: true }, { name: 'display_name', label: '显示名称' }, { name: 'note', label: '备注 / 翻译' }], async data => { groups[groupName].tags ||= []; groups[groupName].tags.push({ text: data.text.trim(), display_name: data.display_name.trim(), note: data.note.trim(), weight: 1 }); await persist('词条已添加'); }); }
function editTag(groupName, tag) { askFields('编辑词条', [{ name: 'text', label: '提示词', value: tag.text, required: true }, { name: 'display_name', label: '显示名称', value: tag.display_name }, { name: 'note', label: '备注 / 翻译', value: tag.note }], async data => { Object.assign(tag, { text: data.text.trim(), display_name: data.display_name.trim(), note: data.note.trim() }); await persist('词条已更新'); }); }
async function deleteTag(groupName, tag) { if (!await askConfirm(`删除词条「${tag.text}」？\n\n该词条的图片目录会被清理。`, '删除')) return; const tags = groups[groupName].tags || []; const index = tags.indexOf(tag); if (index >= 0) tags.splice(index, 1); await persist('词条已删除'); }

init().catch(error => {
  results.textContent = `词库读取失败：${error.message}`;
});
