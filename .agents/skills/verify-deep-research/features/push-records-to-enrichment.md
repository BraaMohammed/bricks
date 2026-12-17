# Push Records to enrichment

From results review, `Push to enrichment` loads the completed Records into the `/app` data grid with headers exactly matching the approved Output Schema field names and the same row count as the persisted run.

## Sub-features

- `push-button` exposes `Push to enrichment` in results review for runs with Records.
- `push-grid` navigates to `/app` and renders the pushed Records as grid rows.
- `push-headers` maps every Output Schema field to a grid column (including unique-key fields).
- `push-count` loads the same number of rows that the run persisted, not any taller mid-run checkpoint.

## How to get to it (user POV)

- Complete a Deep Research Run from `/deep-research` (send goal, approve Output Schema, wait for results review).
- Choose `Push to enrichment` in the results banner.
- The browser navigates to `/app` and shows the enrichment grid with the Records loaded; the app warns when an existing grid will be replaced.

## Driving it with verify-deep-research

Preconditions:

- Instance healthy (`doctor` returns `ok: true`).
- Fresh browser profile so the `/app` grid starts empty; the helper creates a per-run profile.
- Mock-provider instance for the default target/count assertions (`--mock-provider`), or a real-provider instance with a working model.

- **Run a Deep Research Run and push it.** Run:
  `node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive --run-dir <scratch-run-dir> --evidence <evidence-dir> --scenario push-to-enrichment --model qwen-3.6-35b`
  The scenario runs the same clarify -> schema -> approve -> completion flow, captures `00-start`, `01-schema-proposal`, `02-researching`, `03-results`, then clicks `Push to enrichment` on the results banner.
- **Observe enrichment grid.** The scenario waits for `/app` and for a grid column matching the first Output Schema field, then captures `04-enrichment-grid.png`/`04-enrichment-grid.txt`.
- **Confirm side effect and row count.** It reads the grid table headers/rows and asserts the row count equals persisted `run.records.length`. With the mock provider it requires 20 rows and all Output Schema fields as grid headers.
- **Proof.** Exit code `0`, `scenario: "push-to-enrichment", ok: true` in stdout and `<evidence-dir>/scenario-result.json`; `records.gridRows` equals `records.persisted` (20 in mock mode).

## Gotchas

- Pushing replaces any grid already loaded in the browser profile; do not reuse a profile with user data for verification.
- A grid with fewer/more rows than the persisted run means the UI kept untrimmed checkpoint progress instead of the final table.
- The scenario asserts headers from the persisted Output Schema; with a real provider the field names are whatever the Orchestrator proposed, not hardcoded.
- The `push-to-enrichment` scenario depends on the same chat/run backend path as `run-records`; a mock provider proof does not prove live provider behavior.
