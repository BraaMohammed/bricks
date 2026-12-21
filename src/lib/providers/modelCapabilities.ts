/**
 * Shared model-family capability helpers.
 *
 * Kept dependency-free so both the provider catalog (`aiModels`) and provider
 * utilities/hooks can use it without circular imports. The helpers mirror the
 * backend's `lib/ai-providers/request.ts` model-family rules.
 */

/** Internal helper: strips any `provider/` prefix and lowercases the id. */
function normalizeModelIdForFamily(model: string): string {
  const normalized = model.trim().toLowerCase();
  const slash = normalized.lastIndexOf('/');
  return slash === -1 ? normalized : normalized.slice(slash + 1);
}

/**
 * Models whose OpenAI-compatible API expects `max_completion_tokens` instead
 * of `max_tokens`. Mirrors the backend's provider-layer helper.
 */
export function usesMaxCompletionTokensField(model: string): boolean {
  const id = normalizeModelIdForFamily(model);
  return (
    id.startsWith('gpt-5') ||
    id.startsWith('gpt-6') ||
    /^o[1-9]\d*(-|$)/.test(id)
  );
}

/**
 * Detects if a model name/family supports thinking or reasoning mode.
 * Covers the backend's reasoning-family list (deepseek-*, gpt-oss-*, reasoner,
 * qwq, r1, o-series) plus the client catalog's Claude/GPT-6/Qwen flags.
 */
export function detectThinkingSupport(modelName: string): boolean {
  const id = normalizeModelIdForFamily(modelName);
  if (!id) return false;
  if (usesMaxCompletionTokensField(id)) return true;
  if (id.startsWith('deepseek-') || id === 'deepseek') return true;
  if (id.startsWith('gpt-oss-') || id === 'gpt-oss') return true;
  if (id.includes('claude')) return true;
  if (id.includes('qwen')) return true;
  return /(^|[-_.:])(reasoning|thinking|reasoner|qwq|r1)([-_.:]|$)/.test(id);
}
