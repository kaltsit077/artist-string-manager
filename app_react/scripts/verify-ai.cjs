#!/usr/bin/env node
// AI 模块（阶段 1）的确定性单测：存储、密钥信封、URL/错误归类、JSON 请求。
// 不启动 Electron、不联网、不碰真实 data/：临时目录用完即删。
// 装载方式沿用 verify-quick.cjs 的「transpile 后在内存里执行」，额外支持相对导入（ai 模块之间互相引用）。
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ts = require('typescript');

const root = path.join(__dirname, '..');

function createLoader() {
  const cache = new Map();
  function resolveSpec(fromDir, spec) {
    if (!spec.startsWith('.')) return null;
    const abs = path.resolve(fromDir, spec);
    const candidates = [abs, `${abs}.ts`, path.join(abs, 'index.ts'), `${abs}.js`];
    return candidates.find(candidate => fs.existsSync(candidate) && fs.statSync(candidate).isFile()) || null;
  }
  function load(filePath) {
    if (cache.has(filePath)) return cache.get(filePath).exports;
    const source = fs.readFileSync(filePath, 'utf8');
    const js = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    }).outputText;
    const mod = { exports: {} };
    cache.set(filePath, mod);
    const localRequire = (spec) => {
      const target = resolveSpec(path.dirname(filePath), spec);
      return target ? load(target) : require(spec);
    };
    new Function('exports', 'require', 'module', '__filename', '__dirname', js)(
      mod.exports, localRequire, mod, filePath, path.dirname(filePath)
    );
    return mod.exports;
  }
  return (spec) => load(path.resolve(root, spec));
}

const loadModule = createLoader();
const store = loadModule('electron/lib/ai/store.ts');
const secrets = loadModule('electron/lib/ai/secrets.ts');
const providers = loadModule('electron/lib/ai/providers.ts');
const http = loadModule('electron/lib/ai/http.ts');
const sse = loadModule('electron/lib/ai/sse.ts');
const turn = loadModule('electron/lib/ai/turn.ts');
const tokens = loadModule('electron/lib/ai/tokens.ts');
const sessions = loadModule('electron/lib/ai/sessions.ts');
const context = loadModule('electron/lib/ai/context.ts');
const presets = loadModule('electron/lib/ai/presets.ts');
const vision = loadModule('electron/lib/ai/vision.ts');
const compiled = loadModule('src/lib/compiled.ts');
const proposals = loadModule('electron/lib/ai/proposals.ts');
const tools = loadModule('electron/lib/ai/tools.ts');
const approval = loadModule('electron/lib/ai/approval.ts');
const proposalReexport = loadModule('src/lib/proposal.ts');

let pass = 0;
let fail = 0;
const check = (name, fn) => {
  try { fn(); pass++; console.log(`  PASS ${name}`); }
  catch (error) { fail++; console.log(`  FAIL ${name}\n    ${String(error && error.message).split('\n')[0]}`); }
};
const checkAsync = async (name, fn) => {
  try { await fn(); pass++; console.log(`  PASS ${name}`); }
  catch (error) { fail++; console.log(`  FAIL ${name}\n    ${String(error && error.message).split('\n')[0]}`); }
};

// ---------- S1.1 存储底座 ----------
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'artist-ai-'));

check('空目录读 providers.json 得到版本化兜底结构', () => {
  const s = store.createAiStore(tmpRoot);
  const result = s.readVersioned('providers.json', store.AI_DATA_VERSION, store.emptyProviders);
  assert.equal(result.corrupt, false);
  assert.equal(result.data.version, 1);
  assert.deepEqual(result.data.providers, []);
  assert.deepEqual(result.data.routes, { chat: '' });
});

