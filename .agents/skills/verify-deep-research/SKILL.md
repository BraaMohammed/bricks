---
name: verify-deep-research
description: Drive Bricks' AI Deep Researcher (React/Vite UI at /deep-research plus the Next.js backend API) in a real browser, capture named proof artifacts, and tear down only the processes and local PGlite state that the run created. Use after any edit to the Deep Research UI, chat/run SSE routes, workflow/provider loop, persistence, or Search Sub-Agent tools.
---

# Verify AI Deep Researcher

Harness: `node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs`.

The helper launches an isolated API (Next.js dev, port `3107`), UI (Vite dev, port `8117`), and optionally a deterministic loopback OpenAI-compatible provider (port `3199`) standing in for the Ollama boundary (`OLLAMA_BASE_URL`) when no paid/free provider keys are available. It uses a fresh local PGlite directory, drives Microsoft Edge/Chrome with Puppeteer from `api/bricks-api/node_modules`, writes named screenshots/text/JSON artifacts to an evidence directory, and tears down by recorded PID tree only.

Run commands from the repo root. Use POSIX shell or PowerShell equivalents for env vars; every CLI flag below is literal.

## Launch

Preconditions:

- Dependencies are installed (`npm ci` at repo root and in `api/bricks-api`).
- `api/bricks-api/.pglite-data` does not exist, or pass `--reuse-data` (cleanup then leaves existing data alone).
- Isolated ports `3107`, `8117`, `55432` (PGlite socket), and `3199` (mock provider) are free. Port collisions fail loudly.
- Only one instance may run per checkout because PGlite's data directory path is fixed to `api/bricks-api/.pglite-data`.

Keyless deterministic launch (mock provider boundary, no paid calls):

```bash
node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs launch \
  --run-dir <scratch-run-dir> \
  --api-port 3107 --ui-port 8117 --data-port 55432 \
  --mock-provider --mock-port 3199
```

Run Launch as a **background task or in its own terminal** and keep it running until Cleanup. It prints `{ "ok": true, "command": "launch", "instance": ... }`, writes `<scratch-run-dir>/instance.json`, then stays alive as a supervisor. API is ready when `GET http://127.0.0.1:3107/api/ai/v1/models` returns HTTP 200 with a JSON `data` array; UI is ready when `GET http://127.0.0.1:8117/deep-research` returns the app shell (`id="root"`).

Real provider launch (when `api/bricks-api/.env.local` or environment has provider keys):

```bash
node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs launch \
  --run-dir <scratch-run-dir> --api-port 3107 --ui-port 8117 --data-port 55432
```

The helper never reads or prints secret values; it only inherits the process environment. With real providers, the default Research model `deepseek-v4.1-flash` works if a provider serves it; otherwise pass `--model <canonical-model-id>` to `drive` (a model shown in the UI selector).

Teardown (kills only the recorded API/UI/mock PID trees, removes `.pglite-data` only if this launch created it, removes scratch run dir):

```bash
node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs stop \
  --run-dir <scratch-run-dir>
```

The background launch supervisor exits once all recorded children are gone.

## Doctor

One read-only check that answers "is this instance worth driving?". Run it before every Drive:

```bash
node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs doctor \
  --run-dir <scratch-run-dir>
```

It checks: recorded PIDs alive (API/UI/mock), API `/api/ai/v1/models` returns JSON with `data` array (empty is valid when no keys), `/api/deep-research/providers` returns a JSON array (3 statuses), UI `/deep-research` serves the shell, mock `/health` when applicable, and each listening port's owner PID is inside the launched process tree. It prints `{ "ok": true|false, "checks": [...] }` and exits non-zero on failure. It never mutates data.

## Drive

Drive one mapped feature at a time from the feature map (`features/README.md`). Each scenario launches a fresh headless Edge/Chrome, seeds `backend_api_url` to the launched API URL and (when `--model` is provided) `deep_research_model` via the app's own localStorage keys, drives the real DOM, and writes evidence.

Keyless mock-provider commands require `--model qwen-3.6-35b` because the loopback mock exposes the Ollama mapping for that model:

```bash
node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive \
  --run-dir <scratch-run-dir> --evidence <evidence-dir> \
  --scenario clarify-schema --model qwen-3.6-35b

node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive \
  --run-dir <scratch-run-dir> --evidence <evidence-dir> \
  --scenario run-records --model qwen-3.6-35b

node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive \
  --run-dir <scratch-run-dir> --evidence <evidence-dir> \
  --scenario continue-chat --model qwen-3.6-35b

node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive \
  --run-dir <scratch-run-dir> --evidence <evidence-dir> \
  --scenario push-to-enrichment --model qwen-3.6-35b

node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive \
  --run-dir <scratch-run-dir> --evidence <evidence-dir> \
  --scenario provider-model --model qwen-3.6-35b
```

Each command prints `{ "command": "drive", "scenario": ..., "ok": true, ... }` on success and exits non-zero with `failure.png`, `failure.txt`, and `scenario-error.json` in the evidence directory on failure. Driving always runs Doctor first and fails closed if the instance is not healthy.

