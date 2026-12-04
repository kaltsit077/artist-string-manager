// 新版界面截图（CDP 通道，比 capturePage 稳定：不受 GPU/窗口遮挡影响）。
// 用法：node scripts/shot-new.cjs [数据目录]
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const APP = path.join(ROOT, 'app_react');
const OUT = path.join(ROOT, 'docs', 'screenshots');
const PORT = 9334;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function findElectron() {
  return [
    path.join(APP, 'node_modules', 'electron', 'dist', 'electron.exe'),
    path.join(ROOT, 'app_electron', 'node_modules', 'electron', 'dist', 'electron.exe')
  ].find(p => fs.existsSync(p)) || '';
}

async function waitTarget(timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find(t => t.type === 'page' && /index\.html/.test(t.url));
      if (page) return page;
    } catch { /* 端口未就绪 */ }
    await sleep(400);
  }
  throw new Error('CDP 端口未就绪');
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => resolve({ send, close: () => ws.close() }));
    ws.addEventListener('error', () => reject(new Error('WebSocket 连接失败')));
    ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (!msg.id || !pending.has(msg.id)) return;
      const { ok, bad } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? bad(new Error(msg.error.message)) : ok(msg.result);
    });
    function send(method, params = {}) {
      const mid = ++id;
      return new Promise((ok, bad) => {
        pending.set(mid, { ok, bad });
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
    }
  });
}

async function main() {
  const bin = findElectron();
  if (!bin) throw new Error('找不到 electron 二进制');
  fs.mkdirSync(OUT, { recursive: true });

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  if (process.argv[2]) env.ARTIST_DATA_DIR = path.resolve(process.argv[2]);

  const child = spawn(bin, [APP, `--remote-debugging-port=${PORT}`], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', d => process.stderr.write(`[app] ${d}`));

  try {
    const page = await waitTarget();
    const cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(1600);

    const run = async expr => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate failed');
      return r.result?.value;
    };
    const shot = async name => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
      console.log('shot', name);
    };
    const tab = label => run(`(() => {
      const b = [...document.querySelectorAll('.tab')].find(x => (x.textContent || '').trim() === ${JSON.stringify(label)});
      if (b) b.click();
      return Boolean(b);
    })()`);

    for (const [label, name] of [['词库', 'library'], ['生图', 'gen'], ['导入', 'import'], ['词典', 'dict']]) {
      await tab(label);
      await sleep(label === '词典' ? 1600 : 800);
      await shot(name);
    }

    // 组合抽屉
    await tab('词库');
    await sleep(600);
    await run(`(() => { const b = document.querySelector('.combo-trigger'); if (b) b.click(); return Boolean(b); })()`);
    await sleep(800);
    await shot('combo');

    // 紧凑视图（同一份数据下的另一种密度）
    await run(`(() => { const b = document.querySelector('.combo-trigger'); if (b) b.click(); return Boolean(b); })()`);
    await sleep(500);
    await run(`(() => {
      const b = [...document.querySelectorAll('.mode-toggle button')].find(x => (x.textContent || '').trim() === '紧凑');
      if (b) b.click();
      return Boolean(b);
    })()`);
    await sleep(700);
    await shot('library-compact');
    await run(`(() => {
      const b = [...document.querySelectorAll('.mode-toggle button')].find(x => (x.textContent || '').trim() === '卡片');
      if (b) b.click();
      return Boolean(b);
    })()`);
    await sleep(500);

    // 粘贴匹配
    await run(`(async () => {
      await window.artistApp.copy('masterpiece, best quality, 1girl, solo, long hair, blue eyes, looking at viewer, artist:foo_bar, blue_archive, halo, smile, outdoors, 1.2::cinematic lighting::');
      return true;
    })()`);
    await tab('词库');
    await sleep(500);
    await run(`(() => {
      const b = [...document.querySelectorAll('.library-toolbar button')].find(x => (x.textContent || '').trim() === '导入提示词');
      if (b) b.click();
      return Boolean(b);
    })()`);
    await sleep(900);
    await run(`(() => {
      const b = [...document.querySelectorAll('.modal-foot button')].find(x => (x.textContent || '').trim() === '粘贴并匹配');
      if (b) b.click();
      return Boolean(b);
    })()`);
    await sleep(1500);
    await shot('paste-match');

    // 目录树空白右键：新建顶级分组 / 在当前分组下新建子分组
    await tab('词库');
    await sleep(700);
    await run(`(() => {
      document.querySelectorAll('.modal-mask').forEach(m => m.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
      const tree = document.querySelector('.tree');
      if (!tree) return false;
      const box = tree.getBoundingClientRect();
      tree.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 30, clientY: box.bottom - 24 }));
      return true;
    })()`);
    await sleep(400);
    await shot('tree-menu');

    // 导入弹窗：可搜索的目标分组下拉（当前分组自动决定处理方式）
    await run(`(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return true; })()`);
    await tab('词库');
    await sleep(500);
    await run(`(() => {
      document.querySelectorAll('.tree-folder .tree-caret').forEach(c => c.click());
      const row = [...document.querySelectorAll('.tree-row')].find(r => (r.querySelector('.tree-label') || {}).textContent === '画质');
      if (row) row.click();
      return Boolean(row);
    })()`);
    await sleep(300);
    await run(`(() => {
      const b = [...document.querySelectorAll('.library-toolbar button')].find(x => (x.textContent || '').trim() === '导入提示词');
      if (b) b.click();
      return Boolean(b);
    })()`);
    await sleep(700);
    await run(`(() => { const t = document.querySelector('.import-grid .ss-trigger'); if (t) t.click(); return Boolean(t); })()`);
    await sleep(300);
    await run(`(() => {
      const box = document.querySelector('.ss-search');
      if (!box) return false;
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(box, '画');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    await sleep(300);
    await shot('group-search');

    cdp.close();
  } finally {
    child.kill('SIGKILL');
    await sleep(400);
  }
}

main().catch(e => { console.error(e); process.exitCode = 1; });
