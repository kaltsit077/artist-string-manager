import { useCallback, useEffect, useRef, useState } from 'react';
import { getApi } from '../../lib/api';
import {
  dictResultsToTags, groupLabel, isParentGroup, MERGE_GROUP, normKey, sectionLabel
} from '../../lib/domain';
import { canGoNext, PAGE_SIZE, pageCountOf } from '../../lib/pagination';
import { invalidateList } from '../../lib/thumbs';
import type { TagConflict } from '../../lib/tag-conflict';
import { useLibrary } from '../../store/library';
import type { DictItem, Tag } from '../../types';
import { DictPanel } from './DictPanel';
import { FormDialog, Modal } from '../ui/Modal';
import { Pager } from '../ui/Pager';
import { SearchSelect } from '../ui/SearchSelect';
import { GroupSelect } from '../library/GroupSelect';

type Post = {
  id: number;
  preview: string;
  thumb: string;
  file: string;
  url: string;
  artist: string;
  artistTags: string[];
  copyrightTags: string[];
  characterTags: string[];
  generalTags: string[];
  metaTags: string[];
};

type PostImage = { url: string; src: string };

// 从词库右键带过来的检索意图：artist=搜画师作品（可设为该词条预览图），tag=查标签词典释义。
export type DictIntent = {
  query: string;
  mode: 'artist' | 'tag';
  source: { group: string; tag: Tag } | null;
  at: number;
};

