// NovelAI /ai/generate-image-stream 流式帧解析：纯字节处理，不依赖 electron / fs / DOM。
// 线格式（已对照 NekoAI-JS 的 StreamingMsgpackParser）：每个事件 = 4 字节大端长度前缀 + msgpack map。
// map 字段：event_type("intermediate"|"final")、image(bin 或 base64 字符串)、step_ix、samp_ix、gen_id、sigma。
// 中间帧是 JPEG，final 帧是 PNG；本模块不判断图片类型，只把原始字节交给调用方。

export type StreamFrame = {
  eventType: 'intermediate' | 'final';
  image: Buffer;
  step: number;
  sample: number;
  sigma: number;
  genId: string;
};

/** 单条 msgpack 值的读取游标。只覆盖 NAI 事件会用到的类型，遇到未知类型直接报错。 */
class Reader {
  private buf: Buffer;
  private pos = 0;

  constructor(buf: Buffer) { this.buf = buf; }

  private byte(): number {
    if (this.pos >= this.buf.length) throw new Error('msgpack 数据截断');
    return this.buf[this.pos++];
  }

  private uint(n: number): number {
    if (this.pos + n > this.buf.length) throw new Error('msgpack 数据截断');
    let value = 0;
    for (let i = 0; i < n; i++) value = value * 256 + this.buf[this.pos++];
    return value;
  }

  private int(n: number): number {
    const raw = this.uint(n);
    const sign = 1 << (n * 8 - 1);
    return raw >= sign ? raw - sign * 2 : raw;
  }

  private bytes(n: number): Buffer {
    if (this.pos + n > this.buf.length) throw new Error('msgpack 数据截断');
    const out = Buffer.from(this.buf.subarray(this.pos, this.pos + n));
    this.pos += n;
    return out;
  }

  private str(n: number): string { return this.bytes(n).toString('utf8'); }

  private map(n: number): Record<string, any> {
    const out: Record<string, any> = {};
    for (let i = 0; i < n; i++) {
      const key = this.value();
      out[String(key)] = this.value();
    }
    return out;
  }

  private array(n: number): any[] {
    const out: any[] = [];
    for (let i = 0; i < n; i++) out.push(this.value());
    return out;
  }

  value(): any {
    const c = this.byte();
    if (c <= 0x7f) return c;                       // positive fixint
    if (c >= 0xe0) return c - 0x100;               // negative fixint
    if (c >= 0x80 && c <= 0x8f) return this.map(c & 0x0f);
    if (c >= 0x90 && c <= 0x9f) return this.array(c & 0x0f);
    if (c >= 0xa0 && c <= 0xbf) return this.str(c & 0x1f);
    switch (c) {
      case 0xc0: return null;
      case 0xc2: return false;
      case 0xc3: return true;
      case 0xc4: return this.bytes(this.uint(1));  // bin8
      case 0xc5: return this.bytes(this.uint(2));  // bin16
      case 0xc6: return this.bytes(this.uint(4));  // bin32
      case 0xca: { if (this.pos + 4 > this.buf.length) throw new Error('msgpack 数据截断'); const v = this.buf.readFloatBE(this.pos); this.pos += 4; return v; }
      case 0xcb: { if (this.pos + 8 > this.buf.length) throw new Error('msgpack 数据截断'); const v = this.buf.readDoubleBE(this.pos); this.pos += 8; return v; }
      case 0xcc: return this.uint(1);              // uint8
      case 0xcd: return this.uint(2);              // uint16
      case 0xce: return this.uint(4);              // uint32
      case 0xcf: return this.uint(8);              // uint64
      case 0xd0: return this.int(1);               // int8
      case 0xd1: return this.int(2);               // int16
      case 0xd2: return this.int(4);               // int32
      case 0xd3: return this.int(8);               // int64
      case 0xd9: return this.str(this.uint(1));    // str8
      case 0xda: return this.str(this.uint(2));    // str16
      case 0xdb: return this.str(this.uint(4));    // str32
      case 0xdc: return this.array(this.uint(2));  // array16
      case 0xdd: return this.array(this.uint(4));  // array32
      case 0xde: return this.map(this.uint(2));    // map16
      case 0xdf: return this.map(this.uint(4));    // map32
      default: throw new Error(`不支持的 msgpack 类型 0x${c.toString(16)}`);
    }
  }
}

/** 按文件头判断图片格式；NAI 中间帧通常是 JPEG，final 帧通常是 PNG，但不假定，按字节认。 */
export function detectImageExt(data: Buffer): 'png' | 'jpg' {
  if (data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) return 'png';
  if (data.length >= 2 && data[0] === 0xff && data[1] === 0xd8) return 'jpg';
  return 'png';
}

/** 解码单条完整 msgpack 值。供帧解析与定点验证复用。 */
export function decodeMsgpack(input: Buffer | Uint8Array): any {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  return new Reader(buf).value();
}

const toBytes = (value: any): Buffer => {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (Array.isArray(value)) return Buffer.from(value);
  if (typeof value === 'string') {
    try { return Buffer.from(value, 'base64'); } catch { return Buffer.alloc(0); }
  }
  return Buffer.alloc(0);
};

const toNumber = (value: any): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/** 把一个已解出的事件对象规整成 StreamFrame；字段不全或图片为空时返回 null。 */
export function toStreamFrame(obj: any): StreamFrame | null {
  if (!obj || typeof obj !== 'object' || obj.event_type == null) return null;
  const image = toBytes(obj.image);
  if (!image.length) return null;
  return {
    eventType: String(obj.event_type).toLowerCase() === 'final' ? 'final' : 'intermediate',
    image,
    // final 帧通常不带 step_ix。缺字段时不能兜成 0：界面会把 0 当成「第 1 步」，
    // 进度就从 19/20 倒着跳回 1/20。用 -1 表示「这帧没有步号」。
    step: obj.step_ix == null ? -1 : toNumber(obj.step_ix),
    sample: toNumber(obj.samp_ix),
    sigma: toNumber(obj.sigma),
    genId: String(obj.gen_id || '')
  };
}

/**
 * 增量帧解析器：喂入任意切分的字节块，凑齐一帧就回调一帧。
 * 长度前缀异常（0 或超过 64MB）时丢弃已缓冲数据，避免坏流把内存撑爆。
 */
export class FrameStreamParser {
  private buffer: Buffer = Buffer.alloc(0);
  private expected: number | null = null;

  push(chunk: Buffer | Uint8Array): StreamFrame[] {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, part]) : part;
    const frames: StreamFrame[] = [];
    while (true) {
      if (this.expected === null) {
        if (this.buffer.length < 4) break;
        this.expected = this.buffer.readUInt32BE(0);
        this.buffer = this.buffer.subarray(4);
        if (this.expected <= 0 || this.expected > 64 * 1024 * 1024) {
          this.buffer = Buffer.alloc(0);
          this.expected = null;
          break;
        }
      }
      if (this.buffer.length < this.expected) break;
      const payload = this.buffer.subarray(0, this.expected);
      this.buffer = this.buffer.subarray(this.expected);
      this.expected = null;
      let frame: StreamFrame | null = null;
      try { frame = toStreamFrame(decodeMsgpack(payload)); } catch { /* 坏帧跳过，继续读下一帧 */ }
      if (frame) frames.push(frame);
    }
    return frames;
  }

  /** 当前未凑齐的字节数，供诊断用。 */
  get pending(): number { return this.buffer.length + (this.expected || 0); }
}
