import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { QuickApp } from './QuickApp';
import { applyTheme, getTheme, watchSystemTheme } from './lib/theme';
import { applyUiTweaks, getUiTweaks, watchUiTweaks } from './lib/ui-tweaks';
// 样式按域拆分，导入顺序即层叠顺序，不要重排。
import './styles/tokens.css';
import './styles/chrome.css';
import './styles/gen.css';
import './styles/picker.css';
import './styles/library.css';
import './styles/ui.css';
import './styles/combo.css';
import './styles/dict.css';
import './styles/codex.css';
import './styles/metadata.css';
import './styles/gen-extra.css';
import './styles/reference.css';
import './styles/version.css';
import './styles/refinements.css';
import './styles/identity.css';
import './styles/canvas.css';
import './styles/history.css';
import './styles/archive.css';
import './styles/ai.css';

applyTheme(getTheme());
watchSystemTheme();
// 界面微调与主题一样在首屏绘制前落到 :root，主窗与小窗共用同一份本地偏好。
applyUiTweaks(getUiTweaks());
watchUiTweaks();

// 主窗与小窗共用同一个渲染入口与同一份构建产物：小窗靠 ?quick=1 区分，
// 内容仍是词库本体（LibraryModule），不另写页面。
const quickWindow = new URLSearchParams(window.location.search).has('quick');

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {quickWindow ? <QuickApp /> : <App />}
  </React.StrictMode>
);
