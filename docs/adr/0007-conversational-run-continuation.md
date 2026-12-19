# Conversational continuation and safe completion of Deep Research Runs

Follow-up chat turns on an existing AI Deep Researcher conversation must either
extend/refine the current table without data loss or start a separate run
without mutating the original. The Orchestrator chooses one continuation mode
from the existing run state and conversation:

- `more_records` locks the stored Output Schema and appends only additional
  unique Records toward a cumulative final target (`existing + requested`,
  capped by `DEEP_RESEARCH_MAX_RECORDS`). A failed retry resumes the persisted
  final target when the requested additional count is omitted or matches the
  persisted `requestedAdditional`, including when zero Records were saved; a
  conflicting requested count starts a new delta.
- `enrich_records` requires existing Records and an additive schema (same
  existing field names/descriptions and Identity Columns plus new fields in any
  order). It preserves row count/order and fills only blank non-identity cells;
  unknown or ambiguous identities are ignored. The resolved original base
  schema is persisted in `provider_state` JSONB alongside `execution` so a
  failed retry does not mistake its stored additive schema for the base; a
  retry validates against the stored schema too, carrying forward previously
  added fields and rejecting repurposed stored fields instead of dropping them.
  Progress saves preserve all provider_state metadata, including provider level
  and continuation ids.
- `new_run` creates a separate draft run, retains up to 12 recent handoff turns
  and appends exactly one assistant proposal/clarification for the new run.
  `chat_done` returns the new `runId`, reply and `messages`; the old run is
  untouched. If a visible table would be replaced, the client confirms; on
  dismissal it calls `DELETE /api/deep-research/runs/[id]`, which deletes only
  empty `clarifying`/`schema_proposed` drafts (zero Records). `new_run` is not a
  `chat_done.reply.kind`.
- `clarification` stays in chat and never regresses a completed run's status,
  schema or Records.

**Schema and mutation invariants.** New runs/proposals require at least one
Identity Column. Completed schemas are never overwritten by chat proposals or
explicit `new_run`. Explicit `new_run` on a populated run returns `409`; only a
failed run whose prior execution mode was `new_run` may retry it as a resume
with the stored schema and persisted target. Failed zero-record retries must
use the same mode. A failed run with Records may continue on the same run via
chat-approved `more_records` or `enrich_records` even when the failed execution
used another mode (for example a failed provider `new_run`), preserving Records
and locking (more_records) or additively validating (enrich_records) the stored
schema; switching modes starts the continuation mode's target calculation
rather than resuming the failed mode's target. Legacy completed runs with zero
Identity Columns and blank-identity Records remain readable/continuable:
`more_records` and append dedupe fall back to whole-record matching, while
enrichment still requires identity columns.
Identity normalization is conservative (trim/lowercase; URL scheme/host
lowercase, trailing path slash stripped, no `www`/suffix stripping or fuzzy
matching).

**Authoritative snapshots.** The backend owns dedupe, append, left-join
enrichment and target caps; every `table_records_ready` event is the complete
accepted table and the frontend replaces its records with it instead of
re-implementing merge logic (rejected: client-side merge duplication, which
drifted from server rules).

**Partial results and provider failures.** Provider partial stop reasons
(`aborted`, `action_required`, `cancelled`, `credit_limit_reached`, `stopped`,
`timeout`, `max_wait_timeout`, `time_limit_reached`) keep their returned Records
and count as successful partial calls rather than failing the run; caps/early
breaks emit `coverage_review_completed` with a `sufficient` fallback reason and
finish with `deep_research_completed`. Firecrawl returns every documented
partial stop reason as a partial stop - including on a completed status and
`credit_limit_reached` - honoring status `stopReason` over conflicting trace
outcomes and preserving `partial ?? data` when present (otherwise empty
Records). The provider loop passes only the outer deadline/client signal to
adapters; each adapter owns its `maxWaitMs` timer so its documented timeout
stop reason is preserved instead of being masked by a wrapper timeout abort. Failed provider requests still do not consume the successful-call
budget, and three consecutive retryable failures stop and fail the run with the
provider error after finalizing and emitting the authoritative snapshots; fatal
errors likewise finalize authoritative snapshots before failing. Active
Firecrawl create/status outer aborts return documented partial
`aborted`/`timeout` stops preserving `partial ?? data` (including status polling
outside the fetch catch), and the provider call pool normalizes any
outer-aborted throw to a partial stop so outer aborts never become retryable
provider failures or streak-cap errors. Fatal classification
relies only on structured error kind/status, never words in provider error
text. Three consecutive locally refused provider turns (including
semantically invalid enrichment rowIndexes) stop the loop promptly without
spinning paid Orchestrator calls. Provider target-met early exits report the
met-target fallback reason, and outer client/wall-clock reasons take precedence
over provider partial-stop reasons. The wall-clock deadline is threaded as an
abort signal through Bricks planning, opening brief, Search Sub-Agents,
Coverage Reviewer and non-streaming LLM waterfall calls; client/parent aborts
are reported as stopped rather than mislabeled as wall-clock expiry. Initial
Mastra workflow late-round near-deadline or abort breaks (including final-round
post-review breaks) also emit a fallback `coverage_review_completed` event
after an earlier `research_more` review, with client abort taking precedence
over the wall-clock label. Firecrawl timeout/abort paths use `partial ?? data`
and preserve an established partial stop reason even if the deadline expires
during post-terminal quiet polls. Completed zero-record runs replace the
approve editor with separate-run guidance and reject default `new_run` starts
client-side instead of issuing a `409`.