// 词典页：左侧词典检索（建组 / 临时组合 / 加入当前分组），右侧 Danbooru 在线图库。
// compact：放进画布模块窗口时只留词典检索，图库需要宽度，窄窗里排不下。
export function DictView({ intent = null, onIntentDone, compact = false }: {
  intent?: DictIntent | null;
  onIntentDone?: () => void;
  compact?: boolean;
}) {
  const api = getApi();
  const lib = useLibrary();
  const { groups, sections, current, separator, toast } = lib;

  const [query, setQuery] = useState('');
  const [posts, setPosts] = useState<Post[]>([]);
  const [page, setPage] = useState(1);
  // 0 = 计数失败/未知，此时只显示「第 X 页」并靠「本页满页」判断能否续页。
  const [total, setTotal] = useState(0);
  const pageCount = pageCountOf(total);
  const [images, setImages] = useState<Record<string, PostImage>>({});
  const [searching, setSearching] = useState(false);
  const [detail, setDetail] = useState<Post | null>(null);
  const [buildOpen, setBuildOpen] = useState<{ open: boolean; name: string; items: DictItem[] }>({ open: false, name: '', items: [] });
  const [buildSection, setBuildSection] = useState('');
  const [previewFor, setPreviewFor] = useState<{ open: boolean; url: string }>({ open: false, url: '' });
  const [previewGroup, setPreviewGroup] = useState('');
  const [previewTag, setPreviewTag] = useState('');
  const [source, setSource] = useState<{ group: string; tag: Tag } | null>(null);
  const [savingPreview, setSavingPreview] = useState(false);
  const [focusDict, setFocusDict] = useState('');

  // Danbooru 缩略图必须先由主进程缓存到本地，再换成 file:// 路径，否则会被 CORS 拦掉。
  const loadImage = useCallback(async (url: string) => {
    if (!url || images[url]) return;
    try {
      const src = await api?.danbooruImage(url);
      if (src) setImages(prev => ({ ...prev, [url]: { url, src } }));
    } catch { /* 图片失败不阻塞列表 */ }
  }, [api, images]);

  // 记住上次实际检索的词：翻页沿用它可以避免「改了输入框没搜索就翻页」用错词。
  const searched = useRef('');
  const search = async (raw?: string, targetPage = 1, withCount = false) => {
    const value = String(raw ?? query).trim();
    if (!value) return;
    searched.current = value;
    setSearching(true);
    try {
      // 计数只在换词时取一次：翻页沿用总数，少一次请求也少一次限流。计数挂了也能靠本页条数翻。
      if (withCount) {
        const count = await api?.danbooruCount(value);
        setTotal(Number(count) || 0);
      }
      const list = await api?.danbooruSearch(value, PAGE_SIZE, targetPage);
      const next = Array.isArray(list) ? list : [];
      setPosts(next);
      setPage(targetPage);
      if (!next.length) toast('Danbooru 没有匹配的图');
      for (const post of next.slice(0, 8)) void loadImage(post.preview);
    } catch (e: any) {
      toast(`Danbooru 搜索失败：${String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*/, '')}`);
    } finally { setSearching(false); }
  };

  // 换词一律回到第 1 页并重新取总数；换页沿用上次检索词与总数。
  const searchNew = () => { void search(query, 1, true); };
  const canNext = canGoNext(page, pageCount, posts.length);

  // 词库右键带词进来：画师模式直接搜作品并绑定来源词条，普通词条只把词填进左侧词典。
  const lastIntent = useRef(0);
  useEffect(() => {
    if (!intent || intent.at === lastIntent.current) return;
    lastIntent.current = intent.at;
    setSource(intent.source);
    setDetail(null);
    setPosts([]);
    setQuery(intent.query);
    setFocusDict(intent.mode === 'tag' ? intent.query : '');
    if (intent.mode === 'artist' && intent.query) void search(intent.query, 1, true);
    onIntentDone?.();
    // 意图按 at 时间戳消费一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent]);

  const addToCurrent = async (item: DictItem) => {
    if (!current || current === MERGE_GROUP || isParentGroup(groups, current)) {
      toast('先在「词库」选一个具体分组（不能是整合串或父分类）');
      return;
    }
    const exists = (groups[current]?.tags || []).some(tag => normKey(tag.text) === normKey(item.tag));
    if (exists) return toast('当前分组里已经有这个 tag');
    await lib.mutate(draft => {
      const group = draft[current];
      if (!group) return;
      group.tags = group.tags || [];
      group.tags.push({
        text: item.tag, weight: 1, link: '', folder: '', display_name: '',
        labels: [], note: current.startsWith('画师') ? '' : (item.zh || ''), uses: 0, favorite: false
      });
    });
    toast(`已加入「${groupLabel(groups, current)}」：${item.tag}`);
  };

  const buildGroup = async (name: string) => {
    const key = name.trim();
    if (!key) return;
    if (groups[key]) { toast('同名分组已存在'); return; }
    // 复用 domain 的转换，避免组件里再写一遍 tag 构造。
    const tags = dictResultsToTags(buildOpen.items);
    if (!tags.length) { toast('没有可写入的词条'); return; }
    await lib.createGroup(key, { tags, section: buildSection || undefined, sort_mode: 'asc' });
    setBuildOpen({ open: false, name: '', items: [] });
    toast(`已用 ${tags.length} 个搜索结果建组「${key}」`);
  };

  const addTags = async (tags: string[], kind: 'artist' | 'character' | 'other') => {
    const list = tags.filter(Boolean);
    if (!list.length) return;
    const fallbackTag = groups['词条'] ? '词条' : Object.keys(groups).find(key => !key.startsWith('画师') && !isParentGroup(groups, key)) || '';
    const target = kind === 'artist'
      ? Object.keys(groups).find(key => key.startsWith('画师') && !isParentGroup(groups, key)) || ''
      : fallbackTag;
    if (!target) { toast('找不到可写入的分组'); return; }
    let suggested: string[] = [];
    try { suggested = ((await api?.promptParse(list.join(', ')))?.entries || []).map(entry => entry.suggested || ''); } catch { /* 用兜底 */ }
    const entries = list.map((text, index) => ({
      text,
      weight: 1,
      zh: '',
      section: '',
      target: kind === 'artist' ? target : (groups[suggested[index]] ? suggested[index] : target),
      isArtistPrefix: false
    }));
    try {
      const result = await api?.promptCommit({ name: '', raw: '', entries, saveRaw: false, importEntries: true, skipDuplicates: true, mode: 'merge', conflictMode: 'report' });
      await lib.reload();
      const conflicts = (result?.conflicts || []).map(item => ({
        key: String(item.key || `${item.group}\u0000${normKey(item.incoming?.text)}`),
        group: item.group, existingIndex: item.existingIndex, existing: item.existing, incoming: item.incoming
      })) as TagConflict[];
      if (conflicts.length) await lib.askTagConflicts(conflicts);
      toast(`已加入 ${result?.added || 0} 条${conflicts.length ? `，${conflicts.length} 条重名待选择` : result?.skipped ? `（跳过重复 ${result.skipped} 条）` : ''}`);
    } catch (e: any) { toast(`加入失败：${e?.message || e}`); }
  };

  const setPreview = async () => {
    if (!previewFor.url || !previewGroup || !previewTag) return;
    const tag = (groups[previewGroup]?.tags || []).find(item => item.text === previewTag);
    if (!tag) { toast('这个分组里没有该词条'); return; }
    try {
      await api?.danbooruImport({ group: previewGroup, tag, url: previewFor.url });
      await lib.reload();
      setPreviewFor({ open: false, url: '' });
      toast(`已设为「${groupLabel(groups, previewGroup)}」里该词条的预览图`);
    } catch (e: any) { toast(`设置预览图失败：${e?.message || e}`); }
  };

  // 来源词条直连：从词库右键进来时，详情页一键把这张图设为那条词条的预览图。
  const setSourcePreview = async (post: Post) => {
    if (!source) return;
    setSavingPreview(true);
    try {
      const result = await api?.danbooruImport({ group: source.group, tag: { text: source.tag.text }, url: post.file || post.preview });
      invalidateList(result?.folder || source.tag.folder);
      await lib.reload();
      setDetail(null);
      toast(`已设为「${source.tag.text}」的预览图`);
    } catch (e: any) {
      toast(`设置预览图失败：${String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*/, '')}`);
    } finally { setSavingPreview(false); }
  };

  const tagGroups = (post: Post) => [
    { key: 'artist', title: '画师', tags: post.artistTags },
    { key: 'copyright', title: '作品', tags: post.copyrightTags },
    { key: 'character', title: '角色', tags: post.characterTags },
    { key: 'general', title: '通用', tags: post.generalTags },
    { key: 'meta', title: '元数据', tags: post.metaTags }
  ].filter(group => group.tags.length);

  return (
    <div className={`dict-view${compact ? ' is-canvas' : ''}`}>
      <aside className="dict-side">
        <DictPanel
          title="Danbooru 词典"
          separator={separator.replaceAll('\\n', '\n')}
          autoFocus
          focusQuery={focusDict}
          onToast={toast}
          onAdd={item => { void addToCurrent(item); }}
          onBuildGroup={(q, results) => {
            setBuildSection(current ? (groups[current]?.section || '') : '');
            setBuildOpen({ open: true, name: q, items: results });
          }}
        />
      </aside>

      {!compact && (
      <section className="danbooru-pane">
        <header className="pane-head">
          <span>{source ? `画师作品 · 设为「${source.tag.text}」预览图` : 'Danbooru 在线'}</span>
          <input
            className="search-input"
            value={query}
            placeholder="搜作品 / 角色 / 画师：blue_archive"
            onChange={event => setQuery(event.target.value)}
            onKeyDown={event => { if (event.key === 'Enter') searchNew(); }}
          />
          <button type="button" className="primary small" onClick={searchNew} disabled={searching}>
            {searching ? '搜索中…' : '搜索'}
          </button>
        </header>

        <div className="post-grid">
          {posts.length === 0 && <p className="empty-hint">搜索 Danbooru 图片</p>}
          {posts.map(post => (
            <button
              key={post.id}
              type="button"
              className="post-card"
              onClick={() => {
                setDetail(post);
                void loadImage(post.preview);
                for (const url of [post.thumb]) void loadImage(url);
              }}
            >
              <div className="post-thumb">
                {images[post.thumb]?.src || images[post.preview]?.src
                  ? <img src={images[post.thumb]?.src || images[post.preview]?.src} alt="" loading="lazy" />
                  : <span className="post-thumb-empty" onMouseEnter={() => { void loadImage(post.thumb); }}>加载中…</span>}
              </div>
              <span className="post-meta">{post.artist || '—'}</span>
            </button>
          ))}
        </div>

        <Pager
          page={page}
          pageCount={pageCount}
          canNext={canNext}
          label="图库翻页"
          disabled={searching || !posts.length}
          onPage={next => { void search(searched.current, next); }}
        />
      </section>
      )}

      <Modal
        open={Boolean(detail)}
        title={`Danbooru #${detail?.id || ''}`}
        subtitle={detail?.artist || ''}
        onClose={() => setDetail(null)}
        size="lg"
        footer={(
          <>
            {detail && <button type="button" className="ghost" onClick={() => api?.openLink(detail.url)}>在浏览器打开</button>}
            {detail && source && (
              <button type="button" className="primary" disabled={savingPreview} onClick={() => { void setSourcePreview(detail); }}>
                {savingPreview ? '设置中…' : `设为「${source.tag.text}」预览图`}
              </button>
            )}
            {detail && !source && <button type="button" className="ghost" onClick={() => {
              setPreviewGroup(current && groups[current] ? current : '');
              setPreviewTag('');
              setPreviewFor({ open: true, url: detail.file });
            }}>设为词条预览图…</button>}
            <button type="button" className="ghost" onClick={() => setDetail(null)}>关闭</button>
          </>
        )}
      >
        {detail && (
          <div className="post-detail">
            <div className="post-detail-image">
              {images[detail.preview]?.src
                ? <img src={images[detail.preview]?.src} alt="" />
                : <span className="muted">图片加载中…</span>}
            </div>
            <div className="post-detail-tags">
              {tagGroups(detail).map(group => (
                <section key={group.key} className="db-group">
                  <header>
                    <span>{group.title}（{group.tags.length}）</span>
                    <button
                      type="button" className="mini"
                      onClick={() => addTags(group.tags, group.key === 'artist' ? 'artist' : group.key === 'character' ? 'character' : 'other')}
                    >整组加入</button>
                  </header>
                  <div className="db-chips">
                    {group.tags.map(tag => (
                      <button
                        key={tag}
                        type="button"
                        className="db-chip"
                        title={`加入「${tag}」`}
                        onClick={() => addTags([tag], group.key === 'artist' ? 'artist' : group.key === 'character' ? 'character' : 'other')}
                      >{tag}<span className="db-add">＋</span></button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </div>
        )}
      </Modal>

      <FormDialog
        open={buildOpen.open}
        title="用搜索结果建组"
        hint={`${buildOpen.items.length} 条结果会写入新分组，中文说明取自词典。`}
        fields={[
          { name: 'name', label: '分组名称', required: true },
          {
            name: 'section', label: '归属目录', type: 'select',
            options: [{ key: '', label: '独立顶级（不归入目录）' }, ...sections.map(section => ({ key: section.key, label: section.label }))]
          }
        ]}
        initial={{ name: buildOpen.name, section: buildSection }}
        submitLabel="建组"
        onCancel={() => setBuildOpen({ open: false, name: '', items: [] })}
        onSubmit={values => { setBuildSection(values.section || ''); void buildGroup(values.name); }}
      />

      <Modal
        open={previewFor.open}
        title="设为词条预览图"
        subtitle="选分组、选词条，两张都可以搜"
        onClose={() => setPreviewFor({ open: false, url: '' })}
        size="sm"
        footer={(
          <>
            <button type="button" className="ghost" onClick={() => setPreviewFor({ open: false, url: '' })}>取消</button>
            <button type="button" className="primary" onClick={setPreview} disabled={!previewTag || !previewGroup}>设为预览图</button>
          </>
        )}
      >
        <div className="form-row">
          <span className="form-label">分组</span>
          <GroupSelect
            value={previewGroup}
            onChange={key => { setPreviewGroup(key); setPreviewTag(''); }}
            placeholder="选择分组…"
            ariaLabel="预览图所属分组"
          />
        </div>
        <div className="form-row">
          <span className="form-label">词条</span>
          <SearchSelect
            value={previewTag}
            onChange={setPreviewTag}
            options={(previewGroup ? groups[previewGroup]?.tags || [] : []).map(tag => ({
              key: tag.text,
              label: tag.text,
              hint: tag.note || undefined
            }))}
            placeholder={previewGroup ? '选择词条…' : '先选分组'}
            searchPlaceholder="搜索词条或中文说明…"
            emptyText="该分组没有匹配的词条"
            ariaLabel="要设置预览图的词条"
            disabled={!previewGroup}
          />
        </div>
        {previewGroup && groups[previewGroup]?.section && (
          <p className="muted small">归属：{sectionLabel(sections, groups[previewGroup].section || '')}</p>
        )}
      </Modal>
    </div>
  );
}
