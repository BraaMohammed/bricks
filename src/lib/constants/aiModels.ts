/**
 * AI Models and Configuration Constants
 * 
 * Central location for all AI-related constants including model lists,
 * default values, and localStorage keys.
 * 
 * ==========================================
 * TO ADD A NEW AI PROVIDER:
 * ==========================================
 * 1. Add entry to PROVIDERS array below
 * 2. Add models array in "AI MODELS BY PROVIDER" section
 * 3. Add storage key if needed in STORAGE_KEYS
 * 4. Update getProviderModels() function
 * 5. Update icon imports if needed
 */

import { Key, Sparks, Server, Flash } from 'iconoir-react';

/**
 * Model definition interface
 */
export interface ModelDefinition {
  id: string;
  name: string;
  supportsThinking: boolean;
  cost: string;
  labels?: string[];
}

/**
 * Custom Provider definition interface
 */
export interface CustomProvider {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
}

/**
 * ==========================================
 * AI PROVIDERS CONFIGURATION
 * ==========================================
 */

export const PROVIDERS = [
  {
    id: 'waterfall',
    name: 'Bricks Gateway (Free Tier Waterfall)',
    icon: Flash,
    requiresApiKey: false,
    supportsLocalModels: true,
    writerAgentOnly: false,
  },
  {
    id: 'opencode-go',
    name: 'OpenCode Go (Cloud)',
    icon: Key,
    requiresApiKey: false,
    supportsLocalModels: false,
    writerAgentOnly: false,
  },
  {
    id: 'openai',
    name: 'OpenAI (Cloud)',
    icon: Key,
    requiresApiKey: true,
    supportsLocalModels: false,
    writerAgentOnly: false,
  },
  {
    id: 'gemini',
    name: 'Google Gemini (Cloud)',
    icon: Sparks,
    requiresApiKey: true,
    supportsLocalModels: false,
    writerAgentOnly: false,
  },
  {
    id: 'groq',
    name: 'Groq (Cloud)',
    icon: Flash,
    requiresApiKey: true,
    supportsLocalModels: false,
    writerAgentOnly: false,
  },
  {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    icon: Key,
    requiresApiKey: true,
    supportsLocalModels: false,
    writerAgentOnly: true,
  },
  {
    id: 'ollama',
    name: 'Ollama (Local)',
    icon: Server,
    requiresApiKey: false,
    supportsLocalModels: true,
    writerAgentOnly: false,
  },
] as const;

/**
 * AI Provider type
 * Includes built-in providers and allows for custom provider IDs (e.g. 'custom:openrouter')
 */
export type AIProvider = typeof PROVIDERS[number]['id'] | string;

/**
 * Helper function to get provider metadata by id
 */
export function getProviderById(providerId: AIProvider) {
  return PROVIDERS.find(provider => provider.id === providerId);
}

/**
 * ==========================================
 * AI MODELS BY PROVIDER
 * ==========================================
 */

/**
 * Available OpenAI models with metadata
 */
export const openAIModels: ModelDefinition[] = [
  { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra (Flagship)', supportsThinking: true, cost: '$8.00/$40.00 per 1M tokens' },
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', supportsThinking: true, cost: '$2.00/$10.00 per 1M tokens' },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', supportsThinking: true, cost: '$1.00/$5.00 per 1M tokens' },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna (Fast & Cheap)', supportsThinking: true, cost: '$0.10/$0.50 per 1M tokens' },
];

/**
 * Available Gemini models with metadata
 */