check('写入是原子的：磁盘上有文件，且不残留 .tmp', () => {
  const s = store.createAiStore(tmpRoot);
  s.write('providers.json', { ...store.emptyProviders(), providers: [{ id: 'p1' }] });
  const target = s.file('providers.json');
  assert.ok(fs.existsSync(target));
  const leftovers = fs.readdirSync(s.dir).filter(name => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
  assert.equal(s.read('providers.json', null).data.providers[0].id, 'p1');
});

check('写前备份按天只留一份', () => {
  const s = store.createAiStore(tmpRoot);
  s.write('providers.json', { ...store.emptyProviders(), providers: [] });
  s.write('providers.json', { ...store.emptyProviders(), providers: [] });
  const backups = fs.readdirSync(path.join(tmpRoot, '.backups', 'ai'))
    .filter(name => name.startsWith('providers.json.before-save-'));
  assert.equal(backups.length, 1);
});

check('损坏文件不覆盖：原文件保留、另存 .corrupt 备份、读到兜底结构', () => {
  const s = store.createAiStore(tmpRoot);
  fs.writeFileSync(s.file('broken.json'), '{ not json', 'utf8');
  const result = s.read('broken.json', { version: 1, ok: false });
  assert.equal(result.corrupt, true);
  assert.equal(result.data.ok, false);
  assert.equal(fs.readFileSync(s.file('broken.json'), 'utf8'), '{ not json');
  const backups = fs.readdirSync(path.join(tmpRoot, '.backups', 'ai'))
    .filter(name => name.startsWith('broken.json.corrupt-'));
  assert.equal(backups.length, 1);
  assert.ok(result.message.includes('broken.json'));
});

check('数据版本不一致：不静默迁移，备份原文件并返回兜底', () => {
  const s = store.createAiStore(tmpRoot);
  fs.writeFileSync(s.file('old.json'), JSON.stringify({ version: 99, providers: [{ id: 'ghost' }] }), 'utf8');
  const result = s.readVersioned('old.json', 1, () => ({ version: 1, providers: [] }));
  assert.deepEqual(result.data.providers, []);
  assert.ok(result.message.includes('99'));
  assert.ok(fs.readdirSync(path.join(tmpRoot, '.backups', 'ai')).some(name => name.startsWith('old.json.corrupt-')));
});

check('子目录列表只认 .json 且不带扩展名', () => {
  const s = store.createAiStore(tmpRoot);
  const dir = s.subdir('sessions');
  fs.writeFileSync(path.join(dir, 'a.json'), '{}');
  fs.writeFileSync(path.join(dir, 'b.tmp'), 'x');
  fs.writeFileSync(path.join(dir, '.hidden.json'), '{}');
  assert.deepEqual(s.list('sessions'), ['a']);
});

// ---------- S1.2 密钥信封 ----------
const fakeStorage = (() => {
  const box = {
    data: new Map(),
    seq: 0,
    isEncryptionAvailable: () => true,
    encryptString(text) {
      box.seq += 1;
      const cipher = `enc:${box.seq}`;
      box.data.set(cipher, text);
      return Buffer.from(cipher, 'utf8');
    },
    decryptString(buffer) {
      const cipher = buffer.toString('utf8');
      if (!box.data.has(cipher)) throw new Error('bad cipher');
      return box.data.get(cipher);
    }
  };
  return box;
})();

check('密钥不可用时加密抛错且不返回明文', () => {
  const box = secrets.createSecretBox(null);
  assert.equal(box.available(), false);
  assert.throws(() => box.encrypt('sk-secret'), (error) => error.message === secrets.SAFE_STORAGE_UNAVAILABLE);
  assert.equal(box.decrypt('anything'), '');
});

check('密钥信封可往返，且密文不含明文', () => {
  const box = secrets.createSecretBox(fakeStorage);
  const cipher = box.encrypt('sk-abcdefgh-1234');
  assert.ok(cipher.length > 0);
  assert.ok(!cipher.includes('sk-abcdefgh'));
  assert.equal(box.decrypt(cipher), 'sk-abcdefgh-1234');
  assert.equal(box.decrypt('not-a-cipher'), '');
});

check('尾号与掩码只暴露 4 位', () => {
  assert.equal(secrets.keyTail('sk-abcdefgh-1234'), '1234');
  assert.equal(secrets.keyTail('ab'), 'ab');
  assert.equal(secrets.keyTail(''), '');
  assert.equal(secrets.maskKey('sk-abcdefgh-1234'), '••••1234');
  assert.equal(secrets.maskKey(''), '');
});

// ---------- S1.3 URL 与错误归类 ----------
check('Base URL 归一化：补协议、去尾斜杠、保留路径前缀', () => {
  assert.equal(providers.normalizeBaseUrl('api.openai.com/v1/'), 'https://api.openai.com/v1');
  assert.equal(providers.normalizeBaseUrl('  http://127.0.0.1:1234/v1  '), 'http://127.0.0.1:1234/v1');
  assert.equal(providers.normalizeBaseUrl(''), '');
});

check('接口地址不重复 /v1/v1', () => {
  assert.equal(providers.apiUrl('https://api.openai.com/v1', 'models'), 'https://api.openai.com/v1/models');
  assert.equal(providers.apiUrl('https://api.deepseek.com', 'models'), 'https://api.deepseek.com/models');
  assert.equal(providers.apiUrl('https://gw.example.com/v1', '/v1/chat/completions'), 'https://gw.example.com/v1/chat/completions');
  assert.equal(providers.apiUrl('https://gw.example.com/v1/models', 'models'), 'https://gw.example.com/v1/models');
});

check('错误按 code 归类，不靠文案', () => {
  const cases = [
    [{ status: 401 }, 'auth'],
    [{ status: 403 }, 'auth'],
    [{ status: 404 }, 'not_found'],
    [{ status: 400 }, 'bad_request'],
    [{ status: 429 }, 'rate_limit'],
    [{ status: 503 }, 'provider'],
    [{ code: 'ENOTFOUND' }, 'network'],
    [{ code: 'CERT_HAS_EXPIRED' }, 'network'],
    [{ errorName: 'AbortError' }, 'cancelled'],
    [{ message: 'boom' }, 'unknown']
  ];
  for (const [input, expected] of cases) {
    assert.equal(providers.classifyFailure(input).code, expected, JSON.stringify(input));
  }
});

check('错误文案里抹掉密钥与 sk- 前缀', () => {
  const secret = 'sk-live-ABCDEFGH12345678';
  const result = providers.classifyFailure({
    status: 401,
    body: JSON.stringify({ error: { message: `Incorrect API key provided: ${secret}` } }),
    secret
  });
  assert.ok(!result.message.includes(secret));
  assert.ok(result.message.includes('401'));
  assert.equal(providers.scrubSecrets('Bearer abcdefghijklmnop'), 'Bearer ***');
});

check('模型清单解析兼容三种形状并去重', () => {
  assert.deepEqual(providers.parseModelIds({ data: [{ id: 'a' }, { id: 'b' }, { id: 'a' }] }), ['a', 'b']);
  assert.deepEqual(providers.parseModelIds({ models: [{ name: 'models/gemini-x' }] }), ['gemini-x']);
  assert.deepEqual(providers.parseModelIds(['x', 'y']), ['x', 'y']);
  assert.deepEqual(providers.parseModelIds({ nope: true }), []);
});

check('服务商归一化：缺 Base URL / 未实现协议都要拒绝', () => {
  const missing = providers.normalizeProvider({ name: 'x' });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'invalid_input');

  const anthropic = providers.normalizeProvider({ name: 'x', baseUrl: 'https://api.anthropic.com', protocol: 'anthropic-messages' });
  assert.equal(anthropic.ok, false);

  const ok = providers.normalizeProvider({ name: '  ', baseUrl: 'api.deepseek.com', protocol: 'nope' });
  assert.equal(ok.ok, true);
  assert.equal(ok.provider.protocol, 'openai-compatible');
  assert.equal(ok.provider.name, '服务商 1');
  assert.equal(ok.provider.baseUrl, 'https://api.deepseek.com');
});

check('改名字不会丢密文：同 id 沿用上一版 keyCipher 与 lastTest', () => {
  const previous = {
    id: 'pv-1', name: '旧名字', protocol: 'openai-compatible', baseUrl: 'https://a.com',
    keyCipher: 'enc:9', enabled: true, lastTest: { at: 'x', ok: true, code: 'ok', message: '之前成功过' }
  };
  const result = providers.normalizeProvider(
    { id: 'pv-1', name: '新名字', baseUrl: 'https://a.com' },
    { previous, existingIds: ['pv-1'] }
  );
  assert.equal(result.ok, true);
  assert.equal(result.provider.keyCipher, 'enc:9');
  assert.equal(result.provider.lastTest.message, '之前成功过');
});

