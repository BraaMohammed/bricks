# Bricks Backend API

The headless Next.js API backend for Bricks.

Runs separately from the Vite frontend. Handles anything that can't run client-side: Puppeteer instances, browser queues, background agent proxying, email validation cascades, and multi-provider web reading.

---

## Capabilities

- **AI Waterfall Gateway (`/api/ai/v1`)** — OpenAI-compatible chat completions across 6 free-tier providers (Ollama → Nvidia NIM → Cloudflare → OpenRouter → Google AI Studio → Groq) with automatic failover, per-provider cooldowns, and model aliasing. Point any OpenAI SDK at it and never pay for inference again.
- **Puppeteer Stealth Engine (`/api/puppeteer`)** — Queue-based browser pool. Handles JS-heavy pages, bot-detection bypass, screenshot tasks, and bulk automations with memory management.
- **Autonomous Web Search (`/api/search`)** — Routes queries through Serper → TinyFish → Exa → Tavily → DuckDuckGo (free fallback). Used as the search layer for web research agents.
- **Web Content Reader (`/api/reader`)** — 4-layer fallback chain (Fetch → Puppeteer → TinyFish → ScraperAPI) that converts any public URL into clean, AI-ready markdown, including JS-rendered SPAs.
- **Serverless Page Fetcher (`/api/fetch-page`)** — Puppeteer-free URL reading waterfall: Fetch → Firecrawl → TinyFish → scrape.do → ScraperAPI → Diffbot → Tavily → Scrapfly.
- **Email Validation Cascade (`/api/validate-email`)** — Routes email validation through the configured validation providers (QuickEmailVerification, Verifalia, MillionVerifier, ZeroBounce, Emailable, Hunter, BillionVerify, Reoon, Icypeas, and Tomba) in sequence to maximize accuracy and stay within free tiers.
- **Provider Waterfall Routes (`/api/find-email`, `/api/find-phone`, `/api/find-people`)** — Server-side enrichment waterfalls with Icypeas as the first provider; Tomba is an optional last-resort fallback for find-email and find-phone (not find-people). Routes are built on a shared extensible provider runner, and `GET /api/provider-tools` tells the frontend which options are enabled and configured so agents only receive available tools.
- **Job Sourcing Routes (`/api/jobs/discover`, `/api/jobs/company`, `/api/jobs/job`)** — Stateless job discovery across free sources by default (Himalayas, Workable) plus optional paid Exa/Apify sources, deterministic company-to-ATS resolution, and job URL inspection with full descriptions. No caching, persistence, AI qualification, or auto-apply.

---

## Environment Setup

### 1. Install Dependencies
```bash
npm install
```

### 2. Environment Variables (`.env.local`)
Copy `.env.example` to `.env.local` at the root of `api/bricks-api` and fill in what you use — anything left blank is skipped.

AI provider keys used **by the frontend agents** (OpenAI, Gemini, Groq) are still set in the frontend UI. The keys below are backend-only: scraping, search, email validation, and the AI Waterfall Gateway (`/api/ai/v1`), which reads its provider keys from this file.

