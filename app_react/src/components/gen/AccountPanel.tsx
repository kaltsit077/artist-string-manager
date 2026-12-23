import { useState } from 'react';
import { Copy, Link2 } from 'lucide-react';
import { getApi } from '../../lib/api';

type AccountKind = 'official' | 'relay';
type Account = {
  id: string;
  name: string;
  key: string;
  kind: AccountKind;
  endpoint: string;
  imageEndpoint: string;
  /** 后端已有这个账户的 Token（面板不回传明文）。 */
  hasKey?: boolean;
};
type ProxyCfg = { mode: 'auto' | 'direct' | 'http' | 'socks5' | 'custom'; url: string };

const MODES: Array<{ key: ProxyCfg['mode']; label: string; hint: string }> = [
  { key: 'auto', label: '跟随系统', hint: '自动读取系统代理 / VPN（推荐）' },
  { key: 'direct', label: '直连', hint: '不走代理，适合海外网络' },
  { key: 'http', label: 'HTTP', hint: '本地代理，如 127.0.0.1:7890' },
  { key: 'socks5', label: 'SOCKS5', hint: '本地代理，如 127.0.0.1:10808' },
  { key: 'custom', label: '自定义', hint: '完整代理地址，如 http://127.0.0.1:7890' }
];

const newAccount = (index: number): Account => ({
  id: `acc-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
  name: `账户 ${index + 1}`, key: '', kind: 'official', endpoint: '', imageEndpoint: ''
});

/** 从剪贴板里的后台网页链接取出站点地址：只要协议 + 域名，路径与参数丢掉。 */
function originOf(text: string): string {
  const found = String(text || '').match(/https?:\/\/[^\s"'<>）)]+/i);
  if (!found) return '';
  try {
    return new URL(found[0]).origin;
  } catch {
    return '';
  }
}

export function AccountPanel(props: {
  settings: any;
  onClose: () => void;
  onSave: (patch: any) => Promise<any>;
  onTest: () => Promise<any>;
}) {
  const { settings, onClose, onSave, onTest } = props;
  const api = getApi();
  const [accounts, setAccounts] = useState<Account[]>(() => {
    const list = (settings?.accounts || []).map((a: any) => ({
      id: String(a.id), name: String(a.name || ''), key: '', hasKey: Boolean(a.hasKey ?? a.tail),
      kind: (a.kind === 'relay' ? 'relay' : 'official') as AccountKind,
      endpoint: String(a.endpoint || ''), imageEndpoint: String(a.imageEndpoint || '')
    }));
    return list.length ? list : [newAccount(0)];
  });
  const [activeId, setActiveId] = useState<string>(settings?.activeId || accounts[0]?.id || '');
  const [proxy, setProxy] = useState<ProxyCfg>({
    mode: settings?.proxy?.mode || 'auto', url: settings?.proxy?.url || ''
  });
  const [testing, setTesting] = useState(false);
  const [message, setMessage] = useState('');
  /** 按账户 id 记住已显式显示的明文 Token；关闭面板即销毁，不随 settings 常驻。 */
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  const needUrl = proxy.mode === 'http' || proxy.mode === 'socks5' || proxy.mode === 'custom';

  const update = (id: string, patch: Partial<Account>) =>
    setAccounts(prev => prev.map(a => a.id === id ? { ...a, ...patch } : a));
  const add = () => {
    const created = newAccount(accounts.length);
    setAccounts(prev => [...prev, created]);
    setActiveId(created.id);
  };
  const remove = (id: string) => {
    if (accounts.length === 1) return setMessage('至少保留一个账户');
    const next = accounts.filter(a => a.id !== id);
    setAccounts(next);
    if (activeId === id) setActiveId(next[0].id);
  };
  const setKind = (id: string, kind: AccountKind) => {
    update(id, { kind });
    setMessage(kind === 'relay' ? '中转账户使用服务商发的独立 Token，不报官方地址' : '官方账户走 NovelAI 官方接口');
  };
  const toggleKey = async (a: Account) => {
    if (revealed[a.id] !== undefined) {
      setRevealed(prev => { const next = { ...prev }; delete next[a.id]; return next; });
      if (a.key === revealed[a.id]) update(a.id, { key: '' });
      return;
    }
    const saved = await api?.genAccountKey?.(a.id) || '';
    if (!saved) return setMessage('这个账户还没有已保存的 Token，请先粘贴并保存');
    setRevealed(prev => ({ ...prev, [a.id]: saved }));
    if (!a.key.trim()) update(a.id, { key: saved });
  };
  const copyKey = async (a: Account) => {
    const value = revealed[a.id] || a.key.trim() || await api?.genAccountKey?.(a.id) || '';
    if (!value) return setMessage('没有可复制的 Token');
    await api?.copy?.(value);
    setMessage('已复制 Token 到剪贴板');
  };
  const extractEndpoint = async (id: string) => {
    const text = await api?.readClipboard?.().catch(() => '') || '';
    const origin = originOf(text);
    if (!origin) return setMessage('剪贴板里没有 http(s) 链接，复制中转站后台地址再试');
    update(id, { endpoint: origin });
    setMessage(`已从剪贴板提取站点地址：${origin}`);
  };

  const save = async () => {
    // 新账户必须填 Token；已有 Token 的账户留空表示保留原值。
    const missingToken = accounts.find(a => !a.key.trim() && !a.hasKey);
    if (missingToken) return setMessage(`「${missingToken.name}」还没填 API Token`);
    const missingEndpoint = accounts.find(a => a.kind === 'relay' && !a.endpoint.trim());
    if (missingEndpoint) return setMessage(`「${missingEndpoint.name}」还没填 API 接口地址`);
    const patch: any = {
      accounts: accounts.map(a => ({
        id: a.id, name: a.name, key: a.key.trim(),
        kind: a.kind, endpoint: a.endpoint.trim(), imageEndpoint: a.imageEndpoint.trim()
      })),
      activeId,
      proxy
    };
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
      if (res?.subscription?.anlas != null) setMessage(`连接成功 · Anlas ${Number(res.subscription.anlas).toLocaleString('zh-CN')}`);
      else if (res?.relay) setMessage('接口可达（该中转未提供余额查询）');
      else setMessage('连接成功');
    } catch (e: any) {
      setMessage(`连接失败：${e?.message || e}`);
    } finally { setTesting(false); }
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
            <h3>生成账户</h3>
            <button type="button" className="mini" onClick={add}>＋ 添加账户</button>
          </div>
          <p className="muted small-text">Token 等同账号凭证，只保存在本机；执行期间不能切换账户，中转账户不会回退官方。</p>
          <div className="account-cards">
            {accounts.map((a, i) => (
              <article className={`account-card${activeId === a.id ? ' is-active' : ''}`} key={a.id}>
                <header className="account-card-head">
                  <label className="radio-wrap" title="设为当前账户">
                    <input type="radio" name="gen-account-active" checked={activeId === a.id} onChange={() => setActiveId(a.id)} />
                    <span>当前</span>
                  </label>
                  <input className="account-name" value={a.name} onChange={e => update(a.id, { name: e.target.value })}
                    placeholder={`账户 ${i + 1}`} aria-label="账户名称" />
                  <span className="account-kind" role="group" aria-label="账户类型">
                    <button type="button" className={a.kind === 'official' ? 'is-active' : ''} onClick={() => setKind(a.id, 'official')}>官方 Token</button>
                    <button type="button" className={a.kind === 'relay' ? 'is-active' : ''} onClick={() => setKind(a.id, 'relay')}>中转 Token</button>
                  </span>
                  <button type="button" className="mini danger" onClick={() => remove(a.id)}>删除</button>
                </header>

                {a.kind === 'relay' && (
                  <>
                    <label className="account-field">
                      <span>API 接口地址</span>
                      <span className="account-field-row">
                        <input value={a.endpoint} onChange={e => update(a.id, { endpoint: e.target.value })}
                          placeholder="https://relay.example" autoComplete="off" spellCheck={false} aria-label="API 接口地址" />
                        <button type="button" className="mini" onClick={() => { void extractEndpoint(a.id); }}>
                          <Link2 size={12} />从后台链接提取
                        </button>
                      </span>
                      <span className="muted small-text">填服务商给的 API 根地址，不是后台网页地址；需要路径前缀时完整保留。</span>
                    </label>
                    <label className="account-field">
                      <span>图片接口地址（可选）</span>
                      <input value={a.imageEndpoint} onChange={e => update(a.id, { imageEndpoint: e.target.value })}
                        placeholder="留空使用上方地址" autoComplete="off" spellCheck={false} aria-label="图片接口地址" />
                    </label>
                  </>
                )}

                <label className="account-field">
                  <span>{a.kind === 'relay' ? '中转平台 API Token（不是官方 Token）' : '官方 API Token'}</span>
                  <span className="account-field-row">
                    <input type={revealed[a.id] !== undefined ? 'text' : 'password'} value={a.key}
                      onChange={e => update(a.id, { key: e.target.value })}
                      placeholder={a.hasKey ? '已保存 · 点「显示」查看或复制' : '粘贴 API Token'}
                      autoComplete="off" spellCheck={false} aria-label="API Token" />
                    <button type="button" className="mini" onClick={() => { void toggleKey(a); }}>
                      {revealed[a.id] !== undefined ? '隐藏' : '显示'}
                    </button>
                    <button type="button" className="mini" onClick={() => { void copyKey(a); }}>
                      <Copy size={12} />复制
                    </button>
                  </span>
                </label>
              </article>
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