Browser binary: uses `VERIFY_BROWSER_PATH`, then `PUPPETEER_BROWSER_PATH`, then standard Windows/macOS/Linux Edge/Chrome installation paths, then Puppeteer's cached binary. Puppeteer loads from `api/bricks-api/node_modules`; the helper stubs yargs' extensionless CJS re-export in the require cache because Node 26 rejects it while Puppeteer's transitive `@puppeteer/browsers` CLI module evaluates.

## Evidence

Every artifact is durable in the `--evidence <dir>` directory you choose; keep it outside the scratch run dir (for example under an external temporary verification directory). Cleanup never deletes evidence.

Proof standards:

- Exercise real user paths through the browser DOM and the real Bricks API/Mastra workflow/PGlite persistence/SSE stream. Only external LLM provider calls are replaced when `--mock-provider` is used, at the existing `OLLAMA_BASE_URL` production boundary. Never claim live provider behavior or live search quality from a mock run; record `mockProvider: true` from `scenario-result.json` in your report.
- Capture the action and the resulting state, not only the final screen. Each scenario writes screenshots (`.png`) and page text snapshots (`.txt`) named by step plus `scenario-result.json` with actions and assertions.
- `run-records` and `push-to-enrichment` compare the browser table/grid row count against persisted `GET /api/deep-research/runs/<runId>` records and against the final `table_records_progress` SSE event. With the mock provider, 25 sub-agent records must trim to the default target of 20 in the table, persistence, final progress event, and enrichment grid; the results screen must not show "25 total" or "25 rows".
- `run-records` writes `03-run-events.txt` / `03-run-events.json`, `03-run-detail.json`, `03-results.png` / `.txt`, plus `01-schema-proposal` and `02-researching` artifacts. `clarify-schema` writes `00-start`, `01-schema-proposal`, `02-schema-samples`. `continue-chat` writes `continue-chat/after-more`, `after-enrich`, `after-clarification`, `after-cancel`, `after-new-run` plus persisted run JSONs under `continue-chat/old-run-before.json`, `after-more-run.json`, `after-enrich-run.json`, and `accepted-new-run.json`; it verifies more_records appends only unique Records (20→22), additive enrichment fills only matching rows while preserving row count/order, clarification does not auto-run or mutate the completed run, dismissing a new-run confirmation deletes the draft with `DELETE 200` while old run/chat stay intact, and accepting switches to a zero-Record draft proposal. `push-to-enrichment` writes `04-enrichment-grid`. `provider-model` writes `01-provider-menu`, `02-model-menu`. `stop-run` writes `03-stopped.png`/`.txt` and `03-run-detail.json` with backend status `failed`.
- Report the scenario, runId, mockProvider flag, artifact paths, and any `consoleErrors` recorded in `scenario-result.json`. A `net::ERR_CONNECTION_REFUSED` console entry from an optional local Ollama probe is unrelated when `mockProvider` is true and the flow assertions pass.

## Cleanup

Run `stop --run-dir <scratch-run-dir>` after every proof attempt, including failed attempts. Safety guards reject `--run-dir` outside the approved temp scratch root (including `.` or repository paths), validate recorded `runDir`/`dataDir` against expected temp metadata, and verify live recorded PIDs belong to the launched run before killing. `stop` kills only the recorded owned PID trees via `taskkill /PID <pid> /T /F` on Windows (process-group TERM elsewhere); never kill by process name. It deletes `api/bricks-api/.pglite-data` only when `createdByRun` was true (never repo/worktree roots), then removes the scratch run directory (including the temporary browser profile). Evidence survives cleanup; confirm the evidence directory still exists after `stop`.

## Helpers

- `helpers/verify-deep-research.mjs` — thin control CLI dispatcher (`launch`, `doctor`, `drive`, `stop`). Invoke only through `node` with the flags shown above. `--help` prints the summary.
- `helpers/cli.mjs` — flag parsing and usage text.
- `helpers/runtime.mjs` — shared paths/constants, waits, port/process inspection, instance reading, and cleanup primitives.
- `helpers/launch.mjs` — isolated API/UI/mock launch + supervisor.
- `helpers/doctor.mjs` — read-only health/probe report.
- `helpers/teardown.mjs` — `stop` cleanup of recorded PIDs and scratch state.
- `helpers/drive.mjs` — Puppeteer setup, network/console capture, scenario dispatch, failure artifacts.
- `helpers/scenarios/common.mjs` — shared browser interactions, SSE capture parsing, mock-run flow.
- `helpers/scenarios/{clarify-schema,run-records,continue-chat,push-to-enrichment,provider-model,stop-run}.mjs` — one fail-closed journey per mapped feature; `scenarios/index.mjs` is the scenario registry.
- `helpers/helpers.test.mjs` — offline safety tests for scratch-root guards, bounded service log tails captured before cleanup, instance metadata validation, and helper asset paths; wired into the root `test:deep-research` check.
- `helpers/mock-ollama-server.mjs` — loopback OpenAI-compatible provider started by `launch --mock-provider`; serves `qwen-3.6-35b`, emits deterministic Orchestrator proposals, continuation modes (more/enrich/new-run/clarification), a Search Sub-Agent `save_records` tool call with 25 records trimmed to 20 by the default target (continuation adds 2 unique records and fills enrichment), and a Coverage Reviewer `sufficient` JSON reply. It exposes only `/health`, `/v1/models`, and `/v1/chat/completions`.