```env
# ── Web Search Providers ─────────────────────────────────────────────────────
# Falls back to free DuckDuckGo scraping if none are set.
SERPER_API_KEY=your_serper_key_here
TINYFISH_API_KEY=your_tinyfish_key_here
EXA_API_KEY=your_exa_key_here
TAVILY_API_KEY=your_tavily_key_here

# ── Web Reader & Scrapers (Optional) ─────────────────────────────────────────
# TinyFish — Free tier search & fetch (uses TINYFISH_API_KEY above)
# ScraperAPI — last-resort fallback in /api/reader when Puppeteer/TinyFish fail
SCRAPER_API_KEY=your_scraperapi_key_here

# ── Serverless Page Fetcher (/api/fetch-page) ─────────────────────────────────
# Diffbot — 10,000 free requests/month (Smart AI extraction)
DIFFBOT_TOKEN=your_diffbot_token_here
SCRAPE_DO_KEY=your_scrape_do_key_here
SCRAPFLY_KEY=your_scrapfly_key_here
FIRECRAWL_KEY=your_firecrawl_key_here

# ── /api/reader Feature Flag ──────────────────────────────────────────────────
# Set to "true" to route all /reader traffic through /fetch-page (no Puppeteer).
READER_USE_FETCH_PAGE="false"

# ── Email Validation (/api/validate-email) ────────────────────────────────────
HUNTER_KEY=your_hunter_key_here
MILLION_VERIFIER_KEY=your_million_verifier_key_here
QUICK_EMAIL_VERIFICATION_KEY=your_key_here
ICYPEAS_API_KEY=your_icypeas_key_here
# Tomba — optional fallback email finder/verifier and phone finder (both required)
TOMBA_API_KEY=your_tomba_key_here
TOMBA_SECRET_KEY=your_tomba_secret_here

# Provider Tools (/api/find-email, /api/find-phone, /api/find-people)
# Each option is exposed to agents only when its flag is enabled AND at least one
# provider key for that route is configured. Set a flag to "false" to disable it.
FIND_PEOPLE_ENABLED=true
FIND_EMAIL_ENABLED=true
FIND_PHONE_ENABLED=true
VERIFY_EMAIL_ENABLED=true

# ── Job Sourcing Routes (/api/jobs/*) ─────────────────────────────────────────
EXA_API_KEY=                       # shared with /api/search; powers paid ats + social
APIFY_API_TOKEN=                   # paid Apify actors; APIFY_API_KEY also accepted
APIFY_API_KEY=                     # fallback Apify key name
JOBS_ATS_DOMAINS=                  # optional JSON array override for ATS domain groups
JOBS_ATS_RESULTS_PER_GROUP=5       # per ATS domain group, clamped 1..10
JOBS_SOURCE_TIMEOUT_MS=90000       # per-source discovery timeout in ms

# ── Puppeteer Settings ────────────────────────────────────────────────────────
# Max concurrent browser instances (default: 5)
PUPPETEER_MAX_BROWSERS=5

# Optional: path to a local Chromium-based binary (Chrome, Edge, Brave).
# Leave commented to use Puppeteer's bundled Chromium.
# PUPPETEER_BROWSER_PATH=C:\Program Files\Google\Chrome\Application\chrome.exe

# ── AI Waterfall Gateway (/api/ai/v1) ─────────────────────────────────────────
# Provider priority: Ollama → Nvidia NIM → Cloudflare → OpenRouter →
# Google AI Studio → Groq. Leave blank to skip a provider.
WATERFALL_MODE=stateful            # or "serverless" (no health state; Vercel-safe)
WATERFALL_PERSIST_HEALTH=false     # persist cooldowns to provider-health.json
OLLAMA_BASE_URL=                   # e.g. http://localhost:11434 — disabled when blank
NVIDIA_NIM_API_KEY=                # https://build.nvidia.com — generous free tier
CLOUDFLARE_TOKEN=
CLOUDFLARE_ACCOUNT_ID=
OPENROUTER_API_KEY=                # https://openrouter.ai — many :free models
GOOGLE_AI_STUDIO_API_KEY=          # https://aistudio.google.com
GROQ_API_KEY=                      # https://console.groq.com — very fast
```

> See `.env.example` for the complete, commented list of every supported variable.

### 3. Run the Dev Server
```bash
npm run dev
# Binds to http://localhost:3000 (127.0.0.1 only)
```

Requests must carry an allowed `Origin` header. The local UI on port 8080 is allowed by default; list any other site or port in `BRICKS_ALLOWED_ORIGINS` (see `.env.example`). Every listed origin can run code on your computer.

---

## API Endpoints

