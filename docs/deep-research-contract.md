# AI Deep Researcher — Backend Contract

Vocabulary lives in `CONTEXT.md`; decisions are indexed in
[`docs/adr/README.md`](adr/README.md). This file documents the HTTP surface the
frontend consumes and the SSE event stream it renders. Run admission,
abort/cap, boot-sweep, and retry policies are recorded in
[ADR-0006](adr/0006-deep-research-run-lifecycle.md).

Backend base URL: `SELF_BASE_URL` (server-to-server) and the frontend's
`backend_api_url` localStorage value (default `http://127.0.0.1:3000`).

## Shared rules

- **Record limit is one rule everywhere**: checkpoints, final tables, persisted
  rows, UI snapshots and enrichment push all use
  `resolveRecordLimit(maxRecords, targetCount) = min(maxRecords, targetCount)`
  clamped to at least one Record internally. `POST /run` validates
  `targetCount` as an optional positive integer: an explicit `targetCount: 0`
  (or negative/non-integer value) is rejected with HTTP `400` and never
  clamped. Only when omitted does `POST /run` compute the default
  `min(20, maxRecords)` and resolve it through
  `resolveRecordLimit(caps.maxRecords, default)`.
- **Caps complete; client aborts fail**: hitting a cap (max searches, max
  records, re-spins, wall-clock deadline) yields partial results plus
  `deep_research_completed` (with `capReached: true` when the wall-clock cap
  fired), never `deep_research_failed`. A client abort/disconnect (response
  stream cancellation or `/run` `request.signal` abort) aborts in-flight
  LLM/tool work and marks the run `failed` with the explicit
  `"Deep Research Run stopped by the client"` / stopped notice. User Stop in the
  UI ends in an explicit failed/stopped state and keeps Records collected so
  far for review.
- **Server snapshots are authoritative**: `table_records_progress` carries the
  cumulative deduped Records snapshot (ordered list, capped by the shared
  limit). Both Bricks and provider modes emit `table_records_ready` once for the
  final persisted table, followed by the final `table_records_progress` as the
  last snapshot — including client-aborted runs, which finalize the
  authoritative partial table (possibly empty) before emitting
  `deep_research_failed`. The frontend replaces its Records on both snapshot
  events; it never merges old checkpoint rows into a newer/lower snapshot.
- **Run state overwrite semantics**: re-running an existing run atomically
  claims it (sets `status: researching`, stores the approved Output Schema) and
  deletes its stale messages/Records inside the same transaction; there is no
  cross-run merge. Provider modes
  start with `deep_research_started.sources = []`, checkpoint after each
  provider call, emit `table_records_ready` then the final
  `table_records_progress`, and overwrite Records transactionally with the
  final target-trimmed snapshot. Parallel rejects a schema/prompt task_spec
  that still exceeds the combined 25,000-character limit after safe
  description truncation, before submitting any task. Bricks and provider runs
  share the same run table and limit rule.
- SSE responses omit hop-by-hop `Connection` headers (standard HTTP streaming
  headers only).

## `POST /api/deep-research/chat` (SSE)

Clarification turn with the Orchestrator. Request body:

```jsonc
{ "runId": "uuid | null", "messages": [{ "role": "user", "content": "..." }], "model": "optional" }
```

`messages` must include at least one user message with a non-empty (trimmed)
research goal. Assistant-only or whitespace-only goals are rejected with HTTP
`400` before any run is created/read.

Response headers are `text/event-stream`. Events:

| event | payload |
|---|---|
| `clarifier_token_delta` | `{ text }` |
| `chat_done` | `{ event: "chat_done", runId, reply: { kind: "clarification", text } \| { kind: "output_schema_proposal", text, outputSchema } }` |
| `chat_failed` | `{ error }` |

`OutputSchema`:

```jsonc
{
  "fields": [{ "name": "company_name", "description": "..." }],
  "identityColumns": ["company_name", "website"],
  "sampleRows": [{ "company_name": "...", "website": "..." }] // 3 fake examples
}
```

Field names are trimmed consistently; Identity Columns and sample row keys are
matched case-insensitively to trimmed field names. Identity Columns are chosen
per run by the Orchestrator; the Table Builder deduplicates on them. Nothing
about the schema is hardcoded (ADR-0004).

Client cancellation (response-stream cancel or `request.signal` abort) aborts
the Orchestrator LLM signal and re-checks abort before each late
status/assistant-message persistence step, skipping any remaining late writes
after abort.

## `POST /api/deep-research/run` (SSE)

Approved schema in, live events out. Each event is one `data: {JSON}\n\n` line.

