import { NextRequest, NextResponse } from 'next/server';
import * as cheerio from 'cheerio';
import { readResponseErrorSnippet } from '../../../lib/http/abortable';
import { redactSecrets } from '../../../lib/redact';

export const runtime = 'nodejs';

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

// ── Shared types ──────────────────────────────────────────────────────────────

export interface SearchResult {
    title: string;
    url: string;
    snippet: string;
}

export interface SearchResponse {
    results: SearchResult[];
    provider: string;
    error: string | null;
}

function asRecordArray(value: unknown): Array<Record<string, unknown>> {
    return Array.isArray(value)
        ? value.filter(
              (item): item is Record<string, unknown> =>
                  Boolean(item) && typeof item === 'object' && !Array.isArray(item),
          )
        : [];
}

function asString(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

async function providerErrorSnippet(res: Response, apiKey: string): Promise<string> {
    const snippet = await readResponseErrorSnippet(res, {
        maxChars: 300,
        timeoutMs: 3_000,
    });
    return redactSecrets(snippet, [apiKey]);
}

// ── Provider: Serper.dev ──────────────────────────────────────────────────────

async function searchWithSerper(query: string, apiKey: string): Promise<SearchResult[]> {
    const res = await fetch('https://google.serper.dev/search', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-API-KEY': apiKey,
        },
        body: JSON.stringify({ q: query, num: 5 }),
    });

    if (!res.ok) {
        const errorText = await providerErrorSnippet(res, apiKey);
        throw new Error(`Serper error: ${res.status} ${res.statusText} - ${errorText}`);
    }

    const data = await res.json();
    const organic = asRecordArray(data?.organic);

    return organic.slice(0, 5).map((r) => ({
        title: asString(r.title),
        url: asString(r.link),
        snippet: asString(r.snippet),
    }));
}

// ── Provider: Tavily ─────────────────────────────────────────────────────────

async function searchWithTavily(query: string, apiKey: string): Promise<SearchResult[]> {
    const res = await fetch('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            api_key: apiKey,
            query,
            max_results: 5,
            search_depth: 'basic',
            include_answer: false,
        }),
    });

    if (!res.ok) {
        const errorText = await providerErrorSnippet(res, apiKey);
        throw new Error(`Tavily error: ${res.status} ${res.statusText} - ${errorText}`);
    }

    const data = await res.json();
    const items = asRecordArray(data?.results);

    return items.slice(0, 5).map((r) => ({
        title: asString(r.title),
        url: asString(r.url),
        snippet: asString(r.content).slice(0, 300),
    }));
}

// ── Provider: DuckDuckGo (HTML scrape, no key) ────────────────────────────────

// ── Provider: Exa (formerly Metaphor) ─────────────────────────────────────────

async function searchWithExa(query: string, apiKey: string): Promise<SearchResult[]> {
    const res = await fetch('https://api.exa.ai/search', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
        },
        body: JSON.stringify({
            query,
            numResults: 5,
            contents: { text: true }
        }),
    });

    if (!res.ok) {
        const errorText = await providerErrorSnippet(res, apiKey);
        throw new Error(`Exa error: ${res.status} ${res.statusText} - ${errorText}`);
    }

    const data = await res.json();
    const items = asRecordArray(data?.results);

    return items.slice(0, 5).map((r) => ({
        title: asString(r.title),
        url: asString(r.url),
        snippet: asString(r.text).slice(0, 300),
    }));
}

// ── Provider: TinyFish ────────────────────────────────────────────────────────
//
// GET https://api.search.tinyfish.ai?query=...
// Returns structured, ranked web search results optimized for LLM agents.
//
// Limits: 30 requests/min (Free), 60 req/min (Starter), 120 req/min (Pro)
// Docs: https://docs.tinyfish.ai
// Requires: TINYFISH_API_KEY in env
//

async function searchWithTinyFish(query: string, apiKey: string): Promise<SearchResult[]> {
    const url = `https://api.search.tinyfish.ai?query=${encodeURIComponent(query)}`;
    const res = await fetch(url, {
        method: 'GET',
        headers: {
            'X-API-Key': apiKey,
        },
        signal: AbortSignal.timeout(15000),
    });

    if (res.status === 401) {
        throw new Error('TinyFish Search: 401 — API key invalid or expired');
    }
    if (res.status === 429) {
        throw new Error('TinyFish Search: 429 Too Many Requests (rate limit exceeded: 30 req/min on free tier)');
    }
    if (!res.ok) {
        const errorText = await providerErrorSnippet(res, apiKey);
        throw new Error(`TinyFish error: ${res.status} ${res.statusText} - ${errorText}`);
    }

    const data = await res.json();
    const items = asRecordArray(data?.results);

    return items.slice(0, 5).map((r) => ({
        title: asString(r.title),
        url: asString(r.url),
        snippet: asString(r.snippet).slice(0, 300),
    }));
}

// ── Provider: Scavio (Google Search) ─────────────────────────────────────────
//
// POST https://api.scavio.dev/api/v2/google  { query }
// Returns the Google results page as JSON; organic results are in organic_results.
//
// Free: 50 credits on signup, 1 credit per search
// Docs: https://scavio.dev/docs/search-api
// Requires: SCAVIO_API_KEY in env
//

