const GOOGLE_TRANSLATE_URL = 'https://translation.googleapis.com/language/translate/v2';

async function translateGoogle(texts, apiKey, fetchImpl = fetch) {
  const input = (Array.isArray(texts) ? texts : [texts]).map(value => String(value || ''));
  if (!apiKey) throw new Error('请先在翻译设置中填写 Google Cloud API Key');
  if (!input.length || input.every(value => !value.trim())) return [];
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
  return translations.map(item => String(item.translatedText || ''));
}

module.exports = { translateGoogle };
