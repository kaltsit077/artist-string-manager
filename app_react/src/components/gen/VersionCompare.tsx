import { useState } from 'react';
import { versionDiff } from '../../lib/lineage-view';
import { Modal } from '../ui/Modal';

/** 两版对比：并排或叠在一起拖分界线，下面写提示词与参数的差异。 */
export function VersionCompare(props: {
  open: boolean;
  before: any;
  after: any;
  onClose: () => void;
}) {
  const { open, before, after, onClose } = props;
  const [overlap, setOverlap] = useState(false);
  const [split, setSplit] = useState(50);
  const beforeUrl = before?.images?.[0]?.url || '';
  const afterUrl = after?.images?.[0]?.url || '';
  const diffs = before && after ? versionDiff(before, after) : [];

  return (
    <Modal open={open} title="两版对比" subtitle={`第 ${Number(before?.number || 0)} 版 → 第 ${Number(after?.number || 0)} 版`}
      size="wide" onClose={onClose}
      footer={<>
        <button type="button" className={`mini${overlap ? ' is-active' : ''}`} onClick={() => setOverlap(v => !v)}>
          {overlap ? '叠图' : '并排'}
        </button>
        {overlap && <input type="range" min={0} max={100} value={split} aria-label="对比分界线"
          onChange={event => setSplit(Number(event.target.value))} />}
        <span className="grow" />
        <button type="button" className="primary" onClick={onClose}>完成</button>
      </>}>
      <div className={`version-compare-images${overlap ? ' is-overlap' : ''}`}>
        <div className="compare-side"><img src={beforeUrl} alt="上一版" /><span>上一版</span></div>
        {overlap ? (
          <div className="compare-overlap">
            <img src={beforeUrl} alt="上一版" />
            <img src={afterUrl} alt="当前版" style={{ clipPath: `inset(0 0 0 ${split}%)` }} />
            <span className="compare-split" style={{ left: `${split}%` }} />
          </div>
        ) : (
          <div className="compare-side"><img src={afterUrl} alt="当前版" /><span>当前版</span></div>
        )}
      </div>
      <div className="version-compare-diff">
        <strong>改了什么</strong>
        {diffs.length ? <ul>{diffs.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p className="muted">没有可计算的变化。</p>}
      </div>
    </Modal>
  );
}