async function searchWithScavio(query: string, apiKey: string): Promise<SearchResult[]> {
    const res = await fetch('https://api.scavio.dev/api/v2/google', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ query }),
        signal: AbortSignal.timeout(20000),
    });

    if (res.status === 401) throw new Error('Scavio: 401 — API key invalid or expired');
    if (res.status === 402) throw new Error('Scavio: 402 — credits exhausted');
    if (res.status === 429) throw new Error('Scavio: 429 — rate limit exceeded');
    if (!res.ok) {
        const errorText = await res.text();
        throw new Error(`Scavio error: ${res.status} ${res.statusText} - ${errorText}`);
    }

    const data = await res.json();
    const organic: Array<Record<string, any>> = data?.organic_results ?? [];

    return organic.slice(0, 5).map((r) => ({
        title: r.title ?? '',
        url: r.link ?? '',
        snippet: r.snippet ? String(r.snippet).slice(0, 300) : '',
    }));
}

// ── Provider: DuckDuckGo (HTML scrape, no key) ────────────────────────────────

async function searchWithDuckDuckGo(query: string): Promise<SearchResult[]> {
    const url = `https://html.duckduckgo.com/html?q=${encodeURIComponent(query)}`;

    const res = await fetch(url, {
        headers: {
            'User-Agent':
                'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
        },
    });

    if (!res.ok) {
        throw new Error(`DuckDuckGo error: ${res.status} ${res.statusText}`);
    }

    const html = await res.text();
    const $ = cheerio.load(html);
    const results: SearchResult[] = [];

    // DuckDuckGo HTML structure: .result__body contains .result__title and .result__snippet
    $('.result__body').each((_, el) => {
        if (results.length >= 5) return false; // break

        const titleEl = $(el).find('.result__title a');
        const snippetEl = $(el).find('.result__snippet');

        const title = titleEl.text().trim();
        const href = titleEl.attr('href') ?? '';
        const snippet = snippetEl.text().trim();

        // DDG wraps links — extract real URL from uddg param or use href directly
        let finalUrl = href;
        try {
            if (href.startsWith('/') || href.includes('duckduckgo.com')) {
                const parsed = new URL('https://html.duckduckgo.com' + href);
                finalUrl = parsed.searchParams.get('uddg') ?? href;
            }
        } catch {
            // keep original href
        }

        if (title && finalUrl) {
            results.push({ title, url: finalUrl, snippet });
        }
    });

    return results;
}

// ── Main handler ──────────────────────────────────────────────────────────────

export async function POST(request: NextRequest) {
    try {
        const body = await request.json();
        const query: string = body?.query?.trim();

        if (!query) {
            return NextResponse.json(
                { results: [], provider: 'none', error: 'Missing required field: query' },
                { status: 400, headers: corsHeaders }
            );
        }

        console.log(`🔍 Search request: "${query}"`);

        const serperKey = process.env.SERPER_API_KEY;
        const tinyfishKey = process.env.TINYFISH_API_KEY;
        const exaKey = process.env.EXA_API_KEY;
        const tavilyKey = process.env.TAVILY_API_KEY;
        const scavioKey = process.env.SCAVIO_API_KEY;

        // Try each provider in order
        const providers: Array<{ name: string; fn: () => Promise<SearchResult[]> }> = [];

        if (serperKey) {
            providers.push({ name: 'serper', fn: () => searchWithSerper(query, serperKey) });
        }
        if (tinyfishKey) {
            providers.push({ name: 'tinyfish', fn: () => searchWithTinyFish(query, tinyfishKey) });
        }
        if (exaKey) {
            providers.push({ name: 'exa', fn: () => searchWithExa(query, exaKey) });
        }
        if (tavilyKey) {
            providers.push({ name: 'tavily', fn: () => searchWithTavily(query, tavilyKey) });
        }
        if (scavioKey) {
            providers.push({ name: 'scavio', fn: () => searchWithScavio(query, scavioKey) });
        }
        // DuckDuckGo is always available as final fallback
        providers.push({ name: 'duckduckgo', fn: () => searchWithDuckDuckGo(query) });

        let lastError = '';
        for (const provider of providers) {
            try {
                console.log(`  ↳ Trying provider: ${provider.name}`);
                const results = await provider.fn();
                if (results.length > 0) {
                    console.log(`  ✅ ${provider.name} returned ${results.length} results`);
                    return NextResponse.json(
                        { results, provider: provider.name, error: null } satisfies SearchResponse,
                        { headers: corsHeaders }
                    );
                }
                lastError = `${provider.name} returned 0 results`;
            } catch (err) {
                lastError = String(err);
                console.warn(`  ⚠️ ${provider.name} failed: ${lastError}`);
            }
        }

        // All providers failed — return empty results gracefully
        console.error(`❌ All search providers failed. Last error: ${lastError}`);
        return NextResponse.json(
            { results: [], provider: 'none', error: lastError } satisfies SearchResponse,
            { headers: corsHeaders }
        );
    } catch (err) {
        console.error('💥 Search API error:', err);
        return NextResponse.json(
            { results: [], provider: 'none', error: String(err) } satisfies SearchResponse,
            { status: 500, headers: corsHeaders }
        );
    }
}

// CORS preflight
export async function OPTIONS() {
    return new NextResponse(null, { status: 200, headers: corsHeaders });
}
