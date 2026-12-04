// 阶段 3 等价迁移：app_electron/translation-service.cjs → TypeScript。
// 纪律：函数体逐字保持旧逻辑；仅 require→import、module.exports→export、参数补类型。
// 动态结构暂用 any，类型精化留到阶段 7（代码去重）之后，避免迁移期行为漂移。

const GOOGLE_TRANSLATE_URL = 'https://translation.googleapis.com/language/translate/v2';

async function translateGoogle(texts: any, apiKey: any, fetchImpl: any = fetch): Promise<string[]> {
  const input = (Array.isArray(texts) ? texts : [texts]).map((value: any) => String(value || ''));
  if (!apiKey) throw new Error('请先在翻译设置中填写 Google Cloud API Key');
  if (!input.length || input.every((value: any) => !value.trim())) return [];
  if (input.length > 128) throw new Error('单次最多翻译 128 条');
  const response = await fetchImpl(`${GOOGLE_TRANSLATE_URL}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ q: input, target: 'zh-CN', format: 'text' })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error?.message || `Google 翻译请求失败（HTTP ${response.status}）`);
  const translations = payload.data?.translations;
  if (!Array.isArray(translations) || translations.length !== input.length) throw new Error('Google 翻译返回内容不完整');
  return translations.map((item: any) => String(item.translatedText || ''));
}

export { translateGoogle };