```jsonc
{
  "runId": "uuid",
  "outputSchema": { /* approved */ },
  "targetCount": 5,              // optional positive integer; explicit 0/negative rejected 400; omitted uses default
  "model": "optional",
  "searchProvider": "bricks | exa | firecrawl | parallel",
  "maxSearches": 3,              // provider modes only, clamped 1..8
  "providerLevel": "optional"
}
```

Responses:

- `400` invalid body/schema, including explicit `targetCount: 0` or other
  non-positive/non-integer `targetCount` (rejected, not clamped).
- `404` `{ "error": "Deep Research Run not found: <id>" }`.
- `409` `{ "error": "Run is already in progress" }` when the atomic claim sees a
  `researching` run (two concurrent POSTs: only one claims; a completed/failed
  run can still be re-run).
- `200` SSE stream on claimed runs.

| event | payload |
|---|---|
| `deep_research_started` | `{ runId, sources: [{ agentId, sourceName }] }` |
| `orchestrator_token_delta` | `{ text }` |
| `search_sub_agent_started` | `{ agentId, sourceName }` |
| `search_sub_agent_token_delta` | `{ agentId, text }` |
| `search_sub_agent_tool_call` | `{ agentId, toolName, toolInput }` |
| `search_sub_agent_finished` | `{ agentId, recordsFound, summary }` |
| `search_sub_agent_failed` | `{ agentId, error }` |
| `coverage_review_completed` | `{ decision: "sufficient" \| "research_more", reason, reSpinNumber }` |
| `table_records_ready` | `{ records: Record<string,string>[] }` (final table) |
| `table_records_progress` | `{ count, records: Record<string,string>[] }` (cumulative authoritative snapshot; final snapshot follows ready) |
| `deep_research_completed` | `{ totalRecords, orchestratorFailed?: true, capReached?: true }` |
| `deep_research_failed` | `{ error }` |

A Record's keys are exactly the approved Output Schema field names. Caps emit
`deep_research_completed` with `capReached: true` when the wall-clock cap was
hit. Provider-mode only: if the provider-loop Orchestrator fails its single
retry, the run completes partial results with `orchestratorFailed: true`; the
Bricks workflow has no retry-once policy and never emits `orchestratorFailed`
(its failures remain explicit). Client abort finalizes and emits the
authoritative `table_records_ready` + final `table_records_progress` snapshot
(Bricks and provider modes), then emits `deep_research_failed` with the explicit
stopped-by-client error.

`GET /api/deep-research/runs/[id]`:

```jsonc
{ "run": { "id", "goal", "status", "outputSchema", "messages", "records", "createdAt", "updatedAt" } }
```

Statuses: `clarifying` · `schema_proposed` · `researching` · `completed` · `failed`.
Messages are ordered by `message_order` and Records by `record_order` (both
backfilled from `created_at, id` for existing rows), so restored tables keep
the exact table/prompt order. Known limitation: this detail GET does not retain
`capReached`/`orchestratorFailed`, so frontend reconnect after a mid-stream
disconnect reconstructs authoritative status/records (including replaying
persisted records before a synthetic failure) but cannot restore those two
hints.

## Caps and environment variables (environment / `.env.local`)

| variable | default | notes |
|---|---|---|
| `DEEP_RESEARCH_MODEL` | `deepseek-v4.1-flash` | canonical model for Orchestrator/Reviewer/Sub-Agents |
| `DEEP_RESEARCH_MAX_SOURCES` | 6 | max Research Sources per run |
| `DEEP_RESEARCH_MAX_TOOL_CALLS_PER_SUB_AGENT` | 8 | shared across external tools |
| `DEEP_RESEARCH_MAX_RECORDS` | 150 | combined with targetCount via `resolveRecordLimit` |
| `DEEP_RESEARCH_MAX_RESPINS` | 2 | Coverage Reviewer re-spin cap |
| `DEEP_RESEARCH_MAX_WALL_CLOCK_MS` | 840000 | run wall-clock cap inside the 900s route `maxDuration` |
| `DEEP_RESEARCH_HOSTED_MAX_MS` | 300000 | hard cap for one hosted provider call |
| `SELF_BASE_URL` | `http://127.0.0.1:3000` | self-call base for tool routes and LLM stream route |
| `DATABASE_URL` | unset | Mastra storage only; Deep Research Run data always persists to local PGlite |
| `PGLITE_SOCKET_PORT` | 5432 | decimal integer `1..65535`; strict validation, loopback bridge on `127.0.0.1` |
| `PGLITE_SOCKET_USER` / `_PASSWORD` / `_DATABASE` | `postgres` / `postgres` / `postgres` | placeholder credentials for local bridge |
| `OPENCODE_GO_API_KEY` | unset | backend-only paid proxy key |
| `OPENCODE_GO_BASE_URL` | `https://opencode.ai/inference/go` | optional proxy upstream override |
| `OPENCODE_GO_UPSTREAM_TIMEOUT_MS` | 300000 | server-side upstream fetch timeout |
| `VITE_OPENCODE_GO_MAX_CONCURRENT` | 10 | frontend OpenCode Go rate-limit concurrency (integer >=1); Vite reads it from repo-root `.env`/`.env.local` (`./.env.example`), not the backend env file |
| `VITE_OPENCODE_GO_DELAY_MS` | 200 | frontend OpenCode Go per-slot delay ms (integer >=1); Vite reads it from repo-root `.env`/`.env.local` (`./.env.example`) |
| `EXA_MAX_COST_DOLLARS` | 2 | positive values clamp to Exa's documented 1..100 range; `0`, negative, or non-numeric values keep default `2` |
| `FIRECRAWL_MAX_CREDITS` | 2500 | Firecrawl Agent credit cap |
| `APOLLO_API_KEY` | unset | exposes `apollo_people_search` only for the `apollo-api` source when set |
| `APIFY_API_TOKEN` + `APIFY_ACTORS` | unset | exposes `apify_actor_run` only for the `apify` source when both set; actor ids must be in `APIFY_ACTORS` |

