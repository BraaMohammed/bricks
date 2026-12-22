# Architecture Decision Records

Small, load-bearing decisions for Bricks. Each ADR records the decision and the
alternatives considered/rejected.

- [ADR-0001](./0001-agent-orchestration-server-side-mastra.md) — server-side Mastra orchestration
- [ADR-0002](./0002-local-postgres-pglite-drizzle.md) — local PGlite + Drizzle storage and migrations
- [ADR-0003](./0003-streaming-sibling-of-waterfall.md) — streaming is a sibling of the waterfall
- [ADR-0004](./0004-output-schema-drives-the-run.md) — user-approved Output Schema drives the run
- [ADR-0005](./0005-llm-first-coverage-review.md) — LLM-first Coverage Reviewer
- [ADR-0006](./0006-deep-research-run-lifecycle.md) — atomic claims, abort/cap semantics, boot sweep, provider-only retry
- [ADR-0007](./0007-conversational-run-continuation.md) — conversational continuation, enrichment retries, provider partial stops and schema/provider-state compatibility
- [ADR-0008](./0008-job-sourcing-routes.md) — stateless job sourcing routes (/api/jobs/*), source boundaries and costs, rejected alternatives
