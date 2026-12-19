export const defaultCorsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

export const providerToolsCorsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
};

export function jsonResponse(
    body: unknown,
    status = 200,
    headers: Record<string, string> = defaultCorsHeaders,
): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json',
            ...headers,
        },
    });
}

export function optionsResponse(
    headers: Record<string, string> = defaultCorsHeaders,
): Response {
    return new Response(null, { status: 200, headers });
}

export const MAX_REQUEST_BODY_BYTES = 64 * 1024;

export function utf8ByteLength(value: string): number {
    return typeof Buffer !== 'undefined'
        ? Buffer.byteLength(value, 'utf8')
        : new TextEncoder().encode(value).byteLength;
}

export async function parseJsonBody(
    request: Request,
): Promise<{ ok: true; body: unknown } | { ok: false }> {
    try {
        const contentLength = request.headers?.get?.('content-length');
        if (contentLength) {
            const declared = Number(contentLength);
            if (Number.isFinite(declared) && declared > MAX_REQUEST_BODY_BYTES) {
                return { ok: false };
            }
        }
        if (typeof request.text !== 'function') {
            return { ok: true, body: await request.json() };
        }
        const text = await request.text();
        if (!text.trim() || utf8ByteLength(text) > MAX_REQUEST_BODY_BYTES) {
            return { ok: false };
        }
        return { ok: true, body: JSON.parse(text) };
    } catch {
        return { ok: false };
    }
}
