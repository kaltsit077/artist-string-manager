import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Crop, Download, ImagePlus, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { CARD_WIDTH, FRAME_FADE_H, FRAME_H_MAX, FRAME_H_MIN, cardScene, comicAvatarSize, comicFrameHeight, comicGap, likerNames, loadImage, renderComicCard, type ComicCardData, type ComicPicture } from './render';
import { moveItem, RowDragHandle, useRowDrag } from '../ui/useRowDrag';
import { TextLayerPanel, useTextLayers } from './TextLayers';
import { CommentInlineEditor } from './CommentEditor';
import { BrushMarksPanel, brushWidthOf, useBrushMarks } from './MosaicBrush';
import { LiveOverlayPanel, useLiveOverlay } from './LiveOverlay';
import { CanvasStage } from './CanvasStage';
import { ImageCropDialog } from './ImageCropDialog';
import { PositionSliders, ScaleSlider, ScaleStepper } from './PictureControls';
import { StageZoomControls, useStageView } from './StageView';
import { ComicWorkbench } from './Workbench';
import { HistoryList } from './HistoryList';
import type { CropRect } from '../../lib/image-edit';
import { SCALE_DEFAULT } from '../../lib/image-edit';
import type { ImagePanPatch } from './scene';
import { CensoredText } from './CensoredText';
import { LikeGlyph } from './LikeGlyph';
import { LikerField, PersonField, type ComicPerson } from './PersonField';
import { ImageWorkbench } from './ImageWorkbench';
import { TextCardView } from './TextCardView';
import { applyCrop as sharedApplyCrop, undoCrop, isCropped } from './usePictureEditor';
import { ContextMenu, Modal } from '../ui/Modal';
import {
  useComicPeople, useComicHistory, useHistoryThumbMenu, useComicDrop,
  readImage, blobToDataUrl, downloadUrl, historyImageDataUrl, buildPreview,
  type ComicPreview, type ImageHandoff
} from './useComicShared';
import './comic.css';

/** 预览里一次只开一个就地编辑：字段决定写回位置，评论相关的带下标。 */
type InlineEdit =
  | { field: 'title'; draft: string }
  | { field: 'body'; draft: string }
  | { field: 'publisherName'; draft: string }
  | { field: 'commentName'; index: number; draft: string }
  | { field: 'commentText'; index: number; draft: string }
  | null;

const initial: Omit<ComicCardData, 'textLayers' | 'marks'> = {
  images: [], avatar: '', username: '', title: '漫画标题', body: '在这里写下动态正文……',
  fit: 'cover', scale: SCALE_DEFAULT, x: 50, y: 50, avatarSize: 40,
  frameH: 660, gap: 0,
  favoriteCount: 1287, likeCount: 368, likedBy: [],
  comments: [
    { avatar: '', username: '', text: '太喜欢这张了！' },
    { avatar: '', username: '', text: '期待下一话 ✨' }
  ]
};
/** 图片工具「用到卡片」的一次性投递由 useComicShared 定义（三个工具共用一份形状）。 */
export function ComicCardView({ active = true }: { active?: boolean }) {
  const [tool, setTool] = useState<'comic' | 'image' | 'textcard'>('comic');
  const [handoff, setHandoff] = useState<ImageHandoff | null>(null);
  const clearHandoff = useCallback(() => setHandoff(null), []);
  const handleSend = useCallback((payload: { image: string; width: number; height: number }, target: 'comic' | 'textcard') => {
    setHandoff({ ...payload, at: Date.now(), target });
    setTool(target);
  }, []);
  return <div className="comic-studio" style={active ? undefined : { display: 'none' }}>
    <nav className="comic-subnav" aria-label="图片创作工具">
      <button className={tool === 'comic' ? 'is-active' : ''} onClick={() => setTool('comic')}>漫画动态卡片</button>
      <button className={tool === 'image' ? 'is-active' : ''} onClick={() => setTool('image')}>图片工具</button>
      <button className={tool === 'textcard' ? 'is-active' : ''} onClick={() => setTool('textcard')}>文字卡片</button>
    </nav>
    {/* 三个工具都常驻、只切换可见性：切走再切回来，上传的图、裁剪范围、文字、评论不丢。
        每个工具收到的 active 是「页签可见 + 当前工具」，用于切回来时重新量尺寸、刷新历史。 */}
    <ComicCardEditor active={active && tool === 'comic'} handoff={handoff} onHandoffDone={clearHandoff}/>
    <ImageWorkbench active={active && tool === 'image'} onSend={handleSend}/>
    <TextCardView active={active && tool === 'textcard'} handoff={handoff} onHandoffDone={clearHandoff}/>
  </div>;
}