### Web Reading and Search
- **`POST /api/search`** — Takes `{ query }`, returns URL and snippet results. Tries Serper → Exa → Tavily → DuckDuckGo.
- **`POST /api/reader`** — Takes `{ url }`, returns `{ content, title, provider, error }`. See fallback chain below.
- **`POST /api/fetch-page`** — Puppeteer-free URL reader with multi-provider fallback stack.
- **`POST /api/validate-email`** — Takes `{ email }`, cascades through validation providers (Icypeas then Tomba last), returns deliverability status.
- **`POST /api/find-email`** — Takes `{ firstname?, lastname?, domainOrCompany }`, runs Icypeas then Tomba, and returns found emails with normalized `status` (`verified`/`catch_all`/`risky`/`invalid`/`unknown`) plus raw `certainty` and optional `mxProvider`.
- **`POST /api/find-phone`** — Takes `{ email }` or `{ profileUrl }`, runs Icypeas then Tomba, and returns normalized phone numbers.
- **`POST /api/find-people`** — Takes `{ query, pagination? }`, searches a B2B people database and returns leads normalized to `{ fullName, firstName, lastName, headline, profileUrl, jobTitle, companyName, companyWebsite, companyLinkedin, location }`, plus total and pagination (page size default 10, max 25). Provider Mode always requests size 1 and writes the single lead as plain text lines.
- **`GET /api/provider-tools`** — Returns `{ findPeople, findEmail, findPhone, verifyEmail }` capability booleans for the frontend; no keys are exposed.

### Job Sourcing (`/api/jobs/*`)
- **`POST /api/jobs/discover`** — Searches multiple job sources with a boolean query and returns normalized, deduped jobs plus per-source statuses.
- **`POST /api/jobs/company`** — Resolves a company/domain/ATS hint to a Greenhouse, Lever, Ashby, or Workable board and returns its live jobs (`422` if unresolved).
- **`POST /api/jobs/job`** — Inspects a job URL via the official ATS API, plain-HTTP `JobPosting` JSON-LD, or the public `/api/fetch-page` fallback, returning open/closed/unknown status and the full job description.

### AI Waterfall Gateway
- **`POST /api/ai/v1/chat/completions`** — Standard OpenAI chat completion body. Tries each configured provider in priority order until one succeeds. Extra response headers: `x-provider-used`, `x-attempts`.
- **`GET /api/ai/v1/models`** — OpenAI-compatible model list. Only returns models servable by your configured providers, with `x_providers` and `x_available` extensions.

### Puppeteer Automation Engine
- **`POST /api/puppeteer`** — Runs a mapped JavaScript automation command.
- **`POST /api/puppeteer/queue`** — Queue management for bulk CSV tasks.
- **`GET /api/puppeteer/queue-status`** — Active browser pool and memory usage.
- **`GET /api/puppeteer/status/[id]`** — Real-time progress and logs for a specific automation.
- **`GET /api/puppeteer/performance`** — Server load metrics and concurrent context stats.

---

## Reader — 3-Layer Fallback Chain

`/api/reader` maximizes success rate while minimizing cost and latency.

```
Request
   │
   ▼
1️⃣  Plain fetch + Mozilla Readability
    Free, near-instant. Works for static and server-rendered pages.
    Detects JS-rendered SPAs automatically (Readability returns null or < 300 chars)
    and falls through immediately.
   │
   ▼ (Readability failed or insufficient content)
2️⃣  Puppeteer Browser Pool (networkidle2)
    Full headless Chromium. Handles React SPAs, Next.js, any JS-rendered page.
    Blocks 30+ analytics/tracker domains at network layer — prevents networkidle2
    from hanging on PostHog, Segment, Google Analytics background requests.
   │
   ▼ (rare — Puppeteer failed or still insufficient)
3️⃣  ScraperAPI (render=true)
    Cloud scraper as last resort for heavy Cloudflare-protected pages.
    Only used if SCRAPER_API_KEY is set AND Puppeteer failed.
```

Every response includes a `provider` field (`"fetch"`, `"puppeteer"`, `"scraperapi"`, or `"none"`) so you can monitor which layer fired.

---

## AI Waterfall Gateway — How It Works

`/api/ai/v1` is a drop-in OpenAI-compatible gateway. Instead of paying one provider, it waterfalls each request across free-tier providers in priority order until one responds successfully:

