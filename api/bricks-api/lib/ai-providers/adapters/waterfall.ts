/**
 * Waterfall adapter (in-process runWaterfall across configured providers).
 */

import {
  SORTED_PROVIDERS,
  isProviderConfigured as isWaterfallProviderConfigured,
} from '../../ai-waterfall/providers.config';
import { isWaterfallError, runWaterfall } from '../../ai-waterfall/waterfall';
import { collectEnvSecrets, redactErrorDetail } from '../../redact';
import { buildOpenAiCompatibleBody } from '../request';
import { extractOpenAiChatText } from '../response';
import {
  AiProviderError,
  type ChatCompletionOptions,
} from '../types';

const MAX_DETAIL_CHARS = 300;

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

  const body = buildOpenAiCompatibleBody(options, options.model, undefined, {
    responseFormatMode: 'plain_json_object',
  });

  const secrets = collectEnvSecrets(
    SORTED_PROVIDERS.map((provider) => provider.apiKeyEnvVar),
  );
  const redact = (text: string): string => redactErrorDetail(text, secrets);
  const result = await runWaterfall(body, {
    signal: options.signal,
    redact,
    maxDetailChars: MAX_DETAIL_CHARS,
  }).catch((error: unknown) => {
    if (options.signal?.aborted) {
      throw new AiProviderError(
        'Failed to reach waterfall: request aborted by caller',
        502,
        'upstream_error',
        'waterfall',
      );
    }
    if (error instanceof AiProviderError) throw error;
    const detail = redact(
      error instanceof Error ? error.message : String(error),
    ).slice(0, MAX_DETAIL_CHARS);
    throw new AiProviderError(
      `Failed to reach waterfall: ${detail}`,
      502,
      'upstream_error',
      'waterfall',
    );
  });
  if (isWaterfallError(result)) {
    const error = result.error;
    const message = redactErrorDetail(error.message, secrets).slice(
      0,
      MAX_DETAIL_CHARS,
    );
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
