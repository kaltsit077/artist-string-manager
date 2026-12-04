export type ComicTextLayer = {
  id: string;
  text: string;
  x: number;
  y: number;
  fontSize: number;
  color: string;
  outline: string;
  outlineWidth: number;
  bold: boolean;
  vertical: boolean;
};
export type ComicCardData = { image: string; avatar: string; username: string; title: string; body: string; fit: 'contain' | 'cover'; scale: number; x: number; y: number; textLayers: ComicTextLayer[]; comments: Array<{ avatar: string; username: string; text: string }> };
const W = 720;
const rounded = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => { ctx.beginPath(); ctx.roundRect(x,y,w,h,r); };
const image = (src: string): Promise<HTMLImageElement | null> => new Promise(resolve => { if (!src) return resolve(null); const i = new Image(); i.onload = () => resolve(i); i.onerror = () => resolve(null); i.src = src; });
async function avatar(ctx: CanvasRenderingContext2D, src: string, name: string, x: number, y: number, size: number) { ctx.save(); ctx.beginPath(); ctx.arc(x+size/2,y+size/2,size/2,0,Math.PI*2); ctx.clip(); const im=await image(src); if(im) ctx.drawImage(im,x,y,size,size); else { ctx.fillStyle='#dcc9bd';ctx.fillRect(x,y,size,size);ctx.fillStyle='#533f36';ctx.font=`600 ${size*.45}px sans-serif`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillText(name.slice(0,1)||'•',x+size/2,y+size/2); } ctx.restore(); }
export async function renderComicCard(data: ComicCardData, multiplier=1): Promise<Blob> {
 const c=document.createElement('canvas'); c.width=W*multiplier;c.height=1000*multiplier; const ctx=c.getContext('2d')!;ctx.scale(multiplier,multiplier);
 ctx.fillStyle='#d5d5d5';ctx.fillRect(0,0,W,1000);ctx.fillStyle='#fff';rounded(ctx,76,28,568,944,28);ctx.fill();ctx.fillStyle='#252525';ctx.font='700 23px sans-serif';ctx.fillText('Pic.',106,68);
 const box={x:96,y:90,w:528,h:610};ctx.save();rounded(ctx,box.x,box.y,box.w,box.h,8);ctx.clip();ctx.fillStyle='#ede9e6';ctx.fillRect(box.x,box.y,box.w,box.h);const im=await image(data.image);if(im){const base=data.fit==='cover'?Math.max(box.w/im.width,box.h/im.height):Math.min(box.w/im.width,box.h/im.height);const scale=base*data.scale;const dw=im.width*scale,dh=im.height*scale;const dx=box.x+(box.w-dw)*data.x/100,dy=box.y+(box.h-dh)*data.y/100;ctx.drawImage(im,dx,dy,dw,dh);}ctx.restore();
 for(const layer of data.textLayers){
   const px=box.x+box.w*layer.x/100, py=box.y+box.h*layer.y/100, size=layer.fontSize;
   ctx.save();ctx.font=`${layer.bold?'700':'500'} ${size}px sans-serif`;ctx.textBaseline='top';ctx.lineJoin='round';ctx.lineWidth=layer.outlineWidth*2;ctx.strokeStyle=layer.outline;ctx.fillStyle=layer.color;
   const rows=layer.text.split('\n');
   if(layer.vertical){let col=0;for(const row of rows){const chars=Array.from(row);chars.forEach((char,index)=>{const cx=px+(rows.length-1-col)*size*1.12,cy=py+index*size*1.12;ctx.strokeText(char,cx,cy);ctx.fillText(char,cx,cy);});col++;}}
   else rows.forEach((row,index)=>{const y=py+index*size*1.2;ctx.strokeText(row,px,y);ctx.fillText(row,px,y);});
   ctx.restore();
 }
 ctx.fillStyle='rgba(255,255,255,.94)';rounded(ctx,110,108,310,62,30);ctx.fill();await avatar(ctx,data.avatar,data.username,119,114,50);ctx.fillStyle='#222';ctx.font='600 18px sans-serif';ctx.fillText(data.username||'画师名称',180,146,220);
 ctx.fillStyle='#252525';ctx.font='700 22px sans-serif';ctx.fillText(data.title||'漫画标题',108,740,500);ctx.font='16px sans-serif';ctx.fillStyle='#555';const words=(data.body||'').split('');let line='',y=770;for(const ch of words){if(ctx.measureText(line+ch).width>500){ctx.fillText(line,108,y);line=ch;y+=24;}else line+=ch;}if(line)ctx.fillText(line,108,y);
 ctx.fillStyle='#252525';ctx.font='26px sans-serif';ctx.fillText('♡　◯　➤',108,850);ctx.fillText('•••',570,850);const count=Math.min(data.comments.length,4), fh=30+count*54;ctx.fillStyle='rgba(255,255,255,.82)';rounded(ctx,108,866,504,fh,18);ctx.fill();for(let n=0;n<count;n++){const cm=data.comments[n],cy=878+n*54;await avatar(ctx,cm.avatar,cm.username,121,cy,34);ctx.fillStyle='#222';ctx.font='600 13px sans-serif';ctx.fillText(cm.username||'读者',165,cy+13);ctx.font='13px sans-serif';ctx.fillStyle='#444';ctx.fillText(cm.text,165,cy+31,425);}
 return new Promise(resolve=>c.toBlob(b=>resolve(b||new Blob()),'image/png'));
}

export async function renderTextImage(src: string, layers: ComicTextLayer[], multiplier = 1): Promise<Blob> {
 const im = await image(src);
 if (!im) throw new Error('请先上传图片');
 const canvas = document.createElement('canvas');
 canvas.width = im.naturalWidth * multiplier;
 canvas.height = im.naturalHeight * multiplier;
 const ctx = canvas.getContext('2d');
 if (!ctx) throw new Error('无法创建图片画布');
 ctx.scale(multiplier, multiplier);
 ctx.drawImage(im, 0, 0);
 for (const layer of layers) {
   const x = im.naturalWidth * layer.x / 100;
   const y = im.naturalHeight * layer.y / 100;
   const size = layer.fontSize;
   ctx.save();
   ctx.font = `${layer.bold ? '700' : '500'} ${size}px sans-serif`;
   ctx.textBaseline = 'top'; ctx.lineJoin = 'round'; ctx.lineWidth = layer.outlineWidth * 2;
   ctx.strokeStyle = layer.outline; ctx.fillStyle = layer.color;
   const rows = layer.text.split('\n');
   if (layer.vertical) {
     rows.forEach((row, col) => Array.from(row).forEach((char, index) => {
       const cx = x + (rows.length - 1 - col) * size * 1.12;
       const cy = y + index * size * 1.12;
       ctx.strokeText(char, cx, cy); ctx.fillText(char, cx, cy);
     }));
   } else rows.forEach((row, index) => {
     const lineY = y + index * size * 1.2;
     ctx.strokeText(row, x, lineY); ctx.fillText(row, x, lineY);
   });
   ctx.restore();
 }
 return new Promise(resolve => canvas.toBlob(blob => resolve(blob || new Blob()), 'image/png'));
}
