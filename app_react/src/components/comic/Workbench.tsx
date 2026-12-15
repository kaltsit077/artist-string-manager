import type { ReactNode } from 'react';

/**
 * 图片创作三个工具共用的编辑工作台外壳（Word / PS 式）：
 * 一整圈外框里固定三栏——左「文字图层」| 中「工具栏 + 画板（画布 / 预览）」| 右「涂抹打码」。
 * 面板贴边停靠、竖线分隔，不再作为悬浮卡片散落在留白里；三处工具只换栏内内容，版式只有这一份。
 */
export function ComicWorkbench({ toolbar, text, marks, children }: {
  /** 中栏顶部工具条（缩放 / 视图缩放 / 历史开关等），三处工具各自传入，版式与颜色由外壳统一定。 */
  toolbar: ReactNode;
  /** 左侧停靠栏：文字图层面板。 */
  text: ReactNode;
  /** 右侧停靠栏：涂抹打码面板。 */
  marks: ReactNode;
  /** 画板上的内容：漫画卡预览 / 图片工具画布 / 文字卡片预览。 */
  children: ReactNode;
}) {
  return <div className="comic-workbench">
    <aside className="comic-workbench-pane is-text" aria-label="文字图层">{text}</aside>
    <section className="comic-workbench-main">
      <div className="comic-preview-toolbar comic-workbench-toolbar">{toolbar}</div>
      <div className="comic-workbench-pasteboard">{children}</div>
    </section>
    <aside className="comic-workbench-pane is-marks" aria-label="涂抹打码">{marks}</aside>
  </div>;
}
