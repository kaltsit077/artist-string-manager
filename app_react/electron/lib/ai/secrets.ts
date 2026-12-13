// 密钥信封：把 Electron safeStorage 包成可注入的纯对象。
//
// 纯模块纪律（docs/LAYERS.md）：这里不 import electron。ipc 层把真实的 safeStorage 传进来，
// 单测传一个假实现即可，不需要启动 Electron。
//
// 三条硬约束（来自阶段 1 方案 §4.4）：
//   1) 系统加密不可用时**不保存**，不静默降级成明文；
//   2) 解密失败一律返回空串，让调用方按「没有 Key」处理，不抛异常、不打印密文；
//   3) 任何日志/错误详情里都不出现明文，只允许尾号。

export type SafeStorageLike = {
  isEncryptionAvailable: () => boolean;
  encryptString: (plain: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
};

export type SecretBox = {
  /** 系统安全存储是否可用（不可用时保存必须失败）。 */
  available: () => boolean;
  /** 明文 -> base64 密文；不可用时抛错，绝不返回明文。 */
  encrypt: (plain: string) => string;
  /** base64 密文 -> 明文；失败返回空串（按「没有 Key」处理）。 */
  decrypt: (cipher: string) => string;
};

export const SAFE_STORAGE_UNAVAILABLE = '系统安全存储不可用，无法安全保存 API Key';

/** 尾号：只用于界面识别，长度固定 4，Key 太短时原样返回。 */
export function keyTail(key: unknown, length = 4): string {
  const text = String(key ?? '').trim();
  if (!text) return '';
  return text.length <= length ? text : text.slice(-length);
}

/** 界面上的掩码：`••••abcd`；没有 Key 时返回空串。 */
export function maskKey(key: unknown): string {
  const tail = keyTail(key);
  return tail ? `••••${tail}` : '';
}

export function createSecretBox(storage: SafeStorageLike | null): SecretBox {
  const available = () => {
    try { return Boolean(storage && storage.isEncryptionAvailable()); }
    catch { return false; }
  };

  return {
    available,
    encrypt(plain: string): string {
      if (!available() || !storage) throw new Error(SAFE_STORAGE_UNAVAILABLE);
      const text = String(plain ?? '').trim();
      if (!text) return '';
      return storage.encryptString(text).toString('base64');
    },
    decrypt(cipher: string): string {
      const text = String(cipher ?? '').trim();
      if (!text || !storage) return '';
      try { return storage.decryptString(Buffer.from(text, 'base64')); }
      catch { return ''; }
    }
  };
}
