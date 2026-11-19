'use strict';
// 渲染层冒烟：用最小 DOM 桩在 vm 里跑真实 renderer.js，验证关键交互不会抛错。
// 需要本机已有词库数据（%APPDATA%\artist-string-manager\data）；没有则跳过。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const parser = require(path.join(root, 'prompt-parser.cjs'));
const dictionary = require(path.join(root, 'tag-dictionary.cjs'));
const nai = require(path.join(root, 'nai-api.cjs'));

const dataFile = path.join(process.env.APPDATA || '', 'artist-string-manager', 'data', 'artist_group_tags.json');
if (!fs.existsSync(dataFile)) { console.log('SKIP：没有本机词库数据'); process.exit(0); }
const groups = JSON.parse(fs.readFileSync(dataFile, 'utf8'));

const bySelector = new Map();
const styleStub = () => ({ _v: {}, setProperty(k, v) { this._v[k] = v; }, getPropertyValue(k) { return this._v[k] || ''; } });
function makeEl(tag = 'div') {
  const el = {
    tagName: tag, children: [], style: styleStub(), dataset: {}, _q: new Map(), _html: '', _on: {}, _classes: new Set(),
    textContent: '', value: '', checked: false, disabled: false, hidden: false, title: '', className: '', open: false,
    clientWidth: 900, clientHeight: 600, scrollTop: 0, offsetWidth: 200, offsetHeight: 120, isConnected: true,
    append(...nodes) { this.children.push(...nodes); }, prepend(...nodes) { this.children.unshift(...nodes); }, insertAdjacentHTML() {}, remove() {}, focus() {}, select() {},
    setAttribute() {}, getAttribute() { return ''; }, matches() { return false; }, closest() { return null; },
    addEventListener(type, fn) { (this._on[type] = this._on[type] || []).push(fn); }, removeEventListener() {}, scrollIntoView() {},
    querySelector(sel) { if (sel[0] === '#') { if (!bySelector.has(sel)) bySelector.set(sel, makeEl()); return bySelector.get(sel); } if (!this._q.has(sel)) this._q.set(sel, makeEl()); return this._q.get(sel); },
    querySelectorAll() { return []; },
    getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 }; },
    showModal() { this.open = true; }, close() { this.open = false; if (this.onclose) this.onclose(); }
  };
  el.classList = {
    add(c) { el._classes.add(c); }, remove(c) { el._classes.delete(c); },
    toggle(c, force) { const on = force === undefined ? !el._classes.has(c) : Boolean(force); on ? el._classes.add(c) : el._classes.delete(c); },
    contains(c) { return el._classes.has(c); }
  };
  Object.defineProperty(el, 'innerHTML', { get() { return el._html; }, set(v) { el._html = String(v); if (!el._html) el.children.length = 0; } });
  return el;
}
const document = {
  documentElement: { style: styleStub() },
  querySelector(sel) { if (!bySelector.has(sel)) bySelector.set(sel, makeEl()); return bySelector.get(sel); },
  querySelectorAll() { return []; }, createElement(tag) { return makeEl(tag); },
  addEventListener() {}, removeEventListener() {}, body: makeEl('body'), hidden: false
};
const alerts = [];
const commitCalls = [];
const imageCalls = [];
let saved = null;
const api = {
  snapshot: async () => ({ groups, rootDir: 'stub' }), save: async value => { saved = value; return true; },
  deleteGroup: async () => ({ trash: '', group: {} }), pickImages: async () => [], importImages: async () => ({ count: 0, folder: '' }),
  firstImage: async () => null, clearImages: async () => true, moveImages: async () => '', importLegacy: async () => null,
  exportData: async () => false, openFolder: async () => {}, openLink: async () => {}, copy: () => {}, readClipboard: async () => '',
  topmost: async () => {}, root: async () => 'stub', loadHistory: async () => [], saveHistory: async () => true,
  promptParse: async text => parser.parsePrompt(text, groups, dictionary.empty()),
  promptCommit: async payload => { commitCalls.push(payload); return { added: payload.entries.length, skipped: 0, mergeSaved: false, breakdown: {} }; }, translate: async () => ({ zh: '', en: '' }),
  listImports: async () => [], filePath: () => '', dictStatus: async () => ({ loaded: true, count: 3 }), dictSearch: async () => [],
  dictImport: async () => null, dictDownload: async () => ({ loaded: true, count: 3 }), dictUrls: async () => ['https://cdn.jsdelivr.net/gh/x/y.json'],
  danbooruSearch: async () => [{ id: 1, preview: 'https://cdn.donmai.us/150x150/x.jpg', thumb: 'https://cdn.donmai.us/sample/x.jpg', file: 'https://cdn.donmai.us/sample/x.jpg', url: 'https://danbooru.donmai.us/posts/1', artist: 'x', artistTags: ['x'], copyrightTags: [], characterTags: [], generalTags: ['1girl'], metaTags: [], tagString: 'x 1girl', width: 100, height: 150 }],
  danbooruImage: async url => { imageCalls.push(url); return 'file:///tmp/x.png'; },
  danbooruImport: async () => ({ folder: 'images/2D/x', file: 'x.jpg', count: 1 }),
  dictLookup: async texts => texts.map(() => '中文'), pngRead: async () => null, trashImages: async () => '', trashRestore: async () => true,
  genOptions: async () => ({ models: nai.MODELS, samplers: nai.SAMPLERS, sizes: nai.SIZES }),
  genSettings: async () => ({ hasKey: true, model: 'nai-diffusion-5-full', endpoint: '', keyTail: 'wxyz' }),
  genSave: async payload => ({ hasKey: true, model: payload.model, endpoint: '', keyTail: 'wxyz' }),
  genTest: async () => true, genRun: async () => ({ record: { images: [] }, total: 0 }), genHistory: async () => [], genDelete: async () => true, genOpenFolder: async () => {}
};
const sandbox = {
  document, localStorage: { getItem: () => null, setItem() {} }, matchMedia: () => ({ matches: false }),
  innerWidth: 1600, innerHeight: 900, alert: message => alerts.push(String(message)), confirm: () => true,
  setTimeout, clearTimeout, console, Promise, Date, Map, Set, Number, String, Object, Array, Math, JSON, isNaN, parseFloat, parseInt,
  addEventListener() {}, requestAnimationFrame: callback => callback()
};
sandbox.window = sandbox;
sandbox.artistApp = api;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(path.join(root, 'renderer.js'), 'utf8'), sandbox, { filename: 'renderer.js' });

