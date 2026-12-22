import { redactSecret } from './env';
import { truncateErrorMessage } from './errors';
import { utf8ByteLength } from './http';

export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function firstString(...values: unknown[]): string | undefined {
    for (const value of values) {
        if (typeof value === 'string' && value.trim().length > 0) return value.trim();
    }
    return undefined;
}

export interface BoundedJsonResponseOptions {
    maxBytes: number;
    providerLabel: string;
}

function declaredContentLength(response: Response): number | undefined {
    const headers = (response as { headers?: unknown }).headers;
    let raw: string | null = null;
    if (headers && typeof (headers as Headers).get === 'function') {
        raw = (headers as Headers).get('content-length');
    } else if (headers && typeof headers === 'object') {
        const record = headers as Record<string, unknown>;
        const key = Object.keys(record).find((name) => name.toLowerCase() === 'content-length');
        if (key) raw = String(record[key]);
    }
    if (!raw) return undefined;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function responseTooLargeError(providerLabel: string): Error {
    return new Error(`${providerLabel} response exceeds maximum size`);
}

async function readResponseTextBounded(
    response: Response,
    options: BoundedJsonResponseOptions,
): Promise<string | undefined> {
    const { maxBytes, providerLabel } = options;
    const declared = declaredContentLength(response);
    if (declared !== undefined && declared > maxBytes) {
        throw responseTooLargeError(providerLabel);
    }

    const body = (response as { body?: unknown }).body;
    if (body && typeof (body as { getReader?: unknown }).getReader === 'function') {
        const reader = (body as ReadableStream<Uint8Array>).getReader();
        const decoder = new TextDecoder();
        let totalBytes = 0;
        let text = '';
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value) continue;
                totalBytes += value.byteLength;
                if (totalBytes > maxBytes) {
                    await reader.cancel().catch(() => undefined);
                    throw responseTooLargeError(providerLabel);
                }
                text += decoder.decode(value, { stream: true });
            }
            return text + decoder.decode();
        } finally {
            try {
                reader.releaseLock();
            } catch {
                // The stream may already be released after cancellation.
            }
        }
    }

    if (typeof response.text === 'function') {
        let text: string;
        try {
            text = await response.text();
        } catch {
            return undefined;
        }
        if (utf8ByteLength(text) > maxBytes) {
            throw responseTooLargeError(providerLabel);
        }
        return text;
    }
    return undefined;
}

export async function readBoundedJsonResponse(
    response: Response,
    options: BoundedJsonResponseOptions,
): Promise<unknown> {
    const text = await readResponseTextBounded(response, options);
    if (text !== undefined) {
        try {
            return JSON.parse(text);
        } catch {
            return undefined;
        }
    }
    if (typeof response.json === 'function') {
        try {
            return await response.json();
        } catch {
            return undefined;
        }
    }
    return undefined;
}

export function sanitizeProviderErrorMessage(
    error: unknown,
    fallbackMessage: string,
    secrets: Array<string | undefined>,
): Error {
    let raw = error instanceof Error ? error.message : String(error);
    if (!raw) raw = fallbackMessage;
    for (const secret of secrets) {
        raw = redactSecret(raw, secret);
    }
    return new Error(truncateErrorMessage(raw));
}
