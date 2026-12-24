# Job sourcing routes: stateless discovery, company boards, and job detail

BRA-26 adds three stateless backend routes under `/api/jobs/*` for a job-sourcing
workflow (called by sub-agents or direct API callers):

- `POST /api/jobs/discover` — multi-source job search with a local boolean query
  contract.
- `POST /api/jobs/company` — resolve a company to a supported ATS board and
  return its live jobs.
- `POST /api/jobs/job` — inspect one job URL for open/closed status and a full
  normalized job record.

No caching, persistence, disk state, or daily ledger is added: every request
fetches live from public sources and returns the result.

## Discover contract

Request: `{ query, postedWithin?, sources?, limitPerSource?, remote?, locations?,
maxQueries? }`.

- `query` is required, at most 2,000 characters. Grammar (case-insensitive, precedence `NOT` > `AND` >
  `OR`): `AND`, `OR`, `NOT`, `-term`, quoted phrases, parentheses, and implicit
  AND. Invalid syntax returns `400`. Keyword sources receive one short positive
  query per combination of `OR` alternatives, for native recall only; the local
  boolean filter (over title, description, company, and location text with HTML
  stripped) is the source of truth for what is returned.
- `maxQueries` caps the searches per source (default 4, clamped `1..20`); their
  results are interleaved; the source status lists the first 20 skipped searches
  and counts them all.
- `postedWithin` is `24h|3d|7d|2w|1m|any`, default `7d`. It is applied natively
  per source where the source supports it and enforced locally; undated results
  are dropped while an active window is set.
- `sources` omitted selects the two free sources only (`himalayas`,
  `workable`). Explicit names select those sources; `all` selects all eight
  configured sources. Unknown names return `400`.
- `limitPerSource` defaults to `20`, clamped to `1..50`.
- `remote` (boolean) is an optional best-effort native hint; it does not imply
  any location.
- `locations` (countries, regions, cities; `country` is the single-value alias)
  apply to native recall only. Each source uses its own location filter where it
  has one, otherwise adds the words to its search, otherwise ignores it, and
  says which in its status. Nothing is substituted: a source that can use none
  is `skipped`. Records keep upstream metadata and eligibility stays downstream.
  This replaces one country string passed to every source, where Himalayas
  answered 400 to regions, Indeed silently searched the US and three sources
  ignored it. Not done: expanding region names into country lists; a caller can
  send the countries.
- Response: `{ jobs: NormalizedJob[], count, sources: [{ source, count, status,
  queries?, skippedQueries?, locations?, error?, duration_ms? }] }`. `status` is `ok`, `error`
  (partial failure, still HTTP `200`), `not_configured` (missing key for a named
  source), or `skipped` (no requested location usable). Sources run
  concurrently with a per-source timeout (90s default), so one failing source
  does not fail the response.

### Sources, credentials, and costs

| Source id | Access | Config | Cost (observed) |
| --- | --- | --- | --- |
| `himalayas` | Free public API | none | free |
| `workable` | Free public API | none | free |
| `ats` | Exa Search, one `/search` per ATS domain group per search (`includeDomains`, `startPublishedDate`, `contents.highlights` only) | `EXA_API_KEY`; `JOBS_ATS_DOMAINS`; `JOBS_ATS_RESULTS_PER_GROUP` (default 5, clamp 1..10) | ~$0.007/query; ~$0.07 per search for 10 groups |
| `linkedin` | Apify `crabwalker/linkedin-jobs-scraper` (public signed-out LinkedIn job pages only, no login/cookies) | `APIFY_API_TOKEN` (fallback `APIFY_API_KEY`) | ~$0.011 for 5 test jobs |
| `wellfound` | Apify `tortuga/wellfound-jobs-scraper` ("No login") | Apify token | ~$0.015 for 5 test jobs |
| `indeed` | Apify `valig/indeed-jobs-scraper` | Apify token | $0.001 start + $0.0001/item (~$0.0015 for 5) |
| `yc` | Apify `hyperbach/workatastartup-jobs-scraper` ("No login"); summary rows filtered out | Apify token | ~$0.016 for 5 test jobs |
| `social` | Exa Agent (`minimal` effort); LinkedIn `/posts/` only | `EXA_API_KEY` | ~$0.012/run (observed) |

