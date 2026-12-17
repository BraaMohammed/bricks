# AI Deep Researcher — Backend Contract

Vocabulary lives in `CONTEXT.md`; decisions are indexed in
[`docs/adr/README.md`](adr/README.md). This file documents the HTTP surface the
frontend consumes and the SSE event stream it renders. Run admission,
abort/cap, boot-sweep, and retry policies are recorded in
[ADR-0006](adr/0006-deep-research-run-lifecycle.md).
Continuation, enrichment and provider-stop policies are recorded in
[ADR-0007](adr/0007-conversational-run-continuation.md).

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
  far for review; this applies to new runs and continuations alike (the UI
  never flips a stopped run to results_review/completed while the backend fails
  the client abort).
- **Server snapshots are authoritative**: `table_records_progress` carries the
  cumulative deduped Records snapshot (ordered list, capped by the shared
  limit). The Bricks new-run workflow and provider loop emit
  `table_records_ready` once for the final persisted table followed by the
  final `table_records_progress` as the last snapshot — including
  client-aborted runs, which finalize the authoritative partial table (possibly
  empty) before emitting `deep_research_failed`. The Bricks continuation
  persists and emits authoritative `table_records_ready` snapshots as accepted
  rounds finish and on early exits. Every `table_records_ready` is the complete
  accepted table. The frontend replaces its Records on both snapshot events and
  updates its displayed total from the event/snapshot length so continuation
  banners stay aligned; it never merges old checkpoint rows into a newer/lower
  snapshot and never re-derives dedupe or enrichment joins.
- **Run state write semantics**: legacy pre-continuation requests that omit
  `mode` atomically claim the run (set `status: researching`, store the
  approved Output Schema) and delete stale messages/Records in the same
  transaction before running the new-run pipeline; there is no cross-run merge.
  Explicit-mode requests atomically claim the run with continuation guards,
  preserving existing Records/messages needed by `more_records`/`enrich_records`
  and writing `provider_state` (provider, level, continuation id, base schema,
  execution target). Provider modes start with `deep_research_started.sources =
  []`, checkpoint cumulative `table_records_progress` snapshots after each
  accepted round, and emit the final `table_records_ready` then final
  `table_records_progress` for the target-trimmed snapshot. Parallel rejects a
  schema/prompt task_spec that still exceeds the combined 25,000-character limit
  after safe description truncation, before submitting any task. Bricks and
  provider runs share the same run table and limit rule.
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
| `chat_done` | `{ event: "chat_done", runId, reply, messages? }`; `reply` is one of the four kinds below; `messages` is present only on a new-run split |
| `chat_failed` | `{ error }` |

`reply` is one of:

```jsonc
{ "kind": "clarification", "text": "..." }
{ "kind": "output_schema_proposal", "text": "...", "outputSchema": { /* below */ } }
{ "kind": "more_records", "text": "...", "additionalCount": 5 }
{ "kind": "enrich_records", "text": "...", "outputSchema": { /* additive */ } }
```

`new_run` is an internal Orchestrator decision, not a `chat_done` reply kind.
When the Orchestrator chooses `new_run` for an existing conversation:

1. The server creates a separate draft `runId`. The old run's schema, status,
   messages and Records are never changed. If proposal generation or draft
   persistence fails, the server deletes the empty draft before returning
   `chat_failed`.
2. The server keeps the recent handoff turns (up to 12), merges consecutive
   assistant messages, drops any trailing assistant turn, and appends exactly
   one assistant reply after the latest user turn: the new run's clarification
   or `output_schema_proposal`. `chat_done.messages` carries that complete
   history; consecutive assistant messages are never persisted.
3. `chat_done.runId` is the new run id and `chat_done.reply` is the new run's
   `clarification` or `output_schema_proposal`. The client confirms before
   replacing a visible table: accepting calls `activateNewRun` and switches to
   the new run; dismissing calls `DELETE /api/deep-research/runs/[id]` to
   discard the empty draft and reports a toast if the cleanup request fails.

