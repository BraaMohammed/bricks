/**
 * Waterfall adapter (in-process runWaterfall across configured providers).
 */

import {
  SORTED_PROVIDERS,
  isProviderConfigured as isWaterfallProviderConfigured,
} from '../../../app/api/ai/providers.config';
import { isWaterfallError, runWaterfall } from '../../../app/api/ai/waterfall';
import { collectEnvSecrets, redactErrorDetail } from '../../redact';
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

  const secrets = collectEnvSecrets(
    SORTED_PROVIDERS.map((provider) => provider.apiKeyEnvVar),
  );
  const result = await runWaterfall(body, { signal: options.signal }).catch(
    (error: unknown) => {
      if (options.signal?.aborted) {
        throw new AiProviderError(
          'Failed to reach waterfall: request aborted by caller',
          502,
          'upstream_error',
          'waterfall',
        );
      }
      throw error;
    },
  );
  if (isWaterfallError(result)) {
    const error = result.error;
    const message = redactErrorDetail(error.message, secrets);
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
        message,
        400,
        'invalid_request_error',
        'waterfall',
      );
    }
    throw new AiProviderError(
      message,
      502,
      'upstream_error',
      'waterfall',
    );
  }

  return extractOpenAiChatText(result.response, 'waterfall', secrets);
}