Default ATS domain groups: Greenhouse, Lever, Ashby, Workable, SmartRecruiters,
Recruitee (`*.recruitee.com`), Teamtailor (`*.teamtailor.com`), Personio
(`*.jobs.personio.de`/`*.jobs.personio.com`), Workday (`*.myworkdayjobs.com`),
and BambooHR (`*.bamboohr.com`). `JOBS_ATS_DOMAINS` accepts a JSON array of
`{ name, domains }` to override the groups. Exa ATS hits carry indexed
highlights and never trigger a full page fetch or scrape. The `social` source
accepts LinkedIn `/posts/` URLs only and rejects X/Twitter, mirrors, job boards,
and aggregators; X is skipped as unreliable.

## Normalized job shape and dedupe

`NormalizedJob` is intentionally slim: `source`, `source_id`, `company`, `title`,
`url`, `apply_url`, `location_raw`, `workplace_type`, `employment_type`,
`salary_min`, `salary_max`, `salary_currency`, `salary_period`, `published_at`,
`description_html`, optional `snippet`, and `fetched_at`. `description_html` is
returned in full whenever the source provides it and is never truncated; it is
`null` for Exa ATS/social hits, which may instead carry `snippet` (indexed
summary/highlights only). Results are deduped across sources by normalized
company + normalized title + canonical `apply_url`.

## Company route

`POST /api/jobs/company` accepts optional `company`, `domain`, `atsUrl`,
`source` (`greenhouse|lever|ashby|workable`), and `slug`. Resolution order uses
an explicit `atsUrl`, or `source` + `slug`, or deterministic public API probes
derived from `company`/`domain` — never Exa or web search. Unresolved companies
return `422`. Response: `{ company: { name, domain, company_slug }, ats: { type,
slug, board_url }, jobs, count, fetched_at }`. Greenhouse, Lever, Ashby, and
Workable public APIs are supported without keys. Other ATS platforms (for
example SmartRecruiters, Recruitee, Teamtailor, Personio, Workday, BambooHR)
remain covered by the discover `ats` Exa source plus `/api/jobs/job`.

## Job detail route

`POST /api/jobs/job` accepts `{ url }` and runs:

```mermaid
flowchart TD
  A[POST /api/jobs/job] --> B{ATS URL?}
  B -- yes --> C[Official ATS API: Greenhouse / Lever / Ashby / Workable]
  B -- no --> D[Plain HTTP GET + JobPosting JSON-LD<br/>SSRF-safe: public http/https only,<br/>block localhost/private/metadata,<br/>revalidate redirects]
  C --> F{Found?}
  D --> F
  F -- yes --> G[open job + full description]
  F -- no --> E[Fallback: POST /api/fetch-page<br/>public page scraper waterfall]
  E --> H[scraper-only result: full scraped content as description,<br/>status 'unknown', method 'scraper']
  C --> I[404/410 → status 'closed']
```

Malformed input returns `400`. The scraper fallback reuses the existing
`/api/fetch-page` waterfall (Firecrawl, TinyFish, scrape.do, ScraperAPI,
Diffbot, Tavily, Scrapfly) for public pages only — no login, cookie jar, or CDP.
Plain-fetch `404`/`410` for a custom URL also returns `status: 'closed'`
(agreed during grilling: "404/410 -> closed" applies to ATS and custom pages).
Response: `{ status: 'open'|'closed'|'unknown', method: 'ats-api'|'json-ld'|
'scraper'|'none', ats?: { type, slug, job_id? }, job: NormalizedJob|null,
error: string|null }`. Full descriptions are always returned when available,
including untruncated scraper-only fallback content.

## Rejected alternatives

- **Caching, persistence, or a daily ledger.** Rejected for v1: adds staleness
  and state without need; live stateless calls keep the contract simple.
