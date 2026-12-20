import type { ComicPanel } from '../../lib/comic-presets';

export function PanelPreview({ panels }: { panels: ComicPanel[] }) {
  return <svg viewBox="0 0 100 100" aria-hidden="true">
    {panels.map((p, i) => <polygon key={i}
      points={p.map(v => `${v.x},${v.y}`).join(' ')}
      fill="white" stroke="#333" strokeWidth="1.5"/>)}
  </svg>;
}
