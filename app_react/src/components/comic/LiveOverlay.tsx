import { useState } from 'react';
import { Radio, Shuffle } from 'lucide-react';
import type { LiveOverlay } from './scene';

/**
 * 直播外观：图片创作三工具共用的状态与面板（漫画卡 / 图片工具 / 文字卡只换宿主，不各写一份）。
 * 数据只在内存里（Scene.live），不落盘、不改 IPC 与历史数据；短评来自内置词库，本地抽取、不联网。
 */
export const LIVE_COMMENT_POOL = [
  '好看！', '这光影绝了', '求画师', '氛围感拉满', '这也太会画了吧', '细节好多',
  '已截图收藏', '什么神仙画面', '这张必火', '色彩好舒服', '再来一张！', '构图好稳',
  '光影绝美', '眼神杀我', '想学这个上色', '质感好棒', '画风好戳我', '可以出壁纸吗',
  '直接封神', '这个细节我服了', '太有感觉了', '背景也好精致', '配色好高级', '看呆了',
  '手速好快', '蹲一个过程', '这张我要存下来', '直播间的光都亮了', '再来亿张', '已关注'
];

export const LIVE_COUNT_MIN = 2;
export const LIVE_COUNT_MAX = 8;
export const LIVE_COUNT_DEFAULT = 6;
export const LIVE_CHANNEL_DEFAULT = 'RIVE';
export const LIVE_STATUS_DEFAULT = '正在生成预览';
export const LIVE_STEP_DEFAULT = 1;
export const LIVE_TOTAL_DEFAULT = 24;

const clampCount = (value: number) => Math.max(LIVE_COUNT_MIN, Math.min(LIVE_COUNT_MAX, Math.round(Number.isFinite(value) ? value : LIVE_COUNT_DEFAULT)));

/** 从内置短评池随机抽 count 条；尽量避开当前这批（池子够大时不会换一批还是原样）。 */
export function pickLiveComments(count: number, avoid: string[] = []): string[] {
  const size = clampCount(count);
  const fresh = LIVE_COMMENT_POOL.filter(item => !avoid.includes(item));
  const source = fresh.length >= size ? fresh : LIVE_COMMENT_POOL;
  const shuffled = [...source];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, size);
}

/** 直播外观的唯一状态入口：三个工具各持一份，字段与默认值只在这里写一次。 */
export function useLiveOverlay() {
  const [live, setLive] = useState<LiveOverlay>(() => ({
    enabled: false,
    channel: LIVE_CHANNEL_DEFAULT,
    comments: pickLiveComments(LIVE_COUNT_DEFAULT),
    status: LIVE_STATUS_DEFAULT,
    step: LIVE_STEP_DEFAULT,
    total: LIVE_TOTAL_DEFAULT
  }));
  const patch = (next: Partial<LiveOverlay>) => setLive(value => ({ ...value, ...next }));
  const setCount = (count: number) => {
    const size = clampCount(count);
    setLive(value => ({ ...value, comments: pickLiveComments(size, value.comments) }));
  };
  const shuffle = () => setLive(value => ({ ...value, comments: pickLiveComments(value.comments.length, value.comments) }));
  return { live, patch, setCount, shuffle };
}

export function LiveOverlayPanel({ live, onPatch, onCount, onShuffle }: {
  live: LiveOverlay;
  onPatch: (next: Partial<LiveOverlay>) => void;
  onCount: (count: number) => void;
  onShuffle: () => void;
}) {
  const total = Math.max(1, Math.round(Number.isFinite(live.total) ? live.total : LIVE_TOTAL_DEFAULT));
  const step = Math.max(1, Math.min(total, Math.round(Number.isFinite(live.step) ? live.step : LIVE_STEP_DEFAULT)));
  return <section className="comic-fields">
    <div className="comic-section-title">
      <h2>直播外观</h2>
      <button type="button" className={`ghost small${live.enabled ? ' is-on' : ''}`} aria-pressed={live.enabled}
        onClick={() => onPatch({ enabled: !live.enabled })}>
        <Radio size={14}/> {live.enabled ? '已开启' : '开启直播模式'}
      </button>
    </div>
    <label>频道名
      <input value={live.channel} maxLength={16} placeholder={LIVE_CHANNEL_DEFAULT}
        onChange={event => onPatch({ channel: event.target.value })}/>
    </label>
    <label>评论条数 {live.comments.length} 条
      <input type="range" min={LIVE_COUNT_MIN} max={LIVE_COUNT_MAX} step={1} value={live.comments.length}
        onChange={event => onCount(Number(event.target.value))}/>
    </label>
    <div className="comic-inline">
      <button type="button" className="ghost small" onClick={onShuffle}><Shuffle size={13}/> 换一批</button>
      <small className="comic-brush-count">{live.comments.length} 条短评</small>
    </div>
    <label>底部状态文案
      <input value={live.status} maxLength={20} placeholder={LIVE_STATUS_DEFAULT}
        onChange={event => onPatch({ status: event.target.value })}/>
    </label>
    <div className="comic-inline">
      <label>当前步
        <input type="number" min={1} max={total} value={step}
          onChange={event => onPatch({ step: Math.max(1, Math.min(total, Number(event.target.value) || 1)) })}/>
      </label>
      <label>总步数
        <input type="number" min={1} max={999} value={total}
          onChange={event => {
            const next = Math.max(1, Math.min(999, Math.round(Number(event.target.value) || 1)));
            onPatch({ total: next, step: Math.min(step, next) });
          }}/>
      </label>
    </div>
    <p className="comic-hint">{live.enabled
      ? '已套上直播间外观：左上 ● 频道名、四角取景框、右侧短评气泡、底部状态条与进度条；导出 PNG 带同一套，关掉即恢复原样。漫画卡开启时左上发布者头像与名字会让位给 ● 标识。'
      : '开启后画面套上直播间外观（● 频道名、四角取景框、右侧短评气泡、底部状态条与进度条）；短评来自内置词库，本地抽取不联网。'}</p>
  </section>;
}