Hitting a cap yields **partial results plus `deep_research_completed`** — never
`deep_research_failed`.

## Model note

Search Sub-Agents use tools. Gemini 3.x models differ in whether they require a
`thought_signature` when replaying function calls; `gemini-3.1-flash-lite` works
without it. `gemini-3.5-flash` rejects tool continuations with
`Function call is missing a thought_signature`, and `gemini-2.5-flash` does not
call tools. Override with `DEEP_RESEARCH_MODEL` if needed.

## Streaming route

`POST /api/ai/v1/chat/completions/stream` is the OpenAI-compatible SSE sibling
of the AI waterfall (`runWaterfallStream`). It streams only OpenAI-compatible
providers (Cloudflare excluded), falls back only before the first token, joins
multi-line SSE `data:` lines per spec (stripping only one leading space),
matches `[DONE]` without over-trimming in both forwarding and stream-end scans,
reads bounded error snippets without leaving timers pending, cancels the
provider reader on pre-token SSE errors, and passes tool-call deltas through.
Parent abort signals propagate through non-streaming waterfall, streaming
waterfall routes (`POST /api/ai/v1/chat/completions` and `/stream` forward
`request.signal`), provider result fetches, and the OpenCode Go proxy. Failover
sleeps are abortable; 3-second bounded error-body reads cancel their readers
before slicing failure messages across waterfall/LLM clients, the OpenCode Go
proxy, and Parallel/Exa/Firecrawl error paths, with caller signals threaded
through. OpenCode Go error response bodies are bounded to 500-char upstream
snippets and redact the configured key (raw and URL-encoded). Non-streaming
waterfall preserves provider HTTP status (429/4xx/5xx) from the bounded error
snippet without parsing truncated JSON, so cooldown/error classification does
not depend on error-body size. `/api/search` reads provider error bodies through
the same 3s bounded/canceling reader, redacts provider keys in logs, and
defensively coerces non-string result fields to empty strings for Serper,
Tavily, Exa, and TinyFish (kept intentional type hardening). Explicit refresh
bypasses the successful frontend discovery cache (`OpenCode Go` models/status
and search providers, with an always-available selector refresh control) to
refetch live data.

## Kept as-is / scoped decisions

- Exa `EXA_MAX_COST_DOLLARS` is kept as-is: positive values clamp to the documented 1..100 USD range; `0`, negative, or non-numeric values fall back to the default `2`.
- The unused `src/hooks/useFormulaValidation.ts` hook is deleted.
- The OpenCode Go configured indicator remains on the AI Configuration header.
- ADR-0002 keeps the local-only note: Deep Research Run data always persists to
  local PGlite; `DATABASE_URL` only swaps Mastra storage.
- Accepted residual local-only limits (see `THREAT-MODEL.md`): unauthenticated
  local API/proxy with CORS `*` and the loopback PGlite socket are **deferred**
  hardening for non-loopback deployment; live paid-provider behavior remains
  **needs-validation** with operator keys.
- Legacy internal-mock waiver (see
  [`THREAT-MODEL.md`](../THREAT-MODEL.md#legacy-internal-mock-repro-waiver)):
  all **31** backend repro scripts under `api/bricks-api/scripts/repro/` that
  mock internal modules via `require.cache` are added by PR #13 relative to
  base `main` (verified count: 31; 18 added in the final fix batch — 16
  untracked scripts plus 2 existing scripts modified to add `require.cache`).
  The developer explicitly approves this documented waiver covering all 31 as
  an accepted exception to AGENTS rule 1 boundary-only mocks. They are not
  rewritten in PR #13; all future/new tests must use production boundaries, and
  critical legacy internal-mock scripts may be rewritten to boundary-only mocks
  later.
