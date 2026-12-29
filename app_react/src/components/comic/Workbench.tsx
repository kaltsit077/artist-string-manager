import { useEffect, useId, useState, type ReactNode } from 'react';

/**
 * 图片创作三个工具共用的三栏工作台外壳（左素材 · 中画布 · 右属性与导出）：
 * - 左栏 `.comic-bench-assets`：上传入口、工具自己的素材列表、生成历史；
 * - 中栏 `.comic-bench-main`：顶部工具条 + 画板（卡片预览 / 图片画布）；
 * - 右栏 `.comic-bench-inspector`：页签（画面 / 文字 / 打码 / 内容）+ 滚动面板 + 底部固定导出区。
 * 三个工具只换栏内内容，版式与栏宽只有这一份。
 */
export type WorkbenchTab = {
  key: string;
  label: string;
  content: ReactNode;
};

export function ComicWorkbench({ assets, toolbar, tabs, footer, stageFooter, children, onTabChange }: {
  /** 左栏：素材与生成历史。 */
  assets: ReactNode;
  /** 中栏顶部工具条（画面缩放 / 视图缩放）。 */
  toolbar: ReactNode;
  /** 右栏页签面板：第一个页签默认选中；面板保留挂载、只切显隐。 */
  tabs: WorkbenchTab[];
  /** 右栏底部固定导出区：导出尺寸 + 导出按钮（+ 图片工具的「用到卡片」）。 */
  footer?: ReactNode;
  /** 中栏画板下方的横向图层条（已选图片），不占左右栏。 */
  stageFooter?: ReactNode;
  /** 中栏画板上的内容：漫画卡预览 / 图片工具画布 / 文字卡片预览。 */
  children: ReactNode;
  /** 当前生效页签变化（含首个页签与回退）：宿主据此只允许在「画面」页签操作画面层。 */
  onTabChange?: (key: string) => void;
}) {
  const id = useId();
  const [active, setActive] = useState(tabs[0]?.key ?? '');
  // 页签集合变化时（不会发生在常驻工具里）回退到第一个，避免出现空白面板。
  const current = tabs.some(tab => tab.key === active) ? active : tabs[0]?.key ?? '';
  useEffect(() => { onTabChange?.(current); }, [current, onTabChange]);

  return <div className="comic-bench">
    <aside className="comic-bench-assets" aria-label="素材与生成历史">{assets}</aside>

    <section className="comic-bench-main" aria-label="画布">
      <div className="comic-bench-toolbar">{toolbar}</div>
      <div className="comic-bench-pasteboard">{children}</div>
      {stageFooter && <div className="comic-bench-strip">{stageFooter}</div>}
    </section>

    <aside className="comic-bench-inspector" aria-label="属性与导出">
      <div className="comic-bench-tabs" role="tablist" aria-label="编辑工具">
        {tabs.map(tab => {
          const selected = tab.key === current;
          return <button key={tab.key} type="button" role="tab"
            id={`${id}-tab-${tab.key}`}
            className="comic-bench-tab"
            aria-selected={selected}
            aria-controls={`${id}-pane-${tab.key}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => setActive(tab.key)}>{tab.label}</button>;
        })}
      </div>
      <div className="comic-bench-body">
        {tabs.map(tab => <div key={tab.key} role="tabpanel"
          id={`${id}-pane-${tab.key}`}
          aria-labelledby={`${id}-tab-${tab.key}`}
          className="comic-bench-pane"
          hidden={tab.key !== current}>{tab.content}</div>)}
      </div>
      {footer && <div className="comic-bench-footer">{footer}</div>}
    </aside>
  </div>;
}
