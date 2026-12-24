# Job sourcing routes (`/api/jobs/*`)

BRA-26 adds three stateless backend routes for job sourcing. They have no UI
surface; verify them against the local API with `curl.exe` or a small Node
script and capture named evidence files. This file is a scenario runbook —
record fresh evidence for each run instead of assuming any result passed.

## Sub-features

- `JS-discover-free`: `POST /api/jobs/discover` with omitted `sources` returns
  only `himalayas` + `workable`, applies the boolean `query` and `postedWithin`
  (default `7d`; undated dropped), respects `limitPerSource`, and returns
  `{ jobs, count, sources }`.
- `JS-discover-lanes`: a query such as `"gtm engineer" OR "ai agents"` reports
  one entry per alternative in each keyword source's `queries`, and results from
  more than one alternative appear.
- `JS-discover-locations`: with `locations: ["Germany", "EMEA"]` the free
  sources report `filter` for Germany and `keyword` for EMEA; with none they
  report no `locations`.
- `JS-discover-validation`: missing/blank `query`, bad `postedWithin`, unknown
  `sources`, and non-object bodies return `400`; `limitPerSource` clamps to
  `1..50`; `sources: ["all"]` selects all 8 sources.
- `JS-discover-sources`: named paid sources with missing keys report
  `status: "not_configured"` without calling the provider; one failing source
  yields HTTP `200` with per-source `status: "error"`; `ats` returns
  null-description jobs with `snippet` (Exa highlights only).
- `JS-company`: `POST /api/jobs/company` resolves Greenhouse/Lever/Ashby/Workable
  boards via `atsUrl`, `source`+`slug`, or deterministic probes from
  `company`/`domain`; returns `{ company, ats, jobs, count, fetched_at }`; an
  unresolved company returns `422`.
- `JS-job`: `POST /api/jobs/job` resolves a job URL by official ATS API,
  plain-HTTP `JobPosting` JSON-LD, or `/api/fetch-page` fallback and returns
  `{ status, method, ats?, job, error }` with the full description when
  available. Official `404`/`410` → `status: "closed"`; malformed or
  private/loopback/metadata URLs are rejected (`400`); scraper-only results use
  `method: "scraper"`, `status: "unknown"`.
- `JS-paid-smoke`: explicit paid-source smoke runs (Exa `ats`/`social`, Apify
  `linkedin`/`wellfound`/`indeed`/`yc`) executed only after developer approval
  with capped spend and captured evidence.

## Launch and doctor

1. From the worktree, copy the gitignored env file if it is missing (never print
   its contents or commit it):
   ```powershell
   if (-not (Test-Path api/bricks-api/.env.local)) { Copy-Item <original-checkout>/api/bricks-api/.env.local api/bricks-api/.env.local }
   ```