const observe = selector => document.querySelector(selector);
const results = [];
const check = (name, condition, extra = '') => { results.push({ name, ok: Boolean(condition), extra }); };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

(async () => {
  await sleep(150);
  check('启动无异常', alerts.length === 0, alerts.join(' | '));
  check('组合默认收起', observe('.app-shell').classList.contains('combo-collapsed'));

  const firstGroup = Object.keys(groups).find(key => key !== '整合串' && (groups[key].tags || []).length);
  sandbox.selectGroup(firstGroup);
  sandbox.addCombo(firstGroup, groups[firstGroup].tags[0]);
  check('加组合自动展开', !observe('.app-shell').classList.contains('combo-collapsed'));
  check('组合输出有分组标注', /^<.+>\n/.test(sandbox.getOutput()), sandbox.getOutput().slice(0, 30));

  const tree = sandbox.folderTree('画师');
  check('逐级树按顶层分类', tree.length > 0 && tree.every(node => node.name.startsWith('画师/')), tree.map(node => node.name).join(','));
  const hasArtistChild = Object.keys(groups).some(key => groups[key].parent === '画师');
  if (hasArtistChild) check('画师目录直接列 2D', !sandbox.folderRows('画师').some(row => row.name === '画师') && sandbox.folderRows('画师').some(row => row.name === '画师/2D'), sandbox.folderRows('画师').map(row => row.name).join(','));

  sandbox.setSelecting(true);
  check('批量模式无异常', alerts.length === 0 && observe('#select-bar').hidden === false);
  sandbox.setSelecting(false);

  // 右键菜单：分组上应能新建子分组 / 重命名 / 删除；空白处新建顶级分组。
  sandbox.groupContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: 60, clientY: 80 }, firstGroup);
  await sleep(20);
  const contextMenus = document.body.children.filter(el => el.className === 'more-menu');
  const contextText = contextMenus.length ? contextMenus.map(menu => menu.children.map(button => button.textContent).join('|')).join('||') : '';
  check('分组右键菜单可新建子分组', contextText.includes('新建子分组') && contextText.includes('删除分组'), contextText.slice(0, 120));
  sandbox.closeMoreMenu();
  sandbox.editGroup();
  await sleep(20);
  check('新建分组取消按钮跳过空校验', String(observe('#modal').innerHTML).includes('form-cancel'));
  observe('#modal').querySelector('.form-cancel').onclick();
  await sleep(10);
  check('取消关闭新建分组弹窗', observe('#modal').open === false);

  observe('#dict-open').onclick();
  check('词典可打开', observe('#drawer').hidden === false && alerts.length === 0, alerts.join(' | '));

  await sandbox.openDanbooruDrawer('test');
  const dbBody = observe('#drawer-body');
  dbBody.querySelector('.db-input').value = 'test';
  dbBody.querySelector('.db-go').onclick();
  await sleep(60);
  check('Danbooru 抽屉可搜索', observe('#drawer').hidden === false && alerts.length === 0, alerts.join(' | '));
  check('Danbooru 抽屉加宽', observe('#drawer').classList.contains('db-wide'));
  check('Danbooru 缩略图用大图', imageCalls.includes('https://cdn.donmai.us/sample/x.jpg'), imageCalls.slice(-3).join(','));
  await sandbox.openDictDrawer();
  check('词典抽屉恢复普通宽度', !observe('#drawer').classList.contains('db-wide'));
  const previewSource = { group: Object.keys(groups).find(key => key.startsWith('画师')) || '画师', tag: { text: 'x', folder: '' } };
  await sandbox.openDanbooruDetail({ id: 1, preview: 'https://cdn.donmai.us/x.jpg', file: 'https://cdn.donmai.us/x.jpg', url: 'https://danbooru.donmai.us/posts/1', artist: 'x', artistTags: ['x'], copyrightTags: [], characterTags: [], generalTags: ['1girl'], metaTags: [], tagString: 'x 1girl', width: 100, height: 150 }, () => {}, previewSource);
  check('Danbooru 详情含标签分组', observe('#drawer-body').innerHTML.includes('db-detail') && observe('#drawer-body').innerHTML.includes('db-chip'), observe('#drawer-body').innerHTML.slice(0, 60));
  check('Danbooru 详情带中文', observe('#drawer-body').innerHTML.includes('db-zh'), 'translation');
  await observe('#drawer-body').querySelector('.db-set-preview').onclick();
  check('设为画师预览图', previewSource.tag.folder === 'images/2D/x' && alerts.length === 0, previewSource.tag.folder);
  const targets = await sandbox.resolveDanbooruTargets(['1girl', 'black_gloves'], 'general');
  check('按分类解析目标分组', targets.get('1girl') === '人物与角色' && targets.get('black_gloves') === '服装', `${targets.get('1girl')}/${targets.get('black_gloves')}`);
  const beforeCommit = commitCalls.length;
  await sandbox.addDanbooruTags(['1girl', 'black_gloves'], 'general', true);
  const lastCommit = commitCalls[commitCalls.length - 1];
  check('整组加入复用 prompt:commit', commitCalls.length === beforeCommit + 1 && lastCommit && lastCommit.saveRaw === false && lastCommit.entries.length === 2, lastCommit && JSON.stringify({ n: lastCommit.entries.length, saveRaw: lastCommit.saveRaw }));
  check('复用同一套分类结果', Boolean(lastCommit) && lastCommit.entries.map(entry => entry.target).join(',') === '人物与角色,服装', lastCommit && lastCommit.entries.map(entry => entry.target).join(','));
  const beforeAll = commitCalls.length;
  observe('#drawer-body').querySelector('.db-add-all').onclick();
  await sleep(30);
  const allDialog = observe('#modal');
  check('按分类加入全部先弹确认', String(allDialog.innerHTML).includes('add-review') && commitCalls.length === beforeAll, String(allDialog.innerHTML).slice(0, 80));
  allDialog.close();
  await sleep(10);
  check('取消加入不写库', commitCalls.length === beforeAll);

  const beforeSingle = commitCalls.length;
  sandbox.addDanbooruTags(['artist:confirmation_test'], 'general');
  await sleep(30);
  const singleDialog = observe('#modal');
  check('单个 tag 加入先弹确认', String(singleDialog.innerHTML).includes('add-review') && commitCalls.length === beforeSingle, String(singleDialog.innerHTML).slice(0, 60));
  singleDialog.close();
  await sleep(10);
  check('取消单个加入不写库', commitCalls.length === beforeSingle);

  check('侧栏没有自定义分组', !sandbox.displayFolders().some(folder => folder.key === '自定义'));
  check('画师目录只列画师子分类', sandbox.folderRows('画师').every(row => row.name.startsWith('画师/')), sandbox.folderRows('画师').map(row => row.name).join(','));
  const sampleEntry = groups['画师/2D']?.tags?.[0] || groups['人物与角色']?.tags?.[0];
  if (sampleEntry) {
    const matchResult = sandbox.findLibraryMatches([{ text: sampleEntry.text }]);
    check('粘贴匹配能命中库内词条', matchResult.matches.length > 0, sampleEntry.text);
    const weighted = sandbox.findLibraryMatches([{ text: sampleEntry.text, weight: 0.7 }]);
    check('匹配保留粘贴权重', weighted.matches.length > 0 && sandbox.matchedComboTag(weighted.matches[0]).weight === 0.7, String(weighted.matches[0] && sandbox.matchedComboTag(weighted.matches[0]).weight));
    await sandbox.openPasteMatch({ raw: sampleEntry.text, mode: 'merge' });
    const matchHtml = String(observe('#modal').innerHTML);
    check('粘贴匹配弹窗有词条块和卡片', matchHtml.includes('pm-chip') && matchHtml.includes('pm-card'), matchHtml.slice(0, 60));
    observe('#modal').close();
  }

  const markerParsed = parser.parsePrompt('<画风> nsfw, ＜画师＞ 0.7::marker_test ::', groups);
  check('段落标记不再当 tag', markerParsed.entries.every(entry => !/^[<＜〈]/.test(entry.text)), markerParsed.entries.map(entry => entry.text).join(','));
  const wideParsed = parser.parsePrompt('＜画风与基础风格＞\n1.5::semi-realistic anime::, 1.2::photorealistic::', groups);
  check('全角段落标记被跳过', wideParsed.entries.length === 2 && wideParsed.entries[0].text === 'semi-realistic anime' && wideParsed.entries[0].suggested === '画风', JSON.stringify(wideParsed.entries.map(entry => [entry.text, entry.suggested])));
  const negativeParsed = parser.parsePrompt('masterpiece, Negative prompt: lowres, bad hands', groups);
  sandbox.showPromptReview({ mode: 'merge', raw: 'x', name: 'test', saveRaw: false }, { entries: negativeParsed.entries, stats: {} }, sandbox.categoryOptions());
  check('确认入库忽略负面提示词', !String(observe('#modal').innerHTML).includes('bad hands'), String(observe('#modal').innerHTML).slice(0, 80));
  observe('#modal').close();
  await sandbox.openPasteMatch({ raw: 'masterpiece, Negative prompt: lowres, bad hands', mode: 'merge' });
  check('粘贴匹配忽略负面提示词', !String(observe('#modal').innerHTML).includes('bad hands'));
  observe('#modal').close();

  if (sampleEntry) {
    const reviewParsed = { entries: [
      { text: sampleEntry.text, weight: 1, zh: '', suggested: '画师/2D', section: '画师', sectionScope: 'block' },
      { text: 'unique_new_tag_for_review', weight: 1, zh: '', suggested: '其他', section: '', sectionScope: 'block' }
    ], stats: {} };
    sandbox.showPromptReview({ mode: 'merge', raw: 'x', name: 'test', saveRaw: false }, reviewParsed, sandbox.categoryOptions());
    const reviewHtml = String(observe('#modal').innerHTML);
    check('确认入库直接排除已存在', !reviewHtml.includes(sampleEntry.text) && reviewHtml.includes('unique_new_tag_for_review'));
    check('确认入库显示已排除数量', reviewHtml.includes('已自动排除库中已存在 1 条') && !reviewHtml.includes('pi-skip-dup'));
    observe('#modal').close();
  }

  await sandbox.openBlockEditor('整合串', groups['整合串'].tags[0]);
  check('块视图可打开', alerts.length === 0, alerts.join(' | '));

  const batchSource = Object.keys(groups).find(key => key !== '整合串' && !groups[key].parent && (groups[key].tags || []).length);
  const batchTarget = Object.keys(groups).find(key => key !== batchSource && key !== '整合串' && !groups[key].parent);
  if (batchSource && batchTarget) {
    const batchTag = groups[batchSource].tags[0];
    sandbox.selectGroup(batchSource);
    sandbox.setSelecting(true);
    sandbox.toggleSelect(batchTag);

    // 真实入口是按钮 onclick：第一个参数会是 MouseEvent，必须仍弹「选择目标分组」而不是被当成分组名。
    const modal = observe('#modal');
    const alertsBeforeDialog = alerts.length;
    observe('#select-move').onclick({ type: 'click' });
    await sleep(10);
    check('批量移动按钮会打开目标分组弹窗', String(modal.innerHTML).includes('mv-levels') && alerts.length === alertsBeforeDialog, alerts.slice(-1).join(' | '));
    modal.returnValue = 'cancel';
    modal.close();
    await sleep(10);
    check('取消批量移动不报错', alerts.length === alertsBeforeDialog, alerts.slice(-1).join(' | '));
    check('取消后词条未移动', (groups[batchSource].tags || []).includes(batchTag));

    const alertsBeforeMove = alerts.length;
    await sandbox.moveSelected(batchTarget);
    check('批量移动不报错', alerts.length === alertsBeforeMove, alerts.slice(-1).join(' | '));
    check('批量移动生效', (groups[batchTarget].tags || []).includes(batchTag) && !(groups[batchSource].tags || []).includes(batchTag));
    sandbox.setSelecting(false);
  }
  const nested = Object.keys(groups).find(key => groups[key].parent === '画师');
  if (nested) {
    const nestedLabel = nested.split('/').pop();
    await sandbox.moveGroupTo(nested, '其他');
    check('嵌套分组 key 不重复拼接', Boolean(saved[`其他/${nestedLabel}`]) && !Object.keys(saved).some(key => key.startsWith(`其他/${nestedLabel}/`)), Object.keys(saved).filter(key => key.startsWith('其他/')).join(','));
  }
  const movable = Object.keys(groups).find(key => key !== '整合串' && !groups[key].parent && (groups[key].tags || []).length);
  const targetGroup = Object.keys(groups).find(key => key !== movable && key !== '整合串' && !groups[key].parent);
  if (movable && targetGroup) {
    await sandbox.moveGroupTo(movable, targetGroup);
    check('拖拽分组改变父级', Boolean(saved && saved[`${targetGroup}/${movable}`]), `${movable} → ${targetGroup}`);
    await sandbox.runUndo();
    check('分组移动可撤回', Boolean(saved && saved[movable]));
  }

  const sortGroup = Object.keys(groups).find(key => key !== '整合串' && (groups[key].tags || []).length >= 2);
  if (sortGroup) {
    const tags = groups[sortGroup].tags.slice(0, 2);
    sandbox.selectGroup(sortGroup);
    groups[sortGroup].sort_mode = 'uses';
    tags[0].uses = 9; tags[1].uses = 1;
    const byUses = sandbox.sortCards(tags.map(tag => ({ group: sortGroup, tag })));
    check('按使用次数排序', byUses[0].tag === tags[0], `${byUses[0].tag.text}/${byUses[1].tag.text}`);
    tags[1].favorite = true;
    groups[sortGroup].sort_mode = 'fav';
    const byFav = sandbox.sortCards(tags.map(tag => ({ group: sortGroup, tag })));
    check('我的偏好只看收藏', byFav.length === 1 && byFav[0].tag === tags[1], `${byFav.map(item => item.tag.text).join(',')}`);
    groups[sortGroup].sort_mode = 'desc';
    const byDesc = sandbox.sortCards(tags.map(tag => ({ group: sortGroup, tag })));
    const expectedDesc = [tags[0], tags[1]].map(tag => String(tag.display_name || tag.text).toLocaleLowerCase()).sort((a, b) => b.localeCompare(a, 'zh-Hans-CN'))[0];
    check('倒序按名称', String(byDesc[0].tag.display_name || byDesc[0].tag.text).toLocaleLowerCase() === expectedDesc);
    groups[sortGroup].sort_mode = 'uses';
    const beforeUses = Number(tags[0].uses) || 0;
    sandbox.addCombo(sortGroup, tags[0]);
    check('点击组合增加使用次数', Number(tags[0].uses) === beforeUses + 1, String(tags[0].uses));
    sandbox.addCombo(sortGroup, tags[0]);
    check('已在组合里不重复计数', Number(tags[0].uses) === beforeUses + 1, String(tags[0].uses));
    const beforeFav = Boolean(tags[1].favorite);
    sandbox.toggleFavorite(sortGroup, tags[1]);
    check('收藏可切换', Boolean(tags[1].favorite) !== beforeFav);
    check('旧排序模式自动迁移', sandbox.normalizeSort('name_desc') === 'desc' && sandbox.normalizeSort('shuffle') === 'asc');
  }

  sandbox.setModule('generate');
  await sleep(80);
  check('生图模块可切换', observe('#generate-view').hidden === false);

  const renameKey = Object.keys(groups).find(key => groups[key].parent && key.includes('/'));
  if (renameKey) {
    const oldCount = (groups[renameKey].tags || []).length;
    const newKey = `${renameKey}_rename`;
    const renamed = await sandbox.renameGroup(renameKey, newKey);
    check('重命名分组级联子级', renamed && Boolean(groups[newKey]) && !groups[renameKey] && (groups[newKey].tags || []).length === oldCount, renameKey);
    await sandbox.renameGroup(newKey, renameKey);
  }

  let failed = 0;
  for (const item of results) {
    if (!item.ok) failed++;
    console.log(`${item.ok ? 'PASS' : 'FAIL'} ${item.name}${item.extra ? ' :: ' + item.extra : ''}`);
  }
  process.exit(failed ? 1 : 0);
})().catch(error => { console.error('ERROR', error); process.exit(1); });












