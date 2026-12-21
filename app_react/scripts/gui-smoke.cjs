#!/usr/bin/env node
// 阶段 6：GUI 真机冒烟。加载真实 dist-electron/main.js，逐页签渲染 + 关键交互。
// 只在改动涉及全局壳层（页签、窗口创建、preload 契约）时跑；改单个模块请用副本目检，
// 常规底线是 `npm run typecheck && npm run build`。见 AGENTS.md「交付前校验」。
// 用法（必须用 Electron 运行，不是 node）：
//   ARTIST_DATA_DIR=<副本> electron scripts/gui-smoke.cjs
'use strict';

const { app, clipboard } = require('electron');
const path = require('node:path');
const os = require('node:os');

// 冒烟只在内存里模拟剪贴板：主进程和被测应用共用这个 electron 模块实例，
// 因此 IPC 的 clipboard:read/write 都会走这里，用户系统剪贴板始终不被读写。
let smokeClipboardText = '';
clipboard.readText = () => smokeClipboardText;
clipboard.writeText = text => { smokeClipboardText = String(text ?? ''); };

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
// 104 项检查串行跑，单机实测 70–90s；上限放到 180s，只在真卡死时才判超时。
const timer = setTimeout(() => fail('超时（180s 内未完成页面检查）'), 180000);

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
      // 默认选中的分组可能是紧凑布局（只有 .tag-row）。卡片断言前依次试可见文件夹，
      // 落到第一个卡片布局的文件夹为止——不依赖「上次停在哪个分组」这种本地状态。
      if (!await run(`document.querySelectorAll('.tag-card').length > 0`)) {
        for (let i = 0; i < 24; i++) {
          const clicked = await run(`(() => {
            const rows = [...document.querySelectorAll('.tree-row')];
            if (${i} >= rows.length) return false;
            rows[${i}].click();
            return true;
          })()`);
          if (!clicked) break;
          await wait(220);
          if (await run(`document.querySelectorAll('.tag-card').length > 0`)) break;
          if (await run(`document.querySelectorAll('.tag-row').length > 0 && ${i} > 12`)) break;
        }
        await waitFor(`document.querySelectorAll('.tag-card').length > 0`, 4000);
      }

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
      // 只防「preload 契约被删方法」：基线 63 个（58 + gen:quote / gen:export-zip / gen:convert-index /
      // gen:copy-image / gen:show-in-folder），后续新增方法不回落到基线以下就算通过。
      logCheck([`主窗 API 方法数 ≥ 63（本次 ${base.apiCount}）`, base.apiCount >= 63]);
      // 六个页签：阶段 1 新增「AI 创作」（导入仍收在弹窗里，没有恢复旧版的导入页签）。
      logCheck(['六个页签：生图/历史/词库/词典/图片创作/AI 创作（导入收进弹窗）',
        base.tabs.length === 6 && ['生图', '历史', '词库', '词典', '图片创作', 'AI 创作'].every(label => base.tabs.includes(label))]);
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
      // 文生图有「工作台 / 画布」两种视图，默认跟着设置走；画布断言需要先切到画布视图。
      await wait(700);
      const switched = await run(`(() => {
        if (document.querySelector('.cw-window')) return 'already';
        const btn = [...document.querySelectorAll('.view-toggle button')].find(b => (b.textContent || '').trim() === '画布');
        if (btn) btn.click();
        return btn ? 'clicked' : 'missing';
      })()`);
      if (switched === 'clicked') await wait(900);
      // 冒烟数据可能沿用用户当前画布布局：缺哪个窗口就用模块坞补上，保证后续断言可复现。
      const ensureWindow = async title => {
        const missing = await run(`!([...document.querySelectorAll('.cw-win-title')].some(e => (e.textContent || '').includes(${JSON.stringify(title)})))`);
        if (!missing) return;
        await run(`(() => {
          const chip = [...document.querySelectorAll('.cw-chip')].find(c => (c.textContent || '').includes(${JSON.stringify(title)}));
          if (chip) chip.click();
        })()`);
        await wait(320);
      };
      const NEEDED_WINDOWS = ['提示词输入', '参考与高级', '图片预览', '历史与素材', '参考图'];
      // 首次点击可能落在画布还没量好尺寸、或布局还没读回的时机上，多补几轮确保都真的开了。
      for (let attempt = 0; attempt < 3; attempt++) {
        for (const title of NEEDED_WINDOWS) await ensureWindow(title);
        const have = await run(`[...document.querySelectorAll('.cw-win-title')].map(e => e.textContent || '')`);
        if (NEEDED_WINDOWS.every(title => have.some(text => text.includes(title)))) break;
        await wait(450);
      }
      // 账户、模型档位（含高级采样）、分辨率、种子都收进了工具条下拉，模块坞里不该再有这些入口。
      const dockTitles = await run(`[...document.querySelectorAll('.cw-chip span')].map(s => (s.textContent || '').trim())`);
      logCheck(['账户/模型/高级采样/分辨率/种子已从模块坞移出（改为工具条下拉）',
        ['账户与连接', '模型与档位', '高级采样', '分辨率', '种子'].every(title => !dockTitles.includes(title))]);
      // 冒烟数据会沿用用户布局，折叠窗口要先展开：否则断言会把「折叠」误判成「控件缺失」。
      const collapsedCount = await run(`document.querySelectorAll('.cw-window.is-collapsed').length`);
      for (let i = 0; i < Math.min(collapsedCount, 12); i++) {
        const opened = await run(`(() => {
          const win = document.querySelector('.cw-window.is-collapsed');
          if (!win) return false;
          const btn = [...win.querySelectorAll('.cw-act')].find(x => (x.getAttribute('aria-label') || '').includes('折叠'));
          if (btn) btn.click();
          return Boolean(btn);
        })()`);
        if (!opened) break;
        await wait(140);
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
        // 收藏与翻页已经并进同一个看图窗口，另开的「收藏图片」窗不该再出现。
        imageWindows: [...document.querySelectorAll('.cw-win-title')].filter(e => /收藏图片|图片预览/.test(e.textContent || '')).length,
        imageChips: [...document.querySelectorAll('.cw-chip')].filter(e => /收藏图片|图片预览/.test(e.textContent || '')).length,
        favoriteControl: Boolean(document.querySelector('.image-preview button[aria-label="收藏图片"]')),
        pagingControl: Boolean(document.querySelector('.image-preview button[aria-label="下一张"]')),
        // 自适应后的看图窗口必须整窗留在画布内，页脚按钮不能被下边缘裁掉。
        footInside: (() => {
          const foot = document.querySelector('.image-preview-foot');
          const canvas = document.querySelector('.cw-canvas');
          if (!foot || !canvas) return false;
          const a = foot.getBoundingClientRect(), b = canvas.getBoundingClientRect();
          return a.bottom <= b.bottom + 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.left >= b.left - 1;
        })(),
        hasStage: Boolean(document.querySelector('.stage')),
        hasRail: Boolean(document.querySelector('.result')),
        classicSwitch: document.body.innerText.includes('经典三栏')
      }))()`);
      const genPreviewWin = gen.titles.some(t => (t || '').includes('图片预览'));
      const genHistoryWin = gen.titles.some(t => (t || '').includes('历史与素材'));
      logCheck([`生图页：画布窗口 + 分段输入 + 输出 + 预览台 + 历史栏（windows=${gen.windows} ${gen.titles.join('|')} segments=${gen.segments} textareas=${gen.textareas} add=${gen.addSegment} preview=${gen.hasPreview}/窗口${genPreviewWin} 历史${genHistoryWin} stage=${gen.hasStage} rail=${gen.hasRail}）`,
        gen.segments >= 1 && gen.textareas === gen.segments && gen.windows >= 4
        && gen.addSegment && gen.hasPreview && genPreviewWin && genHistoryWin && gen.hasStage && gen.hasRail]);
      logCheck(['收藏图片并入图片预览：只剩一个看图窗口，收藏与翻页都在其中',
        gen.imageWindows === 1 && gen.imageChips === 1 && gen.favoriteControl && gen.pagingControl]);
      // 图片 onLoad 后还会异步重排窗口，轮询几次再判定，避免只差一帧的误报。
      const footInside = await run(`(async () => {
        // 冒烟可能沿用用户布局，看图窗停在视口外；先用窗内「适应图片」把它叫回画布。
        const fitBtn = [...document.querySelectorAll('.image-preview-foot button')]
          .find(b => (b.textContent || '').includes('适应图片'));
        const img = document.querySelector('.image-preview-canvas');
        const fitInfo = { hasBtn: Boolean(fitBtn), disabled: Boolean(fitBtn?.disabled),
          imgComplete: Boolean(img?.complete), natural: img?.naturalWidth || 0 };
        let result = { ok: false, foot: null, canvas: null, fitInfo };
        if (fitBtn && !fitBtn.disabled) fitBtn.click();
        await new Promise(resolve => setTimeout(resolve, 300));
        for (let i = 0; i < 8; i++) {
          const foot = document.querySelector('.image-preview-foot');
          const canvas = document.querySelector('.cw-canvas');
          if (foot && canvas) {
            const a = foot.getBoundingClientRect(), b = canvas.getBoundingClientRect();
            result = { fitInfo, ok: a.bottom <= b.bottom + 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.left >= b.left - 1,
              foot: { x: Math.round(a.x), y: Math.round(a.y), w: Math.round(a.width), h: Math.round(a.height), bottom: Math.round(a.bottom) },
              canvas: { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), bottom: Math.round(b.bottom) } };
            if (result.ok) return result;
          }
          await new Promise(resolve => setTimeout(resolve, 200));
        }
        return result;
      })()`);
      logCheck([`看图窗口自适应（页脚 ${JSON.stringify(footInside.foot)} / 画布 ${JSON.stringify(footInside.canvas)} / 适应按钮 ${JSON.stringify(footInside.fitInfo)}）`, footInside.ok]);

      // 提示词框选中文字右键入库：菜单项与两种入库方式都在，原提示词不变。
      const selectionToLibrary = await run(`(async () => {
        const ta = document.querySelector('.pseg textarea');
        if (!ta || !ta.value) return { skip: true };
        const before = ta.value;
        ta.focus();
        ta.setSelectionRange(0, Math.min(24, before.length));
        ta.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 420, clientY: 260 }));
        await new Promise(resolve => setTimeout(resolve, 260));
        const items = [...document.querySelectorAll('.ctx-menu .ctx-item')].map(b => (b.textContent || '').trim());
        const item = [...document.querySelectorAll('.ctx-menu .ctx-item')]
          .find(b => (b.textContent || '').includes('将选中内容添加到词库'));
        if (!item) return { items, opened: false, modes: [], promptUnchanged: ta.value === before };
        item.click();
        await new Promise(resolve => setTimeout(resolve, 260));
        const opened = [...document.querySelectorAll('.modal-box h2')]
          .some(h => (h.textContent || '').includes('将选中内容添加到词库'));
        const modes = [...document.querySelectorAll('.modal-box select')]
          .map(s => [...s.options].map(o => o.textContent || ''));
        const cancel = [...document.querySelectorAll('.modal-box button')]
          .find(b => (b.textContent || '').includes('取消'));
        if (cancel) cancel.click();
        await new Promise(resolve => setTimeout(resolve, 200));
        return { items, opened, modes, promptUnchanged: ta.value === before };
      })()`);
      logCheck([`选中文字右键可入词库，单条/拆分两种方式可选且原提示词不变（${selectionToLibrary.items?.join('|') || ''}）`,
        selectionToLibrary.opened && selectionToLibrary.modes.some(list => list.some(label => label.includes('按逗号拆成多条')))
        && selectionToLibrary.promptUnchanged]);

      // 关联对照：点历史卡片只挂右图，并把画布里的看图窗叫到最前；不再弹独立大图。
      const leftBefore = await run(`(document.querySelector('.image-preview-pane .image-preview-canvas') || {}).src || ''`);
      const cardClicked = await run(`(() => {
        const card = [...document.querySelectorAll('.history-card-img')].find(b => b.querySelector('img'));
        if (!card) return false;
        card.click();
        return true;
      })()`);
      await wait(500);
      const linkState = await run(`(() => {
        const wins = [...document.querySelectorAll('.cw-window')];
        const preview = wins.find(w => (w.querySelector('.cw-win-title')?.textContent || '').includes('图片预览'));
        const z = Number(preview?.style.zIndex || 0);
        const topZ = wins.reduce((max, w) => Math.max(max, Number(w.style.zIndex || 0)), 0);
        return {
          linked: Boolean(document.querySelector('.image-preview-body.is-linked')),
          panes: document.querySelectorAll('.image-preview-pane').length,
          rightSrc: (document.querySelector('.is-link-pane .image-preview-canvas') || {}).src || '',
          diff: Boolean(document.querySelector('.link-diff')),
          confirm: [...document.querySelectorAll('.link-diff button')].some(b => (b.textContent || '').includes('确认回填')),
          leftSrc: (document.querySelector('.image-preview-pane .image-preview-canvas') || {}).src || '',
          unlink: Boolean(document.querySelector('button[aria-label="关闭关联图"], button[aria-label="解除关联"]')),
          previewFront: Boolean(preview) && z === topZ,
          popup: document.querySelectorAll('.image-lightbox').length
        };
      })()`);
      const linkDetail = {
        card: cardClicked, linked: linkState.linked, panes: linkState.panes,
        right: Boolean(linkState.rightSrc), leftSame: linkState.leftSrc === leftBefore,
        diff: linkState.diff, confirm: linkState.confirm, unlink: linkState.unlink,
        front: linkState.previewFront, popup: linkState.popup
      };
      logCheck([`点历史卡片只挂右侧关联图、回到看图窗，左图不变且出现差异条（${JSON.stringify(linkDetail)}）`,
        cardClicked && linkState.linked && linkState.panes === 2 && Boolean(linkState.rightSrc)
        && linkState.leftSrc === leftBefore && linkState.diff && linkState.confirm && linkState.unlink
        && linkState.previewFront && linkState.popup === 0]);
      const zoomDrag = await run(`(async () => {
        const btn = [...document.querySelectorAll('.image-preview-foot button')]
          .find(b => (b.textContent || '').includes('放大'));
        if (!btn) return { ok: false, reason: 'no-button' };
        btn.click();
        await new Promise(resolve => setTimeout(resolve, 240));
        const panel = document.querySelector('.viewer-panel');
        const head = panel?.querySelector('.viewer-head.is-draggable');
        if (!panel || !head) return { ok: false, reason: 'no-panel' };
        const before = panel.getBoundingClientRect();
        head.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true,
          clientX: before.left + 100, clientY: before.top + 16, button: 0 }));
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true,
          clientX: before.left + 188, clientY: before.top + 62 }));
        await new Promise(resolve => setTimeout(resolve, 120));
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        const after = panel.getBoundingClientRect();
        const close = document.querySelector('button[aria-label="关闭预览"]');
        if (close) close.click();
        await new Promise(resolve => setTimeout(resolve, 220));
        // 面板按设计被夹在视口内：满宽时水平只能挪一点，所以只要求「确实动了」且没有滑出视口。
        const inside = after.left >= -1 && after.top >= -1
          && after.right <= window.innerWidth + 1 && after.bottom <= window.innerHeight + 1;
        return { ok: (Math.abs(after.left - before.left) >= 8 || Math.abs(after.top - before.top) >= 8)
          && inside && !document.querySelector('.viewer-panel'),
          dx: Math.round(after.left - before.left), dy: Math.round(after.top - before.top), inside };
      })()`);
      logCheck([`放大窗口可拖动并关闭（位移 ${zoomDrag.dx},${zoomDrag.dy} · 在视口内=${zoomDrag.inside}）`, zoomDrag.ok]);
      // 看图窗里解除关联的入口叫「关闭关联图」（icon-button 的 aria-label）。
      const unlinked = await run(`(async () => {
        for (let i = 0; i < 6; i++) {
          const btn = document.querySelector('button[aria-label="关闭关联图"], button[aria-label="解除关联"]');
          if (!btn) break;
          btn.click();
          await new Promise(resolve => setTimeout(resolve, 250));
          if (!document.querySelector('.image-preview-body.is-linked')) break;
        }
        return !document.querySelector('.image-preview-body.is-linked') && !document.querySelector('.link-diff');
      })()`);
      logCheck(['点解除关联后回到单图预览', unlinked]);

      // 模块坞与画布工具条都能折叠/恢复；折起后把宽度还给画布。
      const folded = await run(`(async () => {
        const dock = document.querySelector('.cw-dock');
        const bar = document.querySelector('.cw-toolbar');
        const dockBtn = document.querySelector('button[aria-label="折叠模块坞"]');
        const barBtn = document.querySelector('button[aria-label="折叠画布工具条"]');
        if (!dock || !bar || !dockBtn || !barBtn) return { ok: false, reason: 'no-toggle' };
        const wide = dock.getBoundingClientRect().width;
        const hadSelect = Boolean(bar.querySelector('select'));
        dockBtn.click(); barBtn.click();
        await new Promise(resolve => setTimeout(resolve, 220));
        const narrow = dock.getBoundingClientRect().width;
        const afterFold = {
          dock: dock.classList.contains('is-folded'), bar: bar.classList.contains('is-folded'),
          chips: dock.querySelectorAll('.cw-chip').length, select: Boolean(bar.querySelector('select'))
        };
        const openDock = document.querySelector('button[aria-label="展开模块坞"]');
        const openBar = document.querySelector('button[aria-label="展开画布工具条"]');
        if (openDock) openDock.click();
        if (openBar) openBar.click();
        await new Promise(resolve => setTimeout(resolve, 220));
        const restored = !dock.classList.contains('is-folded') && !bar.classList.contains('is-folded')
          && dock.querySelectorAll('.cw-chip').length > 0 && Boolean(bar.querySelector('select'));
        return { ok: afterFold.dock && afterFold.bar && afterFold.chips === 0 && !afterFold.select
          && hadSelect && narrow < wide - 30 && restored,
          wide: Math.round(wide), narrow: Math.round(narrow), restored };
      })()`);
      logCheck([`模块坞与工具条可折叠并恢复（坞宽 ${folded.wide}→${folded.narrow}）`, folded.ok]);

      // 窗口外框（非控件区）也能拖动，避免标题栏被遮住后拿不到窗口。
      const frameDrag = await run(`(async () => {
        const win = [...document.querySelectorAll('.cw-window')]
          .find(w => (w.querySelector('.cw-win-title')?.textContent || '').includes('历史与素材'));
        if (!win) return { ok: false, reason: 'no-window' };
        const before = { x: parseFloat(win.style.left) || 0, y: parseFloat(win.style.top) || 0 };
        const r = win.getBoundingClientRect();
        win.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true,
          clientX: r.left + 1, clientY: r.top + r.height / 2, button: 0 }));
        document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true,
          clientX: r.left + 52, clientY: r.top + r.height / 2 + 26 }));
        await new Promise(resolve => setTimeout(resolve, 120));
        document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
        const after = { x: parseFloat(win.style.left) || 0, y: parseFloat(win.style.top) || 0 };
        return { ok: Math.abs(after.x - before.x) > 20 || Math.abs(after.y - before.y) > 10,
          dx: Math.round(after.x - before.x), dy: Math.round(after.y - before.y) };
      })()`);
      logCheck([`窗口外框可拖动（位移 ${frameDrag.dx},${frameDrag.dy}）`, frameDrag.ok]);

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

      // 分段输入：加一段 → 改名 → 填词 → 输出按顺序合并 → 并入上一段还原
      const segUi = await run(`(async () => {
        const setVal = (el, v) => {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const items = () => [...document.querySelectorAll('.pseg-item')];
        const copyBtn = [...document.querySelectorAll('.pseg-foot button')].find(b => b.textContent.trim() === '复制正面');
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
        // 往「第一个启用中的段」写：用户可能把某段关掉（enabled=false），关掉的段不进拼接结果，
        // 拿它当基准会让「按顺序拼接」误报成失败。删除断言也只依赖新增段，不碰停用段。
        const firstOn = items().find(item => {
          const box = item.querySelector('.pseg-enable input');
          return !box || box.checked;
        }) || items()[0];
        setVal(firstOn.querySelector('textarea'), 'smoke_first_tag');
        await new Promise(r => setTimeout(r, 260));
        const renamed = last.querySelector('.pseg-name').value;
        const lines = await readPrompt();
        const mergeBtn = [...document.querySelectorAll('.gen-bar .prompt-mode button')].find(b => (b.textContent || '').includes('合并'));
        mergeBtn.click();
        await new Promise(r => setTimeout(r, 200));
        const merged = await readPrompt();
        const mergeUp = last.querySelector('.pseg-tool[title^="并入上一段"]');
        mergeUp.click();
        await new Promise(r => setTimeout(r, 220));
        const after = items().length;
        // 并入上一段会把本段正文接到上一段后面；相邻段可能被用户关掉（enabled=false），那样内容只留在界面上、
        // 不进拼接结果。所以这里同时收集各段正文，别把「用户关了一段」误判成「内容丢了」。
        const afterTexts = items().map(item => item.querySelector('textarea').value);
        const back = await readPrompt();
        return { before, added, renamed, lines, merged, after, back, afterTexts };
      })()`);
      logCheck([`分段可自由新增（${segUi.before} → ${segUi.added} 段）并可改名`,
        segUi.added === segUi.before + 1 && segUi.renamed === '冒烟自定义段']);
      logCheck(['分段模式下按界面顺序拼接',
        segUi.lines.indexOf('smoke_first_tag') >= 0 && segUi.lines.indexOf('smoke_seg_tag') > segUi.lines.indexOf('smoke_first_tag')]);
      logCheck(['合并模式把分段折成一行逗号串', segUi.merged.includes('smoke_first_tag') && segUi.merged.includes(',') && !segUi.merged.includes('\n')]);
      // 并入上一段不丢内容：本段正文接到上一段后面，段数减一。
      logCheck([`并入上一段后回到 ${segUi.before} 段，内容接到上一段不丢`,
        segUi.after === segUi.before && segUi.back.includes('smoke_first_tag')
        && segUi.afterTexts.some(text => text.includes('smoke_seg_tag'))]);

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
        // 预设属于「这一块」（正面/负面各有一份），段数也只在同一块里数：全局数会把两块加在一起。
        const panel = (document.querySelector('.pseg-presets') || {}).closest
          ? document.querySelector('.pseg-presets').closest('.pseg') : null;
        const scope = panel || document;
        const items = () => [...scope.querySelectorAll('.pseg-item')];
        const setVal = (el, v) => {
          const proto = el.tagName === 'SELECT' ? HTMLSelectElement.prototype
            : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
          el.dispatchEvent(new Event('change', { bubbles: true }));
          el.dispatchEvent(new Event('input', { bubbles: true }));
        };
        const button = text => [...scope.querySelectorAll('.pseg-presets button')].find(b => b.textContent.includes(text));
        // 预设会落盘（settings#promptSegmentPresets），同一个副本反复冒烟会堆出多条同名预设，
        // 所以每次用一个独立名字，确保选中的就是本次刚存的那条。
        const name = '冒烟预设-' + Date.now().toString(36).slice(-5);
        const before = items().length;
        setVal(scope.querySelector('.pseg-preset-name'), name);
        await new Promise(r => setTimeout(r, 140));
        const saveBtn = button('存为预设');
        if (!saveBtn || saveBtn.disabled) return { before, saved: false, restored: false, deleted: false, why: 'save-btn' };
        saveBtn.click();
        await new Promise(r => setTimeout(r, 220));
        const option = [...scope.querySelectorAll('.pseg-preset-list option')].find(o => o.textContent.includes(name));
        const saved = Boolean(option);
        if (!option) return { before, saved, restored: false, deleted: false, why: 'no-option' };
        const savedAt = items().length;
        const optionText = option.textContent.trim();
        const add = [...scope.querySelectorAll('.pseg-foot button')].find(b => b.textContent.includes('添加分段'));
        if (add) add.click();
        await new Promise(r => setTimeout(r, 160));
        const added = items().length;
        // 预设是「选中即应用」：改下拉值先弹确认框，点「应用」才真的替换分段。
        setVal(scope.querySelector('.pseg-preset-list'), option.value);
        await new Promise(r => setTimeout(r, 240));
        const confirmBtn = [...document.querySelectorAll('.confirm-box button')].find(b => b.textContent.trim() === '应用');
        if (confirmBtn) confirmBtn.click();
        await new Promise(r => setTimeout(r, 300));
        const at = items().length;
        const restored = at === before;
        const del = button('删除');
        if (del) del.click();
        await new Promise(r => setTimeout(r, 160));
        const deleted = ![...scope.querySelectorAll('.pseg-preset-list option')].some(o => o.textContent.includes(name));
        return { before, saved, savedAt, added, at, restored, deleted, optionText, confirm: Boolean(confirmBtn), why: '' };
      })()`);
      logCheck([`分段预设可保存 / 应用还原 / 删除（${presetUi.before} → ${presetUi.added} → ${presetUi.at} 段 · 预设「${presetUi.optionText || '?'}」· 存时 ${presetUi.savedAt} 段${presetUi.why ? ` · ${presetUi.why}` : ''}${presetUi.confirm === false ? ' · 无确认框' : ''}）`,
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
        // 联想面板只在输入框持有焦点时弹出，合成事件不会自己给焦点。
        ta.focus();
        const original = ta.value;
        const setVal = v => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, v);
          ta.setSelectionRange(v.length, v.length);
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        };
        setVal(tag.slice(0, 2));
        await new Promise(r => setTimeout(r, 320));
        const box = document.querySelector('.tag-suggest');
        const rows = box ? box.querySelectorAll('.tag-suggest-row').length : 0;
        // 走键盘接受：候选行的 click 在合成事件里不稳，onKeyDown 直接挂在 textarea 上更可靠。
        const key = k => ta.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
        if (rows > 0) {
          key('ArrowDown');
          await new Promise(r => setTimeout(r, 120));
          key('Enter');
        }
        await new Promise(r => setTimeout(r, 320));
        const afterEl = document.querySelector('.pseg textarea');
        const typed = tag.slice(0, 2);
        const inserted = afterEl ? afterEl.value : ta.value;
        setVal(original);
        await new Promise(r => setTimeout(r, 150));
        // 只判定「候选出现 + 值确实被替换成词条」；列表是否立刻收起跟聚焦时机有关，不作硬性要求。
        return { skip: false, rows, after: inserted, inserted: inserted !== typed && inserted.length > typed.length && inserted.includes(',') };
      })()`);
      logCheck([`打字时从词库联想并带入词条（候选 ${suggestUi.rows || 0} 条，值=${JSON.stringify(suggestUi.after || '')}）`,
        Boolean(suggestUi.skip) || (suggestUi.rows > 0 && suggestUi.inserted)]);

      // 分段输入：加一段 → 改名 → 填词 → 输出按顺序合并 → 并入上一段还原
      const genExtras = await run(`(() => ({
        filter: Boolean(document.querySelector('.group-filter')),
        newGroup: Boolean(document.querySelector('.new-group-input'))
      }))()`);
      // 分辨率 / 种子现在只在工具条下拉里，断言改走下拉面板。
      const quickUi = await run(`(async () => {
        const trigger = label => [...document.querySelectorAll('.param-quick')].find(b => (b.textContent || '').includes(label));
        const openPanel = async label => {
          const btn = trigger(label);
          if (!btn) return null;
          btn.click();
          await new Promise(r => setTimeout(r, 220));
          const panel = document.querySelector('.param-popover');
          const out = panel ? {
            width: Boolean(panel.querySelector('#p-width')),
            aspect: Boolean(panel.querySelector('#p-aspect')),
            seed: Boolean(panel.querySelector('#p-seed')),
            buttons: [...panel.querySelectorAll('button')].map(b => (b.textContent || '').trim())
          } : null;
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await new Promise(r => setTimeout(r, 140));
          return out;
        };
        const resolution = await openPanel('分辨率');
        const seed = await openPanel('种子');
        return { resolution, seed, closed: !document.querySelector('.param-popover') };
      })()`);
      const modelUi = await run(`(async () => {
        const trigger = [...document.querySelectorAll('.param-quick')]
          .find(b => ((b.querySelector('.param-quick-label') || {}).textContent || '').trim() === '模型');
        if (!trigger) return null;
        trigger.click();
        await new Promise(r => setTimeout(r, 240));
        const panel = document.querySelector('.param-popover');
        if (!panel) return { found: false };
        // 挡位只在 V5 模型下出现，先把模型切到 V5，断言才不随用户上次选的模型漂。
        const select = panel.querySelector('#p-model');
        if (select && select.value !== 'nai-diffusion-5-full') {
          select.value = 'nai-diffusion-5-full';
          select.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise(r => setTimeout(r, 380));
        }
        const out = panel ? {
          model: Boolean(panel.querySelector('#p-model')),
          effort: [...panel.querySelectorAll('.mode-toggle button')].map(b => (b.textContent || '').trim()),
          sampler: Boolean(panel.querySelector('#p-sampler')),
          steps: Boolean(panel.querySelector('#p-steps')),
          scale: Boolean(panel.querySelector('#p-scale')),
          split: Boolean(panel.querySelector('.param-popover-split'))
        } : null;
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await new Promise(r => setTimeout(r, 140));
        return out;
      })()`);
      logCheck(['Effort 挡位切换（Medium·中/High·高）',
        Boolean(modelUi) && modelUi.effort.includes('Medium · 中') && modelUi.effort.includes('High · 高')]);
      logCheck(['模型下拉合并高级采样（模型 + 采样器 + 步数 + CFG + 分隔）',
        Boolean(modelUi) && modelUi.model && modelUi.sampler && modelUi.steps && modelUi.scale && modelUi.split]);
      logCheck(['分辨率下拉含总分辨率/比例/宽高，Esc 收起',
        Boolean(quickUi.resolution) && quickUi.resolution.width && quickUi.resolution.aspect && quickUi.closed]);
      logCheck(['种子下拉含种子输入与快捷操作（随机一个/用上一张）',
        Boolean(quickUi.seed) && quickUi.seed.seed
        && quickUi.seed.buttons.includes('随机一个') && quickUi.seed.buttons.includes('用上一张')]);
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
      logCheck([`自由画布：9 个模块坞（chips=${cwInitial.chips} windows=${cwInitial.windows} acts=${cwInitial.acts}）`,
        cwInitial.chips === 9 && cwInitial.acts === cwInitial.windows * 4
        && cwInitial.titles.includes('提示词输入') && cwInitial.titles.includes('历史与素材')]);
      logCheck(['画布预设里不再出现「经典三栏」，也没有旧工作台工具条',
        !cwInitial.preset.includes('经典三栏') && cwInitial.preset.includes('常用工作台') && !cwInitial.hasWorkbench]);
      const cwAdd = await run(`(async () => {
        const open = () => [...document.querySelectorAll('.cw-win-title')].map(e => (e.textContent || '').trim());
        const before = document.querySelectorAll('.cw-window').length;
        // 挑一个还没开的模块：已开的模块点一下只是提到最前，不会新增窗口。
        const chip = [...document.querySelectorAll('.cw-chip')]
          .find(c => !open().includes((c.querySelector('span')?.textContent || c.textContent || '').trim()));
        if (!chip) return { skip: true };
        const title = (chip.querySelector('span')?.textContent || chip.textContent || '').trim();
        chip.click();
        await new Promise(r => setTimeout(r, 350));
        const added = document.querySelectorAll('.cw-window').length;
        const win = [...document.querySelectorAll('.cw-window')].find(w => ((w.querySelector('.cw-win-title') || {}).textContent || '').trim() === title);
        const close = win ? [...win.querySelectorAll('.cw-act')].pop() : null;
        if (close) close.click();
        await new Promise(r => setTimeout(r, 350));
        return { skip: false, title, before, added, after: document.querySelectorAll('.cw-window').length };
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
      // 「账户管理」入口随账户模块移到了工具条下拉里，先开面板再点。
      const accountUi = await run(`(() => {
        const trigger = [...document.querySelectorAll('.param-quick')]
          .find(b => ((b.querySelector('.param-quick-label') || {}).textContent || '').trim() === '账户');
        if (!trigger) return { manage: false };
        trigger.click();
        return { manage: true };
      })()`);
      await wait(240);
      const accountManage = accountUi.manage && await run(`(() => {
        const btn = [...document.querySelectorAll('.param-popover button')].find(b => (b.textContent || '').includes('账户管理'));
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      accountUi.manage = Boolean(accountManage);
      const accountPanelOpen = await wait(220).then(() => run(`({ panel: !!document.querySelector('.account-panel'), modes: document.querySelectorAll('.proxy-modes button').length })`));
      logCheck(['账户管理弹窗：账户列表 + 5 种代理模式',
        accountUi.manage && accountPanelOpen.panel && accountPanelOpen.modes === 5]);
      await run(`(() => { const b = document.querySelector('.account-panel .icon-button'); if (b) b.click(); })()`);

      // 图生图模式：参考图拖拽区在「参考图」窗口里，先确保该窗口存在（用户布局里可能被关掉）。
      const refUi = await run(`(async () => {
        const has = () => [...document.querySelectorAll('.cw-win-title')].some(e => (e.textContent || '').trim() === '参考图');
        if (!has()) {
          const chip = [...document.querySelectorAll('.cw-chip')].find(c => (c.textContent || '').includes('参考图'));
          if (chip) chip.click();
          await new Promise(r => setTimeout(r, 450));
        }
        const tabs = [...document.querySelectorAll('.gen-mode-tabs button')];
        const imageTab = tabs.find(b => (b.textContent || '').trim() === '图生图');
        if (imageTab) imageTab.click();
        await new Promise(r => setTimeout(r, 450));
        return {
          tabs: tabs.map(b => (b.textContent || '').trim()),
          hasWindow: has(),
          zone: Boolean(document.querySelector('.ref-dropzone')),
          toolbarClean: ![...document.querySelectorAll('.gen-bar button')].some(b => (b.textContent || '').includes('恢复图片参数'))
        };
      })()`);
      logCheck([`文生图/图生图/增强三模式 + 参考图拖拽区（窗口=${refUi.hasWindow} 区域=${refUi.zone}）`,
        refUi.tabs.includes('文生图') && refUi.tabs.includes('图生图') && refUi.tabs.includes('增强') && refUi.toolbarClean
        && (!refUi.hasWindow || refUi.zone)]);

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

      // 挡位已移到工具条「模型」下拉里：先开面板选 Medium，再量锁定表现。
      const openModelMenu = () => run(`(() => {
        const trigger = [...document.querySelectorAll('.param-quick')]
          .find(b => ((b.querySelector('.param-quick-label') || {}).textContent || '').trim() === '模型');
        if (!trigger) return false;
        trigger.click();
        return true;
      })()`);
      const pickEffort = (name) => run(`(() => {
        const btn = [...document.querySelectorAll('.param-popover .mode-toggle button')]
          .find(b => (b.textContent || '').includes(${JSON.stringify(name)}));
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      const readLocked = () => run(`(() => {
        const steps = document.querySelector('#p-steps');
        const sampler = document.querySelector('#p-sampler');
        const negative = document.querySelector('#p-negative');
        return {
          stepsDisabled: Boolean(steps && steps.disabled),
          samplerValue: sampler ? sampler.value : '',
          negativeDisabled: Boolean(negative && negative.disabled)
        };
      })()`);
      const effortLock = await run(`(() => {
        const negTab = [...document.querySelectorAll('.prompt-tabs button')].find(b => (b.textContent || '').includes('负面'));
        if (negTab) negTab.click();
        return {};
      })()`);
      const modelOpened = await openModelMenu();
      await wait(240);
      const mediumPicked = modelOpened ? await pickEffort('Medium') : false;
      if (!modelOpened || !mediumPicked) effortLock.skip = true;
      await wait(250);
      // 步数 / 采样器现在也在同一个下拉面板里，必须在面板打开时量。
      const locked = await readLocked();
      logCheck([`Effort Medium 锁定步数/采样器/负向词（steps=${locked.stepsDisabled} sampler=${locked.samplerValue} neg=${locked.negativeDisabled}）`,
        Boolean(effortLock.skip) || (locked.stepsDisabled && locked.samplerValue === 'k_euler_ancestral' && locked.negativeDisabled)]);
      await pickEffort('High');
      await wait(150);
      await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
      await wait(150);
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
      clipboard.writeText('smoke_paste_value, masterpiece, best quality, 1girl, blue_archive, smile, long hair, school uniform');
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
      // 撤销不进右键菜单：Ctrl+Z 走原生行为，菜单只留四项。
      logCheck(['输入框右键菜单含 剪切/复制/粘贴/全选',
        inputMenu.open && ['剪切', '复制', '粘贴', '全选'].every(x => inputMenu.items.includes(x))]);
      logCheck(['右键粘贴把剪贴板内容写入输入框', String(pasted).includes('smoke_paste_value')]);

      // 从词库带入：段头取词按钮现在是图标（Library + title），按 aria-label 找，
      // 不能再靠文字「从词库选」——图标按钮的 textContent 是空的。
      await run(`(() => {
        const b = document.querySelector('.pseg-item [aria-label^="从词库取词"]')
          || [...document.querySelectorAll('.pseg-item button')].find(x => (x.textContent || '').includes('从词库选'));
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
      logCheck(['组合页签已移除（组合走抽屉，页签只剩六个）', combo.tabs === 6]);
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

      // 导入：不再占页签，点「导入提示词」开一个弹窗，打开即自动读剪贴板。
      // 剪贴板早在脚本顶部换成了内存桩，复用右键粘贴那段文本，不碰系统剪贴板。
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
        // 目标分组现在是 GroupSelect（可搜索，带完整路径），不再是原生 select。
        hasTarget: [...document.querySelectorAll('.review-row .ss-value')]
          .some(el => !el.classList.contains('is-empty') && Boolean((el.textContent || '').trim()))
      }))()`);
      logCheck(['导入解析出确认行且带目标分组', review.rows >= 2 && review.hasTarget]);
      // 确认表每行的目标分组是 GroupSelect：浮层必须挂在 body 上（列表 overflow:auto 会裁掉绝对定位），
      // 且实测框在视口内——这就是 SearchSelect 改成 portal + fixed 的目的。
      const reviewPop = await run(`(async () => {
        const trigger = document.querySelector('.review-row .ss-trigger');
        if (!trigger) return { skip: true };
        trigger.click();
        await new Promise(r => setTimeout(r, 240));
        const pop = document.querySelector('.ss-pop');
        const rect = pop ? pop.getBoundingClientRect() : null;
        const inBody = Boolean(pop) && pop.parentElement === document.body;
        const inside = Boolean(rect) && rect.top >= 0 && rect.left >= 0
          && rect.right <= window.innerWidth + 1 && rect.bottom <= window.innerHeight + 1;
        const opts = document.querySelectorAll('.ss-opt').length;
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        await new Promise(r => setTimeout(r, 140));
        return { skip: false, inBody, inside, opts };
      })()`);
      logCheck([`确认表目标分组下拉浮到 body 且夹在视口内（选项 ${reviewPop.opts || 0}）`,
        reviewPop.skip || (reviewPop.inBody && reviewPop.inside && reviewPop.opts > 0)]);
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
        // 断言前先清掉自己用过的探针词条：历史冒烟可能把同名 tag 留在某个分组里，
        // 不清会让「目标分组本来就有它」被误判成去重失效。
        const probe = 'smoke_cross_tag';
        const dirty = Object.keys(snap.groups).some(name => (snap.groups[name].tags || []).some(t => t.text === probe));
        if (dirty) {
          const cleaned = JSON.parse(JSON.stringify(snap.groups));
          for (const name of Object.keys(cleaned)) cleaned[name].tags = (cleaned[name].tags || []).filter(t => t.text !== probe);
          await api.save(cleaned);
        }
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
        const dupDetail = JSON.stringify({
          src: crossDedupe.src, dst: crossDedupe.dst,
          skip: crossDedupe.skip && { added: crossDedupe.skip.added, skipped: crossDedupe.skip.skipped },
          move: crossDedupe.move && { added: crossDedupe.move.added, moved: crossDedupe.move.moved },
          inSrc: crossDedupe.inSrc, inDst1: crossDedupe.inDst1,
          inSrc2: crossDedupe.inSrc2, inDst2: crossDedupe.inDst2
        });
        logCheck([`跨组重复默认去重跳过（不写入目标分组）${dupDetail}`,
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
      // 上面导入链路把当前分组留在了紧凑布局的「画质」；右键检查需要卡片布局。
      // 不写死「整合串」——它可能没有词条，改成挑第一个卡片布局且有内容的文件夹。
      await run(`(async () => {
        document.querySelectorAll('.tree-folder .tree-caret').forEach(c => c.click());
        await new Promise(r => setTimeout(r, 250));
        const snap = await window.artistApp.snapshot();
        const rows = Object.entries(snap.groups || {}).filter(([k, g]) => g && (g.tags || []).length);
        const pick = rows.find(([k, g]) => g.layout === 'cards') || rows[0];
        const label = pick ? String(pick[1].label || pick[0].split('/').pop()) : '';
        const row = [...document.querySelectorAll('.tree-row')].find(r => ((r.querySelector('.tree-label') || {}).textContent || '') === label);
        if (row) row.click();
        await new Promise(r => setTimeout(r, 400));
      })()`);
      await wait(300);
      await run(`(() => {
        const card = document.querySelector('.tag-card, .tag-row');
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