check('渲染层视图不含密文字段', () => {
  const view = providers.toProviderView({
    id: 'pv-2', name: 'n', protocol: 'openai-compatible', baseUrl: 'https://a.com',
    keyCipher: 'enc:1', enabled: true, lastTest: null
  }, 'sk-tail-9999');
  assert.equal('keyCipher' in view, false);
  assert.equal(view.hasKey, true);
  assert.equal(view.keyTail, '9999');
});

// ---------- S1.4 模型与路由 ----------
check('模型归一化：provider 必须存在、Model ID 必填', () => {
  const noProvider = providers.normalizeModel({ modelId: 'm' }, { providerIds: [] });
  assert.equal(noProvider.ok, false);
  assert.equal(noProvider.code, 'invalid_input');

  const noModelId = providers.normalizeModel({ providerId: 'pv-1' }, { providerIds: ['pv-1'] });
  assert.equal(noModelId.ok, false);
});

check('模型归一化：不填数值时给保守默认，超界钳制', () => {
  const result = providers.normalizeModel({ providerId: 'pv-1', modelId: 'deepseek-chat' }, { providerIds: ['pv-1'] });
  assert.equal(result.ok, true);
  assert.equal(result.model.contextWindow, providers.DEFAULT_CONTEXT_WINDOW);
  assert.equal(result.model.maxOutputTokens, providers.DEFAULT_MAX_OUTPUT);
  assert.equal(result.model.displayName, 'deepseek-chat');
  assert.equal(result.model.caps.vision, false, '未声明能力时不能假装能看图');
  assert.equal(result.model.capsSource, 'manual');

  const clamped = providers.normalizeModel({
    providerId: 'pv-1', modelId: 'x', contextWindow: 999, maxOutputTokens: 10 ** 9,
    params: { temperature: 9, topP: -1, reasoningEffort: 'ultra' }
  }, { providerIds: ['pv-1'] });
  assert.equal(clamped.model.contextWindow, 1_000);
  assert.equal(clamped.model.maxOutputTokens, 1_000, '输出上限不能超过上下文窗口');
  assert.equal(clamped.model.params.temperature, 2);
  assert.equal(clamped.model.params.topP, 0);
  assert.equal(clamped.model.params.reasoningEffort, null);
});

check('模型归一化：用户手标能力覆盖默认值，capsSource 记为 manual', () => {
  const result = providers.normalizeModel({
    providerId: 'pv-1', modelId: 'gpt-vision', caps: { vision: true, reasoning: true }
  }, { providerIds: ['pv-1'] });
  assert.equal(result.model.caps.vision, true);
  assert.equal(result.model.caps.reasoning, true);
  assert.equal(result.model.capsSource, 'manual');
});

check('删服务商时连带清掉模型与悬空路由', () => {
  const file = {
    models: [
      { id: 'md-1', providerId: 'pv-1' },
      { id: 'md-2', providerId: 'pv-2' }
    ],
    routes: { chat: 'md-1' }
  };
  providers.pruneModels(file, 'pv-1');
  assert.deepEqual(file.models.map(model => model.id), ['md-2']);
  assert.deepEqual(file.routes, { chat: '' }, '默认路由不能指回已删除的模型');
});

// ---------- S1.3 HTTP 封装 ----------
const jsonFetcher = (status, body) => async () => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
});

