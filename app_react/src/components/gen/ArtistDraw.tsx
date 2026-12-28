import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, RotateCcw, Settings2, Square, Star, WandSparkles } from 'lucide-react';
import { drawArtistRecipes, parseArtistDrawTags, replaceArtistSpan, type ArtistDrawRecipe } from '../../lib/artist-draw';
import { NumberInput } from '../ui/NumberInput';

type Candidate = ArtistDrawRecipe & {
  status: 'pending' | 'generating' | 'done' | 'failed';
  error?: string;
  record?: any;
};

const STATUS_LABEL: Record<Candidate['status'], string> = {
  pending: '等待生成', generating: '生成中…', done: '完成', failed: '失败'
};

const weightText = (weight: number) => String(Math.round(weight * 100) / 100);

/** 画师串抽卡：选中文字带进来，抽权重候选后串行出图。纯逻辑在 lib/artist-draw.ts。 */
export function ArtistDraw(props: {
  initialText: string;
  basePrompt: string;
  params: any;
  options: any;
  favorites: string[];
  onGenerate: (args: { prompt: string; artist: string; source: string; seed: number; params: any }) => Promise<any>;
  onApply: (text: string, source: string) => void;
  onToggleFavorite: (id: string) => void;
  onToast: (message: string) => void;
}) {
  const { initialText, basePrompt, params, options, favorites, onGenerate, onApply, onToggleFavorite, onToast } = props;
  const [input, setInput] = useState(initialText);
  const [fixedPrompt, setFixedPrompt] = useState(basePrompt);
  // 「固定提示词」默认跟着编辑器走：模块可以一直开在画布上，正文在别处改过之后，
  // 还拿打开那一刻的快照就会把画师串替换到错误的位置（曾导致抽卡图与编辑器里的提示词对不上）。
  // 只有用户自己改过这个框（touched）才不再跟随。
  const [fixedTouched, setFixedTouched] = useState(false);
  useEffect(() => {
    if (!fixedTouched) setFixedPrompt(basePrompt);
  }, [basePrompt, fixedTouched]);
  const [minWeight, setMinWeight] = useState(0.5);
  const [maxWeight, setMaxWeight] = useState(1.5);
  const [count, setCount] = useState(10);
  const [seedMode, setSeedMode] = useState<'fixed' | 'random'>('fixed');
  const [seed, setSeed] = useState(Number(params?.seed) > 0 ? Number(params.seed) : 246813579);
  const [keepFixed, setKeepFixed] = useState(false);
  const [shuffleOrder, setShuffleOrder] = useState(true);
  const [gen, setGen] = useState(() => ({
    model: params?.model || '', width: params?.width || 1024, height: params?.height || 1024,
    steps: params?.steps || 14, scale: params?.scale || 5, sampler: params?.sampler || 'k_euler'
  }));
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [running, setRunning] = useState(false);
  const cancelRef = useRef(false);
  const models = options?.models || [];
  const samplers = options?.samplers || [];
  const tagSummary = useMemo(() => parseArtistDrawTags(input), [input]);

  const patchCandidate = (id: string, patch: Partial<Candidate>) =>
    setCandidates(list => list.map(item => item.id === id ? { ...item, ...patch } : item));

  const updateGen = (key: keyof typeof gen, value: any) => setGen(prev => ({ ...prev, [key]: value }));

  const draw = () => {
    if (!input.trim()) { onToast('先选中或粘贴一串画师 Tag'); return; }
    const recipes = drawArtistRecipes({ input, count, min: minWeight, max: maxWeight,
      seedMode, seed, keepFixed, shuffleOrder, idPrefix: `ad-${Date.now().toString(36)}` });
    if (!recipes.length) { onToast('这段里没有可抽的画师 Tag'); return; }
    setCandidates(recipes.map(recipe => ({ ...recipe, status: 'pending' })));
    onToast(`已抽出 ${recipes.length} 组推荐搭配`);
  };

  const generateOne = async (candidate: Candidate) => {
    if (!fixedPrompt.trim()) { onToast('固定提示词不能为空'); return; }
    patchCandidate(candidate.id, { status: 'generating', error: undefined });
    try {
      const record = await onGenerate({
        // 候选串顶掉固定串里原来画师串的位置，其它词不动；不追加到头/尾。
        prompt: replaceArtistSpan(fixedPrompt, input, candidate.prompt),
        // 这版画师串原样带上：落盘分段要按它写回，回填差异才看得见这一段的变化。
        artist: candidate.prompt, source: input,
        seed: candidate.seed,
        params: gen
      });
      patchCandidate(candidate.id, { status: 'done', record });
    } catch (error: any) {
      patchCandidate(candidate.id, { status: 'failed', error: error?.message || String(error) });
    }
  };

  const generateBatch = async () => {
    if (!candidates.length) { onToast('请先抽取候选'); return; }
    setRunning(true);
    cancelRef.current = false;
    for (const candidate of candidates) {
      if (cancelRef.current) break;
      await generateOne(candidate);
    }
    setRunning(false);
    if (!cancelRef.current) onToast(`这一批 ${candidates.length} 张已跑完`);
  };

  const retry = (candidate: Candidate) => {
    if (running) return;
    void generateOne(candidate);
  };

  const copyPrompt = (text: string) => {
    void navigator.clipboard?.writeText(text);
    onToast('候选 Tag 已复制');
  };

  return (
    <div className="artist-draw">
      <header className="artist-draw-head">
        <div className="artist-draw-title">
          <WandSparkles size={14} aria-hidden="true" />
          <span>画师串抽卡</span>
          <small>推荐搭配</small>
        </div>
        {/* 只留最常调的三个：抽几组、权重范围、开始抽卡；其余都收进「更多设置」 */}
        <div className="artist-draw-quick">
          <label>候选组数
            <NumberInput className="artist-draw-num" min={1} max={100} step={1} value={count} onChange={setCount} />
          </label>
          <label>权重范围
            <span className="artist-draw-range">
              <NumberInput className="artist-draw-num" min={0.05} max={10} step={0.1} value={minWeight}
                aria-label="最低权重" onChange={setMinWeight} />
              <span className="artist-draw-span">–</span>
              <NumberInput className="artist-draw-num" min={0.05} max={10} step={0.1} value={maxWeight}
                aria-label="最高权重" onChange={setMaxWeight} />
            </span>
          </label>
          <button type="button" className="mini primary artist-draw-start" onClick={draw}>
            <WandSparkles size={13} />开始抽卡
          </button>
        </div>
      </header>

      <div className="artist-draw-field">
        <label htmlFor="ad-input">画师串（可改）</label>
        <textarea id="ad-input" rows={3} value={input} onChange={e => setInput(e.target.value)}
          placeholder="artist:foo, 1.2::artist:bar::" spellCheck={false} />
        <span className="muted small-text">已识别 {tagSummary.length} 个 Tag{tagSummary.some(t => t.fixed) ? ` · 其中 ${tagSummary.filter(t => t.fixed).length} 个带手写权重` : ''}</span>
      </div>

      <details className="artist-draw-more">
        <summary><Settings2 size={12} aria-hidden="true" />更多设置<small>固定提示词 · 随机方式 · 出图参数</small></summary>
        <div className="artist-draw-more-body">
          <div className="artist-draw-field">
            <label htmlFor="ad-fixed">固定提示词</label>
            <textarea id="ad-fixed" rows={2} value={fixedPrompt}
              onChange={e => { setFixedTouched(true); setFixedPrompt(e.target.value); }}
              placeholder="画师串固定内容之外的正文" spellCheck={false} />
          </div>

          <div className="artist-draw-grid">
            <label>对照 Seed
              <select value={seedMode} onChange={e => setSeedMode(e.target.value as 'fixed' | 'random')}>
                <option value="fixed">全批固定</option><option value="random">每张随机</option>
              </select>
            </label>
            <label>Seed<NumberInput value={seed} onChange={setSeed}
              disabled={seedMode === 'random'} /></label>
            <label className="artist-draw-check"><input type="checkbox" checked={keepFixed}
              onChange={e => setKeepFixed(e.target.checked)} />保留手写权重</label>
            <label className="artist-draw-check"><input type="checkbox" checked={shuffleOrder}
              onChange={e => setShuffleOrder(e.target.checked)} />顺序随机</label>
            <span className="muted small-text artist-draw-hint">默认每组都重抽权重并打乱顺序；勾「保留手写权重」后带手写权重的 Tag 保持不变。</span>
          </div>

          <div className="artist-draw-grid">
            <label>模型<select value={gen.model} onChange={e => updateGen('model', e.target.value)}>
              {models.map((m: any) => <option key={m.key} value={m.key}>{m.label}</option>)}
            </select></label>
            <label>宽度<NumberInput step={64} value={gen.width} onChange={width => updateGen('width', width)} /></label>
            <label>高度<NumberInput step={64} value={gen.height} onChange={height => updateGen('height', height)} /></label>
            <label>步数<NumberInput min={1} max={50} value={gen.steps} onChange={steps => updateGen('steps', steps)} /></label>
            <label>CFG<NumberInput min={1} max={10} step={0.1} value={gen.scale} onChange={scale => updateGen('scale', scale)} /></label>
            <label>采样器<select value={gen.sampler} onChange={e => updateGen('sampler', e.target.value)}>
              {samplers.map((s: string) => <option key={s} value={s}>{s}</option>)}
            </select></label>
          </div>
        </div>
      </details>

      {candidates.length > 0 && <div className="artist-draw-actions">
        <button type="button" className="mini primary" disabled={running} onClick={() => void generateBatch()}>生成这一批（{candidates.length} 张）</button>
        {running && <button type="button" className="mini" onClick={() => { cancelRef.current = true; }}><Square size={12} />停止</button>}
      </div>}

      {candidates.length > 0 && <div className="artist-draw-list">
        {candidates.map((candidate, index) => {
          const image = candidate.record?.images?.[0];
          const fav = Boolean(image && favorites.includes(String(candidate.record?.id)));
          return (
            <article key={candidate.id} className={`artist-draw-card${candidate.status === 'done' ? ' is-done' : ''}`}>
              <div className={`artist-draw-shot is-${candidate.status}`}>
                {image?.url
                  ? <img src={image.url} alt={`候选 ${index + 1}`} />
                  : <span className={`artist-draw-shot-state is-${candidate.status}`}>{STATUS_LABEL[candidate.status]}</span>}
                <span className="artist-draw-index">{index + 1}</span>
              </div>
              {/* 画师词及权重：一眼能看清这组推荐搭配每个 Tag 抽到了多少 */}
              <div className="artist-draw-tags">
                {candidate.tags.map(tag => (
                  <span className="artist-draw-tag" key={tag.text} title={`${tag.text} · 权重 ${weightText(tag.weight)}`}>
                    <b>{weightText(tag.weight)}</b><span>{tag.text}</span>
                  </span>
                ))}
              </div>
              {candidate.error && <p className="artist-draw-error">{candidate.error}</p>}
              <div className="artist-draw-card-foot">
                <button type="button" className="artist-draw-apply"
                  title="把这一组权重放回原串里画师串的位置" onClick={() => onApply(candidate.prompt, input)}>
                  <Check size={12} />应用到 {candidate.tags.length} 画师串
                </button>
                <button type="button" className="mini" title="复制候选 Tag" aria-label="复制候选 Tag"
                  onClick={() => copyPrompt(candidate.prompt)}><Copy size={12} /></button>
                {candidate.status === 'failed' && <button type="button" className="mini" title="重试这张" aria-label="重试这张"
                  onClick={() => retry(candidate)}><RotateCcw size={12} /></button>}
                {image && <button type="button" className={`mini${fav ? ' is-active' : ''}`} title="收藏这张" aria-label="收藏这张"
                  onClick={() => onToggleFavorite(String(candidate.record.id))}>
                  <Star size={12} fill={fav ? 'currentColor' : 'none'} />
                </button>}
              </div>
            </article>
          );
        })}
      </div>}
    </div>
  );
}