- **Exa or web search for company ATS resolution.** Rejected: deterministic
  public API probes keep `/api/jobs/company` free and predictable, and an
  unresolved company returns `422` instead of guesses.
- **Puppeteer/CDP headless browser flows.** Rejected: no login, cookies, or
  browser automation is needed for public job pages; plain HTTP + JSON-LD + the
  existing public page fetcher is cheaper and has a smaller attack surface.
- **Hardcoded lane presets.** Rejected: callers pass `query`, `sources`, and
  filters explicitly; no hidden presets.
- **Paid aggregators (Jooble, Adzuna, JSearch, Serper).** Skipped for v1.
- **Extra free feeds (WWR, HN, Jobicy, RemoteOK, Arbeitnow, Remotive, The
  Muse).** Dropped for v1; the two free sources cover the default free path.
- **AI qualification or auto-apply/outreach inside the routes.** Rejected:
  routes are tool-only for calling sub-agents; no model ranking, application
  submission, or messaging happens here.
- **X/Twitter social search.** X was unreliable through the Exa Agent path and
  is excluded; `social` searches LinkedIn `/posts/` only.
- **Full page fetch/scrape for Exa ATS hits.** Rejected: Exa highlights are
  sufficient for discovery and keep cost at one `/search` per domain group.

## Configuration and costs

- `EXA_API_KEY` — shared with `/api/search` and Deep Research; powers `ats` and
  `social`.
- `APIFY_API_TOKEN` — Apify actors; `APIFY_API_KEY` is accepted as a fallback
  name (existing `.env.local` files use `APIFY_API_KEY`).
- `JOBS_ATS_DOMAINS` — optional JSON array overriding ATS domain groups.
- `JOBS_ATS_RESULTS_PER_GROUP` — default `5`, clamped `1..10`.
- `JOBS_SOURCE_TIMEOUT_MS` — per-source discovery timeout, default `90000`.
- Paid sources run only when explicitly named or when `sources` includes `all`;
  the default free path spends nothing. Missing keys yield per-source
  `not_configured` instead of failing the request.

Experimental provider spend while validating sources so far is about $0.13
(Exa ATS ~$0.07, Exa Agent/social ~$0.019, Apify LinkedIn/Wellfound/YC ~$0.042,
Indeed ~$0.0015). Live verification after implementation ran on 2026-12-22 with
about $0.12 of paid smoke spend within the approved ~$0.12–0.15 cap; it covered
free discover, company ATS resolution, ATS/JSON-LD/closed/rejected job URLs,
Exa `ats`/`social`, and capped Apify runs for LinkedIn, Wellfound, Indeed, and
YC. The `/api/fetch-page` scraper fallback and X/Twitter remain
needs-validation/out of scope respectively.

## Consequences and risks

- Local-first API routes remain unauthenticated with CORS `*`; any local process
  or page that can reach the backend can spend configured Exa/Apify credits.
  Cost is bounded by per-source `limitPerSource`, `JOBS_ATS_RESULTS_PER_GROUP`,
  fixed actor inputs, and the fact that paid sources only run when requested.
- External job content, HTML, snippets, Exa records, and Apify actor items are
  untrusted data. Routes return them as data only, perform no HTML/JS execution
  server-side, and never let them steer routing or tool calls.
- `/api/jobs/job` accepts caller-supplied URLs, so its plain HTTP fetch is
  SSRF-guarded (public http/https only; block localhost, private ranges, and
  cloud metadata; revalidate redirects). The `/api/fetch-page` fallback is a
  pre-existing public-page scraper surface with its own risk notes.
- Job boards and scraping actors can change markup, rate limits, or pricing;
  per-source errors surface as partial `error` statuses rather than silent
  empties. Live paid-provider behavior and actors remain to be validated by
  the verify-bricks-api job-sourcing scenarios with approved budget.
- No AI qualification, auto-apply/outreach, caching, or extra ATS adapters are
  included; those are deliberate scope limits, not omissions.
