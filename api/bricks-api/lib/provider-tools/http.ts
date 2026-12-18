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

export async function parseJsonBody(
    request: Request,
): Promise<{ ok: true; body: unknown } | { ok: false }> {
    try {
        return { ok: true, body: await request.json() };
    } catch {
        return { ok: false };
    }
}