(async () => {
  await checkAsync('2xx 返回解析后的 JSON', async () => {
    const result = await http.requestJson({ fetcher: jsonFetcher(200, { data: [{ id: 'm' }] }), url: 'https://a.com/models' });
    assert.equal(result.ok, true);
    assert.equal(result.code, 'ok');
    assert.equal(result.data.data[0].id, 'm');
  });

  await checkAsync('4xx 带上归类与状态码', async () => {
    const result = await http.requestJson({
      fetcher: jsonFetcher(401, { error: { message: 'bad key' } }), url: 'https://a.com/models'
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
    assert.equal(result.code, 'auth');
    assert.ok(result.message.includes('bad key'));
  });

  await checkAsync('网络错误归类为 network', async () => {
    const result = await http.requestJson({
      fetcher: async () => { const error = new Error('getaddrinfo ENOTFOUND'); error.code = 'ENOTFOUND'; throw error; },
      url: 'https://nope.invalid/models'
    });
    assert.equal(result.code, 'network');
    assert.equal(result.timedOut, false);
  });

  await checkAsync('调用方取消：code=cancelled 且 aborted=true', async () => {
    const controller = new AbortController();
    const pending = (url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('aborted'); error.name = 'AbortError'; reject(error);
      });
    });
    setTimeout(() => controller.abort(), 10);
    const result = await http.requestJson({ fetcher: pending, url: 'https://a.com/slow', signal: controller.signal });
    assert.equal(result.code, 'cancelled');
    assert.equal(result.aborted, true);
    assert.equal(result.timedOut, false);
  });

  await checkAsync('超时：code=timeout 且 timedOut=true', async () => {
    const pending = (url, init) => new Promise((_, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('aborted'); error.name = 'AbortError'; reject(error);
      });
    });
    const result = await http.requestJson({ fetcher: pending, url: 'https://a.com/hang', timeoutMs: 10 });
    assert.equal(result.code, 'timeout');
    assert.equal(result.timedOut, true);
  });

  // ---------- S1.5 SSE 与流式一轮对话 ----------
  const encoder = new TextEncoder();
  const bodyOf = (chunks) => {
    let index = 0;
    return {
      getReader: () => ({
        read: async () => (index < chunks.length
          ? { done: false, value: encoder.encode(chunks[index++]) }
          : { done: true }),
        cancel: async () => {}
      })
    };
  };
  /** 把一段文本按固定长度切碎，模拟「一个网络块不等于一条消息」。 */
  const splitEvery = (text, size) => text.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) || [];

  check('SSE 跨块切分后输出一致，[DONE] 只触发一次', () => {
    const raw = 'data: {"choices":[{"delta":{"content":"你"}}]}\n\n'
      + 'data: {"choices":[{"delta":{"content":"好"}}]}\n\n'
      + 'data: [DONE]\n\n';
    for (const size of [1, 3, 7, 19, raw.length]) {
      const seen = [];
      let doneCount = 0;
      const parser = sse.createSseParser({ onData: (data) => seen.push(data), onDone: () => { doneCount += 1; } });
      for (const piece of splitEvery(raw, size)) parser.push(piece);
      parser.flush();
      assert.deepEqual(seen.map(item => JSON.parse(item).choices[0].delta.content), ['你', '好'], `块大小 ${size}`);
      assert.equal(doneCount, 1, `块大小 ${size} 时 [DONE] 触发次数`);
    }
  });

  check('SSE 忽略注释行、支持多行 data', () => {
    const seen = [];
    const parser = sse.createSseParser({ onData: (data) => seen.push(data) });
    parser.push(': ping\n\ndata: line1\ndata: line2\n\n');
    assert.deepEqual(seen, ['line1\nline2']);
  });

  check('chunk 解析：正文 / 推理 / usage / 错误', () => {
    assert.equal(sse.parseChatChunk({ choices: [{ delta: { content: 'a' } }] }).text, 'a');
    assert.equal(sse.parseChatChunk({ choices: [{ delta: { reasoning_content: '想' } }] }).reasoning, '想');
    assert.deepEqual(
      sse.parseChatChunk({ choices: [], usage: { prompt_tokens: 12, completion_tokens: 34 } }).usage,
      { input: 12, output: 34 }
    );
    assert.ok(sse.parseChatChunk({ error: { message: 'boom' } }).error.includes('boom'));
    assert.deepEqual(sse.parseChatChunk(null), {});
  });

  check('请求体不发送没填的参数', () => {
    const body = turn.buildChatBody({ modelId: 'm', messages: [{ role: 'user', content: 'hi' }] });
    assert.equal('temperature' in body, false);
    assert.equal('top_p' in body, false);
    assert.equal('max_tokens' in body, false);
    assert.equal(body.stream, true);
    const withParams = turn.buildChatBody({ modelId: 'm', messages: [], temperature: 0.7, topP: 0.9, maxOutputTokens: 800 });
    assert.equal(withParams.temperature, 0.7);
    assert.equal(withParams.top_p, 0.9);
    assert.equal(withParams.max_tokens, 800);
  });

  check('token 估算把中文按整字计、并标 estimated 口径', () => {
    assert.equal(tokens.estimateTokens(''), 0);
    assert.equal(tokens.estimateTokens('abcd'), 1);
    assert.equal(tokens.estimateTokens('你好'), 2);
    assert.ok(tokens.estimateMessages([{ content: 'abcd' }, { content: 'efgh' }]) > 2);
  });

  await checkAsync('流式对话：乱序切块也能拼出完整正文并用服务商 usage', async () => {
    const frames = 'data: {"choices":[{"delta":{"content":"第一段"}}]}\n\n'
      + 'data: {"choices":[{"delta":{"content":"第二段"}}]}\n\n'
      + 'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":9,"completion_tokens":21}}\n\n'
      + 'data: [DONE]\n\n';
    const deltas = [];
    const result = await turn.streamChat({
      fetcher: async () => ({ ok: true, status: 200, text: async () => '', body: bodyOf(splitEvery(frames, 5)) }),
      baseUrl: 'https://a.com/v1', apiKey: 'k', modelId: 'm',
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: (text) => deltas.push(text)
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, '第一段第二段');
    assert.equal(deltas.join(''), '第一段第二段');
    assert.deepEqual(result.usage, { input: 9, output: 21, estimated: false });
  });

  await checkAsync('服务商忽略 stream 直接回 JSON 也能拿到正文', async () => {
    const result = await turn.streamChat({
      fetcher: async () => ({
        ok: true, status: 200, body: null,
        text: async () => JSON.stringify({ choices: [{ message: { content: '整段回答' } }] })
      }),
      baseUrl: 'https://a.com/v1', apiKey: 'k', modelId: 'm', messages: [{ role: 'user', content: 'hi' }]
    });
    assert.equal(result.ok, true);
    assert.equal(result.text, '整段回答');
    assert.equal(result.usage.estimated, true);
  });

  await checkAsync('流里带 error 时按 provider 失败返回，已收到的正文保留', async () => {
    const frames = 'data: {"choices":[{"delta":{"content":"前半"}}]}\n\n'
      + 'data: {"error":{"message":"quota exceeded"}}\n\n';
    const result = await turn.streamChat({
      fetcher: async () => ({ ok: true, status: 200, text: async () => '', body: bodyOf([frames]) }),
      baseUrl: 'https://a.com/v1', apiKey: 'k', modelId: 'm', messages: []
    });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'provider');
    assert.equal(result.text, '前半');
  });

  await checkAsync('HTTP 401 走 auth 归类，不吐正文', async () => {
    const result = await turn.streamChat({
      fetcher: async () => ({ ok: false, status: 401, text: async () => '{"error":{"message":"bad key"}}' }),
      baseUrl: 'https://a.com/v1', apiKey: 'sk-xxxx', modelId: 'm', messages: []
    });
    assert.equal(result.code, 'auth');
    assert.equal(result.text, '');
  });

  await checkAsync('取消：读到一半 abort，返回 cancelled 且保留已到内容', async () => {
    let sent = false;
    const hangingBody = {
      getReader: () => ({
        read: () => {
          if (!sent) { sent = true; return Promise.resolve({ done: false, value: encoder.encode('data: {"choices":[{"delta":{"content":"半"}}]}\n\n') }); }
          return new Promise((_resolve, reject) => {
            controllerRef.signal.addEventListener('abort', () => {
              const error = new Error('aborted'); error.name = 'AbortError'; reject(error);
            });
          });
        },
        cancel: async () => {}
      })
    };
    const controllerRef = new AbortController();
    setTimeout(() => controllerRef.abort(), 20);
    const result = await turn.streamChat({
      fetcher: async () => ({ ok: true, status: 200, text: async () => '', body: hangingBody }),
      baseUrl: 'https://a.com/v1', apiKey: 'k', modelId: 'm', messages: [],
      signal: controllerRef.signal
    });
    assert.equal(result.code, 'cancelled');
    assert.equal(result.aborted, true);
    assert.equal(result.text, '半');
  });

  // ===== S1.9 上下文预算 =====
  check('预算按窗口 60%，非法窗口回落到 128k 口径', () => {
    assert.equal(context.BUDGET_RATIO, 0.6);
    assert.equal(context.budgetLimit(128_000), 76_800);
    assert.equal(context.budgetLimit(32_000), 19_200);
    assert.equal(context.budgetLimit(0), 76_800);
    assert.equal(context.budgetLimit(NaN), 76_800);
  });

  check('用量达到预算 80% 时亮危险标志', () => {
    const small = context.measureBudget([{ content: 'x'.repeat(40) }], 100);
    assert.equal(small.limit, 60);
    assert.equal(small.estimated, true);
    // 40 个 ASCII ≈ 10 token，占 60 的 17%，不该亮
    assert.equal(small.danger, false);
    const big = context.measureBudget([{ content: 'x'.repeat(400) }], 100);
    assert.equal(big.used >= big.limit * context.DANGER_RATIO, true);
    assert.equal(big.danger, true);
    assert.equal(big.percent, 100);
  });

  check('裁剪从最旧的开始丢，至少留最后一条，并报出丢掉的 id', () => {
    const make = (id, text) => ({ id, role: 'user', parts: [{ type: 'text', text }], status: 'complete', createdAt: 'x' });
    const list = [make('m1', 'a'.repeat(200)), make('m2', 'b'.repeat(200)), make('m3', 'c'.repeat(200))];
    const trimmed = context.trimToBudget(list, 100, 0);
    // 窗口 100 → 预算 60 token ≈ 240 ASCII 字符，三条各 50 token，只能留最后一条
    assert.deepEqual(trimmed.kept.map(m => m.id), ['m3']);
    assert.deepEqual(trimmed.droppedIds, ['m1', 'm2']);
    assert.equal(context.trimToBudget([list[0]], 1, 0).kept.length, 1);
  });

  check('给回答预留额度会提前裁掉更多历史', () => {
    const make = (id, text) => ({ id, role: 'user', parts: [{ type: 'text', text }], status: 'complete', createdAt: 'x' });
    // 每条约 15 token + 4 固定开销 = 19；两条 38 落在 60 的预算里，全留。
    const list = [make('m1', 'a'.repeat(60)), make('m2', 'b'.repeat(60))];
    assert.equal(context.trimToBudget(list, 100, 0).kept.length, 2);
    // 预留 40 后目标只剩 20，只能留最后一条。
    assert.equal(context.trimToBudget(list, 100, 40).kept.length, 1);
  });

  check('出错的回答在裁剪阶段就被排除，空正文与 system 不进请求', () => {
    const base = { parts: [{ type: 'text', text: '内容' }], createdAt: 'x' };
    const list = [
      { ...base, id: 'u1', role: 'user', status: 'complete' },
      { ...base, id: 'a1', role: 'assistant', status: 'error' },
      { ...base, id: 'a3', role: 'assistant', status: 'complete' }
    ];
    assert.deepEqual(context.trimToBudget(list, 1e6).kept.map(m => m.id), ['u1', 'a3']);

    const turns = context.toChatTurns([
      { ...base, id: 'u1', role: 'user', status: 'complete' },
      { ...base, id: 'a2', role: 'assistant', status: 'complete', parts: [{ type: 'text', text: '   ' }] },
      { ...base, id: 's1', role: 'system', status: 'complete' }
    ]);
    assert.deepEqual(turns, [{ role: 'user', content: '内容' }]);
    assert.equal(context.toChatTurns([{ ...base, id: 'u1', role: 'user', status: 'complete' }], '你是助手')[0].role, 'system');
  });

  // ===== S1.6 会话持久化 =====
  check('标题取第一句并截断，空内容给「新会话」', () => {
    assert.equal(sessions.createTitle('  第一行\n第二行  '), '第一行 第二行');
    assert.equal(sessions.createTitle(''), '新会话');
    assert.equal(sessions.createTitle('字'.repeat(80)).endsWith('…'), true);
  });

  check('脏会话能被读出来：缺字段补默认值，没 id 的丢掉', () => {
    assert.equal(sessions.normalizeSession(null), null);
    assert.equal(sessions.normalizeSession({ title: '没有 id' }), null);
    const dirty = sessions.normalizeSession({ id: 'cs_x', messages: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }] });
    assert.equal(dirty.id, 'cs_x');
    assert.equal(dirty.status, 'idle');
    assert.equal(dirty.task, 'chat');
    assert.equal(dirty.messages.length, 1);
    assert.equal(dirty.context.estimated, true);
    assert.equal(Array.isArray(dirty.messages[0].parts), true);
  });

  check('崩溃残留：streaming 消息改判 aborted，running 改回 idle', () => {
    const session = sessions.newSession('mdl', '标题');
    session.status = 'running';
    const message = sessions.newMessage('assistant', '半句话');
    session.messages.push(message);
    assert.equal(message.status, 'streaming');
    assert.equal(sessions.markInterrupted(session), true);
    assert.equal(message.status, 'aborted');
    assert.equal(session.status, 'idle');
    assert.equal(sessions.markInterrupted(session), false);
  });

  await checkAsync('会话仓库：建/列/读/删与 repair 落盘', async () => {
    const dir = path.join(tmpRoot, 'repo');
    const repo = sessions.createSessionRepo(store.createAiStore(dir));
    const created = repo.create('mdl-1');
    assert.equal(repo.list().length, 1);
    assert.equal(repo.list()[0].modelId, 'mdl-1');
    assert.equal(repo.get(created.id).id, created.id);
    assert.equal(repo.get('../../etc/passwd'), null);

    created.messages.push(sessions.newMessage('assistant', '写到一半'));
    created.status = 'running';
    repo.save(created);
    assert.equal(repo.repair(), 1);
    const after = repo.get(created.id);
    assert.equal(after.status, 'idle');
    assert.equal(after.messages[0].status, 'aborted');
    assert.equal(repo.repair(), 0);

    assert.equal(repo.remove(created.id), true);
    assert.equal(repo.list().length, 0);
    assert.equal(repo.remove(created.id), false);
  });

  // ===== 阶段 2（P1）：预设拼装 / 视觉 / 内容组装 =====
  check('composeSystemPrompt：硬约束在最前，空 section 不产生空标题', () => {
    const p = presets.SYSTEM_PRESETS.find(item => item.id === 'sys_chat_v1');
    const text = presets.composeSystemPrompt({ task: 'chat', preset: p, vars: {} });
    assert.ok(text.startsWith('【程序约束·不可覆盖】'));
    assert.ok(text.includes('【角色设定】'));
    assert.ok(!text.includes('【角色设定】\n\n'));
  });

  check('composeSystemPrompt：override 覆盖主体但硬约束仍在，maxTags 只对 tags/blocks 生效', () => {
    const base = presets.SYSTEM_PRESETS.find(item => item.id === 'sys_chat_v1');
    const custom = { ...base, override: '你是测试角色。', sections: { role: '不该出现' } };
    const text = presets.composeSystemPrompt({ task: 'chat', preset: custom, vars: {} });
    assert.ok(text.startsWith('【程序约束·不可覆盖】'));
    assert.ok(text.includes('你是测试角色。'));
    assert.ok(!text.includes('不该出现'));
    const tagsText = presets.composeSystemPrompt({ task: 'reverse', preset: null, vars: {} });
    assert.ok(tagsText.includes('词条上限：60'));
    const proseText = presets.composeSystemPrompt({ task: 'chat', preset: base, vars: {} });
    assert.ok(!/词条上限/.test(proseText));
  });

  check('composeSystemPrompt：分段原文（含注释行与权重块）一字不改', () => {
    const raw = '15::a, b::c::\n// 注释行';
    const text = presets.composeSystemPrompt({
      task: 'optimize', preset: null,
      vars: { segments: [{ id: 'seg-1', name: '主体', text: raw }] }
    });
    assert.ok(text.includes(raw));
  });

  check('预设：非法 task 回落 chat、超长 section 截断、回滚不改历史版本', () => {
    assert.equal(presets.normalizeTask('bogus'), 'chat');
    const normalized = presets.normalizePreset({
      name: '测试', task: 'reverse', sections: { role: 'x'.repeat(5000) }, output: {}
    });
    assert.equal(normalized.ok, true);
    assert.equal(normalized.preset.sections.role.length, 4000);
    const advanced = presets.advanceVersion({ ...normalized.preset, currentVersion: 1 });
    assert.equal(advanced.currentVersion, 2);
    assert.equal(advanced.versions[0].version, 1);
    const restored = presets.restoreVersion(advanced, 1);
    assert.equal(restored.currentVersion, 3);
    assert.equal(restored.versions[0].version, 1);
  });

  check('路由：旧 { chat } 文件读出新键为空，reverse 指向 vision:false 能被识别', () => {
    const mockModels = (vision: boolean) => [{ id: 'm1', caps: { vision } }];
    const old = providers.normalizeRoutes({}, mockModels(true), null);
    assert.equal(old.chat, '');
    assert.equal(old.reverse, '');
    assert.equal(providers.routeNeedsVision({ chat: '', reverse: 'm1' }, mockModels(false)), true);
    assert.equal(providers.routeNeedsVision({ chat: '', reverse: 'm1' }, mockModels(true)), false);
  });

  check('视觉：扩展名/大小校验、token 估算边界、等比缩放', () => {
    assert.equal(vision.checkImagePath({ path: 'a.png' }).ok, true);
    assert.equal(vision.checkImagePath({ path: 'a.gif' }).ok, false);
    assert.equal(vision.checkImagePath({ path: 'a.png', bytes: 21 * 1024 * 1024 }).ok, false);
    assert.equal(vision.estimateImageTokens(100, 100), 200);
    assert.equal(vision.estimateImageTokens(4000, 4000), 2000);
    assert.deepEqual(vision.fitWithin(2000, 1000), { width: 1536, height: 768 });
    assert.deepEqual(vision.fitWithin(800, 600), { width: 800, height: 600 });
    const cache = vision.createImageCache(2);
    cache.set('a', 'url-a'); cache.set('b', 'url-b'); cache.set('c', 'url-c');
    assert.equal(cache.get('a'), undefined);
    assert.equal(cache.get('c'), 'url-c');
  });

  check('content 组装：单图 → 数组；图不可用 → 文本 + 说明', () => {
    const msg = {
      id: 'm1', role: 'user', status: 'complete', createdAt: '',
      parts: [{ type: 'text', text: '反推' }, { type: 'image', refId: 'ref-1' }]
    };
    const withImage = context.toChatTurns([msg], 'system-x', () => 'data:image/jpeg;base64,AAA');
    assert.equal(withImage[0].role, 'system');
    assert.equal(Array.isArray(withImage[1].content), true);
    assert.ok(withImage[1].content.some(part => part.type === 'image_url'));
    const without = context.toChatTurns([msg], '', () => null);
    assert.ok(without[0].content.some(part => part.type === 'text' && part.text.includes('不可用')));
  });

  check('src/ 不存在第二处 system prompt 拼装（唯一拼装点静态扫描）', () => {
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return /\.(tsx?|jsx?)$/.test(entry.name) ? [full] : [];
    });
    const offenders = walk(path.join(root, 'src')).filter(file => {
      const source = fs.readFileSync(file, 'utf8');
      return /role\s*:\s*['"]system['"]/.test(source);
    });
    assert.deepEqual(offenders, []);
  });

  // ===== P2：Prompt Compiler / 预设库 =====
  check('P2：系统预设含提示词编译与 Vibe Manga 规则库', () => {
    const compilePreset = presets.SYSTEM_PRESETS.find(item => item.id === 'sys_compile_v1');
    assert.ok(compilePreset);
    assert.equal(compilePreset.task, 'compile');
    assert.equal(compilePreset.output.format, 'json');
    assert.ok(compilePreset.sections.constraints.includes('画师串'));
    const storyboard = presets.SYSTEM_PRESETS.find(item => item.id === 'sys_storyboard_v1');
    assert.ok(storyboard);
    assert.ok(storyboard.sections.procedure.includes('Layout-A'));
    assert.equal(presets.normalizeTask('compile'), 'compile');
    assert.equal(providers.normalizeRoutes({ compile: 'm1' }, [{ id: 'm1', caps: { vision: true } }]).compile, 'm1');
  });

  check('P2：compile 上下文槽位（画师串/词库/历史）拼进 system prompt', () => {
    const text = presets.composeSystemPrompt({
      task: 'compile', preset: null,
      vars: {
        artists: [{ name: '美观写实', preview: '1.2::artist:x::' }],
        tagGroups: [{ group: '构图与镜头', tags: ['from_side', 'upper_body'] }],
        history: ['nai-diffusion-5-full · 1girl, solo']
      }
    });
    assert.ok(text.includes('【可用画师串】'));
    assert.ok(text.includes('- 美观写实：1.2::artist:x::'));
    assert.ok(text.includes('【词库参考】\n构图与镜头：from_side, upper_body'));
    assert.ok(text.includes('【最近生成】'));
    assert.ok(text.includes('输出形态：json'));
  });

  check('P2：parseCompiledPrompt 容错解析代码块/裸 JSON/非法文本', () => {
    const fenced = '```json\n{"basePrompt":"1girl, solo","characterPrompts":[{"name":"黍","prompt":"1girl, long hair","position":{"x":0.3,"y":0.5}}],"undesiredContent":"lowres","explanation":"测试"}\n```';
    const parsed = compiled.parseCompiledPrompt(fenced);
    assert.equal(parsed.basePrompt, '1girl, solo');
    assert.equal(parsed.characterPrompts.length, 1);
    assert.equal(parsed.characterPrompts[0].name, '黍');
    assert.deepEqual(parsed.characterPrompts[0].position, { x: 0.3, y: 0.5 });
    assert.equal(parsed.undesiredContent, 'lowres');
    assert.equal(parsed.explanation, '测试');
    assert.equal(compiled.parseCompiledPrompt('不是 JSON'), null);
    assert.equal(compiled.parseCompiledPrompt('{"basePrompt":""}'), null);
    const clamped = compiled.parseCompiledPrompt(JSON.stringify({
      basePrompt: 'x',
      characterPrompts: Array.from({ length: 30 }, (_, i) => ({ name: `c${i}`, prompt: 'p', position: { x: 9, y: -2 } }))
    }));
    assert.equal(clamped.characterPrompts.length, 22);
    assert.deepEqual(clamped.characterPrompts[0].position, { x: 1, y: 0 });
  });

  // ===== P3：工具 / 提案 / 授权执行 =====
  check('P3：系统预设含修改提案；工具清单仅 propose 任务可见', () => {
    const proposePreset = presets.SYSTEM_PRESETS.find(item => item.id === 'sys_propose_v1');
    assert.ok(proposePreset);
    assert.equal(proposePreset.task, 'propose');
    assert.equal(proposePreset.output.format, 'json');
    assert.equal(presets.normalizeTask('propose'), 'propose');
    assert.equal(providers.normalizeRoutes({ propose: 'm1' }, [{ id: 'm1', caps: { vision: false } }]).propose, 'm1');
    assert.ok(tools.toolsForTask('propose').length >= 5);
    assert.equal(tools.toolsForTask('chat').length, 0);
    const text = presets.composeSystemPrompt({
      task: 'propose', preset: null,
      vars: { tools: tools.toolsForTask('propose') }
    });
    assert.ok(text.includes('【可用工具】'));
    assert.ok(text.includes('propose_edits'));
    assert.ok(text.includes('由用户确认后由应用层执行'));
  });

  check('P3：parseProposal 解析代码块/裸 JSON/非法文本，渲染层与主进程共用实现', () => {
    const draft = {
      summary: '收紧构图段',
      edits: [{ target: 'prompt', segmentId: 'seg-1', field: 'text', before: '1girl, solo', after: '1girl, solo, upper body' }],
      paramEdits: [{ key: 'steps', before: 14, after: 20 }],
      artistSuggestions: [{ name: '美观写实', reason: '更贴近描述' }],
      action: { tool: 'generate', args: { prompt: '1girl, upper body', steps: 20, width: 832, height: 1216 } }
    };
    const parsed = proposals.parseProposal('```json\n' + JSON.stringify(draft) + '\n```');
    assert.equal(parsed.summary, '收紧构图段');
    assert.equal(parsed.edits[0].segmentId, 'seg-1');
    assert.equal(parsed.paramEdits[0].after, 20);
    assert.equal(parsed.action.tool, 'generate');
    assert.equal(parsed.action.args.steps, 20);
    assert.equal(proposals.parseProposal('不是 JSON'), null);
    assert.equal(proposals.parseProposal('{"summary":"只有摘要"}'), null);
    const enabled = proposals.parseProposal(JSON.stringify({ summary: '停用', edits: [{ target: 'negative', segmentId: 'neg-1', field: 'enabled', before: true, after: false }] }));
    assert.equal(enabled.edits[0].field, 'enabled');
    assert.equal(enabled.edits[0].after, false);
    assert.equal(enabled.edits[0].target, 'negative');
    assert.equal(proposalReexport.parseProposal, proposals.parseProposal);
  });

  check('P3：diffTags 与修订号只覆盖可改范围', () => {
    const diff = proposals.diffTags('1girl, solo, smile', '1girl, solo, upper body, smile');
    assert.deepEqual(diff.removed, []);
    assert.deepEqual(diff.added, ['upper body']);
    const diff2 = proposals.diffTags('a, b, c', 'a, c, d');
    assert.deepEqual(diff2.removed, ['b']);
    assert.deepEqual(diff2.added, ['d']);
    const base = { promptSegments: [{ id: 's1', name: '主体', text: '1girl', group: '', enabled: true }], negativeSegments: [], steps: 14, model: 'nai-diffusion-5-full' };
    const rev = proposals.proposalRevision(base);
    assert.equal(proposals.proposalRevision({ ...base, promptSegments: [{ ...base.promptSegments[0] }] }), rev);
    assert.notEqual(proposals.proposalRevision({ ...base, steps: 20 }), rev);
    assert.notEqual(proposals.proposalRevision({ ...base, promptSegments: [{ ...base.promptSegments[0], text: '1girl, solo' }] }), rev);
  });

  check('P3：applyProposalEdits 只改目标段目标字段并保留其它分段/停用段', () => {
    const snapshot = {
      promptSegments: [
        { id: 's1', name: '主体', text: '1girl, solo', negative: '', group: '人物', enabled: true, locked: true },
        { id: 's2', name: '停用段', text: 'old', negative: '', group: '画师串', enabled: false, locked: false },
        { id: 's3', name: '画质', text: 'masterpiece', negative: 'lowres', group: '', enabled: true, locked: false }
      ],
      negativeSegments: [{ id: 'n1', name: '负面', text: 'bad', negative: '', group: '', enabled: true, locked: false }],
      steps: 14,
      model: 'nai-diffusion-5-full'
    };
    const plan = proposals.applyProposalEdits(snapshot, {
      edits: [
        { target: 'prompt', segmentId: 's1', field: 'text', before: '1girl, solo', after: '1girl, solo, upper body' },
        { target: 'negative', segmentId: 'n1', field: 'text', before: 'bad', after: 'bad, lowres' }
      ],
      paramEdits: [{ key: 'steps', before: 14, after: 20 }]
    }, { modelKeys: ['nai-diffusion-5-full', 'nai-diffusion-4-5-full'] });
    assert.equal(plan.ok, true);
    assert.equal(plan.next.promptSegments.length, 3);
    assert.equal(plan.next.promptSegments[0].text, '1girl, solo, upper body');
    assert.equal(plan.next.promptSegments[0].locked, true);
    assert.equal(plan.next.promptSegments[0].group, '人物');
    assert.equal(plan.next.promptSegments[1].text, 'old');
    assert.equal(plan.next.promptSegments[1].enabled, false);
    assert.equal(plan.next.promptSegments[2].text, 'masterpiece');
    assert.equal(plan.next.negativeSegments[0].text, 'bad, lowres');
    assert.equal(plan.next.steps, 20);
    assert.equal(plan.applied.length, 2);
    assert.deepEqual(plan.paramKeys, ['steps']);
    assert.equal(snapshot.promptSegments[0].text, '1girl, solo');
    const conflict = proposals.applyProposalEdits(snapshot, { edits: [{ target: 'prompt', segmentId: 's1', field: 'text', before: '1girl', after: 'x' }] });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, 'conflict');
    const missing = proposals.applyProposalEdits(snapshot, { edits: [{ target: 'prompt', segmentId: 'nope', field: 'text', before: '', after: 'x' }] });
    assert.equal(missing.ok, false);
    assert.equal(missing.code, 'conflict');
    const badModel = proposals.applyProposalEdits(snapshot, { edits: [], paramEdits: [{ key: 'model', before: 'nai-diffusion-5-full', after: 'gpt-4o' }] }, { modelKeys: ['nai-diffusion-5-full'] });
    assert.equal(badModel.ok, false);
    assert.equal(badModel.code, 'invalid_input');
  });

  check('P3：生图参数白名单与票据一次性/过期/篡改', () => {
    const normalized = proposals.normalizeGenerateArgs({ prompt: '1girl', steps: 999, width: 99999, model: 'nai-diffusion-5-full', evil: 'x' }, { modelKeys: ['nai-diffusion-5-full'] });
    assert.equal(normalized.ok, true);
    assert.equal(normalized.args.prompt, '1girl');
    assert.equal(normalized.args.steps, 50);
    assert.equal(normalized.args.width, 2048);
    assert.equal(normalized.args.evil, undefined);
    assert.equal(proposals.normalizeGenerateArgs({ negative: 'lowres' }).ok, false);
    assert.equal(proposals.normalizeGenerateArgs({ prompt: 'x', model: 'nope' }, { modelKeys: ['nai-diffusion-5-full'] }).ok, false);

    let now = 1000000;
    const ticketStore = approval.createTicketStore(() => now);
    const issued = ticketStore.issue({ sessionId: 's', messageId: 'm1', tool: 'generate', args: { prompt: '1girl' } });
    assert.equal(issued.ticket.status, 'issued');
    const first = ticketStore.claim(issued.ticket.actionId);
    assert.equal(first.ok, true);
    assert.equal(ticketStore.claim(issued.ticket.actionId).ok, false);
    const done = ticketStore.complete(issued.ticket.actionId, { status: 'ok', argsUsed: { prompt: '1girl' } });
    assert.equal(done.ok, true);
    assert.equal(done.match, true);
    assert.equal(ticketStore.complete(issued.ticket.actionId, { status: 'ok', argsUsed: { prompt: '1girl' } }).ok, false);

    const second = ticketStore.issue({ sessionId: 's', messageId: 'm2', tool: 'generate', args: { prompt: '1girl', steps: 20 } });
    assert.equal(ticketStore.claim(second.ticket.actionId).ok, true);
    const tampered = ticketStore.complete(second.ticket.actionId, { status: 'ok', argsUsed: { prompt: '1girl', steps: 30 } });
    assert.equal(tampered.ok, true);
    assert.equal(tampered.match, false);

    const third = ticketStore.issue({ sessionId: 's', messageId: 'm3', tool: 'generate', args: { prompt: '1girl' } });
    now += approval.TICKET_TTL_MS + 1;
    const expired = ticketStore.claim(third.ticket.actionId);
    assert.equal(expired.ok, false);
    assert.equal(expired.code, 'conflict');

    const fourth = ticketStore.issue({ sessionId: 's', messageId: 'm4', tool: 'generate', args: { prompt: '1girl' } });
    const fifth = ticketStore.issue({ sessionId: 's', messageId: 'm4', tool: 'generate', args: { prompt: '1girl' } });
    assert.equal(fifth.replaced, 1);
    assert.equal(ticketStore.claim(fourth.ticket.actionId).ok, false);
  });

  check('P3：会话归一化保留提案/回执与 baseRevision', () => {
    const session = sessions.normalizeSession({
      id: 'cs1', title: 't', createdAt: 'x', updatedAt: 'x', modelId: '', task: 'propose',
      messages: [{ id: 'm1', role: 'assistant', parts: [{ type: 'text', text: 'hi' }], baseRevision: 'abc' }],
      proposals: [{ id: 'p1', messageId: 'm1', status: 'applied', at: 'x', summary: 's', baseRevision: 'abc', applied: [{ target: 'negative', segmentId: 'n1', field: 'text' }] }],
      actions: [{ actionId: 'a1', messageId: 'm1', status: 'ok', at: 'x', argsHash: 'h', match: true, tool: 'generate' }]
    });
    assert.equal(session.messages[0].baseRevision, 'abc');
    assert.equal(session.proposals.length, 1);
    assert.equal(session.proposals[0].applied[0].target, 'negative');
    assert.equal(session.actions.length, 1);
    assert.equal(session.actions[0].match, true);
  });

  // 清理临时目录（只在全部用例跑完后删，避免中途失败看不清现场）。
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}

  console.log(`\nAI module checks: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
