/**
 * OpenCode Go adapter (via the backend's own proxy route).
 */

import { getSelfBaseUrl } from '../../deep-research/env';
import {
  CHAT_TIMEOUT_MS,
  MODELS_TIMEOUT_MS,
  OPENCODE_GO_SESSION_ID,
  requireEnv,
} from '../config';
import { fetchProviderJson } from '../http';
import { buildOpenAiCompatibleBody } from '../request';
import { extractDataModelIds, extractOpenAiChatText } from '../response';
import type { ChatCompletionOptions } from '../types';

export async function listOpenCodeGoModels(
  signal?: AbortSignal,
): Promise<string[]> {
  requireEnv('opencode-go', 'OPENCODE_GO_API_KEY');
  const payload = await fetchProviderJson({
    provider: 'opencode-go',
    envVar: 'OPENCODE_GO_API_KEY',
    url: `${getSelfBaseUrl()}/api/ai/opencode-go/v1/models`,
    method: 'GET',
    headers: {
      'x-bricks-session': OPENCODE_GO_SESSION_ID,
    },
    timeoutMs: MODELS_TIMEOUT_MS,
    signal,
  });
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of extractDataModelIds(payload)) {
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

export async function openCodeGoChatCompletion(
  options: ChatCompletionOptions,
): Promise<string> {
  const key = requireEnv('opencode-go', 'OPENCODE_GO_API_KEY');
  const payload = await fetchProviderJson({
    provider: 'opencode-go',
    envVar: 'OPENCODE_GO_API_KEY',
    url: `${getSelfBaseUrl()}/api/ai/opencode-go/v1/chat/completions`,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-bricks-session': OPENCODE_GO_SESSION_ID,
    },
    body: buildOpenAiCompatibleBody(options, options.model),
    timeoutMs: CHAT_TIMEOUT_MS,
    signal: options.signal,
  });
  return extractOpenAiChatText(payload, 'opencode-go', [key]);
}
