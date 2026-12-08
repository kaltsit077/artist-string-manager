import { useMemo, useState } from 'react';
import { buildWork, versionDiff, worksOf } from '../../lib/lineage-view';

/** 版本线：一条作品线一行，每版写相对上一版改了什么；不连线、不另写变更日志。 */
export function VersionLine(props: {
  history: any[];
  currentId?: string;
  onSelect: (record: any) => void;
  onContinue: (record: any) => void;
  onBackfill: (record: any) => void;
}) {
  const { history, currentId, onSelect, onContinue, onBackfill } = props;
  const works = useMemo(() => worksOf(history), [history]);
  const [workId, setWorkId] = useState(() =>
    String(history.find(rec => String(rec.id) === String(currentId))?.workId || works[0]?.workId || ''));
  const work = useMemo(() => buildWork(history, workId), [history, workId]);

  if (!works.length) return <p className="muted small-text">还没有版本。生成一张后，这里会按一条线记下每次改动。</p>;

  return (
    <div className="version-line">
      <select className="version-work" value={workId} aria-label="选择作品"
        onChange={event => setWorkId(event.target.value)}>
        {works.map(item => <option key={item.workId} value={item.workId}>
          作品 {String(item.root.id).slice(-8)} · {item.versions} 版
        </option>)}
      </select>
      {work?.branches.map(branch => (
        <section className="version-branch" key={branch.id}>
          <h4>{branch.label}<span>{branch.versions.length} 版</span></h4>
          {branch.versions.map((rec, index) => {
            const prev = index > 0 ? branch.versions[index - 1] : null;
            const diff = versionDiff(prev, rec);
            const img = rec.images?.[0];
            const active = String(rec.id) === String(currentId);
            return (
              <article key={String(rec.id)} className={`version-row${active ? ' is-current' : ''}`}
                onClick={() => onSelect(rec)}>
                <span className="version-thumb">
                  {img?.url ? <img src={img.url} alt="" /> : <span>—</span>}
                </span>
                <div className="version-main">
                  <strong>第 {Number(rec.number || index + 1)} 版</strong>
                  <span className="version-diff">{diff.join(' · ')}</span>
                </div>
                <span className="version-actions">
                  <button type="button" className="mini" onClick={event => { event.stopPropagation(); onContinue(rec); }}>继续</button>
                  <button type="button" className="mini" onClick={event => { event.stopPropagation(); onBackfill(rec); }}>对照回填</button>
                </span>
              </article>
            );
          })}
        </section>
      ))}
    </div>
  );
}
