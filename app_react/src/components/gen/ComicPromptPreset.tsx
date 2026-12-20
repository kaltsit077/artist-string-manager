import { useState } from 'react';
import { comicPresetsFromGroups } from '../../lib/comic-presets';
import { useLibrary } from '../../store/library';
import { newSegment, type PromptSegment } from '../../lib/format';
import { PanelPreview } from '../comic/PanelPreview';

export function ComicPromptPreset({ onInsert }: { onInsert: (segments: PromptSegment[]) => void }) {
  const [index, setIndex] = useState(0);
  const [contents, setContents] = useState<string[]>([]);
  const { groups } = useLibrary();
  const presets = comicPresetsFromGroups(groups);
  const preset = presets[index] || presets[0];
  if (!preset) return null;
  return <details className="comic-prompt-preset">
    <summary>漫画预设</summary>
    <div className="comic-prompt-preset-body">
    <div className="comic-layout-presets">{presets.map((item, i) =>
      <button type="button" key={item.name} className={i === index ? 'primary' : 'ghost'}
        onClick={() => { setIndex(i); setContents([]); }}>
        <PanelPreview panels={item.panels}/>
        {item.name}
      </button>)}</div>
    {preset.panels.map((_, i) => <label key={i}>第 {i + 1} 格
      <textarea rows={2} value={contents[i] || ''} placeholder={`填写第 ${i + 1} 格的画面提示词`}
        onChange={e => { const value = e.target.value; setContents(old => { const next = [...old]; next[i] = value; return next; }); }}/></label>)}
    <button type="button" className="ghost" onClick={() => onInsert([
      { ...newSegment('漫画布局'), text: preset.prompt },
      ...preset.panels.map((_, i) => ({ ...newSegment(`漫画第 ${i + 1} 格`), text: contents[i] || '' }))
    ])}>加入提示词分段</button>
    </div>
  </details>;
}
