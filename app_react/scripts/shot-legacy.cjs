// 对旧版（app_electron）做真实界面截图，用于新版视觉对齐。
// 走 Electron 官方 remote-debugging-port + CDP，不修改旧版任何代码。
// 用法：node scripts/shot-legacy.cjs [输出目录]
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const LEGACY = path.join(ROOT, 'app_electron');
const OUT = process.argv[2] || path.join(ROOT, 'docs', 'screenshots', 'legacy');
const PORT = 9333;

function findElectron() {
  const candidates = [
    path.join(LEGACY, 'node_modules', 'electron', 'dist', 'electron.exe'),
    path.join(ROOT, 'app_react', 'node_modules', 'electron', 'dist', 'electron.exe'),
    path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe')
  ];
  return candidates.find(p => fs.existsSync(p)) || '';
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitTargets(timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find(t => t.type === 'page' && /index\.html/.test(t.url));
      if (page) return page;
    } catch { /* 端口还没起来 */ }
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
    ws.addEventListener('error', e => reject(new Error('WebSocket 失败')));
    ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) {
        const { resolve: ok, reject: bad } = pending.get(msg.id);
        pending.delete(msg.id);
        msg.error ? bad(new Error(msg.error.message)) : ok(msg.result);
      }
    });
    function send(method, params = {}) {
      const mid = ++id;
      return new Promise((ok, bad) => {
        pending.set(mid, { resolve: ok, reject: bad });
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
  delete env.ELECTRON_ENABLE_LOGGING;

  const child = spawn(bin, [LEGACY, `--remote-debugging-port=${PORT}`], {
    cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe']
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', d => process.stderr.write(`[legacy] ${d}`));

  try {
    const page = await waitTargets();
    const cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440, height: 900, deviceScaleFactor: 1, mobile: false
    });
    await sleep(1500);

    const shot = async (name) => {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(OUT, `${name}.png`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      console.log(`saved ${path.relative(ROOT, file)}`);
    };
    const run = async (expr) => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      return r.result?.value;
    };

    // 1) 词库主界面（默认就带右侧组合面板）
    await shot('01-library');

    // 2) 组合面板展开状态 + 塞几条示例词条，看真实列表样式
    await run(`(() => {
      const names = Object.keys(state.groups).filter(g => g !== '整合串' && (state.groups[g].tags || []).length);
      state.items = [];
      for (const g of names.slice(0, 4)) {
        const tags = state.groups[g].tags.filter(t => t.text && !/^<.*>$/.test(t.text)).slice(0, 3);
        for (const t of tags) state.items.push({ group: g, tag: t });
      }
      if (typeof setComboCollapsed === 'function') setComboCollapsed(false);
      renderCombo();
      return state.items.length;
    })()`);
    await sleep(600);
    await shot('02-combo-panel');

    // 3) 粘贴匹配面板（旧版最核心的一次性流程）
    await run(`(async () => {
      const sample = 'masterpiece, best quality, 1girl, solo, long hair, blue eyes, looking at viewer, ' +
        'artist:foo_bar, artist:baz_qux, blue_archive, halo, smile, outdoors, night, 1.2::cinematic lighting::';
      await openPasteMatch({ raw: sample, mode: 'merge', target: state.current || '' });
      return document.querySelector('#modal')?.open === true;
    })()`);
    await sleep(900);
    await shot('03-paste-match');
    await run(`(() => { const d = document.querySelector('#modal'); if (d?.open) d.close(); return true; })()`);
    await sleep(400);

    // 4) 生图页
    await run(`(() => { document.querySelector('[data-module="generate"]').click(); return true; })()`);
    await sleep(700);
    await shot('04-generate');
    await run(`(() => { document.querySelector('[data-module="library"]').click(); return true; })()`);
    await sleep(500);

    // 5) 词条右键菜单（含「搜索该画师的作品」）
    await run(`(() => {
      const card = document.querySelector('.tag-card');
      if (!card) return 'no-card';
      const r = card.getBoundingClientRect();
      card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: r.left + 40, clientY: r.top + 20 }));
      return 'ok';
    })()`);
    await sleep(500);
    await shot('05-tag-menu');

    cdp.close();
  } finally {
    child.kill('SIGKILL');
    await sleep(400);
  }
}

main().catch(e => { console.error(e); process.exitCode = 1; });
