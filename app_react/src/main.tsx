import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyTheme, getTheme, watchSystemTheme } from './lib/theme';
// 样式按域拆分，导入顺序即层叠顺序，不要重排。
import './styles/tokens.css';
import './styles/chrome.css';
import './styles/gen.css';
import './styles/picker.css';
import './styles/library.css';
import './styles/ui.css';
import './styles/combo.css';
import './styles/dict.css';
import './styles/gen-extra.css';
import './styles/version.css';
import './styles/refinements.css';
import './styles/identity.css';
import './styles/canvas.css';

applyTheme(getTheme());
watchSystemTheme();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