export const geminiModels: ModelDefinition[] = [
  { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon (Flagship Reasoning)', supportsThinking: true, cost: 'TBD' },
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon', supportsThinking: true, cost: 'TBD' },
  { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen (Everyday)', supportsThinking: true, cost: 'TBD' },
  { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', supportsThinking: true, cost: 'TBD' },
  { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash', supportsThinking: true, cost: '$1.50/$7.50 per 1M tokens' },
  { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash Lite', supportsThinking: true, cost: '$0.30/$2.50 per 1M tokens' },
  { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash Lite', supportsThinking: true, cost: 'TBD' },
  { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro (Preview)', supportsThinking: true, cost: '$2.00/$12.00 per 1M tokens (<=200k)' },
  { id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash (Preview)', supportsThinking: true, cost: 'TBD' },
  { id: 'gemma-4-31b-it', name: 'Gemma 4 31B (Reasoning)', supportsThinking: true, cost: 'TBD' },
];

/**
 * Available Groq models with metadata
 */
export const groqModels: ModelDefinition[] = [
  { id: 'openai/gpt-oss-120b', name: 'GPT OSS 120B (Flagship Reasoning)', supportsThinking: true, cost: '$0.33/$0.71 per 1M tokens' },
  { id: 'openai/gpt-oss-20b', name: 'GPT OSS 20B (Fast)', supportsThinking: true, cost: '$0.17/$0.36 per 1M tokens' },
  { id: 'qwen/qwen3.8-27b', name: 'Qwen 3.8 27B (Preview)', supportsThinking: true, cost: '$0.80/$4.00 per 1M tokens', labels: ['preview'] },
  { id: 'llama-3.3-70b-versatile', name: 'Llama 3.3 70B Versatile (Enterprise)', supportsThinking: false, cost: 'Enterprise: Contact Sales' },
  { id: 'llama-3.1-8b-instant', name: 'Llama 3.1 8B Instant (Enterprise)', supportsThinking: false, cost: 'Enterprise: Contact Sales' },
];

/**
 * Available Anthropic models with metadata
 */
export const anthropicModels: ModelDefinition[] = [
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5 (Flagship)', supportsThinking: true, cost: '$4.00/$20.00 per 1M tokens' },
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2 (Max Reasoning)', supportsThinking: true, cost: '$8.00/$40.00 per 1M tokens' },
  { id: 'claude-mythos-5-2', name: 'Claude Mythos 5.2 (Limited Access)', supportsThinking: true, cost: '$8.00/$40.00 per 1M tokens', labels: ['limited'] },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5 (Balanced)', supportsThinking: true, cost: '$2.00/$10.00 per 1M tokens' },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5 (Fast & Cheap)', supportsThinking: true, cost: '$0.10/$0.50 per 1M tokens (<=100k prompt)' },
  { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', supportsThinking: true, cost: '$2.00/$10.00 per 1M tokens' },
  { id: 'claude-opus-5', name: 'Claude Opus 5', supportsThinking: true, cost: '$5.00/$25.00 per 1M tokens' },
  { id: 'claude-opus-4-8', name: 'Claude Opus 4.8', supportsThinking: true, cost: '$5.00/$25.00 per 1M tokens' },
  { id: 'claude-opus-4-7', name: 'Claude Opus 4.7', supportsThinking: true, cost: '$5.00/$25.00 per 1M tokens' },
  { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', supportsThinking: true, cost: '$3.00/$15.00 per 1M tokens' },
  { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', supportsThinking: true, cost: '$1.00/$5.00 per 1M tokens' },
];

/**
 * Available OpenCode Go models with metadata
 * IDs are namespaced with the opencode-go/ prefix; the backend proxy strips it.
 */
export const openCodeGoModels: ModelDefinition[] = [
  { id: 'opencode-go/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', supportsThinking: detectThinkingSupport('deepseek-v4.1-flash'), cost: 'Go plan' },
  { id: 'opencode-go/deepseek-v4-pro', name: 'DeepSeek V4 Pro', supportsThinking: detectThinkingSupport('deepseek-v4-pro'), cost: 'Go plan' },
  { id: 'opencode-go/glm-5.2', name: 'GLM-5.2', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/glm-5.3', name: 'GLM-5.3', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/glm-5.3-flash', name: 'GLM-5.3 Flash', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/grok-4.7', name: 'Grok 4.7', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/gpt-5.6-luna', name: 'GPT-5.6 Luna', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/gpt-6-luna', name: 'GPT-6 Luna', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/claude-haiku-5-5', name: 'Claude Haiku 5.5', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/hy3', name: 'HY3', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/hy4-preview', name: 'HY4 Preview', supportsThinking: false, cost: 'Go plan', labels: ['preview'] },
  { id: 'opencode-go/kimi-k2.7-code', name: 'Kimi K2.7 Code', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/kimi-k3', name: 'Kimi K3', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/kimi-k3.1-pro', name: 'Kimi K3.1 Pro', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/mimo-v2.6-flash', name: 'MiMo V2.6 Flash', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/mimo-v2.6-pro', name: 'MiMo V2.6 Pro', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/mimo-v2.5', name: 'MiMo V2.5', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/mimo-v2.5-pro', name: 'MiMo V2.5 Pro', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/minimax-m3', name: 'MiniMax M3', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/minimax-m3.1-flash', name: 'MiniMax M3.1 Flash', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/longcat-2.0', name: 'LongCat 2.0', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/step-5-preview', name: 'Step-5 Preview', supportsThinking: false, cost: 'Go plan', labels: ['preview'] },
  { id: 'opencode-go/beam-free', name: 'Beam Free', supportsThinking: false, cost: 'Free (limited time)', labels: ['free', 'region-limited'] },
  { id: 'opencode-go/qwen3.8-max', name: 'Qwen 3.8 Max', supportsThinking: detectThinkingSupport('qwen3.8-max'), cost: 'Go plan' },
  { id: 'opencode-go/qwen3.8-flash', name: 'Qwen 3.8 Flash', supportsThinking: detectThinkingSupport('qwen3.8-flash'), cost: 'Go plan' },
  { id: 'opencode-go/qwen3.7-plus', name: 'Qwen 3.7 Plus', supportsThinking: detectThinkingSupport('qwen3.7-plus'), cost: 'Go plan' },
  { id: 'opencode-go/iceman-contributor-free', name: 'Iceman Contributor Free', supportsThinking: false, cost: 'Free (limited time)', labels: ['contributor', 'free'] },
  { id: 'opencode-go/gemini-4-argon', name: 'Gemini 4 Argon', supportsThinking: false, cost: 'Go plan' },
  { id: 'opencode-go/muse-spark-1.2-contributor', name: 'Muse Spark 1.2 Contributor', supportsThinking: false, cost: 'Go plan', labels: ['contributor', 'region-limited'] },
  { id: 'opencode-go/muse-spark-1.3-contributor', name: 'Muse Spark 1.3 Contributor', supportsThinking: false, cost: 'Go plan', labels: ['contributor', 'region-limited'] },
];

export const waterfallModels: ModelDefinition[] = [
  {
    id: 'deepseek-v4.1-flash',
    name: 'DeepSeek V4.1 Flash (Fast & Cheap)',
    supportsThinking: true,
    cost: 'Free Tier Cascade',
  },
  {
    id: 'deepseek-v4-flash',
    name: 'DeepSeek V4 Flash (Fast & Cheap)',
    supportsThinking: true,
    cost: 'Free Tier Cascade',
  },
  {
    id: 'deepseek-v4-pro',
    name: 'DeepSeek V4 Pro (Frontier Reasoner)',
    supportsThinking: true,
    cost: 'Free Tier Cascade',
  },
  {
    id: 'kimi-k2.6',
    name: 'Kimi K2.6 (Moonshot Long Horizon)',
    supportsThinking: false,
    cost: 'Free Tier Cascade',
  },
  {
    id: 'glm-5.2',
    name: 'GLM 5.2 (Z.ai)',
    supportsThinking: false,
    cost: 'Free Tier Cascade',
  },
  {
    id: 'glm-5.1',
    name: 'GLM 5.1 (Z.ai)',
    supportsThinking: false,
    cost: 'Free Tier Cascade',
  },
  {
    id: 'qwen-3.7-plus',
    name: 'Qwen 3.7 Plus (Multimodal 1M ctx)',
    supportsThinking: true,
    cost: 'Free Tier Cascade',
  },
  {
    id: 'qwen-3.6-35b',
    name: 'Qwen 3.6 35B (Tool Use)',
    supportsThinking: true,
    cost: 'Free Tier Cascade',
  },
  {
    id: 'gemini-3.5-flash',
    name: 'Gemini 3.5 Flash (Google)',
    supportsThinking: false,
    cost: 'Free Tier Cascade',
  },
  {
    id: 'gemini-3.1-flash-lite',
    name: 'Gemini 3.1 Flash Lite',
    supportsThinking: false,
    cost: 'Free Tier Cascade',
  },
  {
    id: 'nemotron-3-ultra',
    name: 'Nvidia Nemotron 3 Ultra (550B)',
    supportsThinking: true,
    cost: 'Free Tier Cascade',
  },
  {
    id: 'llama-3.3-70b-instruct',
    name: 'Llama 3.3 70B (Meta)',
    supportsThinking: false,
    cost: 'Free Tier Cascade',
  },
];

/**
 * Helper function to get models for a specific provider
 * Ollama models and Waterfall models can be passed dynamically
 */
export function getProviderModels(
  provider: AIProvider,
  ollamaModels: string[] = [],
  dynamicWaterfallModels: ModelDefinition[] = []
): ModelDefinition[] {
  switch (provider) {
    case 'waterfall':
      return dynamicWaterfallModels.length > 0 ? dynamicWaterfallModels : waterfallModels;
    case 'opencode-go':
      return openCodeGoModels;
    case 'openai':
      return openAIModels;
    case 'gemini':
      return geminiModels;
    case 'groq':
      return groqModels;
    case 'anthropic':
      return anthropicModels;
    case 'ollama':
      return ollamaModels.map(model => ({
        id: model,
        name: model,
        supportsThinking: detectThinkingSupport(model),
        cost: 'Free (Local)',
      }));
    default:
      return [];
  }
}

/**
 * Helper function to detect if an Ollama model supports thinking mode
 */
function detectThinkingSupport(modelName: string): boolean {
  const thinkingPatterns = [
    'deepseek', 'r1', 'thinking', 'reasoning', 'o1', 'o3', 'qwq', 'qwen'
  ];
  const lowerModel = modelName.toLowerCase();
  return thinkingPatterns.some(pattern => lowerModel.includes(pattern));
}

/**
 * ==========================================
 * DEFAULT VALUES
 * ==========================================
 */

/**
 * Default OpenAI model to use when none is selected
 */
export const DEFAULT_OPENAI_MODEL = 'gpt-6-luna' as const;

/**
 * Default Gemini model to use when none is selected
 */
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite' as const;

/**
 * Default Groq model to use when none is selected
 */
export const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b' as const;

/**
 * Default Anthropic model to use when none is selected
 */
export const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5' as const;

/**
 * Default OpenCode Go model to use when none is selected
 */
export const DEFAULT_OPENCODE_GO_MODEL = 'opencode-go/deepseek-v4.1-flash' as const;

/**
 * Default Ollama server base URL
 */
export const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434' as const;

/**
 * Default AI settings
 */
export const DEFAULT_AI_SETTINGS = {
  temperature: 0.7,
  maxTokens: 2048,
  topK: 40,
} as const;

/**
 * ==========================================
 * LOCALSTORAGE KEYS
 * ==========================================
 */

/**
 * localStorage keys used for persisting AI configuration
 */
export const STORAGE_KEYS = {
  // API Keys
  OPENAI_KEY: 'openai_api_key',
  FIRECRAWL_KEY: 'firecrawl_api_key',
  GEMINI_KEY: 'gemini_api_key',
  GROQ_KEY: 'groq_api_key',

  // AI Settings
  AI_MODEL: 'ai_model',
  AI_PROVIDER: 'ai_provider',
  CUSTOM_PROMPT: 'custom_ai_prompt',
  OLLAMA_BASE_URL: 'ollama_base_url',
  THINKING_MODE: 'thinking_mode',
  AI_TEMPERATURE: 'ai_temperature',
  AI_MAX_TOKENS: 'ai_max_tokens',
  AI_TOP_K: 'ai_top_k',

  // Custom Providers
  CUSTOM_PROVIDERS: 'custom_ai_providers',
  BACKEND_API_URL: 'backend_api_url',

  // Add new storage keys here as needed
} as const;

/**
 * ==========================================
 * LEGACY COMPATIBILITY
 * ==========================================
 * These are kept for backwards compatibility
 */

/**
 * Legacy OpenAI models list (kept for backwards compatibility)
 */
export const OPENAI_MODELS = [
  'gpt-6.3-astra',
  'gpt-6.2-sol',
  'gpt-6.1-terra',
  'gpt-6-luna'
] as const;

/**
 * Legacy Gemini models list (kept for backwards compatibility)
 */
export const GEMINI_MODELS = [
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.1-pro-preview',
  'gemini-3-flash-preview',
  'gemma-4-31b-it'
] as const;

/**
 * Groq models list (for validation and type safety)
 */
export const GROQ_MODELS = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'qwen/qwen3.8-27b',
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant'
] as const;

/**
 * Gemini model information with metadata
 */
export const GEMINI_MODEL_INFO = Object.fromEntries(
  geminiModels.map((model) => [
    model.id,
    {
      name: model.name,
      description: model.cost,
      pricing: model.cost,
    },
  ])
) as Record<string, { name: string; description: string; pricing: string }>;

/**
 * OpenAI model type
 */
export type OpenAIModel = typeof OPENAI_MODELS[number];

/**
 * Gemini model type
 */
export type GeminiModel = typeof GEMINI_MODELS[number];

/**
 * Groq model type
 */
export type GroqModel = typeof GROQ_MODELS[number];
