# AI Deep Researcher verification map

This directory is the maintained source for verifying the user-facing behavior of Bricks' AI Deep Researcher. Read this index before driving the app, then use the matching feature file as the recipe.

The CLI entry remains `helpers/verify-deep-research.mjs`; its implementation is split by concern under `helpers/` (`cli`, `runtime`, `launch`, `doctor`, `teardown`, `drive`, and `scenarios/` feature modules) so the scenario recipes and fail-closed assertions stay maintainable.

## Baseline preconditions

- Launch the API and UI with `node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs launch ...` on isolated ports `3107` (API), `8117` (UI), `55432` (PGlite socket), and optionally `3199` (mock provider).
- Use a fresh worktree or no existing `api/bricks-api/.pglite-data`; the helper refuses to overwrite existing data unless `--reuse-data` is passed, and cleanup only removes data it created.
- Run the instance as a background task or separate terminal and keep it alive until `stop`.
- Without provider keys, launch with `--mock-provider --mock-port 3199` and drive with `--model qwen-3.6-35b`. With real keys, omit `--mock-provider` and pass a model available in the UI selector if the default model is not configured.
- Run `doctor --run-dir <scratch-run-dir>` and require `ok: true` before driving.
- Never drive an instance that was not started by this verification run. One instance per checkout because PGlite's data directory path is fixed.

## Driving conventions

- Start every recipe from the app's baseline state (`/deep-research` opened in a fresh browser profile created by the helper).
- Prefer stable handles already used by the helper: route `/deep-research`, textarea composer, button labels `Send`, `Approve & start research`, `Sample rows`, `Push to enrichment`, selectors `#search-provider` and `#research-model`, accessible field labels `Name of field <name>`.
- Run browser scenarios through `node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive ...`; the helper seeds `backend_api_url` and `deep_research_model` through localStorage and captures network side effects. Feature scenarios are `clarify-schema`, `run-records`, `continue-chat`, `push-to-enrichment`, `provider-model`, plus optional `stop-run` for the explicit Stop/failed state; reconnect and stale-model fallback are covered by focused frontend repros.
- Treat every command as literal. Keep quoted names and flags unchanged.

## Proof and skip reporting

- Capture the user action and resulting state, not only the final screen: screenshots and text snapshots at each named step plus `scenario-result.json`.
- Verify side effects against the backend: `GET /api/deep-research/runs/<id>` records and status, final SSE `table_records_progress`, and the enrichment grid row count.
- Record the scenario ID, runId, `mockProvider` flag, and artifact directory with every proof.
- When `--mock-provider` is used, record that the external LLM provider boundary was mocked and no live provider/search quality was verified. Do not report a mocked run as a live paid-provider proof.
- Report an unreachable path with the failed command, `failure.png`/`failure.txt`, and unmet precondition. Do not report a skipped entry point as verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with verify-deep-research` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep implementation details out of the map. Name only user paths, stable handles, required state, commands, and observable proof.

## Features

- [Clarify and approve the Output Schema](./clarify-and-approve-schema.md) covers goal chat, schema proposal, field/unique-key editing, and sample rows.
- [Run and review Records](./run-and-review-records.md) covers approving the schema, live research progress, final Records table, and persisted run detail.
- [Continue the conversation](./continue-chat.md) covers more records, additive enrichment fields, clarification staying in chat, and new-run cancel/accept confirmation flows.
- [Push Records to enrichment](./push-records-to-enrichment.md) covers moving completed Records into the `/app` grid with matching schema fields and row count.
- [Configure model and Search Provider](./configure-model-and-search-provider.md) covers the Research model and Search Provider selectors, including unconfigured provider hints.
