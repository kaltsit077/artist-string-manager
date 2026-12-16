import { useMemo, useState } from 'react';
import { buildWork, worksOf } from '../../lib/lineage-view';
import { GenThumb } from '../ui/GenThumb';
import { Modal } from '../ui/Modal';

const CARD_W = 132, CARD_H = 84, GAP = 28, ROW_H = 118, PAD = 16;

/** 分支总览：每条分支一行，版本卡片之间按 parentId 连线；可缩放、平移、点选。 */
export function BranchMap(props: {
  open: boolean;
  history: any[];
  currentId?: string;
  onClose: () => void;
  onSelect: (record: any) => void;
}) {
  const { open, history, currentId, onClose, onSelect } = props;
  const works = useMemo(() => worksOf(history), [history]);
  const [workId, setWorkId] = useState(() =>
    String(history.find(rec => String(rec.id) === String(currentId))?.workId || works[0]?.workId || ''));
  const [zoom, setZoom] = useState(1);
  const work = useMemo(() => buildWork(history, workId), [history, workId]);

  const nodes = useMemo(() => {
    const map = new Map<string, { row: number; col: number; rec: any }>();
    work?.branches.forEach((branch, row) => branch.versions.forEach((rec, col) => {
      map.set(String(rec.id), { row, col, rec });
    }));
    return map;
  }, [work]);

  const lines = useMemo(() => {
    const out: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    for (const node of nodes.values()) {
      const parent = node.rec.parentId ? nodes.get(String(node.rec.parentId)) : null;
      if (!parent) continue;
      out.push({
        x1: PAD + parent.col * (CARD_W + GAP) + CARD_W,
        y1: PAD + parent.row * ROW_H + CARD_H / 2,
        x2: PAD + node.col * (CARD_W + GAP),
        y2: PAD + node.row * ROW_H + CARD_H / 2
      });
    }
    return out;
  }, [nodes]);

  const maxCols = useMemo(() => Math.max(1, ...[...nodes.values()].map(n => n.col + 1)), [nodes]);
  const width = PAD * 2 + maxCols * (CARD_W + GAP) - GAP;
  const height = PAD * 2 + Math.max(1, work?.branches.length || 0) * ROW_H;

  return (
    <Modal open={open} title="分支总览" subtitle="每条分支一行，连线指向分叉来源" size="wide" onClose={onClose}
      footer={<>
        <span className="muted small-text">滚轮或按钮缩放 · 拖动滚动查看</span>
        <button type="button" className="mini" onClick={() => setZoom(z => Math.max(0.5, z - 0.15))}>−</button>
        <span className="cw-zoom">{Math.round(zoom * 100)}%</span>
        <button type="button" className="mini" onClick={() => setZoom(z => Math.min(1.6, z + 0.15))}>+</button>
        <button type="button" className="primary" onClick={onClose}>完成</button>
      </>}>
      <div className="branch-map-tools">
        <select value={workId} aria-label="选择作品" onChange={event => setWorkId(event.target.value)}>
          {works.map(item => <option key={item.workId} value={item.workId}>
            作品 {String(item.root.id).slice(-8)} · {item.versions} 版
          </option>)}
        </select>
      </div>
      <div className="branch-map-scroll">
        <div className="branch-map-stage" style={{ width: width * zoom, height: height * zoom }}>
          <div className="branch-map-world" style={{ width, height, transform: `scale(${zoom})` }}>
            <svg className="branch-map-lines" width={width} height={height} aria-hidden="true">
              {lines.map((line, index) => <line key={index} {...line} />)}
            </svg>
            {work?.branches.map((branch, row) => (
              <div className="branch-map-label" key={branch.id} style={{ top: PAD + row * ROW_H }}>
                {branch.label}
              </div>
            ))}
            {[...nodes.values()].map(node => {
              const img = node.rec.images?.[0];
              return (
                <button type="button" key={String(node.rec.id)}
                  className={`branch-map-card${String(node.rec.id) === String(currentId) ? ' is-current' : ''}`}
                  style={{ left: PAD + node.col * (CARD_W + GAP), top: PAD + node.row * ROW_H }}
                  onClick={() => { onSelect(node.rec); onClose(); }}>
                  <span className="branch-map-thumb">{img?.file ? <GenThumb rel={img.file} alt="" waitClassName="branch-map-wait" /> : <span>—</span>}</span>
                  <span>第 {Number(node.rec.number || node.col + 1)} 版</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </Modal>
  );
}
