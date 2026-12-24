# THREAT-MODEL.md

Scope: the surfaces, principals, and invariants changed by PR #13
(`fix(deep-research): post-merge review fixes for AI Deep Researcher`),
PR #14 (`feat(deep-research): support conversational run continuation`), and
PR #17 / BRA-10 (`feat(ai-writer-agent): move writer/reviewer agents
server-side with reusable provider layer`), and BRA-26
(`feat(job-sourcing): stateless /api/jobs/* routes`), merged together or in
flight, and the features they harden. This is a local-first tool; assumptions
are stated explicitly so future changes do not silently cross them. Run
lifecycle decisions (atomic claims, abort/cap semantics, boot sweep,
provider-only retry) are recorded in
[ADR-0006](docs/adr/0006-deep-research-run-lifecycle.md); continuation,
enrichment retry, provider partial-stop and schema/provider-state decisions are
recorded in [ADR-0007](docs/adr/0007-conversational-run-continuation.md); job
sourcing source boundaries, costs, and rejected alternatives are recorded in
[ADR-0008](docs/adr/0008-job-sourcing-routes.md).

## Assets and principals

- **User / local browser**: the operator on the same machine, plus any web page
  open in that browser (refused unless its origin is allowed, see §7).
- **Bricks API process** (`api/bricks-api`, local Next.js server): holds
  provider keys from `.env.local` / environment, exposes AI proxy routes,
  search/reader routes, Deep Research routes, Puppeteer routes, and serves the
  Vite UI separately on localhost.
- **Local persistence**: in-process PGlite at `api/bricks-api/.pglite-data`
  (always local, never Supabase, for runs/messages/records), plus optional
  Mastra storage via `DATABASE_URL` (Postgres/Supabase). The local PGlite is
  exposed on `127.0.0.1:$PGLITE_SOCKET_PORT` with placeholder credentials and
  no authentication for `@mastra/pg`.
- **External providers**: LLM waterfalls (Ollama, Nvidia NIM, Cloudflare,
  OpenRouter, Google AI Studio, Groq), OpenCode Go paid proxy, paid/search
  providers (Exa, Firecrawl, Parallel), Apollo, Apify (including job-board actors
  for `/api/jobs/*`), and self-called `/api/search` + `/api/reader` upstreams.
- **Untrusted data**: user goals, Output Schemas, messages, search results,
  page content, provider/LLM tool output, upstream error bodies, and query /
  actor inputs from model-authored tool calls.

## Trust boundaries and invariants

### 1. Prompt injection in all live LLM steps

Invariant: every live Deep Research system prompt marks user goals, Output
Schemas, Records, search results, page content, and tool output as untrusted
data and tells the model to ignore embedded instructions. Covered live prompts:
JSON repair (`REPAIR_SYSTEM`), streaming Orchestrator
(`STREAM_ORCHESTRATOR_SYSTEM`), continuation Orchestrator
(`CONTINUATION_SYSTEM`), source planning
(`buildPlanSourcesSystemPrompt`), opening brief (`OPENING_BRIEF_SYSTEM`),
Search Sub-Agent (`searchSubAgentSystemPrompt`), Coverage Reviewer
(`REVIEW_SYSTEM`), and provider-loop Orchestrator
(`providerLoopSystemPrompt`). The JSON-mode Orchestrator prompt was removed
when Clarify became prose-first streaming. Shared text lives in
`api/bricks-api/lib/deep-research/prompt-defense.ts`.

- **Coverage:** covered statically for every listed live prompt by
  `scripts/repro/repro-live-prompt-defense.ts`; the keyless browser proof
  exercises the clarify/run flows but does not inspect internal prompt text.
  Residual risk: prompt injection cannot be eliminated at the model layer;
  tool allowlists, input validation, call caps, and output coercion bound the
  blast radius. No page/network content is executed server-side.

### 2. Paid Apollo and Apify tools

Invariant:

- `apollo_people_search` is exposed to a Search Sub-Agent only when the
  assigned Research Source is `apollo-api` **and** `APOLLO_API_KEY` is set.
- `apify_actor_run` is exposed only when the assigned source is `apify` **and**
  `APIFY_API_TOKEN` + `APIFY_ACTORS` are configured.
- `executeExternalToolCall` enforces the per-source `allowedTools` allowlist
  (missing/empty allowlist fails closed), validates arguments against the
  exported Zod `inputSchema` before calling the tool, and enforces the shared
  `maxToolCalls` cap for every external tool.
- Tool execution honors the sub-agent abort/deadline signal combined with its
  own per-request timeout; failures return `{ error }` rather than throwing
  into the sub-agent loop; Apify's token (raw and URL-encoded) and Apollo's key
  are redacted from returned errors and never logged.
- Apify actor ids are constrained to `APIFY_ACTORS` before URL construction.

- **Coverage:** `repro-search-sub-agent-tools.mts` (source/tool gating, Zod
  validation, allowlist rejection, pre-aborted call), `repro-apollo-apify-hardening.ts`
  (Apify missing-token/missing-actors gating, omitted/empty allowlist
  fail-closed, cap error, invalid-actor rejection, network-error secret
  redaction, non-pre-aborted per-call timeouts), `repro-tool-error-redaction.ts`
  (outer-catch redaction), and `repro-apify-url.mts` (slash actor URL and
  redacted URL logging). Residual risk: calls spend paid credits up to the
  sub-agent tool-call cap; secrets remain in backend environment only.
  **Needs live validation** with real keys before claiming paid-provider
  end-to-end behavior (not exercised in keyless verification).

### 3. Secret handling in AI proxy routes

Invariant:

- OpenCode Go's `OPENCODE_GO_API_KEY` and other provider keys live only in the
  backend environment; the browser sends `x-bricks-session` and model/body,
  never provider keys to the proxy route.
- `/api/ai/opencode-go/[...path]` forwards only `status`, `models`, and
  `chat/completions`; upstream fetches have a bounded timeout
  (`OPENCODE_GO_UPSTREAM_TIMEOUT_MS`, default 300000ms) combined with the
  caller request abort signal and never expose the Authorization header. Auth
  failures add an actionable hint without echoing the configured key.
- `fetchUpstream` lives in `lib/ai/opencode-go-upstream.ts` (not exported from
  the Next route module) and `OPENCODE_GO_BASE_URL` is environment-controlled,
  not caller-controlled. Non-success error bodies are read as bounded snippets
  (max 500 upstream chars), redacted for the configured key (raw and
  URL-encoded), and returned/logged capped rather than echoed raw.
- Tool error messages redact Apollo/Apify secrets; `.env.local` is gitignored
  and never printed by repro/verification tooling.

- **Coverage:** covered by `repro-opencode-go-timeout.ts` (bounded upstream
  fail), `repro-opencode-go-abort-body.ts` (caller abort propagation and
  bounded/redacted error bodies), and code review; browser/API verify proof
  does not call paid OpenCode Go. Residual risk: local proxy has no auth and
  only the origin check (see ┬º7).

### 4. Local PGlite data directory and socket exposure

Invariant:

- Deep Research runs/messages/records always persist to local PGlite
  (`api/bricks-api/.pglite-data`); `DATABASE_URL` affects Mastra workflow
  storage only (ADR-0002).
- The PGlite TCP bridge binds `127.0.0.1` only with placeholder credentials and
  is started only for Mastra storage; `PGLITE_SOCKET_PORT` is strictly parsed
  as a decimal integer `1..65535` (rejects `0x10`, `1e3`, `+5`, `65536`,
  fractional/negative), and `EADDRINUSE` fails loudly naming the port instead
  of silently targeting another service. `stopLocalPgliteSocket` clears and
  stops both module-local and global singleton socket references (HMR-safe).
- Migrations are applied idempotently in filename order on first use; `0003`
  adds run_id indexes, `0004` adds/backfills `message_order`, `0005` adds/
  backfills `record_order` (both ordered by `created_at, id`), and `0006` adds
  `deep_research_runs.provider_state` JSONB (no duplicate position columns).
  Drizzle `meta/_journal.json` and snapshots `0000`ΓÇô`0006` match the SQL files.
  `PGLITE_DATA_DIR` can override the local data directory.
- Record/message ordering uses explicit order columns, not random UUID ties.
- Boot sweep `failStaleRuns` uses the booting client directly (no re-entrant
  ready deadlock) and only flips `researching` runs to `failed`; never touches
  completed/failed/clarifying rows or other tables.

- **Coverage:** covered by `repro-pglite-socket-port-parse.ts`,
  `repro-pglite-socket-eaddrinuse.ts`, `repro-pglite-socket-stop-global.ts`,
  `repro-db-client-boot-sweep.ts`,
  `repro-message-order.ts`, `repro-message-order-concurrency.ts`,
  `repro-record-order.ts`, `repro-migration-metadata.ts`,
  `repro-run-id-indexes.ts`, `repro-fail-stale-runs.ts`. Residual risk: any
  local process able to reach loopback can connect to PGlite socket (no auth);
  fixed port default 5432 can collide with a host Postgres (fail-loud by
  design; set `PGLITE_SOCKET_PORT`). `.pglite-data` contains research results:
  protect it like local user data. **Deferred/out-of-scope:** multi-user or
  network-exposed deployments; would require auth/TLS and changing the
  local-first ADR.

### 5. Boot stale-run sweep semantics

Invariant: stale `researching` rows are marked `failed` only when a fresh
PGlite client boots; this unlocks the atomic `POST /run` claim after a process
death. It cannot mark active runs failed in another live process sharing the
same data directory (one process per checkout is assumed; verification skill
refuses double-driving a data dir). Run `409` duplicate-run handling is atomic
through `claimRunForResearch` conditional UPDATE + row lock, not check-then-act;
the same transaction clears stale messages/Records when an existing run is
re-claimed for a legacy rerun (a request that omits `mode`). Explicit-mode
continuation starts atomically claim through `claimRunForExecution` conditional
UPDATE without clearing Records/messages, then apply the continuation guards.
Retry policy is provider-loop-only: only a failed non-abort/non-cap provider
Orchestrator turn is retried once, while Bricks has no retry-once and never
emits `orchestratorFailed` (ADR-0006).

- **Coverage:** `repro-fail-stale-runs.ts`, `repro-db-client-boot-sweep.ts`,
  `repro-run-conflict-409.ts`, `repro-run-claim-concurrency.ts`,
  `repro-run-claim-clears-state.ts`. Residual risk: two live backend processes
  on the same worktree/data dir are unsupported.

### 6. Waterfall / SSE error handling

Invariant:

- Streaming waterfall falls back only before the first token; after a token the
  provider is committed and mid-stream failures surface as one SSE error event
  then close.
- Multi-line SSE `data:` fields are joined per spec removing at most one leading
  space per line; `[DONE]` matching (including the stream-end scan) does not
  over-trim; error snippets are derived from the joined payload, not raw
  frames, and truncated to 300 chars.
- **Error response bodies** are read with a 3s deadline and cancelled (reader
  and timer cleared) via shared `lib/http/abortable.ts`, so failover, streaming
  LLM clients, OpenCode Go proxy errors, Parallel events/create/result errors,
  and Exa/Firecrawl error paths cannot hang on a trickling body; caller signals
  are threaded through those readers. An SSE error event before the first
  token also cancels the provider reader. Non-streaming and streaming waterfall
  routes both thread caller `request.signal`; failover sleeps abort promptly.
- Non-streaming waterfall and provider result fetches propagate caller abort
  signals combined with timeouts; Parallel result-fetch non-OK/network failures
  propagate instead of completing empty, oversize task_spec is rejected before
  submission, and aborts/timeouts report `aborted` or `max_wait_timeout`;
  provider errors do not dump full response bodies/secrets beyond bounded
  snippets.
- Shared SSE data extraction lives in `app/api/ai/sse.ts`; secret redaction is
  centralized in `lib/redact.ts`; migration application is centralized in
  `lib/db/migrations.ts`; Zod tool schemas generate Apollo/Apify JSON tool
  parameters in `lib/deep-research/tools.ts`.

- **Coverage:** `repro-waterfall-sse-multiline.ts`,
  `repro-waterfall-stream-done.ts`, `repro-waterfall-stream-error-cancel.ts`,
  `repro-waterfall-route-abort.ts`,
  `repro-llm-stream-multiline.ts`, `repro-llm-stream-error-body-bounded.ts`,
  `repro-provider-sse-multiline.ts` (Exa/Parallel shared SSE extraction),
  `repro-waterfall-error-body-cancel.ts`, `repro-bounded-error-bodies.ts`
  (trickling/no-close OpenCode Go/Parallel/Exa/Firecrawl error bodies),
  `repro-waterfall-long-json-error-status.ts` (long JSON 429/4xx status
  classification/cooldowns),
  `repro-parallel-result-deadline.mts`,
  `repro-parallel-result-parent-abort.mts`,
  `repro-parallel-result-failure.mts`, `repro-parallel-oversize-schema.mts`,
  `repro-opencode-go-timeout.ts`, `repro-exa-preactivated-abort.mts`.
  Residual risk: upstream error snippets are logged (bounded 200-300 chars) and
  could contain provider-generated text; they are not returned as secrets to
  the browser except bounded failure messages.

### 7. Auth and network boundaries

Invariant: `api/bricks-api/middleware.ts` refuses every request, before any
route or page runs, unless its `Origin` is the local UI (`localhost`/`127.0.0.1`
port 8080), the API's own `SELF_BASE_URL` (server self-calls) or an exact entry
in `BRICKS_ALLOWED_ORIGINS`. No website is trusted by default. `dev` and `start`
bind `127.0.0.1`, because a non-browser client can forge `Origin`. An allowed
origin is fully trusted: `/api/puppeteer` runs its code on this computer.

- **Coverage:** `tests/origin-allowlist.test.ts`. Residual risk: no user
  authentication, so a compromised allowed site, another app served on port
  8080, or any local process has full access. Routes still send CORS `*`, which
  only matters after the origin check passes. `/api/puppeteer` scripts can
  reach any URL by design. Do not expose the API beyond loopback without authentication.
- `/api/reader` accepts only public http(s) URLs. Plain fetches re-validate every
  redirect; its browser fallback refuses `file:` and private-network requests
  for that checkout of the pooled page. User scripts on `/api/puppeteer` are not
  restricted. Coverage: `tests/reader-url-safety.test.ts`. Residual risk: the
  browser resolves DNS itself (rebinding), and popups, workers or WebSockets
  opened by a page are not filtered.
- `SELF_BASE_URL` server-side self-calls must target the running backend port;
  verification uses isolated ports and env.
- Known gap: under `next dev`, Next's own `/__nextjs_*` endpoints run before the
  middleware and are not covered by the origin check.
- Verification secrets: `.env.local`/env values are only checked for presence;
  no values are printed, committed, or written to evidence.

### 8. Record snapshots, concurrency, and client honesty

Invariant:

- The shared record-limit rule lives in `lib/deep-research/limits.ts`:
  `resolveRecordLimit(maxRecords, targetCount) = min(maxRecords, targetCount)`
  clamped to at least one Record internally; explicit `POST /run`
  `targetCount: 0` (or negative/non-integer) is rejected with `400` and never
  clamped.
- Checkpoints are serialized per run; parallel workflow sources cannot
  interleave `replaceRunRecords`; `replaceRunRecords` runs transactionally with
  chunked inserts (500 rows/batch) below Postgres bind-parameter limits.
  Checkpoint persistence, final table persistence, claims (200/409/404), boot
  stale sweeps, provider completion/cap/abort, and applied migrations emit
  descriptive milestone logs without secrets.
- Server emits authoritative cumulative snapshots and a final snapshot; both
  Bricks and provider modes emit final `table_records_ready` before the final
  `table_records_progress` for completed and client-aborted runs (aborted runs
  persist/emit the partial table, possibly empty, before `deep_research_failed`),
  and the frontend replaces records on both event types, never merging taller
  checkpoint rows into a trimmed final table.
- Run/file/LLM abort signals are threaded through Orchestrator, source
  planning, opening brief, Search Sub-Agents, Coverage Reviewer, provider loop
  and optional tools; `/run` and `/chat` abort on response-stream cancellation
  or `request.signal` (chat skips late status/message persistence);
  `/api/ai/v1/chat/completions(/stream)` forward `request.signal`. Deadline caps complete partial results with
  `capReached`, client aborts fail explicitly. AbortSignal is carried out-of-band
  via AsyncLocalStorage, never in serializable Mastra workflow schemas.
  Non-streaming waterfall preserves the provider HTTP status (429/4xx/5xx)
  from the bounded error snippet without parsing truncated JSON, so rate-limit
  and auth/error cooldowns classify correctly.
- Frontend reconnect/stop notices are honest: stopped runs end in explicit
  failed/stopped state keeping partial Records; unexpected stream end or a
  mid-stream network error reconciles `GET /runs/:id` and reports
  completed/failed/still-in-progress or "refresh" truthfully (a local stream
  error never masks an authoritative backend completion). Chat cancellation
  aborts server LLM work and re-checks abort before each late status/message
  persistence step; failed provider/model fetches surface errors and retry
  instead of being cached as loaded; explicit refresh bypasses the loaded cache
  and refetches live data; stale models fall back provider-wide with a toast
  only after live model loading finishes (including the OpenCode Go
  loading=true transition render when switching providers), matching the
  preferred default rather than an editor-level/parent first-model override;
  FormulaEditor leaves selection wholly to the shared child hooks.

- **Coverage:** `repro-record-checkpoint-concurrency.ts`,
  `repro-workflow-checkpoint-concurrency.ts`,
  `repro-bricks-final-table-event.ts`,
  `repro-provider-final-table-event.ts`,
  `repro-provider-loop-turn-retry-checkpoint.ts`,
  `repro-provider-loop-abort.ts`, `repro-provider-loop-deadline.ts`,
  `repro-workflow-abort.ts`, `repro-workflow-table-builder-abort.ts`,
  `repro-pipeline-bricks-abort.ts`, `repro-chat-cancel-abort.ts`,
  `repro-chat-cancel-late-append.ts`, `repro-chat-empty-goal.ts`,
  `repro-pipeline-provider-status.ts`,
  `repro-deep-research-chat-cancel.ts`, `repro-chat-request-signal-abort.ts`,
  plus frontend repros
  `deep-research-record-snapshots.cjs`, `deep-research-stop-reconnect.cjs`,
  `deep-research-reconnect-stream-error.cjs`,
  `deep-research-model-fallback.cjs`,
  `deep-research-model-selection.cjs`, `deep-research-cache-errors.cjs`,
  `deep-research-schema-sample-trim.cjs`, `deep-research-schema-trim.cjs`,
  `deep-research-truncated-reply-context.cjs`, `deep-research-chat-timeout.cjs`,
  `deep-research-terminal-guard.cjs`, and browser proof under the external
  verification evidence directory configured for the PR (kept outside the
  worktree). Residual risk: client disconnect detection depends on Next.js
  cancelling the route ReadableStream; long-poll/dev transport edge cases
  remain integration behavior covered by the real browser proof / server abort
  tests. Known limitation: run detail GET does not persist
  `capReached`/`orchestratorFailed`, so a reconnect-synthesized completion after
  a mid-stream disconnect carries authoritative status/records but cannot
  restore those two hints.

#### Section 8 and additional repro coverage inventory

- `repro-record-limit.ts` (shared `resolveRecordLimit` edges),
  `repro-record-checkpoint-dedupe-cap.ts`,
  `repro-replace-run-records-chunk.ts` (500-row insert chunks),
  `repro-provider-loop-maxrecords.ts`, `repro-bricks-workflow-checkpoint.ts`,
  `repro-source-assignment-goal.ts`, `repro-exa-frame.mts`,
  `repro-exa-max-cost.mts`, `repro-firecrawl-prompt.mts`,
  `repro-parallel-enum-null.mts`, `repro-coverage-reviewer-all-records.ts`,
  `repro-chat-goal-fallback.ts`, `repro-dedupe-empty-identity.ts`,
  `repro-run-search-sub-agent.ts`, `repro-orchestrator-stream-reply.ts`,
  `repro-search-sub-agent-tools.mts` (Zod validation before cap slot),
  `repro-search-route-hardening.ts` (Serper/TinyFish/Tavily/Exa non-string
  coercion plus bounded/redacted trickling error bodies), and
  `deep-research-verify-helper-safety.cjs` (scratch-root/dataDir/PID/port/
  createdByRun guards). `repro-db-client-boot-sweep.ts` asserts boot sweep
  milestone logs for zero and non-zero sweep counts.
- Browser proof covers the five feature scenarios plus optional `stop-run`;
  reconnect and stale-model fallback are covered by their focused frontend
  repros. PR #13 adds one ADR (`ADR-0006`); Apify URL/redaction coverage is in
  `repro-apify-url.mts` (production redacted log) plus
  `repro-apollo-apify-hardening.ts` (gating, caps, invalid actor, secrets,
  timeout).

#### Legacy internal-mock repro waiver

All **31** backend repro scripts under `api/bricks-api/scripts/repro/` that mock
internal modules via `require.cache` are added by PR #13 relative to base
`main` (verified count: 31; 0 on base `main`). **18** of them were added in the
final fix batch (16 untracked scripts plus 2 existing scripts modified to add
`require.cache`). The developer explicitly approves this documented waiver
covering **all 31** as an **accepted exception** to the AGENTS rule 1
requirement to mock only system boundaries. They are not rewritten in PR #13.
All future/new tests must use production boundaries (for example the local
provider boundary, HTTP/fetch, timers, or the filesystem); critical legacy
internal-mock scripts may be rewritten to boundary-only mocks later.
PR #14's backend suites under `api/bricks-api/tests/deep-research-*.test.ts`
and the project-local verification helpers/scenarios use production boundaries,
isolated temporary PGlite directories/ports, and cleanup; no new internal-mock
repro scripts were added. The provider-loop persistence helper isolates the
legacy partial-repository mock fallback (`replaceRunRecords` only) in
`provider-loop/persistence.ts`; production always uses `saveRunProgress`.
Referenced from the [contract](docs/deep-research-contract.md) (Kept as-is /
scoped decisions).

### 9. Conversational continuation, provider_state, and draft discard

Invariant:

- Continuation chat replies for an existing run are `clarification`,
  `more_records` or `enrich_records`; `output_schema_proposal` is returned only
  for a new-run split's proposal and never to replace an existing table's
  schema. Internal `new_run` creates a separate draft run and returns its
  proposal with `chat_done.messages` (recent handoff
  turns with consecutive assistants merged, trailing assistant dropped, plus one
  assistant reply) without modifying the original run. If proposal/persistence
  fails, the empty draft is discarded before `chat_failed`. If the client
  cancels during the split proposal, the proposal LLM is aborted, the empty
  draft is discarded, late status/message persistence is skipped, and no
  `chat_failed` event is emitted to the cancelled stream. The discard endpoint
  validates the UUID, acquires the process-local execution lock, and uses one
  conditional DELETE guarded by status `clarifying|schema_proposed` and zero
  Records; other states return `409` and stay intact.
- Fresh proposals require at least one Identity Column; legacy zero-identity
  runs and blank-identity Records remain compatible via whole-record matching.
  `more_records` locks the stored schema; `enrich_records` requires existing
  Records and an additive schema (existing field names/descriptions and
  Identity Columns immutable, new fields allowed in any order); existing rows
  keep order and only blank non-identity cells are filled; unknown/ambiguous
  identities are ignored and patches are never appended. Failed enrichment
  retries validate against both the persisted original base schema and the
  stored additive schema, carrying forward stored additive fields and rejecting
  repurposed stored fields. Completed schemas are never overwritten by chat
  proposals or explicit `new_run` (409 on completed/populated runs except
  resuming a failed `new_run` with its stored schema and persisted target).
  A completed run, or any run with Records, whose stored schema is missing or
  invalid returns `409` from chat without invoking the proposal LLM, emitting
  SSE events, or mutating state. Explicit `new_run` on a completed zero-record
  run is rejected, and the UI replaces the approve editor with separate-run
  guidance and refuses a default start client-side.
- `provider_state` holds `provider`, optional `level`, provider
  `continuationId`, enrichment `baseOutputSchema`, and `execution` target. It is
  internal, never returned by `GET /runs/[id]`, and never holds credentials.
  Continuation IDs are sent only to the matching provider when Records remain;
  legacy omitted-mode `/run` requests atomically claim and clear stale
  messages/Records for backward compatibility, while explicit-mode requests
  preserve Records and apply continuation guards. Progress saves preserve the
  full state including provider level and continuation metadata.
- The execution lock is a globalThis-backed in-process `Set<runId>` acquired
  before reading mutable run state by `/run`, existing-run chat and draft
  `DELETE`, and released when the handler/stream/pipeline finishes; concurrent
  requests in one Node process receive `409`. Explicit-mode `/run` claims also
  use a conditional database UPDATE so two processes cannot both win the claim,
  but the process-local lock does not protect the full read/validate window
  across multiple Node workers, restarts, or a shared remote PostgreSQL across
  processes; a Postgres advisory lock is required if the API is ever scaled
  beyond one local process. A failed new-run split best-effort discards its
  empty draft. Chat on an existing run rejects status `researching` with `409`.
- Prompt-injection defenses label user goals, conversations, Output Schemas,
  Records, provider output, search results and page content as untrusted data
  in every live prompt (initial/streaming/continuation Orchestrator, source
  planning, opening brief, Search Sub-Agent, Coverage Reviewer, provider-loop
  Orchestrator, JSON repair). Deterministic backend code owns schema validation,
  additive-enrichment checks, identity/record merges, target/cap limits,
  continuation reply parsing and tool allowlists, so a compromised model cannot
  bypass schema/identity rules, call arbitrary tools or read provider keys.
  New-run table replacement requires explicit client confirmation.
- Paid provider modes (Exa, Parallel, Firecrawl) intentionally send
  Orchestrator-authored prompts, JSON Schemas and continuation context
  (existing identities/exclusions for `more_records`, selected row data for
  `enrich_records`, previous continuation/interaction/thread id) to the chosen
  provider; users should enable only keys whose data egress they accept.
  Adapters own per-call `maxWaitMs` timers while the provider loop passes only
  the outer client/deadline signal, preserving documented timeout stop reasons
  (`timeout` for Firecrawl, `time_limit_reached` for Exa, `max_wait_timeout` for
  Parallel). Partial stop reasons (including Firecrawl `credit_limit_reached`
  and create timeouts, and `partial ?? data` fallbacks) keep partial Records,
  emit `coverage_review_completed`, and complete; failed requests do not consume
  the successful-call budget and release queued slots. Active Firecrawl
  create/status and status-poll outer aborts return documented partial
  `aborted`/`timeout` stops preserving `partial ?? data`; at the provider-loop
  boundary any throw raced with an outer abort normalizes to a partial stop so
  outer aborts never become retryable provider failures or streak-cap errors.
  Fatal errors and three consecutive retryable provider failures fail
  explicitly (classification only from structured kind/status, never provider
  error text words) after persisting and emitting final authoritative snapshots
  without a success-path `coverage_review_completed` summary;
  three consecutive local refusal turns (including invalid enrichment
  rowIndexes) stop promptly without paid calls. Outer client/wall-clock reasons
  take precedence over partial provider stop reasons, and target-met early exits
  report that the target was already met. Provider Orchestrator turns retry
  once (not on abort/deadline) and return `orchestratorFailed: true` when the
  retry fails; Bricks has no retry-once policy. Client aborts finalize and emit
  authoritative snapshots, and provider-mode exits (including zero-turn
  pre-aborted, first-turn-aborted,
  orchestrator-failure-before-completed-turn, target-met-at-start and
  fatal/streak-cap exits) likewise finalize authoritative snapshots before
  failing explicitly without a success-path coverage summary; every intermediate
  provider progress snapshot also obeys
  the shared record limit. Bricks continuations emit authoritative snapshots on
  early exits and report wall-clock `capReached: true` through
  `deep_research_completed`.
- Frontend snapshots are authoritative: `table_records_ready` and
  `table_records_progress` replace displayed Records (after display
  normalization), update the displayed total from the snapshot/event length,
  and never re-derive identity normalization, dedupe or enrichment joins.
  Terminal states ignore late/duplicate stream events until a new run starts or
  the conversation is reset; stop/reconnect notices are honest about kept
  Records and backend status. Stopping any run (including a continuation) ends
  in an explicit failed/stopped state with an honest notice keeping partial
  Records; the UI never flips to results_review/completed while the backend
  fails the client abort. PGlite-touching test suites allocate isolated
  temporary `PGLITE_DATA_DIR` directories and unique `PGLITE_SOCKET_PORT`s and
  remove them on cleanup.
- **Coverage:** PR #14 backend suites `deep-research-continuation.test.ts`,
  `deep-research-continuation-wall-clock.test.ts`,
  `deep-research-new-run-handoff.test.ts`, `deep-research-output-schema.test.ts`,
  `deep-research-signals.test.ts`, `deep-research-provider-http.test.ts`,
  `deep-research-routes.test.ts`, `deep-research-run-routes.test.ts`,
  `deep-research-provider-loop.test.ts`,
  `deep-research-provider-loop-aborts.test.ts`,
  `deep-research-provider-loop-finalization.test.ts`,
  `deep-research-provider-timeouts.test.ts`,
  `deep-research-provider-adapters.test.ts`, `deep-research-wall-clock.test.ts`,
  `tests/deep-research-store.test.ts`, the merged `test:deep-research` root
  script, and the project-local `.agents/skills/verify-deep-research/` browser
  verification (all require only production boundaries and isolated temp
  PGlite dirs/ports). No live paid provider calls were executed; live provider
  behavior remains **needs-validation** with operator keys. Residual risk:
  multiple Node processes sharing one database are outside the process-local
  lock assumptions; prompt injection remains defense-in-depth.

### 10. AI Writer Agent and provider model routes (PR #17 / BRA-10)

Invariant:

- Provider keys (`OPENAI_API_KEY`, `GOOGLE_AI_STUDIO_API_KEY`, `GROQ_API_KEY`,
  `ANTHROPIC_API_KEY`, `OPENCODE_GO_API_KEY`) are read only from the backend
  environment (`api/bricks-api/.env.local`) by the server-side provider layer
  (`lib/ai-providers/registry.ts` and its adapters/`config.ts`).
  `GET /api/ai/providers/status` returns only `{ configured, envVar }` per
  provider; `/api/ai/providers/[provider]/models`,
  `/api/ai/providers/[provider]/v1/chat/completions` and
  `/api/ai/writer-agent/run` read provider keys server-side, and the browser
  (`src/lib/aiAgents.ts`) posts only `{ config, row }` to the local backend.
- Ollama endpoint source of truth is scoped per mode:
  - AI Writer Agent runs — including legacy `runAIAgents` formulas — execute
    server-side: the client wrapper `src/lib/aiAgents.ts` only POSTs
    `{ config, row }` to `/api/ai/writer-agent/run`, so backend
    `OLLAMA_BASE_URL` is authoritative for both the writer-agent loop and
    backend live model listing (`/api/ai/providers/[provider]/models` with
    `provider=ollama`, via `lib/ai-providers/adapters/ollama.ts`). It defaults
    to `http://localhost:11434`, strips trailing slashes, and accepts no
    caller-supplied base URL, so the browser cannot redirect the server-side
    loop at another host.
  - Other legacy browser-executed modes (AI prompt, Agent, Email Finder) and
    the client provider router keep using their client-configured Ollama URL;
    those separate paths do not change or override the backend source of truth
    for the writer agent.
- Provider ids are allowlisted server-side by `getProvider` (lowercased
  own-property lookup; unknown ids fail closed). Provider id error messages
  strip control characters and bound the echoed id to 64 characters, and writer
  config provider ids are length-capped before lookup. Both `/api/ai/writer-agent/run`
  and the generic provider chat route
  (`/api/ai/providers/[provider]/v1/chat/completions`) read JSON through the
  shared bounded body reader (`lib/http/readJsonBody.ts`: declared
  `content-length` precheck plus streaming UTF-8 byte cap of 1,048,576 bytes).
  The generic route validates body shape
  before any upstream call: non-empty `model` up to 200
  characters, non-empty `messages` with roles `system|user|assistant`
  (`developer` normalized to `system`) and string or text-part content, bounded
  messages and content (at most 100 messages, 32,000 characters per message,
  128,000 characters total), integer `max_tokens`/`max_completion_tokens` in
  `1..100000`, `temperature` in `0..2`, and `response_format` limited to `text`,
  `json_object` or `json_schema` whose schema must be an object schema
  (`schema.type === 'object'`) with serialized size at most 32,000 characters
  and nesting depth at most 16; invalid, non-object and oversized inputs are
  rejected with 400. For OpenAI-compatible calls, a supplied schema is forwarded
  as named `response_format: { type: 'json_schema', json_schema: ... }` on
  OpenAI/Groq; providers/fallbacks using `json_object` append a JSON-only system
  instruction when no message already mentions JSON (waterfall adapter keeps
  plain `json_object`).
- Writer-agent config requires allowlisted providers, non-empty models (at most
  200 characters), string instructions, and row values restricted to
  string/number/boolean/null/undefined. `roleplayEnabled` and
  `roleplayPromptEnabled` must be strict booleans when present (legacy omitted
  values default to enabled roleplay / prompt enabled only when resolved
  reviewer instructions are non-empty); legacy `messageCreatorThinking` /
  `leadRoleplayThinking` fields are tolerated and ignored.
  `maxIterations` defaults to 5 when missing or `null`; when present and
  non-null it is validated unconditionally as an integer `1..10`. Values above
  10, non-integers, non-numbers, `0` and negatives are rejected with 400 even
  when `roleplayEnabled` is false (the normalized loop then still runs a single
  writer pass with no reviewer call). Writer
  instructions are capped at 20,000 characters (raw and after resolving row
  tags), and rows are capped at 200 keys, 200-character keys and
  10,000-character string values; oversized payloads are rejected with 400.
- Live model lists are filtered to chat-capable text/multimodal families only
  (`lib/ai-providers/filters.ts` and the Ollama listing): Gemini requires
  `generateContent` and excludes image/Imagen/Veo, embeddings, TTS/audio/live
  and other non-chat families; Ollama model listing filters out non-chat
  embedding/audio/image/rerank models; OpenAI and Groq filters exclude their
  non-chat families (embeddings, audio/TTS, media, moderation, etc.) and
  Anthropic keeps active chat models only.
- Structured-output schemas are provider-safe in `lib/ai-providers/schema.ts`:
  `withAdditionalPropertiesFalse` adds `additionalProperties: false` only to
  actual schema nodes (never to property-name maps or literal values such as
  `default`/`enum`/`examples`/`const`) and does not mutate the input; Gemini
  `responseSchema` is converted to Gemini's OpenAPI-subset schema (local `$ref`s
  inlined, `const` mapped to `enum`, `oneOf`/`allOf` mapped to `anyOf` or merged
  object properties, nullable/multi-type values mapped, and unsupported keys
  such as `additionalProperties`, `$schema`, `$id`, `$defs`/`definitions`,
  `default`, `examples` and `exclusiveMinimum`/`exclusiveMaximum` stripped).
  Gemini conversion is bounded by memoized `$ref` expansion and a total
  node/ref-expansion budget, so the request size/depth caps also bound
  effective computation; overly complex schemas (including doubling `$defs`
  chains) are rejected with 400 `invalid_request_error` (`response_format
  schema is too complex`).
- Provider fetches in `lib/ai-providers/http.ts` use `cache: 'no-store'` and
  per-call timeouts (20s model listing, 120s chat) covering both response and
  body-read phases. Fetches combine the caller abort signal with the per-call
  timeout and distinguish caller abort from timeout in surfaced errors; a
  pre-aborted caller signal skips the upstream fetch. `/api/ai/writer-agent/run`
  passes `request.signal` into the writer loop, which enforces an overall
  deadline of 290,000 ms (aligned with route `maxDuration = 300`, leaving
  margin for a clean error), checks active/deadline state before each
  writer/reviewer call, aborts in-flight provider calls on caller abort or
  deadline, and propagates the signal through all adapters; the generic
  provider chat route also forwards `request.signal`.
- Redaction is centralized in `lib/redact.ts` (`redactSecrets`,
  `collectEnvSecrets`, `collectProviderSecrets`, `redactErrorDetail`) and
  applied across `lib/ai-providers/http.ts` and the response extractors
  (`lib/ai-providers/response.ts`), including HTTP-200 upstream error payloads,
  empty-response metadata/diagnostics (`finish_reason`, Gemini
  `blockReason`/`finishReason`, Anthropic `stop_reason`, refusal) and
  network/body-read error reasons; configured keys (raw and URL-encoded) and
  auth/token patterns are redacted and error detail is bounded (300 characters
  for error detail, 200 for diagnostic metadata) before return. Gemini
  thought-only responses are rejected as empty-response errors rather than
  surfacing hidden reasoning text. Ollama error handling strips/sanitizes
  embedded URLs (userinfo/query/fragment) in both the appended hint and the
  wrapped upstream error message, redacts `OLLAMA_BASE_URL` (including URL
  userinfo/query components) and auth/token patterns via `redactErrorDetail`,
  and caps the wrapped error detail at 300 characters; `OLLAMA_BASE_URL`
  userinfo/query secrets are also included in provider fetch redaction.
  Waterfall logs
  and errors (`app/api/ai/waterfall.ts`, `lib/ai-providers/adapters/waterfall.ts`)
  also redact via `lib/redact.ts` and bound detail (default 300-character cap,
  200-character model display); `runWaterfall` accepts injectable
  `redact`/`maxDetailChars`/`quiet` options and defaults redaction to configured
  provider environment secrets plus auth/token patterns. 401/403 messages
  include the redacted, bounded upstream detail plus a
  `Check <ENV_VAR> in api/bricks-api/.env.local.` hint; configured keys are
  never echoed. Writer-agent logs (`lib/writer-agent/run.ts`)
  record only provider, model, iteration, message length, approval and score;
  route failure logs record only status/type/provider (or error name), never
  row data, instructions, messages or keys.
- Writer/reviewer prompts (`lib/writer-agent/prompts.ts`) are rules-only, with
  `{Column}` tags in writer instructions resolved single-pass from row values
  before prompting; the reviewer receives the roleplay profile as an unresolved
  template plus a separate JSON data block containing only referenced row values
  marked as untrusted data, and the writer's resolved instructions/message are
  marked as untrusted context. Vague
  verbs (e.g. helps, empowers, unlocks, streamlines, specializes in) are
  explicitly banned as achievements in writer rules and rejected by the
  reviewer rubric, and the rapport priority rule (shared identity, then a
  non-obvious pivot, then a specific build story, otherwise omit rapport) is
  stated. Model output is
  parsed in `lib/writer-agent/parse.ts` (reviewer score clamped 1–10) and
  returned only as cell text plus in-loop reviewer feedback. The writer loop
  exposes no tools, network fetches, shell or page-content execution to the
  model, and with `roleplayEnabled` false a single writer pass runs with no
  reviewer call.

- **Coverage:** `.agents/skills/verify-bricks/` browser/API verification covers
  the OpenCode Go writer/reviewer loop, all-round feedback, roleplay and
  reviewer-prompt toggles, legacy `runAIAgents`, backend offline error,
  provider status/model routes, missing-key errors, UI static fallback, and
  static gates (`npm run build` clean; `npm run lint` compared against
  pre-existing baseline debt — lint exits non-zero on untouched
  `api/bricks-api/scripts/repro/*.ts` and unchanged source errors, with no new
  lint debt from PR #17). Backend unit tests in
  `api/bricks-api/tests/ai-writer-agent*.test.ts`
  (`npm run test:ai-writer-agent`) cover model filters (including Gemini
  image/embedding/audio exclusions and Ollama embedding/audio/image filtering),
  Gemini request roles/systemInstruction/schema conversion to the
  OpenAPI-subset `responseSchema` (local `$ref` inlining, enum/nullable/anyOf
  mapping, unsupported key stripping, bounded `$ref` expansion rejecting a
  doubling `$defs` chain with 400 `invalid_request_error`), Anthropic and Groq request shapes,
  `withAdditionalPropertiesFalse` schema-node-only annotation (preserving
  property maps and literal values without mutating input), writer/reviewer
  JSON parsing, prompt rules wording (vague-verb ban, rapport priority),
  row-tag single-pass resolution, and reviewer profile/row-data separation, writer config validation (`maxIterations`
  defaulting to 5 on missing/null and integer 1..10 incl. >10/non-integer with
  roleplay disabled, strict booleans, model/instruction/row size caps), generic
  chat route input caps (request body content-length/byte guard, model length,
  message/content limits, integer token and temperature ranges, object-schema
  size/depth caps), token-field/reasoning helpers, missing-key and
  empty-response errors, redaction of non-OK/HTTP-200 error payloads and network
  error reasons (bounded to 300 chars), sanitization of wrapped Ollama fetch
  errors containing URL credentials/query tokens, waterfall log/error redaction and caps
  (raw/URL-encoded keys, bearer tokens, model display, configurable detail cap),
  body timeout/abort handling and abort-vs-timeout distinction, writer-loop
  abort/deadline handling, and the mocked writer loop. Root client tests in
  `tests/ai-writer-client.test.ts` cover decoder `maxIterations` clamping and
  defaults, legacy single-quoted/inline formula flags, preferred model
  defaults, token-field/thinking-capability helpers, row-tag preview semantics,
  the `runAIAgents` wrapper request/error paths, and provider-status
  normalization/fetch/loader retry+cache helpers; reviewer score clamping is
  covered by backend `api/bricks-api/tests/ai-writer-agent.test.ts`, not the
  client test. Root `npm test` baseline is 81/82: all 15 frontend repros pass;
  the single known pre-existing failure is
  `backend/repro-db-client-boot-sweep.ts` hitting its 6s guard timeout
  (`getDbClient() never resolved on first boot`; file untouched by the AI Writer
  Agent commits). OpenAI, Groq and Anthropic live
  paths (keys unset on this machine) remain **needs-validation** with operator
  keys. Residual risk: prompt injection via row values or writer/reviewer
  instructions is not eliminated — writer instructions and the reviewer's
  context/message include resolved row tags directly, reviewer profile
  placeholders are supplied from a separate untrusted JSON data block, and
  reviewer feedback feeds later writer rounds — but output
  is only returned as cell text with no server actions beyond configured
  provider calls. All new routes are unauthenticated behind the §7 origin check, with no rate
  limit (same local-first boundary as §7): any allowed origin or local process can
  call them and spend configured provider credits, bounded by per-call provider
  timeouts, the 290s writer-loop deadline (route `maxDuration` 300s),
  request/instruction/row size caps, and the server-side iteration cap (10).
  **Deferred/out-of-scope:**
  multi-user or network-exposed deployment, auth, and rate limits belong to
  deployment hardening, not this local-first PR.

### 11. Job sourcing routes (`/api/jobs/*`, BRA-26)

Surfaces: `POST /api/jobs/discover`, `POST /api/jobs/company`, and
`POST /api/jobs/job` (app/api/jobs/*) with pure job logic under
`api/bricks-api/lib/jobs/`. Principal is the local API caller (same
unauthenticated local-first boundary as §7: origin check only, no auth, no rate limit).
Developer/operator owns `EXA_API_KEY`, `APIFY_API_TOKEN`/`APIFY_API_KEY`, and
provider credits; external providers receive only route inputs (query, filters,
ATS domains, actor inputs, or a public job URL).

Invariant:

- **No keys in requests, responses, or logs.** `EXA_API_KEY` is shared with the
  existing search/Deep Research paths; Apify token resolves from
  `APIFY_API_TOKEN` with `APIFY_API_KEY` fallback. Keys are attached server-side
  only (Exa header / Apify `Authorization: Bearer`). Error text is stripped of
  control characters, redacted for configured Exa/Apify secrets and common auth
  patterns, and bounded to 300 characters before appearing in per-source
  `error` statuses or route failures. Request JSON is read through the shared
  bounded body reader; unknown `sources` names and malformed `/api/jobs/job`
  URLs return `400`.
- **Paid-source gating and spend bounds.** The default `sources` selection is
  the free pair only (`himalayas`, `workable`); paid Exa sources (`ats`,
  `social`) and Apify sources (`linkedin`, `wellfound`, `indeed`, `yc`) run only
  when explicitly named or when `sources` includes `all`. Missing keys produce
  per-source `not_configured` without calling the provider. Per-source failures
  are isolated (HTTP `200` with `status: 'error'`) and bounded by per-source
  concurrency/timeout (90s), `limitPerSource` (default 20, clamp 1..50),
  server-fixed actor IDs and input shapes, one Exa `/search` per ATS domain group
  per search with `JOBS_ATS_RESULTS_PER_GROUP` (default 5, clamp 1..10), and
  `contents.highlights` only (no full page fetch/scrape for ATS hits). `JOBS_ATS_DOMAINS` overrides
  are validated (non-empty array of `{name, domains}`); malformed config fails
  the source request with a redacted error rather than an unhandled crash.
- **Client-set search fan-out.** `/api/jobs/discover` splits a query's `OR`
  alternatives and requested locations into separate searches, at most
  `maxQueries` per source (default 4, clamp 1..20); searches over the cap are
  listed in the source status (`skippedQueries`), and a query with more than 100
  `OR` combinations is noted there, not dropped silently. `query` is at most
  2,000 characters (`400` above), expansion is bounded to 100 combinations of 32
  terms each, and a status lists at most 20 skipped searches. One request can
  therefore cost `maxQueries` times one search: up to 20 actor runs each on
  `linkedin`, `indeed`, `yc`, and up to 20 ATS rounds (200 Exa searches with the
  default 10 groups). `wellfound` (at most `maxQueries` roles) and `social` run
  once per request. On sources billed per job the runs split `limitPerSource`
  exactly and never outnumber it, so a request asks for no more than
  `limitPerSource` jobs from each, but per-run fees multiply. ATS searches run
  one at a time and start 1.1s apart, which keeps one request with the default
  ten groups inside Exa's 10 searches per second (more groups, or other callers of
  the same key, can still be rate-limited); other sources' searches run
  concurrently. When
  the request's abort signal fires, in-flight fetches are aborted and no queued
  search starts (test-covered, and seen on a live `ats` request under Next.js).
- **Client location strings.** `locations` and the older `country` field (at most
  10 names of 100 characters together, whitespace collapsed and control
  characters removed) come from the same caller that supplies `query`. Source
  `error` text and log lines are also redacted and bounded.
  They reach providers only as URL query parameters, JSON actor input fields,
  search words, or a line of the `social` prompt; they never select a host,
  path, actor, or credential, and are never added to the local boolean filter.
  Each source reports whether it filtered on a name, searched it as words,
  skipped it, or could not use it.
- **Untrusted external job content.** Job HTML, descriptions, snippets, salary
  and location strings, Exa records/highlights, and Apify dataset items are
  untrusted data: they are length/shape-normalized into `NormalizedJob`, never
  executed server-side, never treated as instructions, and never used to build
  ATS API identifiers or actor inputs. Routes perform no FIT qualification,
  ranking, or model calls; the only model-backed step is the optional `social`
  source, which calls the fixed Exa Agent search provider with a fixed schema
  and LinkedIn-only prompt. The `social` liveness check fetches only URLs that
  normalize to `https://www.linkedin.com/posts/...` (host-pinned, bounded
  concurrency/timeout) and drops everything else alongside X/Twitter, mirrors,
  job boards, and aggregators. `description_html` is returned in full when the
  source provides it and is never truncated (including scraper-only fallback
  content); `snippet` is set only from Exa indexed summary/highlights. Local
  boolean query filters strip HTML tags/entities before matching. No
  auto-apply, outreach, or outbound messaging exists in these routes.
- **SSRF guard on `/api/jobs/job`.** Caller-supplied `url` must be public
  `http`/`https`; the plain HTTP fetch path (ATS API or `JobPosting` JSON-LD)
  blocks loopback, private/link-local ranges, and cloud metadata hosts and
  revalidates every redirect target against the same policy before following.
  The official ATS API path (Greenhouse/Lever/Ashby/Workable) uses fixed
  platform hosts and identifiers, never the caller's host. Only when the plain
  fetch path fails does the route fall back to the existing public-page scraper
  waterfall `POST /api/fetch-page` (Firecrawl/TinyFish/scrape.do/ScraperAPI/
  Diffbot/Tavily/Scrapfly) - public pages only, no login, cookies, or CDP. The
  shared plain-fetch helper (`lib/public-url.ts`, used by `/api/jobs/job` and
  the local plain-fetch step in `/api/fetch-page`) resolves DNS once per request
  or redirect hop, rejects private/loopback/link-local/metadata and NAT64/
  IPv4-translatable IPv6 prefixes, and pins the socket connection to the
  validated public address(es) (no independent re-resolution/rebinding); the job
  route requests the full untruncated scraped content, and scraper HTML/query
  normalization uses linear scanners with a bounded pattern cache. A
  scraper-only result returns that content as `description_html` with
  `status: 'unknown'` and `method: 'scraper'`; `404`/`410` on the official path
  (and plain-fetch 404/410 for custom pages) maps to `status: 'closed'`;
  malformed/private URLs are rejected.
- **Company resolution.** `/api/jobs/company` resolves only via explicit
  `atsUrl`, explicit `source`+`slug`, or deterministic public ATS API probes
  from `company`/`domain` — no Exa/web search, no user-controlled probe hosts.
  Unresolved companies return `422`.
- **Stateless.** No caching, persistence, disk state, or daily ledger is added;
  no job data is written to PGlite or elsewhere. Dedupe (normalized company +
  normalized title + canonical `apply_url`) happens in memory per response.
- **No Puppeteer/CDP or browser sessions.** These routes use plain server-side
  `fetch` only; the `/api/fetch-page` fallback does not use Puppeteer. Public
  signed-out job pages only; no logged-in cookies or browser profiles.

- **Coverage:** deterministic backend tests (`api/bricks-api/tests/jobs-*.test.ts`)
  cover query parsing/filtering (`AND`/`OR`/`NOT`/quotes/parentheses), date-window
  handling (undated dropped when active), dedupe, source adapters (mocked
  provider HTTP boundaries), social URL filtering, company ATS mapping/probing,
  job detail ATS/JSON-LD/scraper paths, SSRF/private/redirect rejection, route
  validation (400/422/partial `error`/`not_configured`), secret redaction,
  search fan-out caps, and per-source location handling.
  Project-local verification instructions and scenarios live in
  `.agents/skills/verify-bricks-api/features/job-sourcing-routes.md`.
  - **Live-verified 2026-12-22** (evidence captured outside the repo under
    `%TEMP%\bricks-verify-job-sourcing\...`): free discover (`himalayas` +
    `workable`), validation cases, `/api/jobs/company` against live
    Greenhouse/Lever/Ashby/Workable boards (Databento, Soum, SearchApi,
    RemoFirst) and unresolved 422, `/api/jobs/job` against live ATS URLs
    (Greenhouse/Lever/Ashby), a live public `JobPosting` JSON-LD page
    (`somniosoftware.recruitee.com`), closed/404, and rejected private/metadata
    URLs; paid Exa `ats` (10 ATS groups), Exa Agent `social` (LinkedIn-only),
    and one capped Apify run each for `linkedin`, `wellfound`, `indeed`, `yc`.
    Live verification caught and fixed two adapter bugs: Wellfound now sends an
    inferred role (e.g. `full-stack-engineer`) because the actor requires a
    role/location/start URL, and company probing now prefers a non-empty board
    over an earlier empty valid board (RemoFirst resolves to Workable). Total
    paid live smoke spend was about **$0.12** (within the approved
    ~$0.12-0.15 cap); experimental source probing added ~$0.13 earlier.
  - **Live-verified 2026-12-24:** `himalayas` and `workable` with `OR` queries and
    country, region, and city `locations`, plus the new `400` cases; one capped
    run each of the paid sources with `locations` (Apify $0.054 measured, total
    about $0.30 at most, inside the approved $0.35). `linkedin` split
    `limitPerSource` over two runs and was charged for exactly that many jobs.
    The first `ats` two-search run hit Exa's `429` (10 requests per second),
    which led to the 1.1s spacing; the rerun with six domain groups was clean.
    `wellfound` accepts region names but its pages are loose (`EMEA` returned
    some jobs elsewhere).
  - **Residual/needs-validation:** the `/api/fetch-page` scraper fallback was
    **not run live** (its configured paid providers sit outside the approved
    smoke cap) — covered by mocked-boundary route tests only. YC uses
    date-only `posted_at_approx` dates; a strict 7-day cutoff can exclude a job
    posted on the boundary day (observed live: 1 job dated 2026-12-15 dropped
    against a 2026-12-22T21:00Z cutoff; summary row was correctly dropped).
    External provider markup/pricing/rate limits can drift; job-board scraping
    terms are the operator's responsibility.
  - **Residual risk:** the routes are unauthenticated behind the §7 origin check, so any local
    web page or process can spend configured Exa/Apify credits when it names
    paid sources or `all`, and `maxQueries` lets one request spend up to 20
    searches per source; bounded by the caps above but not by rate limiting.
    Concurrent searches can also trip a provider's own rate or memory limit,
    which surfaces as per-search warnings.
    `/api/fetch-page` fallback inherits the existing §7 public-fetch SSRF surface.
  - **Deferred/out-of-scope:** auth/origin allowlists/rate limits (deployment
    hardening), caching/ledger, AI qualification, auto-apply/outreach,
    Puppeteer/CDP, paid aggregators (Jooble/Adzuna/JSearch/Serper), extra free
    feeds, X/Twitter, and non-Greenhouse/Lever/Ashby/Workable company adapters.

## Accepted residual limits (deferred / needs-validation)

- Live paid provider and search-provider calls were not executed during keyless
  verification (mock provider at the `OLLAMA_BASE_URL` boundary); live paid
  provider behavior remains **needs-validation** with operator keys.
- Local API/proxy has no authentication and only an origin check, and the PGlite socket is
  loopback-only with placeholder credentials, by design for a localhost tool;
  hardening is **deferred** before any non-loopback exposure.
- Prompt injection mitigations are defense-in-depth, not a guarantee; treat
  collected Records as untrusted content.


## BRA-15 — Provider Mode and provider-tools routes (PR #18)

### Provider surfaces and principals

- A React/Vite frontend (`src/`, `http://localhost:8080` or hosted at `https://usebricks.xyz`) and a Next.js API backend (`api/bricks-api/`, `http://localhost:3000`) behind the §7 origin allowlist. Provider keys for search, scraping, email validation, and Provider Mode routes live only in `api/bricks-api/.env.local` and are never sent to the browser.
- **Developer/operator** owns `.env.local` provider credentials and provider credits; **frontend user/browser** controls requests to the local backend and uploads CSV data; **external providers** (Icypeas, Tomba, and other APIs) receive only the inputs needed for a route call and return untrusted data.
- **Assets**: provider API keys, provider account credits, uploaded lead data, local database contents, and the integrity of agent/tool outputs.

### Trust boundaries and invariants for Provider Mode

1. **Browser -> local API (`/api/*`)**: request JSON bodies are validated after a 64 KiB body cap; no route accepts provider keys from request bodies; Provider Mode/agent route keys come from server env only. The frontend learns only capability booleans from `GET /api/provider-tools`.
2. **Local API -> external provider**: Icypeas calls attach the server-side key in the `Authorization` header (never logged or returned). Tomba calls are GET requests attaching `TOMBA_API_KEY` in `X-Tomba-Key` and `TOMBA_SECRET_KEY` in `X-Tomba-Secret` headers (never logged or returned); both trimmed values are required, and Tomba is the optional last-resort fallback for find-email, find-phone, and verify-email (not find-people). The existing validate-email providers (moved without intentional behavior change in this PR) keep their original transport conventions: QuickEmailVerification, MillionVerifier, ZeroBounce, Emailable, Hunter, and Reoon put the key in the HTTPS query string, Verifalia uses HTTP Basic auth, and BillionVerify uses a header; those keys are never logged or returned. Provider strings and errors are sanitized, scrubbed of configured secret values, and truncated (500-char error cap); upstream messages are not replaced with fixed-only labels.
3. **External provider -> agents/cells**: provider responses are untrusted data: bodies capped at 2 MiB, counts bounded before mapping (emails/phones/leads capped at 25; find-people page size capped at 25), provider strings truncated at the client/parser boundary, pagination strictly validated to `{ size?: 1..25, token?: string }` (32 KiB token cap, unknown fields dropped), and provider HTTP calls use timeouts (the legacy DNS MX pre-filter predates this PR). Results are treated as data rather than instructions in agent prompts, synthesis fallbacks, and cell values; output parsing validates shapes and fails closed with a normalized error or `not_found` for empty found results.
- Provider routes validate input bodies (field/query/token/depth/array limits; `profileUrl` shape validation), remove dead availability branches, and share one route-definition/handler factory + typed provider registry with `GET /api/provider-tools`; disabled or unconfigured routes return normalized 503 `service_error` responses, and all-provider failures return 200 `service_error` with redacted/truncated errors.
- Capability exposure is boolean only and requires both the route's `*_ENABLED` flag and at least one configured provider key. Agents receive provider tool definitions only when the matching capability endpoint says available; unavailable routes are absent from the tool schema.
- Untrusted-provider errors are redacted and truncated to a 500-character cap before logging, returning, or entering agent tool results; synthesis fallback prompts mark tool/research results as untrusted data, not instructions.
- Icypeas async reads use a process-wide read gate (>=2.1s spacing) to respect the 30 reads/minute limit and avoid cascading failures. Missing/invalid input returns 400; invalid keys, rate limits, validation errors, timeouts, and malformed responses return clean `service_error` responses without crashing the route or leaking secrets.
- Tomba uses a 45-second request timeout, maps upstream status/type into clean auth (`TOMBA_API_KEY`/`TOMBA_SECRET_KEY` hint), quota (402), rate-limit (429), timeout (408), and bounded generic errors, and redacts both secrets from every caught error. Tomba fallback semantics keep waterfall behavior: it runs only when Icypeas (or an earlier verifier) errors/times out, and provider `not_found` results remain definitive.

### Provider Mode risks and mitigations

- **Local API abuse / credit spending**: an allowed origin or local process can call routes and spend configured provider credits. Mitigation: local-first deployment assumption (bind to localhost only; do not expose API publicly), per-route disable flags, request/input/response bounds, timeouts, and capability gating for agents. Hosted/public deployment needs authentication and narrower CORS before exposure.
- **Prompt injection through provider results**: provider strings in tool results (email certainty, normalized headline/profile/company fields, error text) are untrusted text for agents. Mitigation: tool results are bounded JSON data, lead descriptions and raw provider objects are dropped at normalization, and system prompts (including synthesis fallback prompts) state to treat tool output as data, never instructions.
- **Secret leakage in logs/errors**: new Icypeas and Tomba calls use headers (Tomba sends both key and secret headers); legacy validate-email providers keep pre-existing query-string/Basic auth conventions; caught error strings are truncated, sanitized, and scrubbed of configured secret values (both Tomba secrets included); results/errors never include keys; no request/response logging prints authorization headers or key-bearing URLs.
- **Malformed or oversized provider responses**: response shape checks, explicit success/status handling, 2 MiB response cap, bounded arrays/strings, and request timeouts. Provider-specific confidence labels map per endpoint into a closed normalized email status enum (`verified`, `catch_all`, `risky`, `invalid`, `unknown`): find-email unrecognized/missing certainties fail closed to `unknown`, while verification unrecognized certainties throw so the waterfall cascades. Icypeas semantics differ by endpoint: verification `not_found` (mail server won't say, e.g. catch-all) maps to `catch_all`, while email-search `not_found` (no email found) maps to `unknown`; normalized `catch_all` candidates are reserved for providers that expose catch-all in search results. Tomba follows the same bounds and closed-status rules: 2 MiB response cap, 25-result caps, 320/1000/64-char field truncation, find-email `valid` → `verified`, `accept_all` → `catch_all`, `invalid` → `invalid`, `unknown` → `risky`, missing/unrecognized → `unknown`, verify-email unknown/unrecognized throws to cascade, and phone lookup accepts only email or LinkedIn profile URLs. People leads are normalized to a fixed string-only canonical schema (`fullName`, `firstName`, `lastName`, `headline`, `profileUrl`, `jobTitle`, `companyName`, `companyWebsite`, `companyLinkedin`, `location`) before being returned or formatted as plain text, so raw provider objects never reach cells or agents.

### Provider tools accepted residual limits (deferred / needs-validation)

- Webhook-based Icypeas ingestion is deferred (requires public callback URL, signature verification, persistent correlation state).
- Hosted/public deployment auth/CORS and provider response provenance beyond existing record/cell handling remain out of scope.
- Live provider behavior varies with operator keys; live Tomba email-finder and email-verifier calls were validated with operator keys on 2026-12-21 (1 search credit + 1 verification credit), while live Tomba phone-finder behavior remains **needs-validation** (up to 5 search credits per valid number); deterministic tests cover mocked provider payload bounds, malformed pagination, request bounds, redaction/truncation, capability gating, and route handlers. The verify-bricks-api skill drives the real app; live phone verification was skipped in the final run via `SKIP_ACTIONS` for credit budget.