```
Request (OpenAI chat completion format)
   │
   ▼
1️⃣  Ollama (local/cloud) — free, no key, no rate limits
2️⃣  Nvidia NIM — generous free tier
3️⃣  Cloudflare AI Workers
4️⃣  OpenRouter — aggregator, many :free models
5️⃣  Google AI Studio — free tier
6️⃣  Groq — very fast, low free-tier limits
   │
   ▼
Standard OpenAI response + x-provider-used / x-attempts headers
```

- **Cooldowns** — a provider that returns 429 or 5xx is skipped for a per-provider cooldown period (`stateful` mode, in-memory). Set `WATERFALL_MODE=serverless` for Vercel/Lambda where memory doesn't persist.
- **Model aliasing** — callers use canonical IDs (e.g. `llama-3.1-8b`); `app/api/ai/providers.config.ts` maps them to each provider's exact model string. Run `npx tsx scripts/discover-providers.ts` to list live model IDs from your keys.
- **Non-streaming only** — `stream: true` is currently downgraded to a regular response.

Usage with any OpenAI SDK:

```ts
const openai = new OpenAI({
  baseURL: 'http://localhost:3000/api/ai/v1',
  apiKey: 'not-needed',           // gateway keys live server-side
  defaultHeaders: { Origin: 'http://localhost:8080' }, // required by the origin allowlist
});
await openai.chat.completions.create({
  model: 'gpt-oss-120b',
  messages: [{ role: 'user', content: 'Hello' }],
});
```

---

## Job Sourcing Routes

Job sourcing is three stateless routes under `/api/jobs/*`: no cache, no
persistence, no disk state, no AI qualification, and no auto-apply/outreach.
Routes are tool-only for calling sub-agents.

### `POST /api/jobs/discover`

Request body:

```json
{
  "query": "full stack remote",
  "postedWithin": "7d",
  "sources": ["himalayas", "workable"],
  "limitPerSource": 20,
  "remote": true,
  "locations": ["Germany", "Europe"],
  "maxQueries": 4
}
```

- `query` (required, at most 2,000 characters) supports `AND`, `OR`, `NOT`, `-term`, quoted phrases,
  parentheses, and implicit AND; operators are case-insensitive and precedence
  is `NOT` > `AND` > `OR`. Invalid syntax returns `400`. The local boolean filter
  over job text (HTML stripped) is the source of truth for returned results.
- Keyword sources take only a few words (3; `ats` 4), so each combination of
  `OR` alternatives becomes its own search, varying the earlier groups first (at
  most 100 combinations). Every search carries the first term of each
  alternative and the first required term, even past the word budget (up to 32
  terms per combination); other terms fill what is left, left to right, so put
  what matters first:
  `("gtm engineer" OR "ai agents") AND (typescript OR python)`. Terms that do not
  fit are still enforced by the local filter.
- `maxQueries`: searches per source, default `4`, clamped `1..20`. Each search
  can be a paid call: `ats` costs one full run per search. `linkedin`, `indeed`
  and `yc` share `limitPerSource` between their searches (never more searches
  than jobs) but pay a run fee for each. `wellfound` runs once with at most
  `maxQueries` roles inferred from the query, and `social` runs once. Source
  status `queries` lists what was sent, `skippedQueries` the first 20 left out,
  and `error` says why and how many.
- `locations`: up to 10 countries, regions or cities in your own words. They
  shape the search only; results are never required to mention them. Nothing is
  added when you send none, and `remote` does not imply worldwide. `country` is
  the older single-value form and counts toward the 10. Two bare letters are
  read as an ISO country code (`CA` is Canada, `LA` is Laos).

  | Source | Country | Region (`EMEA`, `Europe`) | City or state |
  | --- | --- | --- | --- |
  | `himalayas` | filter | search word (`worldwide` is a filter) | search word |
  | `workable` | filter | search word | filter |
  | `linkedin`, `wellfound`, `yc` | filter, by name | filter, as written | filter, as written |
  | `indeed` | filter (one run each) | ignored | ignored |
  | `ats` | search word | search word | search word |
  | `social` | prompt | prompt | prompt |

  A source that can use none of them reports `status: "skipped"`. Each source
  status lists `locations` with `how` (`filter`, `keyword`, `ignored`,
  `skipped`, or `default` when `indeed` had to assume `us`). `filter` means the
  value was sent to the source's location field, not that the source understood
  it. A region as a search word narrows poorly; send its countries to filter.
  Wellfound's region pages are loose too: a live `EMEA` search also returned
  on-site jobs in San Francisco and India.