function ComicCardEditor({ active = true, handoff, onHandoffDone }: {
  active?: boolean;
  handoff?: ImageHandoff | null;
  onHandoffDone?: () => void;
}) {
  const [card, setCard] = useState(initial);
  /** 文字图层 / 打码 / 视图缩放三处工具共用同一套 hook，卡片不再自己存一份。 */
  const textLayers = useTextLayers();
  const marksHook = useBrushMarks();
  const liveHook = useLiveOverlay();
  const stageView = useStageView();
  const [selectedImage, setSelectedImage] = useState(false);
  // scene 只在卡片数据、文字、笔迹或直播外观真的变了才重建：面板输入/焦点变化不再触发整块 canvas 重画。
  const scene = useMemo(() => cardScene({
    ...card, textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live
  }), [card, textLayers.layers, marksHook.marks, liveHook.live]);
  const { characters, upsertPerson, renamePerson: renameSavedPerson, removePerson } = useComicPeople();
  const { images: historyImages } = useComicHistory(active);
  const [batch, setBatch] = useState<string[]>([]);
  const [historyTarget, setHistoryTarget] = useState<{ kind: 'main' | 'publisher' | 'comment'; index?: number }>({ kind: 'main' });
  const thumbMenu = useHistoryThumbMenu();
  const drop = useComicDrop();
  const [scale, setScale] = useState<1 | 2 | 4>(2);
  const [preview, setPreview] = useState<ComicPreview | null>(null);
  /** 预览区就地编辑：标题 / 正文 / 发布者名 / 评论者名 / 评论文字，同一时间只开一个。 */
  const [inlineEdit, setInlineEdit] = useState<InlineEdit>(null);
  const cancelEdit = useRef(false);
  /** 预览底部直接写新评论：null 表示收起，字符串表示正在输入。 */
  const [commentDraft, setCommentDraft] = useState<string | null>(null);
  const cancelComment = useRef(false);
  /** 卡片评论的就地编辑条：哪一条展开着（null = 收起）。展开在评论行下面，不是浮层。 */
  const [commentEdit, setCommentEdit] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  // 图片工具送来的裁剪图：按 at 去重，取用后立刻回调清空，常驻组件不会重放。
  const consumedHandoff = useRef(0);
  useEffect(() => {
    if (!handoff || handoff.target !== 'comic' || handoff.at === consumedHandoff.current) return;
    consumedHandoff.current = handoff.at;
    setCard(value => {
      const images: ComicPicture[] = [...value.images, { src: handoff.image }];
      // 与手动追加同一套规则：从单图（或空）变多图时把缩放归到 1×。
      return images.length > 1 && value.images.length <= 1 ? { ...value, images, scale: 1 } : { ...value, images };
    });
    onHandoffDone?.();
  }, [handoff, onHandoffDone]);
  const patch = (next: Partial<Omit<ComicCardData, 'textLayers' | 'marks'>>) => setCard(value => ({ ...value, ...next }));
  // 多图按顺序追加：先选的那张在上面，后面选的接在下面，列表里可上下移动。
  const upload = async (files: File[]) => {
    const list = (await Promise.all(files.map(readImage))).filter((data): data is string => Boolean(data));
    if (!list.length) return;
    setCard(value => {
      const images: ComicPicture[] = [...value.images, ...list.map(src => ({ src }))];
      // 从单图（或空）变多图时把缩放归到 1×：拼接宽度正好等于图片框，两侧不会被裁掉。
      return images.length > 1 && value.images.length <= 1 ? { ...value, images, scale: 1 } : { ...value, images };
    });
  };
  const moveImage = (index: number, delta: -1 | 1) => {
    setCard(value => {
      const to = index + delta;
      if (to < 0 || to >= value.images.length) return value;
      const images = [...value.images];
      [images[index], images[to]] = [images[to], images[index]];
      return { ...value, images };
    });
  };
  const removeImage = (index: number) => setCard(value => ({ ...value, images: value.images.filter((_, n) => n !== index) }));
  const imageDrag = useRowDrag((from, to) => setCard(value => ({ ...value, images: moveItem(value.images, from, to) })));

  /** 裁剪哪一张：null = 弹窗关着。卡片版式是固定窗口，裁剪放大到弹窗里做，不和缩放/位移抢指针。 */
  const [cropTarget, setCropTarget] = useState<number | null>(null);
  const cropping = cropTarget == null ? null : card.images[cropTarget] ?? null;
  /** 确认裁剪：走共享的裁成新图逻辑，原图留在 original，「撤销裁剪」随时能回来。 */
  const applyCrop = async (rect: CropRect) => {
    const index = cropTarget;
    if (index == null) return;
    const picture = card.images[index];
    if (!picture) return;
    const next = await sharedApplyCrop(picture, rect);
    setCard(value => ({ ...value, images: value.images.map((item, i) => (i === index ? next : item)) }));
    setCropTarget(null);
  };
  const undoAllCrop = () => setCard(value => ({
    ...value,
    images: value.images.map(item => (isCropped(item) ? undoCrop(item) : item))
  }));
  const croppedCount = card.images.filter(isCropped).length;
  // 按内容定高：拼接总高由场景自己算（宽度 × 各图比例 + 间距），不再依赖预览里的 DOM 实测。
  const fitFrame = async () => {
    if (card.images.length < 2) return;
    const sizes = await Promise.all(card.images.map(async picture => {
      const im = await loadImage(picture.src);
      return im ? { w: im.naturalWidth, h: im.naturalHeight } : null;
    }));
    const width = CARD_WIDTH * Math.max(0.01, card.scale || 1);
    const heights = sizes.map(size => (size && size.w ? width * size.h / size.w : width * 0.75));
    const total = heights.reduce((sum, value) => sum + value, 0) + Math.max(0, comicGap(card.gap)) * (card.images.length - 1);
    patch({ frameH: comicFrameHeight(Math.round(total)), y: 0 });
  };
  /** 人物改名：卡片上的发布者、点赞者、评论者与「回复 @某某」一起换；
   *  人物预设本身交给共享规则（去空格、跨工具同步），这里只管卡片内的引用。 */
  const renamePerson = (from: string, to: string) => {
    const name = to.trim();
    if (!name || from === name) return;
    renameSavedPerson(from, name);
    setCard(value => ({
      ...value,
      username: value.username === from ? name : value.username,
      likedBy: likerNames(value.likedBy).map(liker => liker === from ? name : liker),
      comments: value.comments.map(comment => ({
        ...comment,
        username: comment.username === from ? name : comment.username,
        replyTo: comment.replyTo === from ? name : comment.replyTo
      }))
    }));
  };
  const applyPublisher = (person: ComicPerson) => { patch({ username: person.name, avatar: person.avatar }); upsertPerson(person); };
  /** 换评论者（从预设里选另一个人）：这一格换成新名字，回复它的评论也改指向新名字。 */
  const applyCommenter = (i: number, person: ComicPerson) => {
    const name = person.name.trim();
    if (!name) return;
    patchComments(list => {
      const from = (list[i]?.username || '').trim();
      return list.map((item, n) => {
        const next = n === i ? { ...item, username: name, avatar: person.avatar } : item;
        return from && from !== name && next.replyTo === from ? { ...next, replyTo: name } : next;
      });
    });
    upsertPerson(person);
  };
  /** 换头像只有这一条路径：点击头像、拖入图片、从生成历史选都走这里，顺带更新人物预设。 */
  const setPublisherAvatar = (avatar: string) => {
    patch({ avatar });
    if (card.username.trim()) upsertPerson({ name: card.username.trim(), avatar });
  };
  const setCommentAvatar = (i: number, avatar: string) => {
    const name = (card.comments[i]?.username || '').trim();
    patchComment(i, { avatar });
    if (name) upsertPerson({ name, avatar });
  };
  const chooseHistoryImage = async (file: string) => {
    const data = await historyImageDataUrl(file);
    if (!data) return;
    if (historyTarget.kind === 'main') setCard(value => ({ ...value, images: [...value.images, { src: data }] }));
    else if (historyTarget.kind === 'publisher') { setPublisherAvatar(data); setHistoryTarget({ kind: 'main' }); }
    else if (historyTarget.index != null) { setCommentAvatar(historyTarget.index, data); setHistoryTarget({ kind: 'main' }); }
  };
  /** 从历史栏把缩略图直接拖到某个头像：落点由投放处指定，不看 historyTarget。 */
  const dropHistoryAvatar = async (file: string, apply: (avatar: string) => void) => {
    const data = await historyImageDataUrl(file);
    if (data) apply(data);
  };
  /** 历史常驻左栏：这里只记「点下一张图给谁用」，用完主图 / 头像后回到默认的主图。 */
  const openHistory = (target: typeof historyTarget) => setHistoryTarget(target);
  const historyTargetLabel = historyTarget.kind === 'main' ? '漫画主图' : historyTarget.kind === 'publisher' ? '发布者头像' : '评论者头像';

  /** 导出内容就是卡片本身：圆角外透明，不带预览页的灰底。 */
  const buildCard = async (images = card.images) => renderComicCard({
    ...card, images, textLayers: textLayers.layers, marks: marksHook.marks, live: liveHook.live
  }, scale);
  const openPreview = async () => {
    setPreview(await buildPreview(() => buildCard(), 'comic-card.png'));
  };
  /** 评论统一从这里改：全部走 setCard 的函数式更新，连续操作不会互相覆盖。 */
  const patchComments = (update: (list: ComicCardData['comments']) => ComicCardData['comments']) =>
    setCard(value => ({ ...value, comments: update(value.comments) }));
  /** 评论者显示名：没填名字时统一按「读者」处理，回复引用也用同一个名字。 */
  const commenterName = (comment?: ComicCardData['comments'][number]) => (comment?.username || '').trim() || '读者';

  const addComment = (text?: string) =>
    patchComments(list => [...list, { avatar: '', username: '', text: (text ?? '').trim() || '评论内容' }]);
  /** 回复会插在父评论后面、同组回复的末尾；这里先算出落点，插入后直接把编辑条挪到新回复上。 */
  const replyTarget = (i: number) => {
    const parent = card.comments[i];
    if (!parent) return i + 1;
    const replyTo = commenterName(parent);
    let at = i + 1;
    while (at < card.comments.length && card.comments[at].replyTo === replyTo) at++;
    return at;
  };
  /** 回复挂在父评论下面：紧跟上一条同目标的回复，保持层级成组。 */
  const addReply = (i: number) => patchComments(list => {
    const parent = list[i];
    if (!parent) return list;
    const replyTo = commenterName(parent);
    let at = i + 1;
    while (at < list.length && list[at].replyTo === replyTo) at++;
    const comments = [...list];
    comments.splice(at, 0, { avatar: '', username: '', text: '回复内容', replyTo });
    return comments;
  });
  /** 删评论连带删掉它下面的回复，避免留下没有对象的「回复 @某某」。 */
  const removeComment = (i: number) => patchComments(list => {
    if (!list[i]) return list;
    const name = commenterName(list[i]);
    const comments = [...list];
    comments.splice(i, 1);
    while (i < comments.length && comments[i].replyTo === name) comments.splice(i, 1);
    return comments;
  });
  const patchComment = (i: number, next: Partial<ComicCardData['comments'][number]>) =>
    patchComments(list => list.map((item, n) => n === i ? { ...item, ...next } : item));
  /** 展开某条评论的就地编辑条：同一条若正在原位改文字，先收掉，避免两个输入框同时改一个字段。 */
  const openCommentEdit = (i: number) => {
    if (inlineEdit && 'index' in inlineEdit && inlineEdit.index === i) setInlineEdit(null);
    setCommentEdit(i);
  };

  /** 就地改评论者名字：所有「回复 @旧名」一起改，回复不会指向一个已经不存在的名字。 */
  const renameCommenter = (index: number, name: string) => {
    const next = name.trim();
    const from = commenterName(card.comments[index]);
    if (!next || next === from) return;
    patchComments(list => list.map((item, n) => {
      const patched = n === index ? { ...item, username: next } : item;
      return patched.replyTo === from ? { ...patched, replyTo: next } : patched;
    }));
    upsertPerson({ name: next, avatar: card.comments[index]?.avatar || '' });
  };

  /** 就地编辑收口：回车或失焦存回，Esc 丢弃（先置取消标记，避免卸载时 blur 又存一遍）。 */
  const commitEdit = () => {
    const edit = inlineEdit;
    if (!edit) return;
    if (cancelEdit.current) { cancelEdit.current = false; setInlineEdit(null); return; }
    if (edit.field === 'title' || edit.field === 'body') {
      if (card[edit.field] !== edit.draft) patch(edit.field === 'title' ? { title: edit.draft } : { body: edit.draft });
    } else if (edit.field === 'publisherName') {
      const name = edit.draft.trim();
      if (name && name !== card.username) {
        if (card.username.trim()) renamePerson(card.username, name);
        applyPublisher({ name, avatar: card.avatar });
      }
    } else if (edit.field === 'commentName') {
      renameCommenter(edit.index, edit.draft);
    } else if (card.comments[edit.index]?.text !== edit.draft) {
      patchComment(edit.index, { text: edit.draft });
    }
    setInlineEdit(null);
  };
  /** 底部新评论：回车保存，失焦也保存，Esc 丢弃；空白内容不落卡片。 */
  const commitComment = () => {
    const text = (commentDraft || '').trim();
    setCommentDraft(null);
    if (text) addComment(text);
  };
  const startInline = (next: NonNullable<typeof inlineEdit>) => { cancelEdit.current = false; setInlineEdit(next); };
  const patchText = textLayers.patch;
  const addText = () => textLayers.add(CARD_WIDTH);
  const duplicateText = textLayers.duplicate;
  /** 原位编辑写回：{ text } 与侧栏 patchText 同一条路径，数据契约不变。 */
  const editText = (id: string, text: string) => textLayers.patch(id, { text });
  const selectText = (id: string | null) => {
    textLayers.select(id);
    if (id) setSelectedImage(false);
  };
  const selectImage = (value: boolean) => {
    setSelectedImage(value);
    if (value) textLayers.select(null);
  };
  /** 点赞两态由这个列表决定：空 = 未点赞，有名字 = 「甲，乙，丙 点赞了此帖」。 */
  const likers = likerNames(card.likedBy);

  return <div className="comic-page" style={active ? undefined : { display: 'none' }}>
    <ComicWorkbench
      assets={<>
        <label className={`comic-upload${drop.target === 'main' ? ' is-drag-over' : ''}`} onDragOver={e => drop.over(e, 'main')} onDragLeave={e => drop.leave(e, 'main')} onDrop={e => void drop.drop(e, 'main', files => upload(files))}><input ref={input} type="file" accept="image/*" multiple onChange={e => void upload(Array.from(e.target.files || []))}/><ImagePlus size={20}/><span><b>{card.images.length ? `已选 ${card.images.length} 张 · 点击追加` : '上传漫画图片'}</b><small>可多选，按顺序拼接；也可直接拖入预览</small></span></label>
        {card.images.length > 0 && <div className="comic-assets-section">
          <div className="comic-assets-head"><span>已选图片</span><small>{card.images.length} 张</small></div>
          <div className="comic-image-list" ref={imageDrag.listRef}>
            {card.images.map((picture, i) => <div className="comic-image-item" {...imageDrag.rowProps(i)}
              key={picture.src}>
              <img src={picture.src} alt={`第 ${i + 1} 张`}/>
              <span>第 {i + 1} 张{picture.original && <small className="comic-image-tag">已裁剪</small>}</span>
              <div className="comic-image-actions">
                <RowDragHandle drag={imageDrag} index={i} label={`拖动第 ${i + 1} 张调整顺序`} />
                <button type="button" className="ghost small" aria-label={`裁剪第 ${i + 1} 张`} title="裁剪这张画面" onClick={() => setCropTarget(i)}><Crop size={13}/></button>
                <button type="button" className="ghost small" aria-label={`上移第 ${i + 1} 张`} title="上移" disabled={i === 0} onClick={() => moveImage(i, -1)}><ArrowUp size={13}/></button>
                <button type="button" className="ghost small" aria-label={`下移第 ${i + 1} 张`} title="下移" disabled={i === card.images.length - 1} onClick={() => moveImage(i, 1)}><ArrowDown size={13}/></button>
                <button type="button" className="ghost small" aria-label={`删除第 ${i + 1} 张`} title="删除" onClick={() => removeImage(i)}><Trash2 size={13}/></button>
              </div>
              {/* 拼接时每张图各自左右挪：只改这一张的 offsetX，不影响别的图。 */}
              {card.images.length > 1 && <label className="comic-image-offset">左右 {Math.round(picture.offsetX ?? 50)}%
                <input type="range" min="0" max="100" step="1" value={picture.offsetX ?? 50}
                  onChange={e => setCard(value => ({
                    ...value,
                    images: value.images.map((item, n) => (n === i ? { ...item, offsetX: Number(e.target.value) } : item))
                  }))}/>
              </label>}
            </div>)}
          </div>
        </div>}
        <div className="comic-assets-section is-history">
          <div className="comic-assets-head"><span>生成历史</span><small>{historyImages.length ? `${historyImages.length} 张` : ''}</small></div>
          <p className="comic-assets-note">
            点击图片用于{historyTargetLabel}
            {historyTarget.kind !== 'main' && <button type="button" className="quiet small" onClick={() => setHistoryTarget({ kind: 'main' })}>改为用于主图</button>}
          </p>
          <HistoryList items={historyImages} draggable active={active}
            title={item => `${item.label}（点击用于${historyTargetLabel}，也可拖到头像上）`}
            onPick={file => void chooseHistoryImage(file)}
            onMenu={(event, file) => thumbMenu.open(event, file)}/>
        </div>
      </>}
      toolbar={<>
        <ScaleStepper value={card.scale} disabled={!card.images.length}
          onChange={next => patch({ scale: next })}
          onReset={() => patch({
            scale: SCALE_DEFAULT, x: 50, y: 50,
            images: card.images.map(item => ({ ...item, offsetX: 50 }))
          })}/>
        <span className="comic-bench-spacer"/>
        <StageZoomControls view={stageView.view} onChange={stageView.setView} disabled={!card.images.length}/>
      </>}
      tabs={[
        {
          key: 'picture', label: '画面', content: <>
            <section className="comic-fields">
              <div className="comic-section-title">
                <h2>裁剪</h2>
                {card.images.length === 1 && <button type="button" className="ghost small" onClick={() => setCropTarget(0)}><Crop size={14}/> 裁剪画面</button>}
                {croppedCount > 0 && <button type="button" className="ghost small" onClick={undoAllCrop}><RotateCcw size={14}/> 撤销裁剪</button>}
              </div>
              <p className="comic-hint">{card.images.length > 1
                ? '多图拼接时每张图在左栏「已选图片」里单独裁剪；「撤销裁剪」会把所有裁过的图恢复成原图。'
                : '裁剪在弹窗里选范围；确认后卡片只保留框内画面，原图留住可随时撤销。'}</p>
            </section>
            <section className="comic-fields">
              <div className="comic-section-title"><h2>图片调整</h2></div>
              <div className="comic-inline">
                {card.images.length <= 1 && <label>适配方式<select value={card.fit} onChange={e => patch({ fit: e.target.value as ComicCardData['fit'] })}><option value="cover">填满裁切</option><option value="contain">完整显示</option></select></label>}
                <ScaleSlider value={card.scale} onChange={next => patch({ scale: next })} disabled={!card.images.length}/>
              </div>
              <div className="comic-inline">
                <label>图片显示高度 {comicFrameHeight(card.frameH)} px<input type="range" min={FRAME_H_MIN} max={FRAME_H_MAX} step="10" value={comicFrameHeight(card.frameH)} onChange={e => patch({ frameH: Number(e.target.value) })}/></label>
                {card.images.length > 1 && <button type="button" className="ghost small" onClick={fitFrame}>按内容定高</button>}
              </div>
              {card.images.length > 1 && <label>拼接间距 {comicGap(card.gap)} px<input type="range" min="0" max="24" step="1" value={comicGap(card.gap)} onChange={e => patch({ gap: Number(e.target.value) })}/></label>}
              <p className="comic-hint">{card.images.length > 1
                ? `按第 1 → 第 ${card.images.length} 张的顺序自上而下拼接；每张的左右位置在左栏图片列表里单独调，也可直接在预览上左右拖那张图。框高决定露出多少，垂直位置决定从哪一段看起。要裁单张，用列表里那张的裁剪按钮。`
                : croppedCount
                  ? '这张图已裁剪：填满裁切/完整显示、缩放与位置都作用在裁剪后的画面上，「撤销裁剪」回到整张原图。'
                  : '图片框就是卡片上的显示窗口：长图调高框（最高 6000 px）、再用垂直位置挑要露出的那一段；「裁剪画面」可直接框出只保留的那一块。'}</p>
              {card.images.length <= 1 && <div className="comic-inline">
                <PositionSliders x={card.x} y={card.y}
                  onChangeX={x => patch({ x })} onChangeY={y => patch({ y })} disabled={!card.images.length}/>
              </div>}
              {card.images.length > 1 && <label>垂直位置<input type="range" min="0" max="100" step="0.1" value={card.y} onChange={e => patch({ y: Number(e.target.value) })}/></label>}
            </section>
          </>
        },
        {
          key: 'text', label: '文字', content: <TextLayerPanel
            layers={textLayers.layers}
            selectedId={textLayers.selectedId}
            onSelect={selectText}
            onPatch={patchText}
            onDuplicate={duplicateText}
            onRemove={textLayers.remove}
            onAdd={addText}
            emptyHint="添加文字后，可直接在卡片上拖动定位，拖四角缩放、拖上方圆点旋转。"
            optionsHint="可直接在卡片上拖动"
          />
        },
        {
          key: 'marks', label: '打码', content: <BrushMarksPanel
            marks={marksHook.marks}
            brush={marksHook.brush}
            kind={marksHook.kind}
            canvasWidth={CARD_WIDTH}
            painting={marksHook.brushing}
            disabled={!card.images.length}
            onBrush={marksHook.setBrush}
            onKind={marksHook.setKind}
            onToggle={marksHook.toggle}
            onUndo={marksHook.undo}
            onClear={marksHook.clear}
          />
        },
        {
          key: 'live', label: '直播', content: <LiveOverlayPanel
            live={liveHook.live}
            onPatch={liveHook.patch}
          />
        },
        {
          key: 'content', label: '内容', content: <>
            <section className="comic-fields">
              <h2>动态内容</h2>
              <label>动态标题<input value={card.title} onChange={e => patch({ title: e.target.value })}/></label>
              <label>正文<textarea rows={3} value={card.body} onChange={e => patch({ body: e.target.value })}/></label>
              <p className="comic-hint">正文里用 ||文字|| 包住的内容会盖上一块马赛克，预览与导出同一套图样；图片上的打码用「打码」页签直接画。</p>
              <div className="comic-person-block">
                <h3>发布者</h3>
                <PersonField label="发布者" name={card.username} avatar={card.avatar} presets={characters}
                  avatarSize={comicAvatarSize(card.avatarSize)}
                  onApply={applyPublisher} onAvatar={setPublisherAvatar}
                  onAvatarSize={size => patch({ avatarSize: size })}
                  onRename={renamePerson} onRemove={removePerson}
                  onPickHistory={() => openHistory({ kind: 'publisher' })} />
              </div>
            </section>
            <section className="comic-fields">
              <div className="comic-section-title"><h2>互动</h2></div>
              <label>点赞者（可多选）</label>
              <LikerField value={likers} presets={characters} onChange={names => patch({ likedBy: names })} />
              <p className="comic-hint">{likers.length
                ? `卡片显示「${likers.join('，')} 点赞了此帖」：名字青色在前，末尾「点赞了此帖」加粗。`
                : '没选人时是灰色描边圆 +「点赞」；选中谁，卡片就写出谁。'}</p>
              <div className="comic-inline">
                <label>收藏数量<input type="number" min="0" max="9999999" value={card.favoriteCount ?? 0} onChange={e => patch({ favoriteCount: Number(e.target.value) })}/></label>
                <label>点赞数量<input type="number" min="0" max="9999999" value={card.likeCount ?? 0} onChange={e => patch({ likeCount: Number(e.target.value) })}/></label>
              </div>
              <p className="comic-hint">数量只作记录，不会画到卡片上。</p>
              <p className="comic-hint">评论在卡片里的评论区直接改：点某条评论右侧的铅笔（或它的头像），会在它下面展开一条紧凑编辑条，选人物、换头像、回复、删除都在这里；双击文字或名字仍是原位修改，底部「＋ 添加评论」写新评论。</p>
            </section>
            <section className="comic-fields">
              <h2>批量合成</h2>
              <label className={`comic-file-dropzone${drop.target === 'batch' ? ' is-drag-over' : ''}`} onDragOver={e => drop.over(e, 'batch')} onDragLeave={e => drop.leave(e, 'batch')} onDrop={e => void drop.drop(e, 'batch', async files => setBatch(await Promise.all(files.map(readImage))))}><span>{batch.length ? `已选择 ${batch.length} 张 · 点击更换或拖入图片` : '点击选择多张图片，或直接拖入多张'}</span><input type="file" accept="image/*" multiple onChange={async e => setBatch(await Promise.all(Array.from(e.target.files || []).map(readImage)))}/></label>
              <p className="comic-hint">{batch.length ? `已选择 ${batch.length} 张。批量导出会逐张下载 PNG。` : '使用同一套文字和评论，为多张漫画分别导出。'}</p>
              <button className="ghost" disabled={!batch.length} onClick={async () => {
                for (let i = 0; i < batch.length; i++) {
                  const { blob } = await buildCard([{ src: batch[i] }]);
                  const url = URL.createObjectURL(blob);
                  downloadUrl(url, `comic-card-${i + 1}.png`);
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                  await new Promise(r => setTimeout(r, 180));
                }
              }}><Download size={15}/> 导出全部</button>
            </section>
          </>
        }
      ]}
      footer={<>
        <label className="comic-bench-export">导出尺寸
          <select value={scale} onChange={e => setScale(Number(e.target.value) as 1 | 2 | 4)}>
            <option value={1}>1× 原尺寸</option><option value={2}>2×</option><option value={4}>4×</option>
          </select>
        </label>
        <button type="button" className="primary" disabled={!card.images.length} onClick={() => void openPreview()}><Download size={15}/> 导出 PNG</button>
      </>}
    >
      <article className="comic-card" style={{ ['--comic-avatar-size' as any]: `${comicAvatarSize(card.avatarSize)}px`, ['--comic-frame-h' as any]: comicFrameHeight(card.frameH) }}>
          <div className="comic-card-top">Pic.</div>
          <div className={`comic-image-wrap${drop.target === 'preview-main' ? ' is-drag-over' : ''}${marksHook.brushing ? ' is-painting' : ''}`}
            onDragOver={e => drop.over(e, 'preview-main')} onDragLeave={e => drop.leave(e, 'preview-main')}
            onDrop={e => void drop.drop(e, 'preview-main', files => upload(files))}>
            {card.images.length === 0 && <div className="comic-empty-image"><button onClick={() => input.current?.click()}><ImagePlus/><span>选择漫画图片，或拖入图片</span></button></div>}
            {/* 图片区：图片、文字、打码全部由 scene 画到这一块 canvas 上，导出调用同一个 paintScene。
                拖动、缩放、旋转由 canvas 自己命中，几何全部换算回 Scene 坐标再写回数据。 */}
            <CanvasStage className="comic-scene"
              scene={scene}
              view={stageView.view}
              onViewChange={stageView.setView}
              selectedId={textLayers.selectedId}
              selectedImage={selectedImage}
              interactive={card.images.length > 0}
              painting={marksHook.brushing && card.images.length > 0}
              brushWidth={brushWidthOf(CARD_WIDTH, marksHook.brush)}
              markKind={marksHook.kind}
              onEndPainting={marksHook.end}
              onStroke={marksHook.add}
              onSelectText={selectText}
              onSelectImage={selectImage}
              onMoveText={(id, x, y) => patchText(id, { x, y })}
              onResizeText={(id, fontSize) => patchText(id, { fontSize })}
              onRotateText={(id, rotate) => patchText(id, { rotate })}
              onScaleImage={card.images.length ? next => patch({ scale: next }) : undefined}
              editingId={textLayers.editingId}
              onEditText={id => { selectText(id); textLayers.setEditingId(id); }}
              onTextChange={editText}
              onEndEdit={() => textLayers.setEditingId(null)}
              fadeBottom={FRAME_FADE_H}
              onMoveImage={(p: ImagePanPatch) => setCard(value => {
                // 多图拼接：拖哪张挪哪张，只改该张 offsetX；单图改场景 x/y。
                if (p.offsetIndex != null && p.offsetX != null) {
                  return { ...value, images: value.images.map((item, i) => (i === p.offsetIndex ? { ...item, offsetX: p.offsetX } : item)) };
                }
                return {
                  ...value,
                  ...(p.x !== undefined ? { x: p.x } : {}),
                  ...(p.y !== undefined ? { y: p.y } : {})
                };
              })} />
            {!liveHook.live.enabled && <div className={`comic-publisher${drop.target === 'publisher-preview' ? ' is-drag-over' : ''}`}>
              <div className={`comic-avatar-drop${drop.target === 'publisher-preview' ? ' is-drag-over' : ''}`}
                onDragOver={e => drop.over(e, 'publisher-preview')} onDragLeave={e => drop.leave(e, 'publisher-preview')}
                onDrop={e => void drop.drop(e, 'publisher-preview', async files => setPublisherAvatar(await readImage(files[0])), file => void dropHistoryAvatar(file, setPublisherAvatar))}>
                <Avatar src={card.avatar} name={card.username}/>
              </div>
              {inlineEdit?.field === 'publisherName'
                ? <input className="comic-name-inline is-on-image" aria-label="编辑发布者名字" autoFocus value={inlineEdit.draft}
                    onChange={event => setInlineEdit({ field: 'publisherName', draft: event.target.value })}
                    onKeyDown={event => {
                      if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                      else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                    }}
                    onBlur={commitEdit} />
                : <b title="双击修改发布者名字" onDoubleClick={() => startInline({ field: 'publisherName', draft: card.username })}>{card.username || '画师名称'}</b>}
            </div>}
          </div>
          {(card.title.trim() || card.body.trim()) && <div className="comic-caption">
            {card.title.trim() && (inlineEdit?.field === 'title'
              ? <input className="comic-title-inline" aria-label="编辑标题" autoFocus value={inlineEdit.draft}
                  onChange={event => setInlineEdit({ field: 'title', draft: event.target.value })}
                  onKeyDown={event => {
                    if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                    else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                  }}
                  onBlur={commitEdit}/>
              : <strong title="双击编辑标题" onDoubleClick={() => startInline({ field: 'title', draft: card.title })}><CensoredText text={card.title} size={18}/></strong>)}
            {card.body.trim() && (inlineEdit?.field === 'body'
              ? <textarea className="comic-body-inline" aria-label="编辑正文" autoFocus
                  rows={Math.min(14, Math.max(3, inlineEdit.draft.split('\n').length + 1))}
                  value={inlineEdit.draft}
                  onChange={event => setInlineEdit({ field: 'body', draft: event.target.value })}
                  onKeyDown={event => {
                    // 正文是多段的：Enter 换行，Ctrl/⌘+Enter 或失焦存回，Esc 丢弃。
                    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); commitEdit(); }
                    else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                  }}
                  onBlur={commitEdit}/>
              : <p title="双击编辑正文" onDoubleClick={() => startInline({ field: 'body', draft: card.body })}><CensoredText text={card.body} size={15}/></p>)}
          </div>}
          <div className="comic-interaction">
            <div className={`comic-like${likers.length ? ' is-liked' : ''}`}>
              <span className="comic-like-circle"><LikeGlyph size={46}/></span>
              {likers.length
                ? <span className="comic-like-text"><b>{likers.join('，')}</b>{' '}<b className="comic-like-suffix">点赞了此帖</b></span>
                : <b>点赞</b>}
            </div>
            {!liveHook.live.enabled && (card.comments.length > 0 || commentDraft !== null) && <div className={`comic-comment-float${commentEdit != null ? ' is-editing' : ''}`}>
              {card.comments.map((c, i) => <div className={`comic-comment${c.replyTo ? ' is-reply' : ''}${commentEdit === i ? ' is-editing' : ''}`} key={i}>
                <div className={`comic-avatar-drop${drop.target === `comment-preview-${i}` ? ' is-drag-over' : ''}`}
                  title="点击编辑这条评论（换人物 / 换头像）"
                  onClick={() => openCommentEdit(i)}
                  onDragOver={e => drop.over(e, `comment-preview-${i}`)} onDragLeave={e => drop.leave(e, `comment-preview-${i}`)}
                  onDrop={e => void drop.drop(e, `comment-preview-${i}`, async files => setCommentAvatar(i, await readImage(files[0])), file => void dropHistoryAvatar(file, avatar => setCommentAvatar(i, avatar)))}>
                  <Avatar src={c.avatar} name={c.username}/>
                </div>
                <div className="comic-comment-body">
                  {inlineEdit?.field === 'commentName' && inlineEdit.index === i
                    ? <input className="comic-name-inline" aria-label={`编辑评论者 ${i + 1}`} autoFocus value={inlineEdit.draft}
                        onChange={event => setInlineEdit({ field: 'commentName', index: i, draft: event.target.value })}
                        onKeyDown={event => {
                          if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                          else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                        }}
                        onBlur={commitEdit} />
                    : <b title="双击修改评论者名字" onDoubleClick={event => {
                        event.stopPropagation();
                        startInline({ field: 'commentName', index: i, draft: c.username });
                      }}>{c.username || '读者'}</b>}
                  {inlineEdit?.field === 'commentText' && inlineEdit.index === i
                    ? <textarea className="comic-comment-inline" rows={2} autoFocus
                        aria-label={`编辑评论 ${i + 1}`}
                        value={inlineEdit.draft}
                        onChange={event => setInlineEdit({ field: 'commentText', index: i, draft: event.target.value })}
                        onKeyDown={event => {
                          // 回车保存、Esc 丢弃，两条路径都在这里收口（评论是单段文字，不收换行）。
                          if (event.key === 'Enter') { event.preventDefault(); commitEdit(); }
                          else if (event.key === 'Escape') { event.preventDefault(); cancelEdit.current = true; setInlineEdit(null); }
                        }}
                        onBlur={commitEdit} />
                    : commentEdit === i ? null : <span title="双击编辑评论" onDoubleClick={() => startInline({ field: 'commentText', index: i, draft: c.text })}>
                        {c.replyTo && <em className="comic-reply-to">回复 @{c.replyTo}：</em>}<CensoredText text={c.text} size={12}/>
                      </span>}
                  {/* 就地编辑条：直接展开在这条评论下面，换成输入框占位的是评论文字本身。 */}
                  {commentEdit === i && <CommentInlineEditor
                    index={i}
                    comment={c}
                    presets={characters}
                    onClose={() => setCommentEdit(null)}
                    onApply={person => applyCommenter(i, person)}
                    onAvatar={avatar => setCommentAvatar(i, avatar)}
                    onText={text => patchComment(i, { text })}
                    onRename={renamePerson}
                    onRemovePerson={removePerson}
                    onPickHistory={() => openHistory({ kind: 'comment', index: i })}
                    onReply={() => { const at = replyTarget(i); addReply(i); openCommentEdit(at); }}
                    onCancelReply={() => patchComment(i, { replyTo: undefined })}
                    onRemove={() => { removeComment(i); setCommentEdit(null); }}
                  />}
                </div>
                <div className="comic-comment-tools">
                  <button type="button" aria-label={`编辑评论 ${i + 1}`} title="编辑这条评论：换人物 / 换头像 / 回复 / 删除"
                    onClick={() => openCommentEdit(i)}><Pencil size={12}/></button>
                </div>
              </div>)}
              {commentDraft !== null && <div className="comic-comment is-new">
                <span className="comic-avatar comic-avatar-fallback">我</span>
                <input className="comic-comment-inline" autoFocus placeholder="写一条评论，回车发送" aria-label="新评论"
                  value={commentDraft}
                  onChange={event => setCommentDraft(event.target.value)}
                  onKeyDown={event => {
                    if (event.key === 'Enter') { event.preventDefault(); commitComment(); }
                    else if (event.key === 'Escape') { event.preventDefault(); cancelComment.current = true; setCommentDraft(null); }
                  }}
                  onBlur={() => {
                    if (cancelComment.current) { cancelComment.current = false; return; }
                    commitComment();
                  }} />
              </div>}
            </div>}
            {!liveHook.live.enabled && <div className="comic-comment-links">
              {card.comments.length > 0 ? <small>查看全部评论</small> : <span />}
              {commentDraft === null && <button type="button" className="comic-add-comment" onClick={() => setCommentDraft('')}>＋ 添加评论</button>}
            </div>}
          </div>
      </article>
    </ComicWorkbench>

    <Modal open={Boolean(preview)} title="导出预览" subtitle={`只导出卡片本身 · ${preview?.width ?? 0} × ${preview?.height ?? 0} px`}
      onClose={() => setPreview(null)} size="md"
      footer={<>
        <button type="button" className="ghost" onClick={() => setPreview(null)}>关闭</button>
        <button type="button" className="primary" disabled={!preview} onClick={() => {
          if (!preview) return;
          const url = URL.createObjectURL(preview.blob);
          downloadUrl(url, preview.fileName);
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}><Download size={15}/> 下载 PNG</button>
      </>}>
      {preview && <div className="comic-export-preview"><img src={preview.src} alt="导出预览"/></div>}
    </Modal>

    <ImageCropDialog open={cropTarget != null} title="裁剪画面"
      subtitle={cropTarget == null ? '' : `第 ${cropTarget + 1} 张 · 应用后卡片只保留框内部分，原图会被记住以支持撤销`}
      src={cropping ? cropping.original ?? cropping.src : ''} crop={cropping?.crop ?? null}
      onCancel={() => setCropTarget(null)} onApply={rect => void applyCrop(rect)}/>

    <ContextMenu open={Boolean(thumbMenu.menu)} x={thumbMenu.menu?.x ?? 0} y={thumbMenu.menu?.y ?? 0}
      items={[{ key: 'folder', label: '打开所在文件夹' }]}
      onPick={thumbMenu.pick} onClose={thumbMenu.close} />
  </div>;
}

function Avatar({ src, name }: { src: string; name: string }) {
  return src ? <img className="comic-avatar" src={src}/> : <span className="comic-avatar comic-avatar-fallback">{name.slice(0, 1) || '•'}</span>;
}
