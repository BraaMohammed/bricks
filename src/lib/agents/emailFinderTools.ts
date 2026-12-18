/**
 * Email Finder Tools for Vercel AI SDK
 *
 * Provides the gated provider tools (validate_email, find_email, find_phone,
 * find_people — only when the backend capability says they are enabled) plus
 * the web search/read tools used in Phase 3.
 *
 * validate_email is gated by the verifyEmail capability so the agent never sees
 * a tool for a route that is disabled or unconfigured.
 */

import { tool } from 'ai';
import { z } from 'zod';
import { DEFAULT_CAPABILITIES, type ProviderCapabilities } from '../providers/providerCapabilities';
import { buildProviderTools } from '../providers/providerTools';

const API_BASE = 'http://localhost:3000';

async function apiFetch(path: string, body: Record<string, unknown>): Promise<Response> {
    return fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

// ── Tool return types ─────────────────────────────────────────────────────────

interface SearchResult {
    title: string;
    url: string;
    snippet: string;
}

interface SearchWebResult {
    results: SearchResult[];
    error: string | null;
}

interface ReadUrlResult {
    url: string;
    content: string;
    error: string | null;
}

// ── Tool definitions ──────────────────────────────────────────────────────────

export function buildEmailFinderTools(capabilities: ProviderCapabilities = DEFAULT_CAPABILITIES) {
    return {
        ...buildProviderTools(capabilities),

        search_web: tool({
            description:
                'Search the web for current information. Use this in Phase 3 when you cannot find a valid email through pattern guessing. Try queries like: "First Last Company email" or "First Last Company contact". Returns a list of results with title, URL, and a snippet.',
            inputSchema: z.object({
                query: z.string().describe('The search query. Be specific — include the person\'s name and company.'),
            }),
            execute: async ({ query }): Promise<SearchWebResult> => {
                try {
                    const res = await apiFetch('/api/search', { query });
                    if (!res.ok) {
                        return { results: [], error: `Search failed: ${res.status} ${res.statusText}` };
                    }
                    const data = await res.json();
                    return {
                        results: (data?.results ?? []).slice(0, 5),
                        error: data?.error ?? null,
                    };
                } catch (err) {
                    return { results: [], error: String(err) };
                }
            },
        }),

        read_url: tool({
            description:
                'Extract readable text content from a web page. Use this after search_web to read pages that might contain the lead\'s email. Look for contact pages, about pages, LinkedIn profiles, or team pages. Do NOT use for login-protected sites like LinkedIn, Facebook, Instagram, Twitter/X.',
            inputSchema: z.object({
                url: z.string().url().describe('The full URL of the web page to read.'),
            }),
            execute: async ({ url }): Promise<ReadUrlResult> => {
                try {
                    const res = await apiFetch('/api/reader', { url });
                    if (!res.ok) {
                        return { url, content: '', error: `Read failed: ${res.status} ${res.statusText}` };
                    }
                    const data = await res.json();
                    return {
                        url,
                        content: data?.content ?? '',
                        error: data?.error ?? null,
                    };
                } catch (err) {
                    return { url, content: '', error: String(err) };
                }
            },
        }),

    };
}

export type EmailFinderTools = ReturnType<typeof buildEmailFinderTools>;