**Execution serialization.** `/run`, existing-run chat and draft `DELETE`
acquire a process-local per-run execution lock before reading/mutating state;
concurrent requests receive `409`. Draft `DELETE` also uses a single conditional
DELETE statement guarded by draft status and `NOT EXISTS` Records so a
concurrent populate/research mutation cannot be deleted; chat rejects a run
whose status is `researching`. This is appropriate for the local-first
single-process runtime. Multiple Node processes or horizontally scaled
deployments need a database advisory lock (recorded in `THREAT-MODEL.md`);
cross-process races are not prevented by this lock. Message and Record order
use the merged `message_order`/`record_order` migrations (`0004`/`0005`); the
continuation schema adds `deep_research_runs.provider_state` as migration
`0006`. Legacy pre-continuation clients that omit `mode` keep the atomic
claim/clean-rerun behavior above; explicit `mode` requests use the
continuation guards (ADR-0007).

**Re-review hardening.** New-run handoff normalizes turns (merge consecutive
assistants, drop trailing assistant) before appending the single proposal reply;
a failed or client-cancelled split aborts its proposal LLM, discards the empty
draft, and checks abort before persisting status/schema/messages. Bricks
continuations persist/emit the authoritative `table_records_ready` snapshot on
every early exit and thread wall-clock `capReached: true` through
`deep_research_completed`. A failed zero-record `new_run` retry
locks the stored schema and requires the same mode like populated retries; a
conflicting explicit `targetCount` on any failed `new_run` retry is ignored in
favor of the persisted final target; a completed zero-record run rejects
explicit `new_run` (`409`). Q13 settled that a failed run with Records may
continue on the same run via chat-approved `more_records` or `enrich_records`
even when the failed execution used another mode (including a failed provider
`new_run`), preserving Records and locking/validating the schema; zero-record
failed retries still keep their prior mode. Any completed run, or any run with
Records, whose
stored schema is missing/invalid returns a continuation-safe `409` instead of a
chat proposal and is not mutated; the frontend displays the backend error body.
The provider loop entry (`provider-loop.ts`) delegates to focused modules under
`provider-loop/` (prompts, call pool, retry streak, round results, coverage
summary, Orchestrator streaming) with identical behavior. Provider partial
stop reasons/`credit_limit_reached` complete with partial Records and emit
`coverage_review_completed`; pre-aborted Exa/Firecrawl calls do not start a paid
request and Firecrawl create timeouts return a partial timeout stop. The
deadline signal covers provider Orchestrator turns and initial Mastra workflow
steps, and client stops are distinguished from wall-clock expiry. Provider turn
scheduling releases a failed call's budget reservation to queued concurrent
calls, and the three-consecutive-retryable-failure cap follows provider call
order across rounds, ignoring local dispatch refusals and preserving successful
progress. Active prompts label research goals, conversations, schemas, Records
and page/provider output as data, not instructions. Backend tests are split
into focused suites wired by `test:deep-research`; PGlite-touching tests
allocate temporary `PGLITE_DATA_DIR` and unique `PGLITE_SOCKET_PORT` values and
clean up always. The verification harness is split into helper modules and
captures service log tails before deleting failed-launch scratch files.
