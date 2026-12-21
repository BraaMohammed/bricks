/**
 * Pure model-list filters.
 *
 * Provider /models endpoints include embeddings, audio, safety and other
 * non-chat models. These keep only chat-capable text/multimodal families so a
 * model selector does not offer unusable IDs.
 */

const OPENAI_EXCLUDED_TOKENS = [
  'embed',
  'audio',
  'tts',
  'whisper',
  'transcribe',
  'image',
  'dall-e',
  'dalle',
  'sora',
  'moderation',
  'realtime',
  'search',
  'computer-use',
  'codex',
  'instruct',
];

const GEMINI_EXCLUDED_TOKENS = [
  'imagen',
  'image',
  'veo',
  'embedding',
  'tts',
  'audio',
  'live',
  'aqa',
  'learnlm',
];

const GROQ_EXCLUDED_TOKENS = [
  'whisper',
  'tts',
  'guard',
  'prompt',
  'safeguard',
  'embedding',
  'embed',
];

const OLLAMA_EXCLUDED_TOKENS = [
  'embed',
  'nomic-embed',
  'mxbai-embed',
  'bge',
  'all-minilm',
  'minilm',
  'snowflake-arctic-embed',
  'whisper',
  'tts',
  'speech',
  'audio',
  'stable-diffusion',
  'diffusion',
  'sdxl',
  'flux',
  'dall-e',
  'dalle',
  'image',
  'rerank',
  'moderation',
];

function includesAny(value: string, tokens: readonly string[]): boolean {
  return tokens.some((token) => value.includes(token));
}

function dedupe(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/**
 * OpenAI chat models: `gpt-*` and reasoning `o`-series only, with embeddings,
 * audio, image/video, moderation, realtime and codex-style IDs removed.
 */
export function filterOpenAiModelIds(rawIds: readonly unknown[]): string[] {
  const candidates: string[] = [];
  for (const raw of rawIds) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!id) continue;
    const lower = id.toLowerCase();
    const isChatFamily =
      lower.startsWith('gpt-') || /^o\d+(-|$)/.test(lower);
    if (!isChatFamily) continue;
    if (includesAny(lower, OPENAI_EXCLUDED_TOKENS)) continue;
    candidates.push(id);
  }
  return dedupe(candidates);
}

/**
 * Gemini chat models: must support generateContent, strip the `models/`
 * prefix, and exclude image/video/embedding/speech/specialized families.
 */
export function filterGeminiModelIds(rawModels: readonly unknown[]): string[] {
  const candidates: string[] = [];
  for (const raw of rawModels) {
    if (!raw || typeof raw !== 'object') continue;
    const model = raw as {
      name?: unknown;
      supportedGenerationMethods?: unknown;
    };
    if (typeof model.name !== 'string') continue;
    const methods = model.supportedGenerationMethods;
    if (!Array.isArray(methods) || !methods.includes('generateContent')) {
      continue;
    }
    const id = model.name.trim().replace(/^models\//, '');
    if (!id) continue;
    if (includesAny(id.toLowerCase(), GEMINI_EXCLUDED_TOKENS)) continue;
    candidates.push(id);
  }
  return dedupe(candidates);
}

/**
 * Ollama chat models: keep chat/text and multimodal chat IDs, excluding
 * embedding, speech, audio, image-generation and reranking models.
 */
export function filterOllamaModelIds(rawIds: readonly unknown[]): string[] {
  const candidates: string[] = [];
  for (const raw of rawIds) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!id) continue;
    if (includesAny(id.toLowerCase(), OLLAMA_EXCLUDED_TOKENS)) continue;
    candidates.push(id);
  }
  return dedupe(candidates);
}

/** Groq chat models: remove speech, guard, prompt-guard and embedding IDs. */
export function filterGroqModelIds(rawIds: readonly unknown[]): string[] {
  const candidates: string[] = [];
  for (const raw of rawIds) {
    if (typeof raw !== 'string') continue;
    const id = raw.trim();
    if (!id) continue;
    if (includesAny(id.toLowerCase(), GROQ_EXCLUDED_TOKENS)) continue;
    candidates.push(id);
  }
  return dedupe(candidates);
}

/**
 * Anthropic chat models: keep `lifecycle === 'active'` when lifecycle is
 * present; otherwise fall back to accepting entries with `type === 'model'`.
 */
export function filterAnthropicModelIds(rawModels: readonly unknown[]): string[] {
  const candidates: string[] = [];
  for (const raw of rawModels) {
    if (!raw || typeof raw !== 'object') continue;
    const model = raw as {
      id?: unknown;
      type?: unknown;
      lifecycle?: unknown;
    };
    if (typeof model.id !== 'string') continue;
    const id = model.id.trim();
    if (!id) continue;

    const lifecycle = model.lifecycle;
    const hasLifecycle =
      lifecycle !== undefined && lifecycle !== null && lifecycle !== '';
    if (hasLifecycle) {
      if (lifecycle !== 'active') continue;
    } else if (model.type !== 'model') {
      continue;
    }
    candidates.push(id);
  }
  return dedupe(candidates);
}
