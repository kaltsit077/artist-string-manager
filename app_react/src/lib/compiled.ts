// P2 Prompt Compiler：把 AI 输出的 CompiledPrompt JSON 容错解析出来，供消息流渲染卡片。
// 纯函数、不依赖 DOM/Electron；解析失败返回 null，界面回落显示原文。

import type { CompiledCharacterPrompt, CompiledPrompt } from '../../electron/lib/ai/types';

const LIMITS = {
  prompt: 6000,
  name: 60,
  explanation: 2000,
  reason: 300,
  characters: 22,
  suggestions: 8
} as const;

function asText(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** 取最后一个可解析的 JSON 对象：优先代码块，其次首个 { 到末个 }。 */
function extractJson(text: string): any {
  const source = String(text || '').trim();
  if (!source) return null;
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced ? fenced[1].trim() : '', source];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try { return JSON.parse(candidate); } catch {}
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(candidate.slice(start, end + 1)); } catch {}
    }
  }
  return null;
}

/**
 * 解析编译结果。只认 basePrompt 非空的对象；字段做裁剪与钳制，不抛错。
 * 兼容 characterPrompts（契约字段）与 characters（别名）。
 */
export function parseCompiledPrompt(text: string): CompiledPrompt | null {
  const raw = extractJson(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const basePrompt = asText(raw.basePrompt).slice(0, LIMITS.prompt);
  if (!basePrompt) return null;

  const charRaw = Array.isArray(raw.characterPrompts)
    ? raw.characterPrompts
    : (Array.isArray(raw.characters) ? raw.characters : []);
  const characterPrompts: CompiledCharacterPrompt[] = charRaw
    .slice(0, LIMITS.characters)
    .map((item: any): CompiledCharacterPrompt | null => {
      const prompt = asText(item?.prompt).slice(0, LIMITS.prompt);
      if (!prompt) return null;
      const out: CompiledCharacterPrompt = {
        name: asText(item?.name).slice(0, LIMITS.name) || '角色',
        prompt
      };
      const id = asText(item?.characterId);
      if (id) out.characterId = id.slice(0, LIMITS.name);
      const negative = asText(item?.undesiredContent);
      if (negative) out.undesiredContent = negative.slice(0, LIMITS.prompt);
      const pos = item?.position;
      if (pos && typeof pos === 'object'
        && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))) {
        out.position = {
          x: Math.min(1, Math.max(0, Number(pos.x))),
          y: Math.min(1, Math.max(0, Number(pos.y)))
        };
      }
      return out;
    })
    .filter((item: CompiledCharacterPrompt | null): item is CompiledCharacterPrompt => Boolean(item));

  const result: CompiledPrompt = { basePrompt, characterPrompts };
  const negative = asText(raw.undesiredContent);
  if (negative) result.undesiredContent = negative.slice(0, LIMITS.prompt);

  if (Array.isArray(raw.artistSuggestions)) {
    const list = raw.artistSuggestions
      .slice(0, LIMITS.suggestions)
      .map((item: any) => {
        const name = asText(item?.name).slice(0, LIMITS.name);
        if (!name) return null;
        return { name, reason: asText(item?.reason).slice(0, LIMITS.reason) };
      })
      .filter((item: { name: string; reason: string } | null): item is { name: string; reason: string } => Boolean(item));
    if (list.length) result.artistSuggestions = list;
  }

  const explanation = asText(raw.explanation);
  if (explanation) result.explanation = explanation.slice(0, LIMITS.explanation);
  return result;
}