- `postedWithin`: `24h | 3d | 7d | 2w | 1m | any`, default `7d`. Applied
  natively where supported and always enforced locally; undated results are
  dropped while a window is active.
- `sources`: omitted → free sources only (`himalayas`, `workable`). Explicit
  names select those sources; `all` selects all 8 configured sources. Unknown
  names return `400`; named sources missing keys report per-source
  `not_configured`.
- `limitPerSource`: default `20`, clamped `1..50`. `remote` (boolean) is a
  best-effort native hint (not a hard local filter; upstream metadata is
  preserved).
- Partial source failures still return HTTP `200`, with that source's status set
  to `error` and a redacted, bounded message. Sources run concurrently with a
  per-source timeout.

Response:

```json
{
  "jobs": [
    {
      "source": "himalayas",
      "source_id": "himalayas-123",
      "company": "Acme",
      "title": "Full Stack Engineer",
      "url": "https://himalayas.app/jobs/...",
      "apply_url": "https://acme.example/apply/123",
      "location_raw": "Remote (US)",
      "workplace_type": "remote",
      "employment_type": "full_time",
      "salary_min": 120000,
      "salary_max": 150000,
      "salary_currency": "USD",
      "salary_period": "year",
      "published_at": "2026-12-20T10:00:00.000Z",
      "description_html": "<p>...</p>",
      "fetched_at": "2026-12-22T10:00:00.000Z"
    }
  ],
  "count": 1,
  "sources": [
    { "source": "himalayas", "count": 1, "status": "ok", "duration_ms": 412 },
    { "source": "workable", "count": 0, "status": "ok", "duration_ms": 388 }
  ]
}
```

`NormalizedJob` is slim: `source`, `source_id`, `company`, `title`, `url`,
`apply_url`, `location_raw`, `workplace_type`, `employment_type`, `salary_min`,
`salary_max`, `salary_currency`, `salary_period`, `published_at`,
`description_html`, optional `snippet`, `fetched_at`. `description_html` is
returned in full when the source provides it and is never truncated (null for
Exa ATS/social hits, which may set `snippet` from indexed highlights only).
Results are deduped by normalized company + normalized title + canonical
`apply_url`.

### `POST /api/jobs/company`

Request body (fields optional): `{ "company": "Databento" }`, or `{ "domain":
"databento.com" }`, or `{ "atsUrl": "https://boards.greenhouse.io/databento" }`,
or `{ "source": "greenhouse", "slug": "databento" }`.

Resolution uses the explicit `atsUrl`, or `source` + `slug`, or deterministic
public API probes derived from `company`/`domain` — no Exa or web search.
Unresolved companies return `422`. Supported ATS public APIs (no keys):
`greenhouse`, `lever`, `ashby`, `workable`. Response:

```json
{
  "company": { "name": "Databento", "domain": null, "company_slug": "databento" },
  "ats": { "type": "greenhouse", "slug": "databento", "board_url": "https://boards.greenhouse.io/databento" },
  "jobs": [],
  "count": 0,
  "fetched_at": "2026-12-22T10:00:00.000Z"
}
```

Other ATS platforms (SmartRecruiters, Recruitee, Teamtailor, Personio, Workday,
BambooHR) are covered by the discover `ats` Exa source plus `/api/jobs/job`.

### `POST /api/jobs/job`

Request body: `{ "url": "https://boards.greenhouse.io/databento/jobs/..." }`.
Malformed input returns `400`.