2. Start the backend from `api/bricks-api` on port 3000:
   ```powershell
   cd api/bricks-api
   cmd /c npx next dev -H 127.0.0.1 -p 3000
   ```
   `npm run dev` may fail under Turbopack when `node_modules` is symlinked from
   another checkout ("Symlink api/bricks-api/node_modules is invalid, it points
   out of the filesystem root"); use `npx next dev -H 127.0.0.1 -p 3000` (webpack) instead.
3. Confirm the process you started owns port 3000 before calling it.
4. Doctor checks (read-only, no secrets echoed):
   ```powershell
   curl.exe -s -H "Origin: http://localhost:8080" -o NUL -w "%{http_code}" http://localhost:3000/api/provider-tools
   curl.exe -s -H "Origin: http://localhost:8080" -X POST http://localhost:3000/api/jobs/discover -H "Content-Type: application/json" -d "{}"
   ```
   Expected: `/api/provider-tools` returns `200`; empty discover body returns
   `400` with a validation error. Check key presence only via a boolean probe
   (for example a small Node script printing `Boolean(process.env.EXA_API_KEY)`),
   never by printing values.

Create a temp evidence directory outside the worktree, e.g.
`$env:EVIDENCE_DIR = "$env:TEMP\bricks-verify-job-sourcing\<timestamp>"`, and
save each response (including HTTP status) as a named file there.

## Scenario 1 — Discover free default

```powershell
$body = '{"query":"full stack remote","postedWithin":"7d"}'
curl.exe -s -H "Origin: http://localhost:8080" -w "`nHTTP_STATUS:%{http_code}`n" -X POST http://localhost:3000/api/jobs/discover -H "Content-Type: application/json" -d $body | Tee-Object "$env:EVIDENCE_DIR\discover-free.json"
```

Checks to record in evidence (e.g. `discover-free.checks.json`):

- `sources` lists exactly `himalayas` and `workable`, both `ok` (or a partial
  `error` with a bounded redacted message — report it, do not hide it).
- `count === jobs.length` and every job matches the query/title/description
  filter and the `7d` window.
- No paid source appears (free run spends nothing).
- Run a second query with boolean syntax (for example
  `("full stack" OR backend) -intern`) and confirm local filtering holds.

Also save `discover-validation.json` for `{}` → `400` and unknown source →
`400`.

### Missing-key `not_configured`

Use deterministic backend tests / env override instead of mutating the shared
`.env.local`:

```powershell
cd api/bricks-api
cmd /c node --import tsx --test tests/jobs-*.test.ts
```

(If the shell does not expand the glob, run each `tests/jobs-*.test.ts` file
explicitly, or use `cmd /c npm test` which includes them.) Record the test
output file as evidence. Optionally add a handler-level check
with missing env via Node/route tests; do not delete keys from `.env.local` and
forget to restore them. If you must test a live `not_configured`, start a
second dev server with env overrides for that process only (same port or an
isolated port) and never write secret values to evidence.

### Query lanes and locations (free)

Save both responses, then check `sources[].queries`, `skippedQueries`, and
`locations` in each:

```powershell
$lanes = '{"query":"\"data analyst\" OR \"product designer\"","postedWithin":"1m"}'
curl.exe -s -H "Origin: http://localhost:8080" -X POST http://localhost:3000/api/jobs/discover -H "Content-Type: application/json" -d $lanes | Tee-Object "$env:EVIDENCE_DIR\discover-lanes.json"
$places = '{"query":"developer","postedWithin":"1m","locations":["Germany","EMEA","Berlin"],"maxQueries":2}'
curl.exe -s -H "Origin: http://localhost:8080" -X POST http://localhost:3000/api/jobs/discover -H "Content-Type: application/json" -d $places | Tee-Object "$env:EVIDENCE_DIR\discover-locations.json"
```

The second request must report one location as `skipped` and fill
`skippedQueries`.

## Scenario 2 — Company resolution

Send `POST /api/jobs/company` for these cases and save one response file each:

| Case | Request body | Expected |
| --- | --- | --- |
| Greenhouse | `{"company":"Databento"}` (or `{"source":"greenhouse","slug":"databento"}`) | `200`, `ats.type === "greenhouse"`, `jobs` array |
| Lever | `{"company":"Soum"}` (or `{"source":"lever","slug":"soum"}`) | `200`, `ats.type === "lever"` |
| Ashby | `{"company":"SearchApi"}` (or `{"source":"ashby","slug":"searchapi"}`) | `200`, `ats.type === "ashby"` |
| Workable | `{"source":"workable","slug":"remofirst"}` (or probe `{"company":"RemoFirst"}`) | `200`, `ats.type === "workable"` |
| Unresolved | `{"company":"zzzz-nonexistent-company-9f3a"}` | `422` |

- The `remofirst` Workable board was live-verified on 2026-12-22 (14 jobs;
  `{"company":"RemoFirst"}` probe also resolves Workable after preferring the
  non-empty board over an empty Lever board). Record fresh evidence for each
  run; if the slug goes stale, pick another live Workable board from the
  discover `workable` source.
- Use `curl.exe -s -H "Origin: http://localhost:8080" -w "`nHTTP_STATUS:%{http_code}`n" ... | Tee-Object "$env:EVIDENCE_DIR\company-<case>.json"`.
- Confirm keys are absent from every response and error body.

## Scenario 3 — Job detail

Save each response file under `$env:EVIDENCE_DIR`:

1. **ATS URL (open)**: take a real Greenhouse job URL for Databento (job id from
   the company response or a known live posting) and POST `{"url":"<ats-url>"}`.
   Expect `200`, `method: "ats-api"`, `status: "open"`, `job.description_html`
   non-empty and complete (not truncated), `ats.type === "greenhouse"`.
2. **Custom JSON-LD page fixture**: pinned live public non-ATS fixture
   (verified 2026-12-22, plain fetch + full `JobPosting` JSON-LD):
   `https://somniosoftware.recruitee.com/o/senior-full-stack-engineer`. POST
   `{"url":"<that-url>"}`; expect `method: "json-ld"`, `status: "open"`, and
   full `description_html` (2643 chars in the 2026-12-22 evidence). Save the raw
   page/`JobPosting` JSON alongside the route response if checking freshness. If
   the fixture changes or cannot be fetched plainly, find/pin another public
   page and record the exact URL; a scraper fallback is a different scenario —
   record which path ran.
3. **Closed / 404**: POST a known-closed or nonexistent official ATS job URL
   (for example the Databento Greenhouse board with a bogus job id) and expect
   `status: "closed"` (or documented `error`/`none` behavior if the ATS API
   responds differently — record the actual shape).
4. **Rejected input**: POST `{"url":"not-a-url"}`, `{"url":"ftp://example.com/x"}`,
   `{"url":"http://127.0.0.1:3000/api/provider-tools"}`, and a private/metadata
   URL such as `http://169.254.169.254/latest/meta-data/`. Expect `400` or an
   explicit rejection; no internal response content leaks.
5. **Scraper fallback**: only when the plain fetch fails for a public page,
   confirm `method: "scraper"`, `status: "unknown"`, and the scraped content
   present in `job.description_html`. Use public pages only — never logged-in
   pages, cookie jars, or CDP. If the fallback needs a paid `/api/fetch-page`
   provider, get approval first and record which provider was used.

## Scenario 4 — Paid source smoke (approval required)

**Do not run any paid source without explicit developer approval and an agreed
cost cap.** The budget for the post-implementation smoke is roughly
`$0.12–0.15` total: Exa `ats` ~`$0.07` (10 domain groups), Exa Agent `social`
~`$0.012`, and one capped run each of Apify `linkedin`, `wellfound`, `indeed`,
`yc` ~`$0.04`. Check `EXA_API_KEY` and `APIFY_API_TOKEN`/`APIFY_API_KEY`
presence only; never log values. That budget assumes one search per source: keep
the smoke query free of `OR` and use at most one location, or set
`"maxQueries":1`. Budget any fan-out check separately.

Run each source separately with `limitPerSource` small (for example `5`) so a
failure does not re-spend other sources:

```powershell
$body = '{"query":"software engineer","postedWithin":"7d","sources":["ats"],"limitPerSource":5}'
curl.exe -s -H "Origin: http://localhost:8080" -w "`nHTTP_STATUS:%{http_code}`n" -X POST http://localhost:3000/api/jobs/discover -H "Content-Type: application/json" -d $body | Tee-Object "$env:EVIDENCE_DIR\paid-ats.json"
```

Repeat with `sources: ["social"]`, `["linkedin"]`, `["wellfound"]`,
`["indeed"]`, and `["yc"]`, saving `paid-<source>.json`. For each:

- Record HTTP 200, per-source `status` (`ok` / `error` / `not_configured`),
  `duration_ms`, and result count; a bounded redacted error is an honest
  finding, not a pass if the source was expected to work.
- Confirm `ats` and `social` jobs have `description_html: null` and a
  non-empty `snippet` where Exa returns highlights; confirm `social` returns no
  X/Twitter, mirror, or aggregator URLs; confirm `yc` drops summary rows.
- After all paid runs, record a short `paid-smoke-summary.json` with source
  statuses and observed item counts; do not rerun fresh paid calls without
  approval.
- Only run `sources: ["all"]` if explicitly approved; it fans out to every paid
  source at once and is the easiest way to exceed the cap.

## Cleanup

- Stop only the backend processes you started (kill the exact PID/background
  shell you launched; never kill by process name).
- Remove only scratch files you created outside `$env:EVIDENCE_DIR`; leave the
  evidence directory intact.
- Never print, commit, or write `.env.local` values or provider keys into
  evidence.

## Gotchas

- `npm run dev` (Turbopack) can panic on a linked `node_modules`; use
  `npx next dev -H 127.0.0.1 -p 3000`.
- Env changes require restarting the dev server process.
- Free sources can rate-limit or change markup; report partial `error` statuses
  as findings rather than retrying in a loop that masks them.
- `description_html` must never be truncated by the route or the evidence
  script; check length/content on at least one ATS and one JSON-LD result.
- Live paid verification results are not established by this document; record
  actual outcomes and treat unrun scenarios as pending.
