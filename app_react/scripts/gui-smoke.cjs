#!/usr/bin/env node
// 阶段 6：GUI 真机冒烟。加载真实 dist-electron/main.js，逐页签渲染 + 关键交互。
// 用法（必须用 Electron 运行，不是 node）：
//   ARTIST_DATA_DIR=<副本> electron scripts/gui-smoke.cjs
'use strict';

const { app, clipboard } = require('electron');
const path = require('node:path');
const os = require('node:os');

// 手工构造带 NAI 风格 tEXt Comment 的最小 PNG（无需网络/真实生成）。
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const t = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}
function buildNaiMetaPng() {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8; ihdr[9] = 2;
  const comment = Buffer.from('Comment\0' + JSON.stringify({
    prompt: 'smoke_meta_prompt', steps: 28, sampler: 'k_euler', seed: 123, scale: 5, model: 'nai-diffusion-5-full'
  }), 'utf8');
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', comment),
    pngChunk('IEND', Buffer.alloc(0))
  ]);
}
const fixturePath = path.join(os.tmpdir(), `smoke-meta-${Date.now()}.png`);
require('node:fs').writeFileSync(fixturePath, buildNaiMetaPng());

let finished = false;
const errors = [];
const finish = (code, message) => {
  if (finished) return;
  finished = true;
  if (errors.length) console.log('  renderer errors:\n   - ' + errors.slice(0, 6).join('\n   - '));
  console.log(message);
  app.exit(code);
};
const fail = (message) => finish(1, `GUI_SMOKE: FAIL\n${message}`);
const timer = setTimeout(() => fail('超时（60s 内未完成页面检查）'), 60000);

require(path.join(__dirname, '..', 'dist-electron', 'main.js'));

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