Pipeline: ATS URL → official ATS API (Greenhouse/Lever/Ashby/Workable) →
custom URL plain HTTP GET + `JobPosting` JSON-LD (SSRF-safe: public http/https
only; blocks localhost, private ranges, and cloud metadata; revalidates
redirects) → fallback to the existing public page scraper waterfall
`POST /api/fetch-page` (Firecrawl/TinyFish/scrape.do/ScraperAPI/Diffbot/Tavily/
Scrapfly; public pages only, no login/CDP/cookies). A scraper-only result
returns the full scraped content as `description_html` with `status: "unknown"`
and `method: "scraper"`. Official-path `404`/`410` returns `status: "closed"`.

Response:

```json
{
  "status": "open",
  "method": "ats-api",
  "ats": { "type": "greenhouse", "slug": "databento", "job_id": "123" },
  "job": { "source": "greenhouse", "title": "...", "description_html": "<p>Full description...</p>" },
  "error": null
}
```

`status` is `open | closed | unknown`; `method` is `ats-api | json-ld | scraper |
none`; `job` is a `NormalizedJob` or `null`; `error` is a redacted string or
`null`.

### Sources, configuration, and costs

| Source id | Access | Requires | Approx. cost |
| --- | --- | --- | --- |
| `himalayas` | Free public API | none | free |
| `workable` | Free public API | none | free |
| `ats` | Exa Search: one `/search` per ATS domain group (`includeDomains`, `startPublishedDate`, `contents.highlights` only; no page fetch/scrape) | `EXA_API_KEY` | ~$0.007/query; ~$0.07 for 10 groups |
| `linkedin` | Apify `crabwalker/linkedin-jobs-scraper` (public signed-out LinkedIn job pages only, no login/cookies) | Apify token | ~$0.011 per 5 jobs |
| `wellfound` | Apify `tortuga/wellfound-jobs-scraper` (no login) | Apify token | ~$0.015 per 5 jobs |
| `indeed` | Apify `valig/indeed-jobs-scraper` | Apify token | $0.001 start + $0.0001/item (~$0.0015 per 5) |
| `yc` | Apify `hyperbach/workatastartup-jobs-scraper` (no login; summary rows filtered out) | Apify token | ~$0.016 per 5 jobs |
| `social` | Exa Agent (`minimal` effort); LinkedIn `/posts/` only; rejects X/Twitter, mirrors, job boards, aggregators | `EXA_API_KEY` | ~$0.012/run |

- `EXA_API_KEY` is shared with `/api/search` and Deep Research.
- `APIFY_API_TOKEN` is preferred; `APIFY_API_KEY` is accepted as a fallback.
- `JOBS_ATS_DOMAINS` overrides ATS domain groups with a JSON array of
  `{ "name": string, "domains": string[] }`. Defaults: Greenhouse, Lever, Ashby,
  Workable, SmartRecruiters, Recruitee (`*.recruitee.com`), Teamtailor
  (`*.teamtailor.com`), Personio (`*.jobs.personio.de`/`*.jobs.personio.com`),
  Workday (`*.myworkdayjobs.com`), BambooHR (`*.bamboohr.com`).
- `JOBS_ATS_RESULTS_PER_GROUP` defaults to `5`, clamped `1..10`.
- `JOBS_SOURCE_TIMEOUT_MS` sets the per-source discovery timeout (default
  `90000`).
- Paid sources run only when explicitly named or when `sources` includes `all`;
  the default request spends nothing. Missing keys yield per-source
  `not_configured` instead of failing the request.

Intentional exclusions/limitations: no caching/persistence/daily ledger, no AI
qualification/ranking in routes, no Puppeteer/CDP or logged-in browser sessions,
no X/Twitter social source, no auto-apply/outreach, no paid aggregators
(Jooble, Adzuna, JSearch, Serper), no extra free feeds, and non-Greenhouse/
Lever/Ashby/Workable company boards are served through discover `ats` +
`/api/jobs/job` rather than direct company adapters.

---

## Architecture Notes

The backend is structured as Next.js App Router API endpoints (`app/api/.../route.ts`), intentionally decoupled from the React/Vite frontend. This lets the compute layer be vertically scaled, dockerized, or hosted independently without touching the UI.

---

*Backend compute engine for the Bricks local enrichment stack.*
