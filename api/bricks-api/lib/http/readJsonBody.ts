/**
 * Shared bounded JSON request-body reader for AI gateway routes.
 *
 * Enforces a byte cap both from the declared Content-Length (when present) and
 * while reading the body stream, so chunked or misdeclared bodies cannot
 * exceed the limit. Oversize or invalid JSON bodies become a 400 error.
 */

export const MAX_JSON_BODY_BYTES = 1_048_576;

export class BoundedJsonBodyError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 413 = 400,
    readonly type = 'invalid_request_error',
  ) {
    super(message);
    this.name = 'BoundedJsonBodyError';
  }
}

export interface ReadJsonBodyOptions {
  maxBytes?: number;
}

function byteLimitMessage(maxBytes: number): string {
  return `Request body must be at most ${maxBytes} bytes.`;
}

export async function readJsonBody(
  request: Request,
  options: ReadJsonBodyOptions = {},
): Promise<unknown> {
  const maxBytes = options.maxBytes ?? MAX_JSON_BODY_BYTES;

  const contentLength = request.headers.get('content-length');
  if (contentLength !== null) {
    const declaredBytes = Number(contentLength);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      throw new BoundedJsonBodyError(byteLimitMessage(maxBytes));
    }
  }

  const body = request.body;
  if (!body) {
    throw new BoundedJsonBodyError('Invalid JSON body');
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new BoundedJsonBodyError(byteLimitMessage(maxBytes));
      }
      chunks.push(decoder.decode(value, { stream: true }));
    }
    chunks.push(decoder.decode());
  } catch (error) {
    if (error instanceof BoundedJsonBodyError) throw error;
    throw new BoundedJsonBodyError('Invalid JSON body');
  } finally {
    reader.releaseLock();
  }

  const rawBody = chunks.join('');
  try {
    return JSON.parse(rawBody);
  } catch {
    throw new BoundedJsonBodyError('Invalid JSON body');
  }
}
