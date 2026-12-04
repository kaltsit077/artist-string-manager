import { useState } from 'react';
import pkg from '../../../package.json';
import { CHANGELOG_MARKDOWN } from '../../lib/changelog.generated';
import { applyTheme, getTheme, type ThemeMode } from '../../lib/theme';
import { Modal } from './Modal';

const THEMES: Array<{ key: ThemeMode; label: string; hint: string }> = [
  { key: 'system', label: '跟随系统', hint: '随系统浅色/深色自动切换' },
  { key: 'light', label: '浅色', hint: '压深后的朱砂纸墨' },
  { key: 'dark', label: '深色', hint: '墨底 + 朱砂亮红' }
];

function Changelog({ markdown }: { markdown: string }) {
  return (
    <div className="settings-changelog">
      {markdown.split('\n').filter(Boolean).map((line, index) => {
        if (line.startsWith('### ')) return <h4 key={index}>{line.slice(4)}</h4>;
        if (line.startsWith('## ')) return <h3 key={index}>{line.slice(3)}</h3>;
        if (line.startsWith('# ')) return <h2 key={index}>{line.slice(2)}</h2>;
        if (line.startsWith('- ')) return <p key={index} className="settings-change-item">{line.slice(2)}</p>;
        return <p key={index} className="muted small-text">{line}</p>;
      })}
    </div>
  );
}

export function SettingsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [tab, setTab] = useState<'general' | 'about'>('general');
  const [theme, setTheme] = useState<ThemeMode>(getTheme());

  const pickTheme = (mode: ThemeMode) => { setTheme(mode); applyTheme(mode); };

  return (
    <Modal open={open} title="设置" size="lg" onClose={onClose}
      footer={<button type="button" className="primary" onClick={onClose}>完成</button>}>
      <div className="settings-tabs" role="tablist" aria-label="设置分类">
        <button type="button" role="tab" aria-selected={tab === 'general'} className={tab === 'general' ? 'is-active' : ''}
          onClick={() => setTab('general')}>通用</button>
        <button type="button" role="tab" aria-selected={tab === 'about'} className={tab === 'about' ? 'is-active' : ''}
          onClick={() => setTab('about')}>关于与更新</button>
      </div>
      {tab === 'general' ? (
        <section className="settings-section">
          <h3>外观</h3>
          <p className="muted small-text">切换立即生效，偏好只保存在这台电脑上。</p>
          <div className="settings-theme" role="group" aria-label="主题模式">
            {THEMES.map(item => (
              <button type="button" key={item.key} className={`settings-theme-item${theme === item.key ? ' is-active' : ''}`}
                onClick={() => pickTheme(item.key)}>
                <strong>{item.label}</strong><span>{item.hint}</span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        <section className="settings-section">
          <div className="settings-version">
            <span className="brand-seal" aria-hidden="true">画</span>
            <div><strong>画师串管理器</strong>
              <p className="muted small-text">版本 {pkg.version} · 更新说明由提交记录生成</p></div>
          </div>
          <Changelog markdown={CHANGELOG_MARKDOWN} />
        </section>
      )}
    </Modal>
  );
}
