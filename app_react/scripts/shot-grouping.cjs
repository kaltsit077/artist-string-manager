// 截图：分组树的「本级 / 含子」计数 + 删除文件夹的三选弹窗。
// 用法：node scripts/shot-grouping.cjs
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const APP = path.join(ROOT, 'app_react');
const DATA = path.join(APP, '.tmp-grouping');
const OUT = path.join(ROOT, 'docs', 'screenshots');
const PORT = 9348;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const tag = (text, extra = {}) => ({
  text, weight: 1, link: '', display_name: '', labels: [], note: '', uses: 0, favorite: false, folder: '', ...extra
});

function seed() {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(path.join(DATA, 'images'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'sections.json'), JSON.stringify([{ key: '画师', label: '画师' }], null, 2));
  const make = (texts) => texts.map(text => tag(text));
  fs.writeFileSync(path.join(DATA, 'artist_group_tags.json'), JSON.stringify({
    '画师': { prefix: '', suffix: '', sort_mode: 'asc', dir: 'huashi', section: '画师', tags: make(['base_a', 'base_b']) },
    '画师/2D': { prefix: '', suffix: '', sort_mode: 'asc', dir: 'huashi_2d', parent: '画师', label: '2D', tags: make(['flat_color', 'cel_shading', 'lineart']) },
    '画师/2D/氛围感': { prefix: '', suffix: '', sort_mode: 'asc', dir: 'huashi_2d_fw', parent: '画师/2D', label: '氛围感', tags: make(['cinematic', 'backlight', 'dust']) },
    '画师/插画': { prefix: '', suffix: '', sort_mode: 'asc', dir: 'huashi_ch', parent: '画师', label: '插画', tags: make(['illustration']) }
  }, null, 2));
}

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
    } catch { /* 未就绪 */ }
    await sleep(400);
  }
  throw new Error('CDP 端口未就绪');
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let id = 0;
    const pending = new Map();
    ws.addEventListener('open', () => resolve({ send }));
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
  seed();
  fs.mkdirSync(OUT, { recursive: true });

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  env.ARTIST_DATA_DIR = DATA;

  const child = spawn(bin, [`--user-data-dir=${path.join(DATA, 'ud')}`, APP, `--remote-debugging-port=${PORT}`], {
    cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stderr.on('data', d => process.stderr.write(`[app] ${d}`));

  try {
    const page = await waitTarget();
    const cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(1800);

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

    await shot('tree-counts');

    await run(`(() => {
      const row = [...document.querySelectorAll('.tree-row')].find(el => (el.querySelector('.tree-label')?.textContent || '').trim() === '2D');
      if (row) row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 320, clientY: 300 }));
      return Boolean(row);
    })()`);
    await sleep(300);
    const opened = await run(`(() => {
      const b = [...document.querySelectorAll('.ctx-item')].find(el => (el.textContent || '').includes('删除文件夹'));
      if (!b) return false;
      b.click();
      return true;
    })()`);
    if (!opened) throw new Error('右键菜单里没有「删除文件夹」');
    let ready = false;
    for (let i = 0; i < 20 && !ready; i++) {
      ready = await run(`Boolean(document.querySelector('.confirm-box'))`);
      if (!ready) await sleep(150);
    }
    if (!ready) throw new Error('确认弹窗未出现');
    await sleep(300);
    await shot('delete-folder-choice');
  } finally {
    child.kill('SIGKILL');
    await sleep(400);
    fs.rmSync(DATA, { recursive: true, force: true });
  }
}

main().catch(e => { console.error(e); process.exit(1); });
