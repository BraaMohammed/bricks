/**
 * Waterfall adapter (in-process runWaterfall across configured providers).
 */

import {
  SORTED_PROVIDERS,
  isProviderConfigured as isWaterfallProviderConfigured,
} from '../../../app/api/ai/providers.config';
import { isWaterfallError, runWaterfall } from '../../../app/api/ai/waterfall';
import {
  DEFAULT_NON_REASONING_MAX_TOKENS,
  DEFAULT_REASONING_MAX_TOKENS,
} from '../config';
import {
  isReasoningModelId,
  toOpenAiMessage,
  usesMaxCompletionTokensField,
} from '../request';
import { extractOpenAiChatText } from '../response';
import {
  AiProviderError,
  type ChatCompletionOptions,
} from '../types';

export function isWaterfallConfigured(): boolean {
  return SORTED_PROVIDERS.some(isWaterfallProviderConfigured);
}

export async function waterfallChatCompletion(
  options: ChatCompletionOptions,
): Promise<string> {
  if (!isWaterfallConfigured()) {
    throw new AiProviderError(
      'No waterfall providers are configured. Set at least one provider API key in api/bricks-api/.env.local.',
      400,
      'configuration_error',
      'waterfall',
    );
  }

  const reasoning = isReasoningModelId(options.model);
  const maxTokens =
    options.maxTokens ??
    (reasoning
      ? DEFAULT_REASONING_MAX_TOKENS
      : DEFAULT_NON_REASONING_MAX_TOKENS);
  const body = {
    model: options.model,
    messages: options.messages.map(toOpenAiMessage),
    ...(usesMaxCompletionTokensField(options.model)
      ? { max_completion_tokens: maxTokens }
      : { max_tokens: maxTokens }),
    ...(typeof options.temperature === 'number' &&
    Number.isFinite(options.temperature)
      ? { temperature: options.temperature }
      : {}),
    ...(options.responseSchema || options.jsonMode
      ? { response_format: { type: 'json_object' } }
      : {}),
  };

  const result = await runWaterfall(body);
  if (isWaterfallError(result)) {
    const error = result.error;
    if (error.type === 'no_providers_configured') {
      throw new AiProviderError(
        'No waterfall providers are configured. Set at least one provider API key in api/bricks-api/.env.local.',
        400,
        'configuration_error',
        'waterfall',
      );
    }
    if (error.type === 'model_not_found') {
      throw new AiProviderError(
        error.message,
        400,
        'invalid_request_error',
        'waterfall',
      );
    }
    throw new AiProviderError(
      error.message,
      502,
      'upstream_error',
      'waterfall',
    );
  }

  return extractOpenAiChatText(result.response, 'waterfall');
}
