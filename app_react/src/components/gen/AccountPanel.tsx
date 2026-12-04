import { useState } from 'react';

type Account = { id: string; name: string; key: string };
type ProxyCfg = { mode: 'auto' | 'direct' | 'http' | 'socks5' | 'custom'; url: string };

const MODES: Array<{ key: ProxyCfg['mode']; label: string; hint: string }> = [
  { key: 'auto', label: '跟随系统', hint: '自动读取系统代理 / VPN（推荐）' },
  { key: 'direct', label: '直连', hint: '不走代理，适合海外网络' },
  { key: 'http', label: 'HTTP', hint: '本地代理，如 127.0.0.1:7890' },
  { key: 'socks5', label: 'SOCKS5', hint: '本地代理，如 127.0.0.1:10808' },
  { key: 'custom', label: '自定义', hint: '完整代理地址，如 http://127.0.0.1:7890' }
];

export function AccountPanel(props: {
  settings: any;
  onClose: () => void;
  onSave: (patch: any) => Promise<any>;
  onTest: () => Promise<any>;
}) {
  const { settings, onClose, onSave, onTest } = props;
  const [accounts, setAccounts] = useState<Account[]>(() => {
    const list = (settings?.accounts || []).map((a: any) => ({ id: a.id, name: a.name, key: '' }));
    return list.length ? list : [{ id: 'acc-new', name: '主账户', key: '' }];
  });
  const [activeId, setActiveId] = useState<string>(settings?.activeId || accounts[0]?.id || '');
  const [proxy, setProxy] = useState<ProxyCfg>({
    mode: settings?.proxy?.mode || 'auto', url: settings?.proxy?.url || ''
  });
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState('');
  const needUrl = proxy.mode === 'http' || proxy.mode === 'socks5' || proxy.mode === 'custom';

  const update = (id: string, patch: Partial<Account>) =>
    setAccounts(prev => prev.map(a => a.id === id ? { ...a, ...patch } : a));
  const add = () => {
    const id = `acc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    setAccounts(prev => [...prev, { id, name: `账户 ${prev.length + 1}`, key: '' }]);
    setActiveId(id);
  };
  const remove = (id: string) => {
    if (accounts.length === 1) return setMessage('至少保留一个账户');
    const next = accounts.filter(a => a.id !== id);
    setAccounts(next);
    if (activeId === id) setActiveId(next[0].id);
  };

  const save = async () => {
    const cleaned = accounts.filter(a => a.key.trim() || a.id === activeId);
    if (!cleaned.length) return setMessage('请至少填写一个 API Key');
    const patch: any = { accounts: cleaned, activeId, proxy };
    const first = cleaned.find(a => a.id === activeId);
    if (first?.key.trim()) patch.apiKey = first.key.trim();
    try {
      await onSave(patch);
      setMessage('已保存');
      window.setTimeout(() => onClose(), 350);
    } catch (e: any) { setMessage(`保存失败：${e?.message || e}`); }
  };
  const test = async () => {
    setTesting(true); setMessage('正在连接…');
    try {
      const res = await onTest();
      setMessage(res?.subscription?.anlas != null
        ? `连接成功 · Anlas ${Number(res.subscription.anlas).toLocaleString('zh-CN')}`
        : '连接成功');
    } catch (e: any) { setMessage(`连接失败：${e?.message || e}`); }
    finally { setTesting(false); }
  };

  return (
    <div className="strip-mask" onClick={onClose}>
      <div className="strip-panel account-panel" onClick={e => e.stopPropagation()}>
        <header className="strip-head">
          <span>账户与代理</span>
          <button type="button" className="icon-button" onClick={onClose}>×</button>
        </header>
        <div className="account-body">
          <div className="account-section-head">
            <h3>NovelAI 账户</h3>
            <button type="button" className="mini" onClick={add}>＋ 添加账户</button>
          </div>
          <p className="muted small-text">API Token 等同账号凭证，只保存在本机，不会上传。</p>
          <div className="account-list">
            {accounts.map((a, i) => (
              <div className="account-row" key={a.id}>
                <label className="radio-wrap" title="设为当前账户">
                  <input type="radio" name="gen-account-active" checked={activeId === a.id} onChange={() => setActiveId(a.id)} />
                </label>
                <input className="account-name" value={a.name} onChange={e => update(a.id, { name: e.target.value })}
                  placeholder={`账户 ${i + 1}`} aria-label="账户名称" />
                <input className="account-key" type="password" value={a.key}
                  onChange={e => update(a.id, { key: e.target.value })}
                  placeholder={a.id === activeId ? '当前账户 · 留空保留原 Key' : '粘贴 API Token'}
                  autoComplete="off" aria-label="API Token" />
                <button type="button" className="mini danger" onClick={() => remove(a.id)}>删除</button>
              </div>
            ))}
          </div>

          <div className="account-section-head">
            <h3>代理连接方式</h3>
          </div>
          <div className="proxy-modes">
            {MODES.map(m => (
              <button type="button" key={m.key} className={proxy.mode === m.key ? 'is-active' : ''}
                title={m.hint} onClick={() => setProxy(prev => ({ ...prev, mode: m.key }))}>{m.label}</button>
            ))}
          </div>
          <p className="muted small-text">{MODES.find(m => m.key === proxy.mode)?.hint}</p>
          {needUrl && (
            <input className="proxy-url" value={proxy.url} onChange={e => setProxy(prev => ({ ...prev, url: e.target.value }))}
              placeholder={proxy.mode === 'custom' ? 'http://127.0.0.1:7890' : '127.0.0.1:7890'} aria-label="代理地址" />
          )}
        </div>
        <footer className="pane-foot">
          <span className="small-text">{message || '国内网络请保持「跟随系统」或填本地代理地址。'}</span>
          <div className="inline-actions">
            <button type="button" className="ghost small" onClick={() => { void save(); }}>保存</button>
            <button type="button" className="ghost small" onClick={() => { void test(); }} disabled={testing}>{testing ? '连接中…' : '测试连接'}</button>
          </div>
        </footer>
      </div>
    </div>
  );
}
