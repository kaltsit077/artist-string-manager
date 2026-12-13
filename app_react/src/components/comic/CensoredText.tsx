import { Fragment } from 'react';
import { censorSegments, mosaicStyle } from './render';

/**
 * 正文 / 标题 / 评论里的 ||文字|| 打码：文字原样留在原位，只把它盖上一块马赛克。
 * 图样来自 mosaic.ts，和导出用的是同一套「按字号定格」规则，所以预览与导出的打码长得一样。
 */
export function CensoredText({ text, size = 15 }: { text: string; size?: number }) {
  return (
    <>
      {censorSegments(text).map((segment, index) => segment.censor
        ? <span className="comic-mosaic" key={index} style={mosaicStyle(size)}>{segment.text}</span>
        : <Fragment key={index}>{segment.text}</Fragment>)}
    </>
  );
}
