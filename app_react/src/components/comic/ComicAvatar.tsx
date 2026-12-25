/** 卡片上的圆形头像：有图放图，没图用名字首字兜底；漫画卡与文字卡共用这一份。 */
export function Avatar({ src, name }: { src: string; name: string }) {
  return src
    ? <img className="comic-avatar" src={src} alt={name || '头像'}/>
    : <span className="comic-avatar comic-avatar-fallback">{name.slice(0, 1) || '•'}</span>;
}