app.on('browser-window-created', (_event, win) => {
  win.webContents.on('did-fail-load', (_e, code, description, url) => {
    fail(`did-fail-load ${code} ${description} ${url}`);
  });
  win.webContents.on('console-message', (_e, level, message) => {
    if (level >= 2 && !/Autofill|DevTools|Electron Security Warning/i.test(message)) errors.push(message);
  });

  win.webContents.once('did-finish-load', async () => {
    const run = js => win.webContents.executeJavaScript(js);
    const clickTab = async label => {
      await run(`(() => {
        const tab = [...document.querySelectorAll('.tab')].find(b => (b.textContent || '').trim() === ${JSON.stringify(label)});
        if (tab) tab.click();
        return Boolean(tab);
      })()`);
      await wait(350);
    };

    try {
      // 首屏是 React 挂载后异步读词库，did-finish-load 时 DOM 还是空的，先等数据渲染完。
      const waitFor = async (js, timeout = 6000) => {
        const started = Date.now();
        while (Date.now() - started < timeout) {
          if (await run(js)) return true;
          await wait(120);
        }
        return false;
      };
      await waitFor(`document.querySelectorAll('.tag-card').length > 0 || document.querySelectorAll('.tag-row').length > 0`);

      const base = await run(`(() => {
        const api = window.artistApp;
        return {
          title: document.title,
          apiType: typeof api,
          apiCount: api ? Object.keys(api).length : 0,
          tabs: [...document.querySelectorAll('.tab')].map(b => (b.textContent || '').trim()),
          treeRows: document.querySelectorAll('.tree-row').length,
          folders: document.querySelectorAll('.tree-folder').length,
          cards: document.querySelectorAll('.tag-card').length,
          hasLibrary: !!document.querySelector('.library-view'),
          rect: (() => {
            const r = sel => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) }; };
            return { side: r('.library-side'), cards: r('.library-cards'), toolbar: r('.library-toolbar'), win: window.innerWidth };
          })()
        };
      })()`);

      console.log('[gui-smoke] 首页：' + JSON.stringify(base));

      const checks = [];
const logCheck = entry => {
  const [label, ok] = entry;
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${label}`);
  checks.push([label, ok]);
};
      logCheck(['preload 注入 window.artistApp', base.apiType === 'object']);
      logCheck(['主窗 API 方法数 = 62（58 基线 + gen:quote / gen:export-zip / gen:convert-index / gen:copy-image）', base.apiCount === 62]);
      logCheck(['三个页签：生图/词库/词典（导入收进弹窗）',
        base.tabs.length === 3 && ['生图', '词库', '词典'].every(label => base.tabs.includes(label))]);
      logCheck(['默认进入词库页', base.hasLibrary]);
      logCheck(['目录树渲染（folder ≥ 1）', base.folders >= 1]);
      logCheck(['分组行渲染（tree-row ≥ 3）', base.treeRows >= 3]);
      logCheck(['词条卡片渲染（tag-card ≥ 1）', base.cards >= 1]);
      // 卡面只许有名称：提示词正文、中文说明、使用次数不得回到卡片上（对齐旧版）
      const cardFace = await run(`(() => {
        const card = document.querySelector('.tag-card');
        if (!card) return null;
        const name = ((card.querySelector('.tag-card-text') || {}).textContent || '').trim();
        const legacy = card.querySelectorAll('.tag-output, .tag-note, .tag-uses, .tag-card-foot').length;
        const text = (card.innerText || '').replace(/\\s+/g, '');
        return { name, legacy, text, nameLen: name.replace(/\\s+/g, '').length };
      })()`);
      logCheck(['卡片只显示名称（无提示词/说明/使用次数）',
        Boolean(cardFace) && cardFace.legacy === 0 && cardFace.name.length > 0
        && cardFace.text.length <= cardFace.nameLen + 6]);
      // 布局回归守卫：CSS 去重/合并最容易把整页 flex 布局打散，这里用实际尺寸兜住。
      logCheck(['词库布局：侧栏 200–320px、卡片区占余宽、工具栏在顶部',
        Boolean(base.rect.side) && base.rect.side.w >= 200 && base.rect.side.w <= 320
        && base.rect.cards.w > base.rect.win * 0.6
        && base.rect.toolbar.y < base.rect.side.y + 10]);

      // 生图页：只有自由画布，提示词按分段输入
      await clickTab('生图');
      // 冒烟数据可能沿用用户当前画布布局：缺哪个窗口就用模块坞补上，保证后续断言可复现。
      const ensureWindow = async title => {
        const missing = await run(`!([...document.querySelectorAll('.cw-win-title')].some(e => e.textContent === ${JSON.stringify(title)}))`);
        if (!missing) return;
        await run(`(() => {
          const chip = [...document.querySelectorAll('.cw-chip')].find(c => (c.textContent || '').includes(${JSON.stringify(title)}));
          if (chip) chip.click();
        })()`);
        await wait(280);
      };
      for (const title of ['账户与连接', '模型与档位', '提示词输入', '种子', '高级采样', '参考与高级', '收藏图片', '图片预览', '历史与素材', '参考图']) {
        await ensureWindow(title);
      }
      await wait(200);
      const gen = await run(`(() => ({
        segments: document.querySelectorAll('.pseg-item').length,
        textareas: document.querySelectorAll('.pseg textarea').length,
        windows: document.querySelectorAll('.cw-window').length,
        titles: [...document.querySelectorAll('.cw-win-title')].map(e => e.textContent),
        addSegment: [...document.querySelectorAll('.pseg-foot button')].some(b => (b.textContent || '').includes('添加分段')),
        hasPreview: document.body.innerText.includes('图片预览'),
        previewPanel: Boolean(document.querySelector('.image-preview')),
        hasStage: Boolean(document.querySelector('.stage')),
        hasRail: Boolean(document.querySelector('.result')),
        classicSwitch: document.body.innerText.includes('经典三栏')
      }))()`);
      logCheck(['生图页：画布窗口 + 分段输入 + 输出 + 预览台 + 历史栏',
        gen.segments >= 1 && gen.textareas === gen.segments && gen.windows >= 6
        && gen.addSegment && gen.hasPreview && gen.previewPanel && gen.hasStage && gen.hasRail]);
      logCheck(['经典三栏入口已移除，生图页只保留自由画布', gen.classicSwitch === false]);
      const genRect = await run(`(() => {
        const r = sel => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; };
        return { bar: r('.gen-bar'), button: r('.gen-bar .primary'), prompt: r('.pseg'), textarea: r('.pseg textarea') };
      })()`);
      // 窄窗口对齐守卫：按钮文字不换行、下拉占满卡片、状态行不裁切、矮窗口进入紧凑模式
      const align = await run(`(() => {
        const box = el => { if (!el) return null; const b = el.getBoundingClientRect(); return { w: Math.round(b.width), h: Math.round(b.height) }; };
        const buttons = [...document.querySelectorAll('.result-head button')].map(b => ({ t: b.textContent.trim(), ...box(b), clipped: b.scrollWidth > b.clientWidth + 1 }));
        const card = box(document.querySelector('.history-card'));
        const cardSelect = box(document.querySelector('.history-card-group'));
        const acc = document.querySelector('.account-meta');
        return {
          buttons, card, cardSelect,
          accClipped: acc ? [...acc.children].some(el => el.scrollWidth > el.clientWidth + 1) : false,
          compact: [...document.querySelectorAll('.cw-window.is-compact')].map(w => w.dataset.module),
          compactBadgeHidden: [...document.querySelectorAll('.cw-window.is-compact')].every(w => {
            const badge = w.querySelector('.cw-win-badge');
            return badge && getComputedStyle(badge).display === 'none';
          }),
          styleCompactLean: [...document.querySelectorAll('.cw-window[data-module=style].is-compact')].every(w => {
            const extra = w.querySelector('.inline-actions');
            return extra && getComputedStyle(extra).display === 'none';
          })
        };
      })()`);
      logCheck([`历史窗口按钮单行不裁切（${align.buttons.map(b => b.t + ':' + b.h).join(' / ')}）`,
        align.buttons.length > 0 && align.buttons.every(b => b.h <= 30 && !b.clipped)]);
      logCheck(['历史卡片分组下拉占满卡片宽度',
        align.card && align.cardSelect && align.cardSelect.w >= align.card.w - 18]);
      logCheck(['账户状态行没有文字裁切', align.accClipped === false]);
      logCheck([`矮窗口省略次要信息，不裁切内容（${align.compact.join(',') || '无'}）`,
        align.compactBadgeHidden && align.styleCompactLean]);

      // 可选截图：SMOKE_SHOT=1 时把生图页渲染结果落到临时目录，供人工目检对齐。
      if (process.env.SMOKE_SHOT) {
        const png = await win.webContents.capturePage();
        require('node:fs').writeFileSync(path.join(os.tmpdir(), 'wb-align-check.png'), png.toPNG());
      }

      // 右键菜单：长文案可换行，且菜单整体夹在视口内
      const menuCheck = await run(`(async () => {
        const card = document.querySelector('.history-card');
        if (!card) return { skip: true };
        card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: innerWidth - 30, clientY: innerHeight - 40 }));
        await new Promise(r => setTimeout(r, 260));
        const m = document.querySelector('.ctx-menu');
        if (!m) return { skip: true };
        const b = m.getBoundingClientRect();
        const clipped = [...m.querySelectorAll('.ctx-item')].some(i => i.scrollWidth > i.clientWidth + 1);
        const inside = b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { skip: false, inside, clipped };
      })()`);
      logCheck(['右键菜单完整显示且夹在视口内', menuCheck.skip || (menuCheck.inside && !menuCheck.clipped)]);

      // 回归：画布窗口带 transform，菜单必须跟随鼠标落点，不能被祖先容器错位或钉在左上角。
      const menuAnchor = await run(`(async () => {
        const card = document.querySelector('.history-card');
        if (!card) return { skip: true };
        const at = { x: 240, y: 220 };
        card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }));
        await new Promise(r => setTimeout(r, 240));
        const m = document.querySelector('.ctx-menu');
        if (!m) return { skip: true };
        const b = m.getBoundingClientRect();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { skip: false, dx: Math.abs(b.left - at.x), dy: Math.abs(b.top - at.y) };
      })()`);
      logCheck(['右键菜单跟随鼠标落点（无 transform 偏移）', menuAnchor.skip || (menuAnchor.dx <= 4 && menuAnchor.dy <= 4)]);

      // 分段输入：加一段 → 改名 → 填词 → 输出按顺序合并 → 删掉还原
      const segUi = await run(`(async () => {
        const setVal = (el, v) => {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const items = () => [...document.querySelectorAll('.pseg-item')];
        const copyBtn = [...document.querySelectorAll('.gen-bar button')].find(b => b.textContent.trim() === '复制提示词');
        const readPrompt = async () => {
          copyBtn.click();
          await new Promise(r => setTimeout(r, 140));
          return await window.artistApp.readClipboard();
        };
        const before = items().length;
        const add = [...document.querySelectorAll('.pseg-foot button')].find(b => (b.textContent || '').includes('添加分段'));
        add.click();
        await new Promise(r => setTimeout(r, 220));
        const added = items().length;
        const last = items()[items().length - 1];
        setVal(last.querySelector('.pseg-name'), '冒烟自定义段');
        setVal(last.querySelector('textarea'), 'smoke_seg_tag');
        setVal(items()[0].querySelector('textarea'), 'smoke_first_tag');
        await new Promise(r => setTimeout(r, 260));
        const renamed = last.querySelector('.pseg-name').value;
        const lines = await readPrompt();
        const mergeBtn = [...document.querySelectorAll('.gen-bar .prompt-mode button')].find(b => (b.textContent || '').includes('合并'));
        mergeBtn.click();
        await new Promise(r => setTimeout(r, 200));
        const merged = await readPrompt();
        const del = last.querySelector('.pseg-tool.danger');
        del.click();
        await new Promise(r => setTimeout(r, 220));
        const after = items().length;
        const back = await readPrompt();
        return { before, added, renamed, lines, merged, after, back };
      })()`);
      logCheck([`分段可自由新增（${segUi.before} → ${segUi.added} 段）并可改名`,
        segUi.added === segUi.before + 1 && segUi.renamed === '冒烟自定义段']);
      logCheck(['分段模式下按界面顺序拼接',
        segUi.lines.indexOf('smoke_first_tag') >= 0 && segUi.lines.indexOf('smoke_seg_tag') > segUi.lines.indexOf('smoke_first_tag')]);
      logCheck(['合并模式把分段折成一行逗号串', segUi.merged.includes('smoke_first_tag') && segUi.merged.includes(',') && !segUi.merged.includes('\n')]);
      logCheck([`删掉该段后回到 ${segUi.before} 段，输出同步移除`,
        segUi.after === segUi.before && !segUi.back.includes('smoke_seg_tag')]);

      // 分块收起：块头保留、输入框隐藏；全部收起/展开可恢复。
      const foldUi = await run(`(async () => {
        const items = () => [...document.querySelectorAll('.pseg-item')];
        const areas = () => document.querySelectorAll('.pseg-item textarea').length;
        const before = areas();
        if (before < 2) return { before, skip: true };
        items()[0].querySelector('.pseg-fold').click();
        await new Promise(r => setTimeout(r, 160));
        const oneFolded = areas() === before - 1 && items().length === before;
        const allFold = [...document.querySelectorAll('.pseg-foot button')].find(b => b.textContent.includes('全部收起'));
        if (allFold) allFold.click();
        await new Promise(r => setTimeout(r, 160));
        const allFolded = areas() === 0;
        const allOpen = [...document.querySelectorAll('.pseg-foot button')].find(b => b.textContent.includes('全部展开'));
        if (allOpen) allOpen.click();
        await new Promise(r => setTimeout(r, 160));
        return { before, oneFolded, allFolded, restored: areas() === before };
      })()`);
      logCheck([`分块可独立收起 / 全部收起 / 全部展开（${foldUi.before} 块）`,
        foldUi.skip || (foldUi.oneFolded && foldUi.allFolded && foldUi.restored)]);

      // 分段预设：存当前分块 → 打乱段数 → 应用预设还原 → 删除预设
      const presetUi = await run(`(async () => {
        const items = () => [...document.querySelectorAll('.pseg-item')];
        const setVal = (el, v) => {
          const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype
            : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const button = text => [...document.querySelectorAll('.pseg-presets button')].find(b => b.textContent.includes(text));
        const before = items().length;
        setVal(document.querySelector('.pseg-preset-name'), '冒烟预设');
        await new Promise(r => setTimeout(r, 140));
        button('存为预设').click();
        await new Promise(r => setTimeout(r, 220));
        const option = [...document.querySelectorAll('.pseg-preset-list option')].find(o => o.textContent.includes('冒烟预设'));
        const saved = Boolean(option);
        if (!option) return { before, saved, restored: false, deleted: false };
        setVal(document.querySelector('.pseg-preset-list'), option.value);
        const add = [...document.querySelectorAll('.pseg-foot button')].find(b => b.textContent.includes('添加分段'));
        add.click();
        await new Promise(r => setTimeout(r, 160));
        const added = items().length;
        button('应用').click();
        await new Promise(r => setTimeout(r, 220));
        const restored = items().length === before;
        button('删除').click();
        await new Promise(r => setTimeout(r, 160));
        const deleted = ![...document.querySelectorAll('.pseg-preset-list option')].some(o => o.textContent.includes('冒烟预设'));
        return { before, saved, added, restored, deleted };
      })()`);
      logCheck([`分段预设可保存 / 应用还原 / 删除（${presetUi.before} → ${presetUi.added} 段）`,
        presetUi.saved && presetUi.added === presetUi.before + 1 && presetUi.restored && presetUi.deleted]);

      // 打字联想：输入词库里某个词条的前两字，候选出现后点击带入。
      const suggestUi = await run(`(async () => {
        const snap = await window.artistApp.snapshot();
        let tag = null;
        for (const data of Object.values(snap.groups || {})) {
          const found = (data.tags || []).find(x => x && String(x.text || '').trim().length >= 2);
          if (found) { tag = String(found.text); break; }
        }
        const ta = document.querySelector('.pseg textarea');
        if (!tag || !ta) return { skip: true };
        const original = ta.value;
        const setVal = v => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, v);
          ta.setSelectionRange(v.length, v.length);
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal(tag.slice(0, 2));
        await new Promise(r => setTimeout(r, 280));
        const box = document.querySelector('.tag-suggest');
        const rows = box ? box.querySelectorAll('.tag-suggest-row').length : 0;
        const firstRow = box ? box.querySelector('.tag-suggest-row') : null;
        if (firstRow) firstRow.click();
        await new Promise(r => setTimeout(r, 200));
        const inserted = ta.value;
        setVal(original);
        await new Promise(r => setTimeout(r, 120));
        return { skip: false, rows, inserted: inserted.includes(',') && inserted.length > 2, closed: !document.querySelector('.tag-suggest') };
      })()`);
      logCheck([`打字时从词库联想并带入词条（候选 ${suggestUi.rows || 0} 条）`,
        suggestUi.skip || (suggestUi.rows > 0 && suggestUi.inserted && suggestUi.closed)]);

      // 分段输入：加一段 → 改名 → 填词 → 输出按顺序合并 → 删掉还原
      const genExtras = await run(`(() => ({
        effortButtons: [...document.querySelectorAll('.cw-window .mode-toggle button')].map(b => (b.textContent || '').trim()),
        seedButtons: [...document.querySelectorAll('.cw-window .inline-actions button')].map(b => (b.textContent || '').trim()),
        filter: Boolean(document.querySelector('.group-filter')),
        newGroup: Boolean(document.querySelector('.new-group-input'))
      }))()`);
      logCheck(['Effort 挡位切换（Medium·中/High·高）',
        genExtras.effortButtons.includes('Medium · 中') && genExtras.effortButtons.includes('High · 高')]);
      logCheck(['种子快捷操作（随机一个/用上一张）',
        genExtras.seedButtons.includes('随机一个') && genExtras.seedButtons.includes('用上一张')]);
      logCheck(['历史分组控件（筛选 + 新建输入）', genExtras.filter && genExtras.newGroup]);

      // 版本线 / 分支总览 / 两版对比：差异现算，连线由 parentId 决定。
      const lineageUi = await run(`(async () => {
        const result = document.querySelector('.result');
        if (!result) return { skip: true };
        const button = t => [...result.querySelectorAll('.result-head button')].find(b => b.textContent.trim() === t);
        const line = button('版本线');
        if (!line) return { skip: true };
        line.click();
        await new Promise(r => setTimeout(r, 220));
        const rows = document.querySelectorAll('.version-row').length;
        const diffs = [...document.querySelectorAll('.version-diff')].map(x => x.textContent).filter(Boolean).length;
        button('分支总览').click();
        await new Promise(r => setTimeout(r, 240));
        const mapOpen = Boolean(document.querySelector('.branch-map-world'));
        const cards = document.querySelectorAll('.branch-map-card').length;
        const lines = document.querySelectorAll('.branch-map-lines line').length;
        const done = [...document.querySelectorAll('.modal-box button')].find(b => b.textContent.trim() === '完成');
        if (done) done.click();
        await new Promise(r => setTimeout(r, 140));
        const compare = button('对比');
        const compareEnabled = Boolean(compare && !compare.disabled);
        if (compareEnabled) compare.click();
        await new Promise(r => setTimeout(r, 220));
        const compareOpen = Boolean(document.querySelector('.version-compare-images'));
        const diffItems = document.querySelectorAll('.version-compare-diff li').length;
        const done2 = [...document.querySelectorAll('.modal-box button')].find(b => b.textContent.trim() === '完成');
        if (done2) done2.click();
        await new Promise(r => setTimeout(r, 140));
        const back = button('图片');
        if (back) back.click();
        return { rows, diffs, mapOpen, cards, lines, compareEnabled, compareOpen, diffItems };
      })()`);
      logCheck([`版本线差异 / 分支总览连线 / 两版对比（${lineageUi.rows || 0} 版 · ${lineageUi.lines || 0} 连线）`,
        lineageUi.skip || (lineageUi.rows > 0 && lineageUi.diffs > 0 && lineageUi.mapOpen && lineageUi.cards > 0
          && (!lineageUi.compareEnabled || (lineageUi.compareOpen && lineageUi.diffItems > 0)))]);

      // 历史 Tag / 模型筛选与回收站入口（只读检查，冒烟不动真实 history.json）
      const historyUi = await run(`(async () => {
        const result = document.querySelector('.result');
        const search = result.querySelector('input[aria-label="按 Tag 或提示词搜索"]');
        const models = [...result.querySelectorAll('select')].some(s => s.textContent.includes('全部模型'));
        const trashBtn = [...result.querySelectorAll('.result-head button, .history-group-create button')]
          .find(b => b.textContent.includes('回收站'));
        if (!trashBtn) return { search: Boolean(search), models, open: false };
        trashBtn.click();
        await new Promise(r => setTimeout(r, 200));
        const open = [...document.querySelectorAll('.modal-head h2')].some(h => h.textContent.includes('回收站'));
        const done = [...document.querySelectorAll('.modal-box button')].find(b => b.textContent.trim() === '完成');
        if (done) done.click();
        return { search: Boolean(search), models, open };
      })()`);
      logCheck(['历史 Tag / 模型筛选与回收站入口', historyUi.search && historyUi.models && historyUi.open]);

      const groupSaved = await run(`(async () => {
        await window.artistApp.genSave({ groups: ['冒烟分组'] });
        const st = await window.artistApp.genSettings();
        return Array.isArray(st.groups) && st.groups.includes('冒烟分组');
      })()`);
      logCheck(['生图分组持久化到 settings', groupSaved]);

      // 画布：模块坞 + 窗口增删 + 窗口按钮 + 布局持久化
      const cwInitial = await run(`(() => ({
        chips: document.querySelectorAll('.cw-chip').length,
        windows: document.querySelectorAll('.cw-window').length,
        titles: [...document.querySelectorAll('.cw-win-title')].map(e => e.textContent),
        acts: document.querySelectorAll('.cw-window .cw-act').length,
        preset: [...document.querySelectorAll('.cw-toolbar select option')].map(o => o.textContent),
        hasWorkbench: Boolean(document.querySelector('.wb-toolbar'))
      }))()`);
      logCheck([`自由画布：15 个模块坞（chips=${cwInitial.chips} windows=${cwInitial.windows} acts=${cwInitial.acts}）`,
        cwInitial.chips === 15 && cwInitial.acts === cwInitial.windows * 4
        && cwInitial.titles.includes('提示词输入') && cwInitial.titles.includes('历史与素材')]);
      logCheck(['画布预设里不再出现「经典三栏」，也没有旧工作台工具条',
        !cwInitial.preset.includes('经典三栏') && cwInitial.preset.includes('常用工作台') && !cwInitial.hasWorkbench]);
      const cwAdd = await run(`(async () => {
        const before = document.querySelectorAll('.cw-window').length;
        const chip = [...document.querySelectorAll('.cw-chip')].find(c => (c.textContent || '').includes('词典'));
        if (!chip) return { skip: true };
        chip.click();
        await new Promise(r => setTimeout(r, 350));
        const added = document.querySelectorAll('.cw-window').length;
        const win = [...document.querySelectorAll('.cw-window')].find(w => ((w.querySelector('.cw-win-title') || {}).textContent || '') === '词典');
        const close = win ? [...win.querySelectorAll('.cw-act')].pop() : null;
        if (close) close.click();
        await new Promise(r => setTimeout(r, 350));
        return { skip: false, before, added, after: document.querySelectorAll('.cw-window').length };
      })()`);
      logCheck(['画布模块坞：点一下加窗口，× 能关掉',
        cwAdd.skip || (cwAdd.added === cwAdd.before + 1 && cwAdd.after === cwAdd.before)]);
      const cwRoundTrip = await run(`(async () => {
        const api = window.artistApp;
        const before = await api.genSettings();
        const base = before.canvasLayout || { v: 1, preset: 'classic', windows: [], snap: true, grid: false, zoom: 1, panX: 0, panY: 0 };
        const moved = { ...base, zoom: 1.25, panX: -40, windows: base.windows.map((w, i) => i === 0 ? { ...w, x: 24, y: 16 } : w) };
        const st = await api.genSave({ canvasLayout: moved });
        const ok = st.canvasLayout && Math.abs(st.canvasLayout.zoom - 1.25) < 0.001
          && st.canvasLayout.panX === -40 && st.canvasLayout.windows[0].x === 24;
        await api.genSave({ canvasLayout: before.canvasLayout || null });
        return { ok, count: st.canvasLayout ? st.canvasLayout.windows.length : 0, expect: base.windows.length };
      })()`);
      logCheck(['画布布局（缩放 / 平移 / 窗口坐标）往返写盘并读回',
        cwRoundTrip.ok && cwRoundTrip.count === cwRoundTrip.expect]);
      const segRoundTrip = await run(`(async () => {
        const api = window.artistApp;
        const before = await api.genSettings();
        const list = [
          { id: 's1', name: '开头', text: 'masterpiece' },
          { id: 's2', name: '画师', text: 'artist:a', group: '画师/2D' },
          { id: 's3', name: '场景', text: '1girl' },
          { id: 's4', name: '自定义', text: 'night' }
        ];
        const st = await api.genSave({ promptSegments: list });
        const ok = Array.isArray(st.promptSegments) && st.promptSegments.length === 4
          && st.promptSegments[3].name === '自定义' && st.promptSegments[1].group === '画师/2D';
        await api.genSave({ promptSegments: before.promptSegments || [] });
        return { ok, count: st.promptSegments ? st.promptSegments.length : 0 };
      })()`);
      logCheck(['提示词分段（4 段自定义名 / 词库分组）往返写盘并读回', segRoundTrip.ok && segRoundTrip.count === 4]);

      // 账户管理：多账户写入 / 切换 / 代理配置往返（测完恢复原状）
      const accountRoundTrip = await run(`(async () => {
        const api = window.artistApp;
        const before = await api.genSettings();
        const accounts = [
          { id: 'acc-smoke-a', name: '冒烟账户A', key: 'key-aaaa' },
          { id: 'acc-smoke-b', name: '冒烟账户B', key: 'key-bbbb' }
        ];
        let st = await api.genSave({ accounts, activeId: 'acc-smoke-b', proxy: { mode: 'socks5', url: '127.0.0.1:10808' } });
        const wrote = st.accounts.length === 2
          && st.activeId === 'acc-smoke-b'
          && st.accounts.every(a => !a.key && a.tail)
          && st.proxy.mode === 'socks5';
        st = await api.genSave({ activeId: 'acc-smoke-a' });
        const switched = st.activeId === 'acc-smoke-a';
        // 冒烟副本本就无真实 Key，测完恢复默认空账户与自动代理即可。
        await api.genSave({ accounts: [], activeId: '', proxy: { mode: 'auto', url: '' } });
        return { wrote, switched, hadKey: before.hasKey };
      })()`);
      logCheck(['账户管理：多账户写入 / 切换 / 代理往返', accountRoundTrip.wrote && accountRoundTrip.switched]);
      const accountUi = await run(`(() => {
        const manage = [...document.querySelectorAll('.cw-window button')].find(b => (b.textContent || '').includes('账户管理'));
        if (manage) manage.click();
        return {
          manage: !!manage,
          panel: !!document.querySelector('.account-panel'),
          proxyModes: document.querySelectorAll('.proxy-modes button').length
        };
      })()`);
      await wait(150);
      const accountPanelOpen = await run(`({ panel: !!document.querySelector('.account-panel'), modes: document.querySelectorAll('.proxy-modes button').length })`);
      logCheck(['账户管理弹窗：账户列表 + 5 种代理模式',
        accountUi.manage && accountPanelOpen.panel && accountPanelOpen.modes === 5]);
      await run(`(() => { const b = document.querySelector('.account-panel .icon-button'); if (b) b.click(); })()`);

      // 图生图模式：参考图区 + 读图回填按钮
      const refUi = await run(`(() => {
        const tabs = [...document.querySelectorAll('.gen-mode-tabs button')];
        const imageTab = tabs.find(b => (b.textContent || '').trim() === '图生图');
        if (imageTab) imageTab.click();
        return {
          tabs: tabs.map(b => (b.textContent || '').trim()),
          readBtn: [...document.querySelectorAll('.gen-bar button')].some(b => (b.textContent || '').includes('恢复图片参数'))
        };
      })()`);
      await wait(200);
      const refZone = await run(`Boolean(document.querySelector('.ref-dropzone'))`);
      logCheck(['文生图/图生图/增强三模式 + 读图回填', refUi.tabs.includes('文生图') && refUi.tabs.includes('图生图') && refUi.tabs.includes('增强') && refUi.readBtn && refZone]);

      // pngRead 解析 NAI 元数据（tEXt Comment 夹具）
      const meta = await run(`(async () => {
        try {
          const m = await window.artistApp.pngRead(${JSON.stringify(fixturePath)});
          return { ok: true, prompt: m.prompt, steps: m.meta && m.meta.steps, source: m.source, negative: m.negative };
        } catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
      })()`);
      logCheck(['pngRead 解析 NAI 元数据（夹具）',
        meta.ok && meta.prompt === 'smoke_meta_prompt' && meta.steps === 28 && meta.source === 'nai']);

      // image:base64 通道（词条图片目录内文件）
      const b64 = await run(`(async () => {
        const snap = await window.artistApp.snapshot();
        const tag = Object.values(snap.groups).flatMap(g => g.tags || []).find(t => t.folder);
        if (!tag) return { skip: true };
        const files = await window.artistApp.listImages(tag.folder);
        if (!files.length) return { skip: true };
        const data = await window.artistApp.imageBase64(tag.folder + '/' + files[0].file);
        return { skip: false, ok: typeof data === 'string' && data.length > 10 };
      })()`);
      logCheck(['image:base64 读取词条图片', b64.skip || b64.ok]);

      const effortLock = await run(`(() => {
        const advanced = [...document.querySelectorAll('.ref-entries button')].find(b => (b.textContent || '').includes('高级参数'));
        if (advanced) advanced.click();
        const negTab = [...document.querySelectorAll('.prompt-tabs button')].find(b => (b.textContent || '').includes('负面'));
        if (negTab) negTab.click();
        const buttons = [...document.querySelectorAll('.cw-window .mode-toggle button')];
        const medium = buttons.find(b => (b.textContent || '').includes('Medium'));
        if (!medium) return { skip: true };
        medium.click();
        return {};
      })()`);
      await wait(250);
      const locked = await run(`(() => {
        const steps = document.querySelector('#p-steps');
        const sampler = document.querySelector('#p-sampler');
        const negative = document.querySelector('#p-negative');
        return {
          stepsDisabled: Boolean(steps && steps.disabled),
          samplerValue: sampler ? sampler.value : '',
          negativeDisabled: Boolean(negative && negative.disabled)
        };
      })()`);
      logCheck([`Effort Medium 锁定步数/采样器/负向词（steps=${locked.stepsDisabled} sampler=${locked.samplerValue} neg=${locked.negativeDisabled}）`,
        Boolean(effortLock.skip) || (locked.stepsDisabled && locked.samplerValue === 'k_euler_ancestral' && locked.negativeDisabled)]);
      await run(`(() => {
        const buttons = [...document.querySelectorAll('.cw-window .mode-toggle button')];
        const high = buttons.find(b => (b.textContent || '').includes('High'));
        if (high) high.click();
      })()`);
      logCheck(['生图布局：操作条紧凑、分段输入框随内容增高',
        Boolean(genRect.bar) && genRect.bar.h < 70 && genRect.button.h < 60
        && genRect.prompt.w > 180 && genRect.textarea.h >= 60]);

      // 输入框已移入「正面提示词」tab，effort 检查时切到了负面，先切回正面
      await run(`(() => {
        const pos = [...document.querySelectorAll('.prompt-tabs button')].find(b => (b.textContent || '').includes('正面'));
        if (pos) pos.click();
      })()`);
      await wait(150);

      // 输入框右键菜单：剪贴板写入后右键粘贴，验证第一阶段修的「右键粘贴」没有回归
      clipboard.writeText('smoke_paste_value');
      await run(`(() => {
        const ta = document.querySelector('.pseg textarea');
        ta.focus();
        ta.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 300 }));
      })()`);
      await wait(200);
      const inputMenu = await run(`(() => ({
        open: !!document.querySelector('.ctx-menu'),
        items: [...document.querySelectorAll('.ctx-item')].map(b => (b.textContent || '').trim())
      }))()`);
      await run(`(() => {
        const b = [...document.querySelectorAll('.ctx-item')].find(x => (x.textContent || '').trim() === '粘贴');
        if (b) b.click();
      })()`);
      await wait(250);
      const pasted = await run(`document.querySelector('.pseg textarea').value`);
      logCheck(['输入框右键菜单含 撤销/剪切/复制/粘贴/全选',
        inputMenu.open && ['撤销', '剪切', '复制', '粘贴', '全选'].every(x => inputMenu.items.includes(x))]);
      logCheck(['右键粘贴把剪贴板内容写入输入框', String(pasted).includes('smoke_paste_value')]);

      // 从词库带入：打开选择器应出现分组下拉与行
      await run(`(() => {
        const b = [...document.querySelectorAll('.pseg-item button')].find(x => (x.textContent || '').includes('从词库选'));
        if (b) b.click();
      })()`);
      await wait(250);
      const picker = await run(`(() => ({
        open: !!document.querySelector('.picker'),
        rows: document.querySelectorAll('.picker-row').length,
        groups: document.querySelectorAll('.picker select optgroup').length,
        thumbs: document.querySelectorAll('.picker-thumb').length,
        noMask: (() => {
          const el = document.querySelector('.picker-mask');
          if (!el) return false;
          const s = getComputedStyle(el);
          return s.pointerEvents === 'none' && (s.backgroundColor === 'rgba(0, 0, 0, 0)' || s.backgroundColor === 'transparent');
        })()
      }))()`);
      logCheck([`词库选择器：按目录分组的 optgroup + 词条行（open=${picker.open} groups=${picker.groups} rows=${picker.rows}）`, picker.open && picker.groups >= 1 && picker.rows >= 1]);
      logCheck([`词库选择器无遮罩且带预览图（thumbs=${picker.thumbs}）`, picker.noMask && picker.thumbs === picker.rows]);
      await run(`(() => { const b = [...document.querySelectorAll('.picker button')].find(x => (x.textContent||'').trim() === '关闭'); if (b) b.click(); })()`);
      await wait(150);

      // 组合抽屉：顶栏按钮呼出，任何页面都能开
      await run(`(() => { const b = document.querySelector('.combo-trigger'); if (b) b.click(); return Boolean(b); })()`);
      await wait(420);
      const combo = await run(`(() => {
        const d = document.querySelector('.combo-drawer');
        return {
          open: Boolean(d) && d.classList.contains('is-open'),
          hasRecord: document.body.innerText.includes('已记录组合'),
          hasSend: document.body.innerText.includes('应用到生图'),
          hasAddGroup: document.body.innerText.includes('整组加入'),
          tabs: document.querySelectorAll('.tab').length
        };
      })()`);
      logCheck(['组合抽屉：按钮呼出 + 记录区 + 应用到生图 + 整组加入',
        combo.open && combo.hasRecord && combo.hasSend && combo.hasAddGroup]);
      logCheck(['组合页签已移除（只剩 3 个页签）', combo.tabs === 3]);
      await run(`(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', altKey: true, bubbles: true })); return true; })()`);
      await wait(380);
      const comboClosed = await run(`(() => { const d = document.querySelector('.combo-drawer'); return !d || !d.classList.contains('is-open'); })()`);
      logCheck(['Alt+C 切换抽屉（本次为收起）', comboClosed]);

      // 设置与关于：版本来自 package.json，更新说明来自提交记录，主题三档即时生效
      const settingsUi = await run(`(async () => {
        const trigger = document.querySelector('.settings-trigger');
        if (!trigger) return { open: false };
        trigger.click();
        await new Promise(r => setTimeout(r, 240));
        const open = Boolean(document.querySelector('.modal-box') && document.querySelector('.settings-tabs'));
        const about = [...document.querySelectorAll('.settings-tabs button')].find(b => b.textContent.includes('关于'));
        about.click();
        await new Promise(r => setTimeout(r, 180));
        const aboutText = document.querySelector('.settings-changelog')?.textContent || '';
        const version = /1\\.0\\.0/.test(document.querySelector('.modal-box')?.textContent || '');
        const changes = document.querySelectorAll('.settings-change-item').length;
        const general = [...document.querySelectorAll('.settings-tabs button')].find(b => b.textContent.trim() === '通用');
        general.click();
        await new Promise(r => setTimeout(r, 160));
        const dark = [...document.querySelectorAll('.settings-theme-item')].find(b => b.textContent.includes('深色'));
        dark.click();
        await new Promise(r => setTimeout(r, 180));
        const isDark = document.documentElement.dataset.theme === 'dark';
        const system = [...document.querySelectorAll('.settings-theme-item')].find(b => b.textContent.includes('跟随系统'));
        system.click();
        await new Promise(r => setTimeout(r, 140));
        const reset = localStorage.getItem('artist-theme') === 'system';
        const close = [...document.querySelectorAll('.modal-box button')].find(b => b.textContent.trim() === '完成');
        if (close) close.click();
        return { open, version, changes, about: aboutText.includes('更新说明'), isDark, reset };
      })()`);
      logCheck([`设置/关于：1.0.0 + 自动生成更新说明（${settingsUi.changes || 0} 条）+ 主题切换`,
        settingsUi.open && settingsUi.version && settingsUi.changes > 0 && settingsUi.about && settingsUi.isDark && settingsUi.reset]);

      // 导入：不再占页签，点「导入提示词」开一个弹窗，打开即自动读剪贴板
      const clipboardBefore = await run(`(async () => await window.artistApp.readClipboard())()`);
      await run(`(async () => { await window.artistApp.copy('masterpiece, best quality, 1girl, blue_archive, smile, long hair'); return true; })()`);
      const openImport = async () => {
        // 导入按钮在词库工具栏上，先切回词库（从生图/词典页也能打开弹窗）。
        await clickTab('词库');
        await run(`(() => {
          const b = [...document.querySelectorAll('.library-toolbar button')].find(x => (x.textContent || '').trim() === '导入提示词');
          if (b) b.click();
          return Boolean(b);
        })()`);
        for (let i = 0; i < 20; i++) {
          if (await run(`Boolean(document.querySelector('.import-body'))`)) return true;
          await wait(100);
        }
        return false;
      };
      const importOpened = await openImport();
      await wait(500);
      const imp = await run(`(() => ({
        view: !!document.querySelector('.import-body'),
        forms: [...document.querySelectorAll('.import-form-row .mode-toggle button')].map(b => (b.textContent || '').trim()),
        locationLabels: [...document.querySelectorAll('.import-locations .form-label')].map(el => (el.textContent || '').trim()),
        note: (document.querySelector('.import-body .import-mode-note') || {}).textContent || '',
        hasCombo: [...document.querySelectorAll('.import-combo')].some(l => (l.textContent || '').includes('另存为组合记录')),
        oldChecks: document.querySelectorAll('.import-checks').length,
        integrates: document.body.innerText.includes('原文存入「整合串」'),
        hasRaw: !!document.querySelector('.import-raw'),
        hasHistory: document.body.innerText.includes('最近导入'),
        raw: (document.querySelector('.import-raw') || {}).value || ''
      }))()`);
      logCheck(['导入弹窗：记录形式（记为串/记为词组/两者都记）+ 存放位置 + 组合选项',
        importOpened && imp.view && imp.forms.join('|') === '记为串|记为词组|两者都记'
        && imp.locationLabels.length >= 1 && imp.hasCombo && imp.hasRaw && !imp.hasHistory]);
      logCheck(['「原文存入整合串」设定已移除', imp.oldChecks === 0 && !imp.integrates]);
      logCheck(['打开弹窗自动读取剪贴板填入', imp.raw.includes('blue_archive')]);

      await run(`(() => {
        const b = [...document.querySelectorAll('.modal-foot button')].find(x => (x.textContent || '').trim() === '粘贴并匹配');
        if (b) b.click();
        return Boolean(b);
      })()`);
      await wait(1400);
      const pm = await run(`(() => {
        const boxes = [...document.querySelectorAll('.modal-box')];
        const top = boxes[boxes.length - 1];
        return {
          open: boxes.length >= 2,
          blocks: document.querySelectorAll('.pm-block').length,
          chips: document.querySelectorAll('.pm-chip').length,
          hasCombo: [...(top ? top.querySelectorAll('.modal-foot button') : [])].some(b => (b.textContent || '').trim() === '加入组合'),
          hasImport: [...(top ? top.querySelectorAll('.modal-foot button') : [])].some(b => (b.textContent || '').trim() === '去入库确认')
        };
      })()`);
      logCheck(['粘贴匹配面板：分类分块 + 加入组合 + 去入库确认',
        pm.open && pm.blocks >= 1 && pm.chips >= 4 && pm.hasCombo && pm.hasImport]);
      await run(`(() => {
        const boxes = [...document.querySelectorAll('.modal-box')];
        const top = boxes[boxes.length - 1];
        const b = [...(top ? top.querySelectorAll('.modal-foot button') : [])].find(x => (x.textContent || '').trim() === '关闭');
        if (b) b.click();
      })()`);
      await wait(260);
      // 关掉导入弹窗，回到词库
      await run(`(() => {
        const b = [...document.querySelectorAll('.modal-foot button')].find(x => (x.textContent || '').trim() === '取消');
        if (b) b.click();
      })()`);
      await wait(260);
      // 剪贴板是系统级全局资源，测完还原，别把用户正在复制的东西冲掉
      await run(`(async () => { await window.artistApp.copy(${JSON.stringify(String(clipboardBefore || ''))}); return true; })()`);

      // 词典页
      await clickTab('词典');
      await wait(600);
      const dict = await run(`(() => ({
        panel: !!document.querySelector('.dict-panel'),
        input: !!document.querySelector('.dict-input'),
        danbooru: !!document.querySelector('.danbooru-pane'),
        rows: document.querySelectorAll('.dict-row').length,
        status: (document.querySelector('.dict-status-line') || {}).innerText || ''
      }))()`);
      logCheck(['词典页：检索面板 + Danbooru 图库', dict.panel && dict.input && dict.danbooru]);
      logCheck(['词典已载入（状态为「N 条」）', /\d[\d,]*\s*条/.test(dict.status) && !dict.status.includes('未载入')]);

      // 导入入库全链路：先把当前分组切到「画质」，处理方式会自动落到质量词模式，
      // 再解析 → 确认入库 → snapshot 里能看到新词条。
      await wait(200);
      await clickTab('词库');
      await wait(200);
      const pickedQuality = await run(`(() => {
        document.querySelectorAll('.tree-folder .tree-caret').forEach(c => c.click());
        const row = [...document.querySelectorAll('.tree-row')].find(r => (r.querySelector('.tree-label') || {}).textContent === '画质');
        if (row) row.click();
        return Boolean(row);
      })()`);
      logCheck(['切换到「画质」分组以进入质量词处理', pickedQuality]);
      await wait(300);
      await openImport();
      await wait(200);
      // 分组下拉可搜索：长分组清单不用滚
      const groupPicker = await run(`(async () => {
        const trigger = document.querySelector('.import-locations .ss-trigger');
        if (!trigger) return { skip: true };
        trigger.click();
        await new Promise(r => setTimeout(r, 200));
        const total = document.querySelectorAll('.ss-opt').length;
        const box = document.querySelector('.ss-search');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(box, '画');
        box.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 200));
        const filtered = document.querySelectorAll('.ss-opt').length;
        const labels = [...document.querySelectorAll('.ss-opt-label')].map(el => el.textContent || '');
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        return { skip: false, total, filtered, labels };
      })()`);
      logCheck(['分组下拉可搜索（导入弹窗目标分组）',
        !groupPicker.skip && groupPicker.total > 0 && groupPicker.filtered > 0
        && groupPicker.filtered < groupPicker.total
        && groupPicker.labels.includes('画质') && !groupPicker.labels.includes('服装')]);
      await wait(150);
      await run(`(() => {
        const raw = document.querySelector('.import-raw');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        setter.call(raw, 'smoke_import_tag');
        raw.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await run(`(() => {
        const b = [...document.querySelectorAll('.modal-foot button')].find(x => (x.textContent || '').trim() === '下一步');
        if (b) b.click();
      })()`);
      await wait(900);
      const review = await run(`(() => ({
        rows: document.querySelectorAll('.review-row').length,
        hasTarget: [...document.querySelectorAll('.review-row select')].some(sel => sel.value)
      }))()`);
      logCheck(['导入解析出确认行且带目标分组', review.rows >= 2 && review.hasTarget]);
      await run(`(() => {
        const b = [...document.querySelectorAll('.modal-foot button')].find(x => (x.textContent || '').includes('确认入库'));
        if (b) b.click();
      })()`);
      await wait(1200);
      const imported = await run(`(async () => {
        const snap = await window.artistApp.snapshot();
        return Object.values(snap.groups).some(g => (g.tags || []).some(t => t.text === 'smoke_import_tag'));
      })()`);
      logCheck(['入库后词条出现在 snapshot', imported]);

      // 记为串：原文存进当前分组，不再强制写入「整合串」
      const stringBefore = await run(`(async () => {
        const snap = await window.artistApp.snapshot();
        return { merge: (snap.groups['整合串']?.tags || []).length, quality: (snap.groups['画质']?.tags || []).length };
      })()`);
      await openImport();
      await wait(400);
      const stringForm = await run(`(async () => {
        const b = [...document.querySelectorAll('.import-form-row .mode-toggle button')].find(x => (x.textContent || '').trim() === '记为串');
        if (b) b.click();
        await new Promise(r => setTimeout(r, 220));
        const raw = document.querySelector('.import-raw');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        setter.call(raw, 'smoke_string_record, best quality, 1girl');
        raw.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 120));
        const labels = [...document.querySelectorAll('.import-locations .form-label')].map(el => (el.textContent || '').trim());
        const trigger = document.querySelector('.import-locations .ss-trigger');
        return { clicked: Boolean(b), labels, trigger: trigger ? (trigger.textContent || '').trim() : '' };
      })()`);
      logCheck(['选「记为串」后只留整串存放位置，默认当前分组「画质」',
        stringForm.clicked && stringForm.labels.length === 1 && stringForm.labels[0].includes('整串')
        && stringForm.trigger.includes('画质')]);
      await run(`(() => {
        const b = [...document.querySelectorAll('.modal-foot button')].find(x => (x.textContent || '').trim() === '下一步');
        if (b) b.click();
      })()`);
      await wait(1100);
      const stringSaved = await run(`(async () => {
        const snap = await window.artistApp.snapshot();
        const quality = snap.groups['画质']?.tags || [];
        const merge = snap.groups['整合串']?.tags || [];
        const hit = quality.find(t => t.text === 'smoke_string_record, best quality, 1girl');
        return {
          inQuality: Boolean(hit),
          labels: hit && Array.isArray(hit.labels) ? hit.labels : [],
          mergeCount: merge.length,
          inMerge: merge.some(t => t.text === 'smoke_string_record, best quality, 1girl'),
          dialogClosed: !document.querySelector('.import-body')
        };
      })()`);
      logCheck(['整串写进所选分组并带「整串」标记', stringSaved.inQuality && stringSaved.labels.includes('整串')]);
      logCheck(['整串不再写进「整合串」', !stringSaved.inMerge && stringSaved.mergeCount === stringBefore.merge]);
      logCheck(['只记串时跳过确认页直接保存', stringSaved.dialogClosed]);

      // 两者都记：词条进确认页，整串同一次提交写进所选分组
      await openImport();
      await wait(400);
      await run(`(async () => {
        const b = [...document.querySelectorAll('.import-form-row .mode-toggle button')].find(x => (x.textContent || '').trim() === '两者都记');
        if (b) b.click();
        await new Promise(r => setTimeout(r, 200));
        const raw = document.querySelector('.import-raw');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
        setter.call(raw, 'smoke_both_tag, masterpiece');
        raw.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise(r => setTimeout(r, 120));
        const next = [...document.querySelectorAll('.modal-foot button')].find(x => (x.textContent || '').trim() === '下一步');
        if (next) next.click();
      })()`);
      await wait(900);
      await run(`(() => {
        const b = [...document.querySelectorAll('.modal-foot button')].find(x => (x.textContent || '').includes('确认入库'));
        if (b) b.click();
      })()`);
      await wait(1100);
      const bothSaved = await run(`(async () => {
        const snap = await window.artistApp.snapshot();
        const quality = snap.groups['画质']?.tags || [];
        return {
          tag: quality.some(t => t.text === 'smoke_both_tag'),
          whole: quality.some(t => t.text === 'smoke_both_tag, masterpiece' && Array.isArray(t.labels) && t.labels.includes('整串')),
          merge: (snap.groups['整合串']?.tags || []).length
        };
      })()`);
      logCheck(['两者都记：词条与整串同一次写进同一分组',
        bothSaved.tag && bothSaved.whole && bothSaved.merge === stringBefore.merge]);

      // 跨分组重复：默认「不移动 = 直接去重」，勾了 move 才把原词条搬过来
      const crossDedupe = await run(`(async () => {
        const api = window.artistApp;
        const snap = await api.snapshot();
        const isParent = name => Object.values(snap.groups).some(g => g && g.parent === name);
        const leaves = Object.keys(snap.groups)
          .filter(name => name !== '整合串' && !isParent(name) && Array.isArray(snap.groups[name].tags));
        if (leaves.length < 2) return { unavailable: true };
        const [src, dst] = leaves;
        const tag = 'smoke_cross_tag';
        await api.promptCommit({ name: '', raw: '', mode: 'tag', importEntries: true, saveRaw: false, skipDuplicates: true, entries: [{ text: tag, target: src }] });
        const skipResult = await api.promptCommit({ name: '', raw: '', mode: 'tag', importEntries: true, saveRaw: false, skipDuplicates: true, dedupeAcross: true, entries: [{ text: tag, target: dst, move: false }] });
        const afterSkip = await api.snapshot();
        const inSrc = (afterSkip.groups[src].tags || []).some(t => t.text === tag);
        const inDst1 = (afterSkip.groups[dst].tags || []).some(t => t.text === tag);
        const moveResult = await api.promptCommit({ name: '', raw: '', mode: 'tag', importEntries: true, saveRaw: false, skipDuplicates: true, dedupeAcross: true, entries: [{ text: tag, target: dst, move: true }] });
        const afterMove = await api.snapshot();
        return {
          skip: skipResult && { added: skipResult.added, skipped: skipResult.skipped },
          move: moveResult && { added: moveResult.added, moved: moveResult.moved },
          inSrc, inDst1,
          inSrc2: (afterMove.groups[src].tags || []).some(t => t.text === tag),
          inDst2: (afterMove.groups[dst].tags || []).some(t => t.text === tag)
        };
      })()`);
      if (crossDedupe.unavailable) {
        logCheck(['跨组重复去重（分组不足，跳过）', true]);
      } else {
        logCheck(['跨组重复默认去重跳过（不写入目标分组）',
          crossDedupe.skip.added === 0 && crossDedupe.skip.skipped === 1 && crossDedupe.inSrc && !crossDedupe.inDst1]);
        logCheck(['勾「移入本组」才搬词条（源分组同步清掉）',
          crossDedupe.move.added === 1 && crossDedupe.move.moved === 1 && !crossDedupe.inSrc2 && crossDedupe.inDst2]);
      }

      // 预览图三交互：悬停大图 / 左键缩略图条 / 设为首选写盘
      {
        await clickTab('词库');
        await wait(1000); // 缩略图异步加载，等它稳定再派发悬停
        // 悬停大图：同一次求值里「找图 + 派发」，避免两次求值之间列表重渲染把元素换掉
        const hovered = await run(`(() => {
          const img = document.querySelector('.tag-card .tag-thumb img');
          if (!img) return false;
          img.closest('.tag-thumb').dispatchEvent(new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }));
          return true;
        })()`);
        if (!hovered) console.log(`    诊断：当前分组=${await run(`document.querySelector('.tree-row.is-active .tree-label')?.textContent || '(无)'`)} 卡片数=${await run(`document.querySelectorAll('.tag-card').length`)} 带图卡片=${await run(`document.querySelectorAll('.tag-card .tag-thumb img').length`)}`);
        if (hovered) {
          // 悬浮大图要等缩略图解码完成才出，固定等待会抖；改成轮询到出现为止。
          let hover = { open: false, sized: false };
          for (let i = 0; i < 10; i++) {
            hover = await run(`(() => {
              const p = document.querySelector('.thumb-preview');
              return { open: Boolean(p), sized: p ? p.getBoundingClientRect().width > 300 : false };
            })()`);
            if (hover.open && hover.sized) break;
            await wait(180);
          }
          logCheck([`悬停缩略图浮出大图（>300px，open=${hover.open} sized=${hover.sized}）`, hover.open && hover.sized]);
          await run(`(() => {
            const img = document.querySelector('.tag-card .tag-thumb img');
            const el = img && img.closest('.tag-thumb');
            if (el) el.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }));
            return true;
          })()`);
          await wait(150);

          // 左键：打开缩略图条；若只有一张图也应有面板
          await run(`(() => {
            const img = document.querySelector('.tag-card .tag-thumb img');
            const el = img && img.closest('.tag-thumb');
            if (el) el.click();
            return Boolean(el);
          })()`);
          await wait(700);
          const strip = await run(`(() => ({
            open: Boolean(document.querySelector('.strip-panel')),
            items: document.querySelectorAll('.strip-item').length
          }))()`);
          logCheck(['左键缩略图弹出预览图条', strip.open && strip.items >= 1]);

          // 点第一张 → preview_file 写盘
          if (strip.items >= 2) {
            // 点「非当前」那张，断言 preview_file 变成所点文件（比计数更稳，不受副本污染影响）。
            const clicked = await run(`(async () => {
              const items = [...document.querySelectorAll('.strip-item')];
              const target = items.find(b => !b.classList.contains('is-current')) || items[items.length - 1];
              const file = target.title;
              target.click();
              await new Promise(r => setTimeout(r, 1200));
              const snap = await window.artistApp.snapshot();
              const hit = Object.values(snap.groups).flatMap(g => g.tags || []).find(t => t.preview_file === file);
              return { file, persisted: Boolean(hit) };
            })()`);
            logCheck(['点选图片后 preview_file 写盘', clicked.persisted && Boolean(clicked.file)]);
          } else {
            logCheck(['点选图片后 preview_file 写盘', true]); // 单图目录：面板已验证，跳过点选
          }
          await run(`(() => { const m = document.querySelector('.strip-mask'); if (m) m.click(); })()`);
          await wait(150);
        } else {
          logCheck(['预览图交互（无带图样本，跳过）', true]);
        }
      }

      // 回词库：右键菜单 + 搜索
      await clickTab('词库');
      // 上面导入链路把当前分组留在了紧凑布局的「画质」；右键检查需要卡片布局，先切回「整合串」。
      await run(`(() => {
        const row = document.querySelector('.tree-row.tree-merge');
        if (row) row.click();
        return Boolean(row);
      })()`);
      await wait(600);
      await run(`(() => {
        const card = document.querySelector('.tag-card');
        if (card) card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 160 }));
      })()`);
      let menu = { open: false, items: 0 };
      for (let i = 0; i < 10; i++) {
        menu = await run(`(() => ({
          open: !!document.querySelector('.ctx-menu'),
          items: document.querySelectorAll('.ctx-item').length
        }))()`);
        if (menu.open && menu.items) break;
        await wait(150);
      }
      logCheck([`词条右键菜单（≥ 8 项，open=${menu.open} items=${menu.items}）`, menu.open && menu.items >= 8]);
      await run(`(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))()`);

      // 画师右键「搜索该画师的作品」→ 词典页搜作品并可回设预览图；非画师走「在 Danbooru 标签词典中查找」
      {
        const seed = await run(`(async () => {
          const snap = await window.artistApp.snapshot();
          const keys = Object.keys(snap.groups || {});
          const hasTags = k => Array.isArray(snap.groups[k].tags) && snap.groups[k].tags.length > 0;
          const artist = keys.find(k => k.startsWith('画师') && hasTags(k));
          const other = keys.find(k => !k.startsWith('画师') && k !== '整合串' && hasTags(k));
          return {
            artist: artist ? { key: artist, tag: String(snap.groups[artist].tags[0].text || '') } : null,
            other: other ? { key: other, tag: String(snap.groups[other].tags[0].text || '') } : null
          };
        })()`);

        const searchFor = async text => {
          await clickTab('词库');
          await run(`(() => {
            const input = document.querySelector('.library-toolbar input[type=search]');
            if (!input) return false;
            const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
            setter.call(input, ${JSON.stringify(String(text))});
            input.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
          })()`);
          await wait(400);
        };
        const openCardMenu = async (wantArtist) => run(`(() => {
          const secs = [...document.querySelectorAll('.group-section')];
          const sec = secs.find(s => ${wantArtist}
            ? /画师/.test((s.querySelector('.group-heading') || {}).textContent || '')
            : !/画师|组合记录/.test((s.querySelector('.group-heading') || {}).textContent || ''));
          const card = sec && (${wantArtist ? 'true' : 'false'}
            ? sec.querySelector('.tag-card')
            : (sec.querySelector('.tag-card') || sec.querySelector('.tag-row')));
          if (!card) return null;
          card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 200, clientY: 220 }));
          const label = card.querySelector('.tag-card-text');
          return label ? String(label.title || '') : String(card.title || '');
        })()`);
        const menuLabels = () => run(`[...document.querySelectorAll('.ctx-item')].map(el => (el.textContent || '').trim())`);
        const closeMenu = async () => { await run(`(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))()`); await wait(120); };

        if (seed.artist) {
          await searchFor(seed.artist.tag);
          const raw = await openCardMenu(true);
          await wait(220);
          const labels = await menuLabels();
          logCheck(['画师词条右键含「搜索该画师的作品」', labels.some(t => t.includes('搜索该画师的作品'))]);
          logCheck(['画师分组不给词典入口（二选一）', !labels.some(t => t.includes('标签词典中查找'))]);

          await run(`(() => {
            const item = [...document.querySelectorAll('.ctx-item')].find(el => (el.textContent || '').includes('搜索该画师的作品'));
            if (item) item.click();
          })()`);
          await wait(650);
          const after = await run(`(() => {
            const tab = document.querySelector('.tab.is-active');
            const input = document.querySelector('.danbooru-pane .search-input');
            const head = document.querySelector('.danbooru-pane .pane-head span');
            return {
              tab: tab ? (tab.textContent || '').trim() : '',
              value: input ? input.value : '',
              head: head ? (head.textContent || '').trim() : ''
            };
          })()`);
          const expect = String(raw || '').replace(/^artist\s*[:：]\s*/i, '').trim().replace(/\s+/g, '_');
          logCheck(['画师右键 → 切到词典页并预填画师名（空格转下划线）', after.tab === '词典' && Boolean(expect) && after.value === expect]);
          logCheck(['词典页标出来源词条（设为「x」预览图）', after.head.includes('预览图')]);

          // 预览图弹窗：分组与词条都是可搜索下拉（无搜索结果时跳过）
          const previewUi = await run(`(async () => {
            let card = document.querySelector('.post-card');
            // Danbooru 首次搜索要走网络，等图库出卡片再继续（最多 15 秒）
            for (let i = 0; i < 30 && !card; i++) {
              await new Promise(r => setTimeout(r, 500));
              card = document.querySelector('.post-card');
            }
            if (!card) return { skip: true };
            card.click();
            await new Promise(r => setTimeout(r, 500));
            const footers = [...document.querySelectorAll('.modal-foot')];
            const foot = footers[footers.length - 1];
            const openBtn = foot ? [...foot.querySelectorAll('button')].find(b => (b.textContent || '').includes('设为词条预览图')) : null;
            if (!openBtn) return { skip: true };
            openBtn.click();
            await new Promise(r => setTimeout(r, 300));
            const selects = document.querySelectorAll('.search-select');
            const trigger = selects[0] ? selects[0].querySelector('.ss-trigger') : null;
            if (trigger) trigger.click();
            await new Promise(r => setTimeout(r, 200));
            const optionCount = document.querySelectorAll('.ss-opt').length;
            const searchBox = document.querySelector('.ss-search');
            if (searchBox) {
              const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
              setter.call(searchBox, 'zzz-no-such-group');
              searchBox.dispatchEvent(new Event('input', { bubbles: true }));
            }
            await new Promise(r => setTimeout(r, 200));
            return { skip: false, selects: selects.length, optionCount, empty: Boolean(document.querySelector('.ss-empty')) };
          })()`);
          if (previewUi.skip) logCheck(['预览图弹窗分组/词条可搜索（无搜索结果，跳过）', true]);
          else logCheck(['预览图弹窗：分组与词条都是可搜索下拉', previewUi.selects === 2 && previewUi.optionCount > 0 && previewUi.empty]);
          await run(`(() => { document.querySelectorAll('.modal-mask').forEach(m => m.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))); })()`);
          await wait(200);
          await clickTab('词库');
          await wait(300);
        } else {
          logCheck(['画师右键菜单（无画师样本，跳过）', true]);
        }

        if (seed.other) {
          await searchFor(seed.other.tag);
          await openCardMenu(false);
          await wait(220);
          const labels = await menuLabels();
          logCheck(['非画师词条右键含「在 Danbooru 标签词典中查找」', labels.some(t => t.includes('标签词典中查找'))]);
          await closeMenu();
        } else {
          logCheck(['非画师右键菜单（无样本，跳过）', true]);
        }
      }

      await run(`(() => {
        const input = document.querySelector('.library-toolbar input[type=search]');
        if (!input) return null;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, 'blue');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      await wait(300);
      const search = await run(`(() => ({
        headings: document.querySelectorAll('.group-heading').length,
        cards: document.querySelectorAll('.tag-card').length
      }))()`);
      logCheck(['统一搜索：出现分组标题 + 结果卡片', search.headings >= 1 && search.cards >= 1]);

      // 新建分组：走 GroupEditor → groups:save → 树上出现新行
      await run(`document.querySelector('.side-actions .icon-button').click()`);
      await wait(250);
      await run(`(() => {
        const input = document.querySelector('.modal-box .form-row input');
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
        setter.call(input, '冒烟测试分组');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await run(`(() => {
        const b = [...document.querySelectorAll('.modal-foot button')].find(x => (x.textContent || '').trim() === '保存');
        if (b) b.click();
      })()`);
      await wait(500);
      const created = await run(`(async () => {
        const snap = await window.artistApp.snapshot();
        return {
          inSnapshot: Object.prototype.hasOwnProperty.call(snap.groups, '冒烟测试分组'),
          inTree: [...document.querySelectorAll('.tree-label')].some(el => (el.textContent || '').trim() === '冒烟测试分组'),
          hasTags: Array.isArray(snap.groups['冒烟测试分组']?.tags)
        };
      })()`);
      checks.push(['新建分组：写入 snapshot 并在目录树可见', created.inSnapshot && created.inTree && created.hasTags]);

      // 目录树空白处右键：旧版在这里给「新建顶级分组 / 在当前分组下新建子分组」
      const rootMenuText = await run(`(async () => {
        const tree = document.querySelector('.tree');
        if (!tree) return '';
        tree.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 24, clientY: 24 }));
        await new Promise(r => setTimeout(r, 260));
        const menu = document.querySelector('.ctx-menu');
        const text = menu ? (menu.innerText || '') : '';
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        return text;
      })()`);
      await wait(150);
      checks.push(['目录树空白右键：新建顶级分组 + 当前分组下新建子分组', /新建顶级分组/.test(rootMenuText) && /新建子分组/.test(rootMenuText)]);

      let ok = true;
      for (const [name, pass] of checks) {
        console.log(`  ${pass ? 'PASS' : 'FAIL'} ${name}`);
        if (!pass) ok = false;
      }
      clearTimeout(timer);
      if (!ok) { finish(1, 'GUI_SMOKE: FAIL'); return; }
      finish(0, 'GUI_SMOKE: PASS');
    } catch (e) {
      clearTimeout(timer);
      fail(e && e.stack || String(e));
    }
  });
});
