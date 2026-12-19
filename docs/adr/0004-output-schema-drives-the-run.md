# The Output Schema drives the whole run; nothing is hardcoded

Each Deep Research Run has a fully user-approved Output Schema, within which the Orchestrator designates the Identity Columns. Source selection, sub-agent prompts, deduplication, and the final table all derive from that schema. No output fields, dedup keys, or record types are hardcoded, because the same feature must serve arbitrary research goals (companies, people, job posts, anything). The Table Builder deduplicates deterministically on the designated Identity Columns, falling back to whole-record matching when none are designated.

## Continuation and compatibility (PR #14)

Conversational continuation, Identity Column requirements, conservative
identity normalization, legacy/blank-identity compatibility, schema mutation
rules, failed-enrichment retry behavior and backend merge authority are
specified in
[ADR-0007: Conversational continuation and safe completion of Deep Research Runs](./0007-conversational-run-continuation.md).
This ADR's core rule remains: every approved Output Schema drives the run and
record fields/identity rules are never hardcoded.
