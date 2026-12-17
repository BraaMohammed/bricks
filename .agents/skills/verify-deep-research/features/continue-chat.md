# Continue the conversation

Continue chatting lets a user send a follow-up after a completed run and have the Orchestrator choose one action: append additional unique Records to the same run and locked schema, enrich the existing rows by adding or filling fields, start a separate new run after confirmation while preserving the old run, or ask a clarification question without regressing the completed run.

## Sub-features

- `continue-open` reopens chat from a completed run's results screen or failed state.
- `continue-more` appends only additional unique Records toward a cumulative target while keeping existing rows and schema.
- `continue-enrich` adds fields to the schema, keeps every existing row in order, fills only blank non-identity values for matching identities, and ignores unknown identities.
- `continue-new-run-accept` confirms a separate run, preserves the previous run, and moves the UI to the new run's proposal.
- `continue-new-run-cancel` leaves the current table and conversation untouched when the replacement confirmation is dismissed, and discards the empty draft run via `DELETE`.
- `continue-clarification` keeps the completed run's schema, status and Records intact and shows the Orchestrator's question without auto-running.

## How to get to it (user POV)

- From results review, choose `Continue chatting`.
- From a failed run, choose `Continue chatting`.
- Type a follow-up into the chat composer and click `Send` or press Enter. Executable `more_records`/`enrich_records` replies auto-run through `/run`; clarification stays in chat.
- For a new run with a visible table, accept or dismiss the browser confirmation `This starts a new Deep Research Run and replaces the table shown for the current run. The current run is kept on the server. Continue?`.

## Driving it with verify-deep-research

Preconditions:

- Instance healthy (`doctor` returns `ok: true`).
- Mock-provider instance launched with `--mock-provider` and scenario model `qwen-3.6-35b`.
- Evidence directory for this scenario.

- **Run the continuation journey.** Run:
  `node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive --run-dir <scratch-run-dir> --evidence <evidence-dir> --scenario continue-chat --model qwen-3.6-35b`
  The scenario first runs the standard mock flow (`clarify-schema` + `run-records`) to produce a completed 20-Record table, saves `continue-chat/old-run-before.json`, then drives each continuation path and captures artifacts under `continue-chat/`.
- **Add more records.** The scenario clicks `Continue chatting`, sends `Find 2 more unique coffee roasters`, waits for the auto-run to finish, and asserts the same run is `completed` with 22 Records, including `Extra Roaster 1` and `Extra Roaster 2`, and captures `after-more.png`/`after-more.txt` plus `after-more-run.json`.
- **Add enrichment field.** The scenario clicks `Continue chatting`, sends `Add founding year and enrich the existing rows`, waits for the finished results screen with a `founded` column, and asserts persisted `outputSchema.fields` include `founded`, row count remains 22 in the same order, matching identities receive `1998`/`2001`, and the unknown patch is never appended. It captures `after-enrich.png`/`after-enrich.txt` plus `after-enrich-run.json`.
- **Clarification stays in chat.** The scenario clicks `Continue chatting`, sends an ambiguous follow-up, waits for `Should I add more records`, and asserts no `/run` request starts and the persisted completed run stays at 22 Records. It captures `after-clarification.png`/`after-clarification.txt`.
- **Cancel new run.** The scenario clicks `Continue chatting`, sends `Do the same for Germany, start a new run`, dismisses the confirmation dialog, and asserts the old run stays at 22 completed Records while the empty draft is deleted with `DELETE 200` and a follow-up `GET` returns `404`. It captures `after-cancel.png`/`after-cancel.txt`.
- **Accept new run.** The scenario sends the same new-run follow-up, accepts the confirmation, waits for `Approve & start research`, and asserts the UI switched to a separate `schema_proposed` zero-Record draft run while the old run remains unchanged. It captures `after-new-run.png`/`after-new-run.txt` plus `accepted-new-run.json`.
- **Proof.** Exit code `0`, `scenario: "continue-chat", ok: true` in stdout and `<evidence-dir>/scenario-result.json`, plus the named screenshots/text/JSON artifacts under `<evidence-dir>/continue-chat/`. The scenario result records `oldRunId`, `newRunId`, record counts, dialog messages, discard response status/URL, and artifact paths.

## Gotchas

- `Continue chatting` only appears when a table is visible or a run failed; on an empty initial chat type the goal directly.
- The standard mock run returns 25 Records trimmed to the default target of 20; asking for 2 more continues from those 20 to a cumulative target of 22. Repeating after completion starts a new delta from the current row count.
- Enrichment never trims rows or overwrites nonblank values; it only fills blank non-identity fields for matching identities and ignores unknown or ambiguous identities.
- The new-run confirmation is a native `window.confirm`; the scenario attaches a Puppeteer dialog handler before clicking `Send` so the browser does not block.
- `--wait-text` matches case-insensitively; after enrichment the row count text is already present in the chat bar before auto-run finishes, so the scenario waits for `Push to enrichment` plus the `founded` column instead of relying on the count alone.
- The server creates a draft separate run while evaluating the new-run turn. Dismissing calls `DELETE /runs/<draft-id>`, which only deletes empty `clarifying`/`schema_proposed` drafts; assert the old visible run stays unchanged and the follow-up GET returns `404`.
- An accepted new run has zero Records and status `schema_proposed`, so its next message takes the initial Clarify/Propose path rather than continuation-mode parsing.
- A mock-provider proof does not validate live Search Provider behavior or paid-provider continuation quality.