For an existing run with Records or a `completed` status, the reply is one of
`clarification`, `more_records` or `enrich_records` (`output_schema_proposal`
is returned only for a new-run split's proposal, never to replace an existing
table's schema). This includes legacy runs whose stored schema has zero
Identity Columns. `more_records`, `enrich_records` and `clarification` never
change the stored schema, status or Records; the client auto-runs approved
`more_records`/`enrich_records` through `/run`. `clarification` never regresses
a completed run. A completed run's schema is never overwritten by a chat
proposal. Any completed run, or any run with Records, whose stored Output
Schema is missing or invalid returns `409` with a continuation-safe error and
never emits `output_schema_proposal`; its status, schema, messages and Records
are not mutated and no proposal LLM call is made. The frontend parses the JSON
`{ error }` body from non-2xx chat responses and displays that guidance instead
of a generic status error. A completed zero-record run hides/replaces the
schema approve editor with separate-run guidance and the store refuses a
default `new_run` start, so the UI does not issue a doomed `409`.
`chat_done.messages` is only present on the new-run
split; otherwise the client appends the assistant reply to its existing
history. Chat for an existing run acquires the process-local execution lock and
returns `409` while that run is executing or still has status `researching`; a
stale researching run cannot enter the non-continuation path and overwrite its
status/schema.

Identity Columns are required on every new proposal. Identity Column values are
normalized conservatively (trim, lowercase; for `http`/`https` URLs lowercase
scheme and host and strip trailing path slashes, preserving path/query/hash
case; non-URL values lowercase; no `www` or suffix stripping and no fuzzy
matching). Continuation and identity rules are documented in
`docs/adr/0007-conversational-run-continuation.md`; ADR-0004 records that the
approved Output Schema drives the run.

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
after abort. A cancelled `new_run` split also aborts its proposal LLM and
discards the empty draft run.

## `POST /api/deep-research/run` (SSE)

Approved schema in, live events out. Each event is one `data: {JSON}\n\n` line.

```jsonc
{
  "runId": "uuid",
  "mode": "new_run | more_records | enrich_records", // explicit modes use continuation guards
  "outputSchema": { /* approved, or additive when enriching */ },
  "targetCount": 5,              // optional positive integer; explicit 0/negative/non-integer rejected 400
  "model": "optional model id",
  "searchProvider": "bricks | exa | firecrawl | parallel",
  "providerLevel": "medium",
  "maxSearches": 3               // provider modes only, clamped 1..8
}
```

Responses:

- `400` invalid body/schema/mode, including explicit `targetCount: 0` or other
  non-positive/non-integer `targetCount` (rejected, not clamped).
- `404` `{ "error": "Deep Research Run not found: <id>" }`.
- `409` when the run is already executing/researching (`{ "error": "Run is
  already in progress" }` on the legacy path), or when a continuation guard
  rejects the mode/schema/completed-populated mutation. Concurrent explicit
  claims allow only one winner.
- `200` SSE stream on claimed runs.

- **Backward-compatible rerun path**: if `mode` is omitted by a pre-continuation
  client, `/run` parses `outputSchema` and atomically claims the run for
  research, clearing stale messages/Records before running the new-run pipeline
  (completed/failed runs can be re-claimed; a researching run returns `409`
  `{"error":"Run is already in progress"}`). Every current UI request sends an
  explicit `mode` and follows the continuation guards below.
- `new_run` creates the run's table with `targetCount` as the desired **total**
  (default `20`, capped by `DEEP_RESEARCH_MAX_RECORDS`). An explicit `new_run`
  on a completed run (including a completed zero-record run) or on any populated
  run is rejected (`409`) so completed/populated runs are never replaced in
  place. A retry of a `failed` run whose persisted execution mode is `new_run`
  resumes that execution with the stored schema (even with zero saved Records
  and even if `outputSchema` is omitted or differs) and honors its persisted
  final target; a conflicting explicit `targetCount` is ignored. It appends
  only additional unique Records toward that persisted final target. Failed
  zero-record retries must use the same mode (`409` on mode switch). A failed
  run with Records may continue on the same run via chat-approved
  `more_records` or `enrich_records` regardless of the failed execution's mode
  (including a failed provider `new_run`); existing Records are preserved,
  `more_records` locks the stored schema, and `enrich_records` validates its
  additive schema against the stored base.
- `more_records` locks the stored schema and treats `targetCount` as
  **additional** Records; final total is `existing + additional`, capped by the
  cap and never below the existing row count. It is allowed for legacy
  zero-identity runs, which fall back to whole-record dedupe. A failed
  `more_records` retry resumes the persisted final target (including with zero
  saved Records) when `targetCount` is omitted or matches the persisted
  `requestedAdditional`; a conflicting requested count starts a new delta.
  Switching a failed populated run from another mode to `more_records` also
  starts a new continuation delta rather than resuming the failed mode's target.
- `enrich_records` requires existing Records, never trims rows, ignores
  `targetCount`, and requires an additive schema: every existing field name and
  description and the Identity Columns must stay unchanged; new fields may be
  appended or inserted in any order. Existing rows keep their order; patches
  fill only blank non-identity values; unknown or ambiguous identities are
  ignored and patches are never appended as new rows. A failed enrichment
  retry validates the proposed schema against both the persisted
  `baseOutputSchema` and the stored additive schema: previously stored additive
  fields are carried forward so a retry cannot drop them, and a proposed field
  cannot repurpose an existing stored field's description.
- `provider_state` is internal and never returned by `GET /runs/[id]`. Each
  explicit `/run` start writes it with `{ provider, level?, continuationId?,
  baseOutputSchema?, execution: { mode, targetCount, requestedAdditional? } }`.
  `continuationId` is carried only when existing Records remain and the search
  provider is unchanged. `enrich_records` persists the resolved original
  `baseOutputSchema` alongside `execution`; a failed enrichment retry prefers
  that persisted base so the stored additive schema is not mistaken for the
  original schema, while preserving additive fields already stored on the run.
  Progress saves preserve the full state including provider `level` and
  `continuationId` metadata.
- The run execution lock is globalThis-backed process-local per `runId`. It is
  acquired before reading mutable run state and held until the pipeline
  finishes; a second request for the same run gets `409`. Explicit-mode
  claims additionally use a conditional database UPDATE so cross-process
  claims cannot both win; the process-local lock serializes the full
  read/validate/claim window in this single-process runtime. See
  `THREAT-MODEL.md` for the multi-process/deployment limitation.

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
| `table_records_ready` | `{ records: Record<string,string>[] }` (authoritative full-table snapshot for every mode and round) |
| `table_records_progress` | `{ count, records: Record<string,string>[] }` (cumulative authoritative snapshot; final snapshot follows ready) |
| `deep_research_completed` | `{ totalRecords, orchestratorFailed?: true, capReached?: true }` |
| `deep_research_failed` | `{ error }` |

`table_records_ready` is always the authoritative full-table snapshot for
every mode and round. The frontend replaces its displayed Records with that
snapshot (after display normalization), updates the displayed record total from
the snapshot/event length so continuation banners stay aligned after partial
progress or stop, and does not re-derive dedupe or enrichment joins. A Record's
keys are the approved Output Schema field names. Caps emit
`deep_research_completed` with `capReached: true` when the wall-clock cap was
hit. Provider-mode only: if the provider-loop Orchestrator turn fails its single
retry, the run completes partial results with `orchestratorFailed: true`; the
Bricks workflow has no retry-once policy and never emits `orchestratorFailed`
(its failures remain explicit). Fatal provider errors and three consecutive
retryable provider failures fail the run explicitly with `deep_research_failed`.
Client abort finalizes and emits the authoritative `table_records_ready` + final
`table_records_progress` snapshot (Bricks new-run workflow and provider modes),
then emits `deep_research_failed` with the explicit stopped-by-client error.
Provider mode always persists and emits that final authoritative table
(including empty) with `table_records_ready` before final
`table_records_progress` on every exit, including zero-turn pre-aborted,
first-turn-aborted, orchestrator-failure-before-completed-turn,
target-met-at-start and fatal/streak-cap exits (the latter two still fail
explicitly after finalizing); every intermediate provider progress snapshot also
obeys the shared record limit. Bricks continuations persist/emit the
authoritative `table_records_ready` snapshot on every early exit and thread
wall-clock `capReached: true` through `deep_research_completed`.

Caps and failure semantics:

- Hitting a cap (wall clock, successful-call budget, re-spin, record limit) or
  a provider timeout/partial stop reason keeps partial Records, emits
  `coverage_review_completed` for the round, and finishes with
  `deep_research_completed` — never `deep_research_failed`.
- Provider stop reasons `aborted`, `action_required`, `cancelled`,
  `credit_limit_reached`, `stopped`, `timeout`, `max_wait_timeout` and
  `time_limit_reached` are partial completions: their returned Records are
  preserved, the call consumes one successful-call budget slot, and the
  provider loop stops the round with a partial completion. Each adapter owns
  its per-call `maxWaitMs` timer so wrapper aborts never mask its documented
  timeout stop reason (`timeout` for Firecrawl, `time_limit_reached` for Exa,
  `max_wait_timeout` for Parallel). Pre-aborted Exa and
  Firecrawl calls return a partial `stopped`/`aborted` result without starting a
  paid request; a Firecrawl create-request timeout returns a `timeout` partial
  stop instead of throwing. Firecrawl returns every documented partial stop
  reason — including on a `completed` status and `credit_limit_reached` — as a
  partial stop, honoring status `stopReason` over conflicting trace
  `run.finished` outcomes, preserving `partial ?? data` when present and
  otherwise returning empty Records instead of throwing. Firecrawl timeout and
  outer-abort paths use `partial ?? data` and report `timeout` for adapter timer
  or wall-clock outer aborts and `aborted` for client outer aborts, including
  active create/status fetches and status polling outside the fetch catch; a
  provider HTTP error surfaced while reading a bounded error body is rethrown at
  the direct adapter boundary, while the provider call pool normalizes any throw
  raced with an outer abort into a successful partial stop so outer aborts never
  count toward retryable failures or the streak cap. A polling deadline during
  post-terminal quiet polls preserves an already established partial stop reason
  instead of replacing it with `timeout`. Failed provider requests
  (HTTP errors/network) do not consume the successful-call budget; within a turn
  a failed concurrent call releases its reservation slot to a queued call.
- Fatal provider errors fail the run explicitly; fatal classification comes
  only from structured provider error kind/status (explicit adapter
  configuration errors). Provider-supplied error text containing words such as
  "missing" or "not configured" never reclassifies a plain error as fatal and
  remains retryable. Three consecutive retryable provider failures (counted
  across provider call order within and across rounds, unaffected by local
  invalid/budget refusals, preserving earlier successful progress) also stop the
  run and fail it with the provider error. Three consecutive locally refused
  turns (invalid input/semantic rowIndexes/budget refusals) stop the provider
  loop without spinning paid Orchestrator turns.
- The Bricks continuation, provider Orchestrator loop and initial Mastra
  workflow steps thread the wall-clock deadline/parent-abort signal through
  source planning, opening brief, Search Sub-Agents, provider execution and the
  Coverage Reviewer. Early breaks (wall clock, client stop, already-met target,
  no rows needing enrichment, partial provider stop, search-budget cap, or
  late-round workflow near-deadline/abort breaks, including final-round
  post-review breaks) still emit `coverage_review_completed` with a
  `sufficient` fallback reason. A client/parent abort is reported as stopped
  even when combined with a near-deadline or final-round break; only an actual
  deadline expiry is labeled wall-clock cap; a provider target-met early exit
  reports that the
  requested target was already met; and outer abort/wall-clock reasons take
  precedence over a provider call's partial-stop reason. Provider mode emits one
  `coverage_review_completed` summary on completion/cap/partial exits (it has no
  separate Coverage Reviewer LLM call); fatal/streak-cap failure exits skip that
  success-path summary but still finalize authoritative snapshots before
  failing.

`GET /api/deep-research/runs/[id]`:

```jsonc
{
  "run": {
    "id": "uuid",
    "goal": "text",
    "status": "clarifying | schema_proposed | researching | completed | failed",
    "outputSchema": { /* or null */ },
    "messages": [{ "role": "user | assistant", "content": "..." }],
    "records": [{ /* Record */ }],
    "createdAt": "iso",
    "updatedAt": "iso"
  }
}
```

Statuses: `clarifying` · `schema_proposed` · `researching` · `completed` · `failed`.
Messages are ordered by `message_order` and Records by `record_order` (both
backfilled from `created_at, id` for existing rows), so restored tables keep
the exact table/prompt order. `provider_state` (provider, reasoning level,
continuation ids, base schema and execution target) is never exposed here.
Known limitation: this detail GET does not retain `capReached`/
`orchestratorFailed`, so frontend reconnect after a mid-stream disconnect
reconstructs authoritative status/records (including replaying persisted
records before a synthetic failure) but cannot restore those two hints.

## `DELETE /api/deep-research/runs/[id]`

Discards an empty draft run created by a new-run chat split when the user
dismisses the replacement confirmation. Acquires the run execution lock and
uses a single conditional delete guarded by `status` in
`clarifying | schema_proposed` and zero Records, so it cannot race a concurrent
populate/research mutation; other states return `409` and are preserved.
Returns `{ discarded: true, runId }` (`200`), `400` for an invalid UUID, `404`
when absent, or `409` when locked/not a draft.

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
| `PGLITE_DATA_DIR` | unset | optional override for the local PGlite data directory (default `./.pglite-data`) |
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
