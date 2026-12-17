# Run and review Records

Approving the Output Schema starts a Deep Research Run that streams Orchestrator/transcript activity and Record progress into the UI, then lands in results review with a Records table matching the persisted run.

## Sub-features

- `run-start` approves the Output Schema and enters the researching phase with a `Stop` control.
- `run-progress` streams checkpointed `table_records_progress` records into the live table while the run is active.
- `run-complete` ends in results review showing `Records collected` and `Push to enrichment`.
- `run-stop` stops an active run and shows an explicit failed/stopped state while keeping partial Records for review.
- `run-final-table` reconciles the live Records table and final `table_records_progress` event to the target-trimmed table persisted by `GET /api/deep-research/runs/<id>`, not the taller mid-run checkpoint.

## How to get to it (user POV)

- Open `/deep-research`, send a research goal, and wait for the Output Schema editor.
- Choose `Approve & start research`.
- Watch the researching screen (`Researching…`, `Stop`, transcript, Record count) until the results banner (`Records collected`, `Push to enrichment`) appears.
- Inspect the Records table (`// records`): column headers come from the approved Output Schema; rows are numbered; the footer reports rows and fields.

## Driving it with verify-deep-research

Preconditions:

- Instance healthy (`doctor` returns `ok: true`).
- Mock-provider instance launched with `--mock-provider`; mock mode returns 25 Records from the Search Sub-Agent and expects the default target of 20.
- Evidence directory for this scenario.

- **Start a run.** Run:
  `node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive --run-dir <scratch-run-dir> --evidence <evidence-dir> --scenario run-records --model qwen-3.6-35b`
  The scenario opens `/deep-research`, sends `Find indie coffee roasters in Berlin with their website`, waits for `Approve & start research`, and captures `00-start`, `01-schema-proposal`.
- **Approve and observe research.** The scenario clicks `Approve & start research`, waits for the researching `Stop` control, and captures `02-researching.png`/`02-researching.txt`.
- **Wait for results.** The scenario waits for `Push to enrichment` and `Records collected`, then captures `03-results.png`/`03-results.txt`.
- **Confirm persisted side effect and SSE reconciliation.** The scenario fetches `GET /api/deep-research/runs/<runId>` into `03-run-detail.json`, saves SSE events to `03-run-events.txt`/`03-run-events.json`, and asserts:
  - run status is `completed`;
  - the live Records table row count equals persisted `run.records.length`;
  - the final `table_records_progress` event follows the last `table_records_ready` and its `count` equals persisted records;
  - `deep_research_completed.totalRecords` equals persisted records;
  - with the mock provider, exactly 20 rows are persisted, shown, and sent in the final progress event (25 returned -> 20 target), and the results text contains `20 rows` without `25 total`.
- **Stop/reconnect path.** Run:
  `node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive --run-dir <scratch-run-dir> --evidence <evidence-dir> --scenario stop-run --model qwen-3.6-35b`
  The scenario approves a schema, clicks `Stop` while researching, asserts the UI shows `Deep Research Run failed` with a stopped-by-user notice, and waits for `GET /api/deep-research/runs/<runId>` to report `failed`. Evidence includes `03-stopped.png`/`.txt` and `03-run-detail.json`.
- **Proof.** Exit code `0`, `scenario: "run-records", ok: true` in stdout and `<evidence-dir>/scenario-result.json`, plus the screenshot/text/JSON artifacts.

## Gotchas

- Mock mode requires `--model qwen-3.6-35b`; the loopback provider only maps that Ollama model. Real provider mode can propose a different Output Schema, so the helper derives headers dynamically from the persisted run.
- The live table intentionally fills from checkpoints; do not accept a table showing more rows than the persisted run or a `25 total` mismatch.
- The final `table_records_progress` event must come after `table_records_ready`; removing it regresses the UI back to merging untrimmed checkpoint rows.
- The `Stop` button is present in the researching phase but `run-records` drives completion to results review; use `stop-run` to verify explicit Stop/failed behavior instead of claiming cancel from a completed run. `stop-run` may record a `run response body unavailable` network capture error because aborting the stream intentionally prevents reading its full body.
- A mock-provider proof does not validate live Search Provider quality, cost, or rate limits.
