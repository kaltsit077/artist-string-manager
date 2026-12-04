# 画师串管理器（JavaScript 版）

桌面壳使用 Electron，界面使用原生 JavaScript 和 DOM 虚拟列表。启动前安装依赖：

```powershell
npm install
npm start
```

开发版和项目内打包版都使用仓库根目录的 `data/`。打包时排除此目录，切换版本不会产生第二份活动数据库。双击仓库根目录的 `不打包启动.bat` 可直接运行源码版本。

数据和组合历史仍保存为 `artist_group_tags.json`、`artist_combo_history.json`。图片继续使用 `images/<分组目录>/<条目目录>/` 布局。原 Python 源码保留为迁移期间的回退版本。
