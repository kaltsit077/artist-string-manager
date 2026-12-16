import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, ImageOff, Link2 } from 'lucide-react';
import { attachArchive } from '../../lib/archive';
import { loadGenRecord } from '../../lib/gen-history-store';
import { categoryOptions, findReusableCard, looksLikeArtistString, normKey } from '../../lib/domain';
import { normalizeSegments, segmentGroupOf, type PromptSegment } from '../../lib/format';
import { useLibrary } from '../../store/library';
import type { ArchiveRecord, ArchiveRoleItem, Entry, Groups, Tag } from '../../types';
import { HistoryImagePicker } from '../ui/HistoryImagePicker';
import { GroupSelect } from '../library/GroupSelect';
import { Modal } from '../ui/Modal';

/**
 * 统一归档弹层：生成页的结果与历史页的记录共用同一组件。
 * 一次完成分段角色指派 → 质量卡/画师串卡创建或复用 → variants 关联 → 预览图指定 → 写回 archive。
 *
 * 分段的 group 只读展示（空值解释为 unassigned「未分组」），归档角色另记在 archive.roles，
 * 两者互不写回：自动预标只填这里的选择，不碰原分段的 group。
 */

type Role = 'quality' | 'artist';
type SegmentRole = { id: string; text: string; group: string; role: Role | '' };
type CardChoice = { name: string; index: number };
type ArchiveImage = { file: string; url: string; abs: string };

function initialRoles(record: any): SegmentRole[] {
  return normalizeSegments(record?.fields)
    .filter((seg: PromptSegment) => Boolean(seg.text?.trim()))
    .map((seg: PromptSegment) => ({
      id: seg.id,
      text: seg.text,
      group: segmentGroupOf(seg.group),
      // 自动预标只是候选：命中画师串判据就预选 artist，其余预选 quality，用户可逐段改。
      role: (looksLikeArtistString(seg.text) ? 'artist' : 'quality') as Role | ''
    }));
}

function joinSegments(list: SegmentRole[], role: Role): string {
  return list.filter(item => item.role === role)
    .map(item => String(item.text || '').trim())
    .filter(Boolean)
    .join(',\n');
}

/** 卡片显示名：优先用户填的，否则正文截断。 */
function cardName(custom: string, text: string): string {
  return custom.trim() || String(text || '').replace(/\s+/g, ' ').slice(0, 28);
}

