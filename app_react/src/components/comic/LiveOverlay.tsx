import { useState } from 'react';
import { Radio } from 'lucide-react';
import type { LiveOverlay } from './scene';

/**
 * 直播外观：图片创作三工具共用的状态与面板（漫画卡 / 图片工具 / 文字卡只换宿主，不各写一份）。
 * 数据只在内存里（Scene.live），不落盘、不改 IPC 与历史数据；弹幕由用户自己输入（一行一条）。
 */
export const LIVE_CHANNEL_DEFAULT = 'RIVE';
export const LIVE_VIEWERS_DEFAULT = '1.2w';
export const LIVE_DECO_DEFAULT = 'RICC // LIVE';
export const LIVE_EMOJI_DEFAULT = '✨';
export const LIVE_DANMAKU_DEFAULT = [
  '博士：终于开播了！',
  '[舰长] 可露希尔：前排占座，信号稳定',
  '阿米娅：这个角度太好看了吧✨',
  '能天使：Apple Pie！直接截图保存'
].join('\n');

/** 直播外观的唯一状态入口：三个工具各持一份，字段与默认值只在这里写一次。 */
export function useLiveOverlay() {
  const [live, setLive] = useState<LiveOverlay>(() => ({
    enabled: false,
    channel: LIVE_CHANNEL_DEFAULT,
    viewers: LIVE_VIEWERS_DEFAULT,
    deco: LIVE_DECO_DEFAULT,
    danmaku: LIVE_DANMAKU_DEFAULT,
    emoji: LIVE_EMOJI_DEFAULT
  }));
  const patch = (next: Partial<LiveOverlay>) => setLive(value => ({ ...value, ...next }));
  return { live, patch };
}

export function LiveOverlayPanel({ live, onPatch }: {
  live: LiveOverlay;
  onPatch: (next: Partial<LiveOverlay>) => void;
}) {
  const lines = live.danmaku.split(/\r?\n/).map(line => line.trim()).filter(Boolean).length;
  return <section className="comic-fields">
    <div className="comic-section-title">
      <h2>直播外观</h2>
      <button type="button" className={`ghost small${live.enabled ? ' is-on' : ''}`} aria-pressed={live.enabled}
        onClick={() => onPatch({ enabled: !live.enabled })}>
        <Radio size={14}/> {live.enabled ? '已开启' : '开启直播模式'}
      </button>
    </div>
    <div className="comic-inline">
      <label>频道名
        <input value={live.channel} maxLength={16} placeholder={LIVE_CHANNEL_DEFAULT}
          onChange={event => onPatch({ channel: event.target.value })}/>
      </label>
      <label>观看数
        <input value={live.viewers} maxLength={10} placeholder={LIVE_VIEWERS_DEFAULT}
          onChange={event => onPatch({ viewers: event.target.value })}/>
      </label>
    </div>
    <label>右上角装饰
      <input value={live.deco} maxLength={24} placeholder={LIVE_DECO_DEFAULT}
        onChange={event => onPatch({ deco: event.target.value })}/>
    </label>
    <label>弹幕（{lines} 条，一行一条）
      <textarea rows={6} value={live.danmaku} spellCheck={false}
        placeholder={'昵称：内容\n[舰长] 昵称：内容\n纯内容也可以'}
        onChange={event => onPatch({ danmaku: event.target.value })}/>
    </label>
    <p className="comic-hint">每行一条弹幕：行首可加 [舰长] 这类标签，冒号前是昵称（可省略）；越靠后越新，旧弹幕自动变淡，放不下时从最新往回取。</p>
    <label>红心旁飘散的表情
      <input value={live.emoji} maxLength={8} placeholder={LIVE_EMOJI_DEFAULT}
        onChange={event => onPatch({ emoji: event.target.value })}/>
    </label>
    <p className="comic-hint">{live.enabled
      ? '已套上直播外观：左上频道徽标、四角取景框、左下弹幕流、右下红心与表情特效；导出 PNG 带同一套，关掉即恢复原样。漫画卡开启时左上发布者让位给徽标，评论区由弹幕取代。'
      : '开启后画面套上直播外观（频道徽标、四角取景框、左下弹幕流、右下红心与表情特效）；弹幕自己输入，不联网。'}</p>
  </section>;
}
