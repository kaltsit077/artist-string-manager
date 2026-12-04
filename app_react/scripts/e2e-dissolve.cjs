// 端到端核对「删除文件夹」的两条路径：只删壳（内容上浮）/ 连内容一起删，以及撤回。
// 用法：node scripts/e2e-dissolve.cjs
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const APP = path.join(ROOT, 'app_react');
const DATA = path.join(APP, '.tmp-dissolve');
const PORT = 9347;
const sleep = ms => new Promise(r => setTimeout(r, ms));

const tag = (text, extra = {}) => ({
  text, weight: 1, link: '', display_name: '', labels: [], note: '', uses: 0, favorite: false, folder: '', ...extra
});

function seed() {
  fs.rmSync(DATA, { recursive: true, force: true });
  fs.mkdirSync(path.join(DATA, 'images', 'fuzu', 'base'), { recursive: true });
  fs.mkdirSync(path.join(DATA, 'images', 'zizu', 'keep'), { recursive: true });
  fs.writeFileSync(path.join(DATA, 'images', 'fuzu', 'base', '1.png'), 'a');
  fs.writeFileSync(path.join(DATA, 'images', 'zizu', 'keep', '2.png'), 'b');
  fs.writeFileSync(path.join(DATA, 'sections.json'), JSON.stringify([{ key: '测试目录', label: '测试目录' }], null, 2));
  fs.writeFileSync(path.join(DATA, 'artist_group_tags.json'), JSON.stringify({
    '父组': {
      prefix: '', suffix: '', sort_mode: 'asc', dir: 'fuzu', section: '测试目录',
      tags: [tag('base', { folder: 'images/fuzu/base', preview_file: '1.png', note: '父级说明' })]
    },
    '父组/子组': {
      prefix: '', suffix: '', sort_mode: 'asc', dir: 'zizu', parent: '父组', label: '子组',
      tags: [tag('keep', { folder: 'images/zizu/keep', preview_file: '2.png' }), tag('base', { note: '子级说明' })]
    }
  }, null, 2));
}

const read = () => JSON.parse(fs.readFileSync(path.join(DATA, 'artist_group_tags.json'), 'utf8'));
const dirHasPng = rel => {
  const abs = path.join(DATA, rel);
  return fs.existsSync(abs) && fs.readdirSync(abs).some(name => name.endsWith('.png'));
};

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

let passed = 0, failed = 0;
const check = (name, ok, detail = '') => {
  if (ok) { passed++; console.log(`  PASS ${name}`); }
  else { failed++; console.log(`  FAIL ${name}${detail ? `\n    ${detail}` : ''}`); }
};

async function main() {
  const bin = findElectron();
  if (!bin) throw new Error('找不到 electron 二进制');
  seed();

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
    await cdp.send('Runtime.enable');
    await sleep(1800);

    const run = async expr => {
      const r = await cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.text || 'evaluate failed');
      return r.result?.value;
    };
    const clickRowMenu = async (label, itemText) => {
      await run(`(() => {
        const row = [...document.querySelectorAll('.tree-row')].find(el => {
          const t = el.querySelector('.tree-label');
          return t && t.textContent.trim() === ${JSON.stringify(label)};
        });
        if (!row) return false;
        row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 320, clientY: 240 }));
        return true;
      })()`);
      await sleep(260);
      const hit = await run(`(() => {
        const b = [...document.querySelectorAll('.ctx-item')].find(el => (el.textContent || '').includes(${JSON.stringify(itemText)}));
        if (!b) return false;
        b.click();
        return true;
      })()`);
      await sleep(260);
      return hit;
    };
    const clickConfirm = async actionLabel => {
      const hit = await run(`(() => {
        const b = [...document.querySelectorAll('.confirm-foot button')].find(el => (el.textContent || '').trim() === ${JSON.stringify(actionLabel)});
        if (!b) return false;
        b.click();
        return true;
      })()`);
      await sleep(900);
      return hit;
    };
    const clickUndo = async () => {
      const hit = await run(`(() => {
        const b = [...document.querySelectorAll('button')].find(el => (el.textContent || '').includes('撤回'));
        if (!b) return false;
        b.click();
        return true;
      })()`);
      await sleep(1100);
      return hit;
    };

    // 计数：父组本级 1、含子 3
    const counts = await run(`(() => {
      const row = [...document.querySelectorAll('.tree-row')].find(el => (el.querySelector('.tree-label')?.textContent || '').trim() === '父组');
      return row ? row.querySelector('.tree-count')?.textContent.replace(/\\s+/g, ' ').trim() : '';
    })()`);
    check('父文件夹显示「本级 / 含子」', counts === '1 / 3', `实际 ${JSON.stringify(counts)}`);

    // 场景 1：只删文件夹
    check('右键菜单能打开', await clickRowMenu('子组', '删除文件夹'));
    check('确认框给两个动作', await clickConfirm('只删文件夹'));

    const afterShell = read();
    const parentTags = afterShell['父组']?.tags || [];
    check('子文件夹已消失', !afterShell['父组/子组']);
    check('内容上浮到父级（2 条，同名合并）', parentTags.length === 2, JSON.stringify(parentTags.map(t => t.text)));
    check('同名保留父级那条（说明未被覆盖）', parentTags.find(t => t.text === 'base')?.note === '父级说明');
    const keep = parentTags.find(t => t.text === 'keep');
    check('上浮词条图片已搬到父级目录', Boolean(keep?.folder) && keep.folder.startsWith('images/fuzu/'), keep?.folder || '');
    check('搬移后图片真实存在', dirHasPng(keep?.folder || ''));

    // 撤回
    check('撤回按钮可用', await clickUndo());
    const restored = read();
    check('撤回后子文件夹恢复', Boolean(restored['父组/子组']));
    check('撤回后父级回到 1 条', (restored['父组']?.tags || []).length === 1);
    const backKeep = (restored['父组/子组']?.tags || []).find(t => t.text === 'keep');
    check('撤回后图片回到子文件夹', dirHasPng(backKeep?.folder || ''), backKeep?.folder || '');

    // 场景 2：连内容一起删
    check('右键菜单能打开（第二次）', await clickRowMenu('子组', '删除文件夹'));
    check('确认框给两个动作（第二次）', await clickConfirm('连内容一起删'));
    const afterPurge = read();
    check('删内容后子文件夹消失', !afterPurge['父组/子组']);
    check('删内容后父级不受影响', (afterPurge['父组']?.tags || []).length === 1);
    check('子文件夹图片已离开原位', !dirHasPng('images/zizu/keep'), 'images/zizu/keep');

    check('撤回按钮可用（第二次）', await clickUndo());
    const restored2 = read();
    const back2 = (restored2['父组/子组']?.tags || []).find(t => t.text === 'keep');
    check('删内容后撤回：文件夹与图片都回来', Boolean(restored2['父组/子组']) && dirHasPng(back2?.folder || ''));
  } finally {
    child.kill('SIGKILL');
    await sleep(400);
    fs.rmSync(DATA, { recursive: true, force: true });
  }

  console.log(`\nE2E: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
