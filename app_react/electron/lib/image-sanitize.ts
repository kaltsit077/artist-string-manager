// 导出备份用：去掉图片内嵌元数据（PNG 文本/EXIF 等辅助块、JPEG EXIF/注释段、WebP EXIF/XMP），
// 像素数据原样保留，不做有损重编码。纯函数，只处理字节，不碰 fs / electron / DOM。
// 原始图片文件永不改动：调用方读入 Buffer，处理后的副本只写入导出目标。

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// PNG 只保留解码与透明显示必需的块；其余（tEXt/zTXt/iTXt/eXIf/tIME/iCCP 等辅助块）全部去掉。
const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS']);

export function stripPng(buf: Buffer): Buffer {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) return buf;
  const keep: Buffer[] = [buf.subarray(0, 8)];
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString('latin1', offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (end > buf.length) { keep.push(buf.subarray(offset)); break; }
    if (PNG_KEEP.has(type)) keep.push(buf.subarray(offset, end));
    offset = end;
    if (type === 'IEND') break;
  }
  return Buffer.concat(keep);
}

// JPEG 无损去元数据：去掉 APP1..APP15（EXIF / XMP / IPTC / Adobe）与 COM 注释段，保留 APP0(JFIF) 与全部图像数据。
export function stripJpeg(buf: Buffer): Buffer {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return buf;
  const out: Buffer[] = [buf.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) break;
    const markerStart = offset;
    let p = offset + 1;
    while (p < buf.length && buf[p] === 0xff) p++;
    if (p >= buf.length) break;
    const marker = buf[p];
    // 无长度段：SOI/EOI/RST0-7/TEM
    if (marker === 0xd9) { out.push(buf.subarray(markerStart, p + 1)); offset = p + 1; break; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      out.push(buf.subarray(markerStart, p + 1));
      offset = p + 1;
      continue;
    }
    if (p + 3 > buf.length) break;
    const len = buf.readUInt16BE(p + 1);
    const segEnd = p + 1 + len;
    if (len < 2 || segEnd > buf.length) break;
    // SOS 之后是熵编码数据，整段原样拷到文件尾（含后续 EOI）。
    if (marker === 0xda) { out.push(buf.subarray(markerStart)); offset = buf.length; break; }
    const isMetadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!isMetadata) out.push(buf.subarray(markerStart, segEnd));
    offset = segEnd;
  }
  if (offset < buf.length) out.push(buf.subarray(offset));
  return Buffer.concat(out);
}

// WebP 是 RIFF 容器：只去掉 EXIF / XMP 块并重写 RIFF 长度，图像块（VP8/VP8L/VP8X/ANIM 等）原样保留。
export function stripWebp(buf: Buffer): Buffer {
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WEBP') return buf;
  const chunks: Buffer[] = [];
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.toString('latin1', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const padded = size + (size & 1);
    const end = offset + 8 + padded;
    if (end > buf.length) break;
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') chunks.push(buf.subarray(offset, end));
    offset = end;
  }
  const body = Buffer.concat(chunks);
  const head = Buffer.alloc(12);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length + 4, 4);
  head.write('WEBP', 8, 'latin1');
  return Buffer.concat([head, body]);
}

export function stripImageMetadata(buf: Buffer): Buffer {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIG)) return stripPng(buf);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xd8) return stripJpeg(buf);
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return stripWebp(buf);
  return buf;
}
