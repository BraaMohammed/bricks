/**
 * Shared abort/timeout and bounded response-body helpers for AI gateway routes
 * and provider adapters.
 */

export function abortReason(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  if (typeof reason === 'string' && reason) return new Error(reason);
  return new Error('The operation was aborted');
}

/** Resolves after `ms`, or rejects with the abort reason if parent aborts. */
export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortReason(signal));
      return;
    }
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(abortReason(signal));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

interface ReadErrorSnippetOptions {
  maxChars?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

async function readChunkBeforeDeadline(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  deadline: number,
  signal?: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array> | null> {
  const remaining = deadline - Date.now();
  if (remaining <= 0 || signal?.aborted) return null;
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (value: ReadableStreamReadResult<Uint8Array> | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const onAbort = () => finish(null);
    const timer = setTimeout(() => finish(null), remaining);
    signal?.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (result) => finish(result),
      (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}

/**
 * Reads at most `maxChars` from a response body with a hard deadline, then
 * always cancels the reader so trickling error bodies cannot hold a request.
 */
export async function readResponseErrorSnippet(
  response: Response,
  options: ReadErrorSnippetOptions = {},
): Promise<string> {
  const maxChars = Math.max(0, Math.floor(options.maxChars ?? 300));
  const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? 3_000));
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const deadline = Date.now() + timeoutMs;
  let text = '';
  try {
    while (text.length < maxChars) {
      const chunk = await readChunkBeforeDeadline(reader, deadline, options.signal);
      if (!chunk || chunk.done) break;
      if (chunk.value) text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } catch {
    // Return whatever bounded snippet was read before the error/abort.
  } finally {
    await reader.cancel().catch(() => {});
  }
  return text.slice(0, maxChars);
}