export function ArchiveDialog(props: {
  open: boolean;
  record: any | null;
  image: ArchiveImage | null;
  onClose: () => void;
  onArchived?: (recordId: string) => void;
}) {
  const { open, record, image: sourceImage, onClose, onArchived } = props;
  const lib = useLibrary();
  const { groups } = lib;

  const [roles, setRoles] = useState<SegmentRole[]>([]);
  const [qualityName, setQualityName] = useState('');
  const [artistName, setArtistName] = useState('');
  const [qualityGroup, setQualityGroup] = useState('画面质量');
  const [artistGroup, setArtistGroup] = useState('画师串');
  const [qualityReuse, setQualityReuse] = useState<CardChoice | null>(null);
  const [artistReuse, setArtistReuse] = useState<CardChoice | null>(null);
  const [image, setImage] = useState<ArchiveImage | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  // 摘要记录不带 fields / negative（分段快照与负面词）：打开弹层时按需拉取全文。
  const [fullRecord, setFullRecord] = useState<any>(null);
  useEffect(() => {
    if (!open || !record || !record.summarized || !record.id) { setFullRecord(null); return; }
    let alive = true;
    setFullRecord(null);
    void loadGenRecord(record.id).then(full => { if (alive) setFullRecord(full || null); });
    return () => { alive = false; };
  }, [open, record?.id, record?.summarized]);
  const effectiveRecord = record?.summarized
    ? (fullRecord && String(fullRecord.id) === String(record.id) ? fullRecord : null)
    : record;

  // 每次打开按当前记录重置，不沿用上一次的选择（摘要要等全文到位再初始化分段角色）。
  useEffect(() => {
    if (!open || !effectiveRecord) return;
    setRoles(initialRoles(effectiveRecord));
    setQualityName('');
    setArtistName('');
    setQualityGroup(groups['画面质量'] ? '画面质量' : (categoryOptions(groups)[0]?.key || ''));
    setArtistGroup(groups['画师串'] ? '画师串' : (categoryOptions(groups).find(item => /画师/.test(item.key))?.key || ''));
    setQualityReuse(null);
    setArtistReuse(null);
    setImage(sourceImage);
    setBusy(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, record?.id, effectiveRecord, sourceImage?.file]);

  const qualityText = useMemo(() => joinSegments(roles, 'quality'), [roles]);
  const artistText = useMemo(() => joinSegments(roles, 'artist'), [roles]);
  const recordNegative = String(effectiveRecord?.negative || '').trim();

  const setRole = (id: string, role: Role | '') => {
    setRoles(prev => prev.map(item => (item.id === id ? { ...item, role } : item)));
    // 角色变了，按正文推断的复用命中作废。
    setQualityReuse(null);
    setArtistReuse(null);
  };

  const findQuality = () => {
    const hit = findReusableCard(groups, qualityGroup, qualityText);
    setQualityReuse(hit ? { name: hit.name, index: hit.index } : null);
  };
  const findArtist = () => {
    const hit = findReusableCard(groups, artistGroup, artistText);
    setArtistReuse(hit ? { name: hit.name, index: hit.index } : null);
  };

  const save = async () => {
    if (!record || busy) return;
    if (!qualityText && !artistText) { lib.toast('先给至少一段指派用途'); return; }
    if (!image?.abs) { lib.toast('这条记录没有可归档的图片'); return; }
    setBusy(true);
    try {
      const at = Date.now();
      const roleItems: ArchiveRoleItem[] = [];
      // 在 mutate 内直接记下落地卡片的身份；mutate 之后 lib.groups 还是本次渲染的旧快照，不能据此找新卡。
      const landed: Array<{ group: string; index: number; tag: Tag }> = [];
      const source = { recordId: String(record.id), createdAt: String(record.createdAt || ''), image: image.file, at };

      // 卡片写入一次完成：建/复用两张卡、写正文与负面、variants 关联、只读来路标记。
      await lib.mutate((draft: Groups) => {
        let artistRefName = '';

        if (artistText) {
          const hit = artistReuse ?? findReusableCard(draft, artistGroup, artistText);
          let tag: Tag;
          if (hit) {
            tag = draft[artistGroup].tags![hit.index];
            tag.uses = (Number(tag.uses) || 0) + 1;
            artistRefName = String(tag.display_name || '').trim() || artistText;
          } else {
            tag = {
              text: artistText, weight: 1, link: '', folder: '', display_name: artistName.trim(),
              labels: ['整串', '归档'], note: '', uses: 1, favorite: false
            };
            const list = draft[artistGroup].tags || (draft[artistGroup].tags = []);
            list.unshift(tag);
            artistRefName = cardName(artistName, artistText);
            tag.display_name = artistRefName;
          }
          tag.source = { ...source };
          if (artistText) landed.push({ group: artistGroup, index: draft[artistGroup].tags!.indexOf(tag), tag });
          // 画师串卡不存反向引用；关联只写质量卡的 variants。
          roleItems.push({ role: hit ? 'reuseArtist' : 'artist', segmentId: 'artist', target: { group: artistGroup, name: artistRefName } });
        }

        if (qualityText) {
          const hit = qualityReuse ?? findReusableCard(draft, qualityGroup, qualityText);
          let tag: Tag;
          if (hit) {
            tag = draft[qualityGroup].tags![hit.index];
            tag.uses = (Number(tag.uses) || 0) + 1;
          } else {
            tag = {
              text: qualityText, weight: 1, ...(recordNegative ? { negative: recordNegative } : {}),
              link: '', folder: '', display_name: qualityName.trim(),
              labels: ['整串', '归档'], note: '', uses: 1, favorite: false
            };
            const list = draft[qualityGroup].tags || (draft[qualityGroup].tags = []);
            list.unshift(tag);
          }
          // 唯一写入点：质量卡 variants 挂画师串引用。
          if (artistRefName) tag.variants = [{ group: artistGroup, name: artistRefName }];
          tag.source = { ...source };
          landed.push({ group: qualityGroup, index: draft[qualityGroup].tags!.indexOf(tag), tag });
          roleItems.push({ role: hit ? 'reuseQuality' : 'quality', segmentId: 'quality', target: { group: qualityGroup, name: cardName(qualityName, qualityText) } });
        }
      });

      // 预览图从生成图导入到两张卡的图片目录并设为首选，复用词库既有入口。
      for (const entry of landed) {
        try { await lib.importHistoryPreview(entry, image.abs); }
        catch (e: any) { lib.toast(`预览图导入失败：${e?.message || e}`); }
      }

      // 源头记录写完整 archive；卡片侧只有只读来路标记。
      const archive: ArchiveRecord = { at, image: image.file, roles: roleItems };
      const ok = await attachArchive(String(record.id), archive);
      if (!ok) lib.toast('归档关联写入失败：找不到这条生成记录');
      else {
        lib.toast(`已归档：${[qualityText && '画面质量', artistText && '画师串'].filter(Boolean).join(' + ')}`);
        onArchived?.(String(record.id));
      }
      onClose();
    } catch (e: any) {
      lib.toast(`归档失败：${e?.message || e}`);
    } finally {
      setBusy(false);
    }
  };

  if (!record) return null;
  const canArchive = Boolean(qualityText || artistText);
  const norm = (text: string) => normKey(text).slice(0, 80);

  return (
    <Modal
      open={open}
      size="wide"
      title="归档到词库"
      subtitle="生成记录是源头 · 卡片是归档后的可复用资产 · 一次完成拆分、建卡、关联与预览"
      onClose={onClose}
      footer={(
        <>
          <button type="button" className="ghost" onClick={onClose}>取消</button>
          <span className="grow" />
          <button type="button" className="primary" disabled={!canArchive || busy} onClick={() => void save()}>
            <Link2 size={14} /> {busy ? '归档中…' : '归档'}
          </button>
        </>
      )}
    >
      <div className="archive-dialog">
        <section className="archive-block">
          <h3>1 · 分段用途</h3>
          <p className="muted small-text">「未分组」表示尚未归类；用途只记在本次归档里，不改写分段自身。预标只是候选，可逐段改。</p>
          <div className="archive-segments">
            {roles.length ? roles.map(item => (
              <div className="archive-seg" key={item.id}>
                <div className="archive-seg-text" title={item.text}>{item.text}</div>
                <span className="archive-seg-group" title="分段自身的分组（只读）">{item.group}</span>
                <select aria-label="归档用途" value={item.role} onChange={e => setRole(item.id, e.target.value as Role | '')}>
                  <option value="">不归档</option>
                  <option value="quality">画面质量</option>
                  <option value="artist">画师串</option>
                </select>
              </div>
            )) : <p className="empty">这条记录没有可归档的分段正文。</p>}
          </div>
        </section>

        <section className="archive-block archive-two">
          <div>
            <h3>2 · 画面质量卡</h3>
            <div className="archive-field"><span>目标分组</span>
              <GroupSelect value={qualityGroup} onChange={key => { setQualityGroup(key); setQualityReuse(null); }}
                ariaLabel="画面质量卡目标分组" />
            </div>
            <label className="archive-field">卡片名称（可留空）
              <input value={qualityName} onChange={e => setQualityName(e.target.value)} placeholder="用正文当名称" />
            </label>
            <div className="archive-preview-text" title={qualityText}>{qualityText || '（没有指派到画面质量的分段）'}</div>
            <div className="archive-reuse">
              <button type="button" className="mini" disabled={!qualityText} onClick={findQuality}>查找同内容卡并复用</button>
              {qualityReuse && <span className="archive-hit">将复用「{qualityReuse.name}」</span>}
            </div>
            {recordNegative && <p className="muted small-text">负面提示词随卡保存（{recordNegative.length} 字），归档后可在词库里改。</p>}
          </div>

          <div>
            <h3>3 · 画师串卡</h3>
            <div className="archive-field"><span>目标分组</span>
              <GroupSelect value={artistGroup} onChange={key => { setArtistGroup(key); setArtistReuse(null); }}
                ariaLabel="画师串卡目标分组" />
            </div>
            <label className="archive-field">卡片名称（可留空）
              <input value={artistName} onChange={e => setArtistName(e.target.value)} placeholder="用正文当名称" />
            </label>
            <div className="archive-preview-text" title={artistText}>{artistText || '（没有指派到画师串的分段）'}</div>
            <div className="archive-reuse">
              <button type="button" className="mini" disabled={!artistText} onClick={findArtist}>查找同内容卡并复用</button>
              {artistReuse && <span className="archive-hit">将复用「{artistReuse.name}」</span>}
            </div>
          </div>
        </section>

        <section className="archive-block">
          <h3>4 · 关联与预览</h3>
          <div className="archive-link-row">
            <span className="archive-mini-thumb">
              {image?.url ? <img src={image.url} alt="" /> : <ImageOff size={18} />}
            </span>
            <span className="archive-link-text">
              画师串卡将写入画面质量卡的 <code>variants</code>（{norm(artistText) || '—'}）
              <br />
              <span className="muted small-text">预览图：{image?.file || '无'} · 从生成图导入到卡片目录</span>
            </span>
            <button type="button" className="mini" onClick={() => setHistoryOpen(true)}>换一张图…</button>
            <ArrowRight size={16} className="archive-link-arrow" />
          </div>
        </section>
      </div>
      <HistoryImagePicker open={historyOpen} onClose={() => setHistoryOpen(false)}
        title="为归档挑一张生成图"
        onPick={picked => setImage({ file: picked.file, url: picked.url, abs: picked.abs })} />
    </Modal>
  );
}
