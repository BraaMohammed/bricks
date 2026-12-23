# Bricks verification map

This directory is the maintained source for verifying user-facing behavior of the Bricks web table UI (`/app`) and its local backend (`api/bricks-api`). Read this index before driving the app, then use the matching feature file.

## Baseline preconditions

- Start the backend from `api/bricks-api` on `http://localhost:3000` and the frontend on `http://127.0.0.1:8080`.
- Backend `.env.local` exists with the provider keys needed for the journey; `GET /api/provider-tools` reports the capability booleans.
- A disposable one-row CSV is created for Provider Mode journeys (the e2e helper creates it inside `EVIDENCE_DIR`).
- For live provider calls, get explicit approval for the credit budget first.
- Runner: `api/bricks-api/tests/e2e/provider-mode.e2e.mjs` with Puppeteer (`PUPPETEER_EXECUTABLE_PATH` when cached Chrome is absent).

## Driving conventions

- Prefer accessible labels/text and stable ids (`#provider-option`) over coordinates; wait for the Formula Editor sheet's slide-in animation before clicking tabs.
- Use `document.body.textContent` for waits because Tailwind uppercases rendered `innerText`.
- Read cell output from the cell element's `[title]` attribute (the visible text truncates).
- Never print or commit keys; capability checks return booleans only.

## Proof and skip reporting

- Capture the action (configured Provider Mode column) and resulting state (cell value + final screenshot) together.
- Include `result.json` with `capabilities`, `headers`, `cells`, and boolean `checks`.
- Report an unreachable path with the attempted selector/step and unmet precondition; do not claim live verification from mocked unit tests alone.

## Features

- [Provider Mode](./provider-mode.md) covers the four formula-editor actions: Find People, Find Email, Find Phone Number, Verify Email.
- [Provider tool gating](./provider-tool-gating.md) covers ability flags and the agent tool exposure contract.
- [Job sourcing routes](./job-sourcing-routes.md) covers `/api/jobs/discover`, `/api/jobs/company`, and `/api/jobs/job`, including approval-gated paid-source smoke runs.
