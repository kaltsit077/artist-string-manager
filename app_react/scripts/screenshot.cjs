#!/usr/bin/env node
// 截取各页签 + 组合抽屉 + 粘贴匹配面板的截图，用于归档/交接查看。
// 需以 Electron 运行，ARTIST_DATA_DIR 指向副本。
'use strict';

const { app, clipboard } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const OUT = path.join(__dirname, '..', '..', 'docs', 'screenshots');
require(path.join(__dirname, '..', 'dist-electron', 'main.js'));

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

app.on('browser-window-created', (_event, win) => {
  win.webContents.once('did-finish-load', async () => {
    try {
      fs.mkdirSync(OUT, { recursive: true });
      win.setSize(1440, 900);
      await wait(1200);

      const shot = async name => {
        const image = await win.webContents.capturePage();
        fs.writeFileSync(path.join(OUT, `${name}.png`), image.toPNG());
        console.log('shot', name);
      };
      const clickTab = label => win.webContents.executeJavaScript(`(() => {
        const tab = [...document.querySelectorAll('.tab')].find(b => (b.textContent || '').trim() === ${JSON.stringify(label)});
        if (tab) tab.click();
        return Boolean(tab);
      })()`);

      for (const [label, name] of [['词库', 'library'], ['生图', 'gen'], ['导入', 'import'], ['词典', 'dict']]) {
        await clickTab(label);
        await wait(label === '词典' ? 1500 : 600);
        await shot(name);
      }

      // 组合抽屉：任何页面都能呼出
      await clickTab('词库');
      await wait(500);
      await win.webContents.executeJavaScript(`(() => {
        const b = document.querySelector('.combo-trigger');
        if (b) b.click();
        return Boolean(b);
      })()`);
      await wait(700);
      await shot('combo');

      // 粘贴匹配面板（剪贴板先塞一段示例提示词）
      clipboard.writeText('masterpiece, best quality, 1girl, solo, long hair, blue eyes, looking at viewer, artist:foo_bar, blue_archive, halo, smile, outdoors, 1.2::cinematic lighting::');
      await clickTab('导入');
      await wait(900);
      await win.webContents.executeJavaScript(`(() => {
        const b = [...document.querySelectorAll('.import-tools button')].find(x => (x.textContent || '').trim() === '粘贴并匹配');
        if (b) b.click();
        return Boolean(b);
      })()`);
      await wait(1400);
      await shot('paste-match');

      app.exit(0);
    } catch (e) {
      console.error(e);
      app.exit(1);
    }
  });
});
