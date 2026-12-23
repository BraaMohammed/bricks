---
name: verify-bricks-api
description: Launch and drive Bricks (the Next.js API backend at api/bricks-api and the Vite table UI at /app) to verify API routes, Provider Mode columns, and capability-gated agent tools the way a user does. Use after edits to provider routes, Formula Editor modes, or the local backend; requires explicit approval before live provider calls because they can spend API credits.
---

# Verify Bricks API and Provider Mode

## Launch

Run two processes from the repo root (or current worktree):

1. Backend API (`http://localhost:3000`):
   ```powershell
   cd api/bricks-api
   cmd /c npx next dev -H 127.0.0.1 -p 3000
   ```
   `api/bricks-api/.env.local` must exist (copy from `.env.example` and add keys). `npm run dev` is the documented command, but if it fails with Turbopack's "Symlink api/bricks-api/node_modules is invalid, it points out of the filesystem root" when `node_modules` is linked from another checkout, use `npx next dev -H 127.0.0.1 -p 3000` (webpack) instead.

2. Frontend UI (`http://127.0.0.1:8080`):
   ```powershell
   # Reuse/link node_modules when the lockfile matches the original checkout;
   # run npm install only when dependencies or the lockfile changed/missing.
   cmd /c npm run dev -- --host 127.0.0.1 --port 8080
   ```
   Ready when `http://127.0.0.1:8080/app` returns 200.

## Doctor

Read-only checks before driving:

```powershell
curl.exe -s -H "Origin: http://localhost:8080" http://localhost:3000/api/provider-tools
curl.exe -s http://127.0.0.1:8080/app
```

- A disallowed origin must be refused: `curl.exe -s -o NUL -w "%{http_code}" -H "Origin: https://evil.example" http://localhost:3000/api/provider-tools` prints `403`.
- `GET /api/provider-tools` must return JSON booleans `{ "findPeople": ..., "findEmail": ..., "findPhone": ..., "verifyEmail": ... }`. No API keys should appear in this response.
- Check the backend process owns port 3000 and the Vite process owns 8080 before driving; do not drive a server you did not start when unsure whose instance it is.
- For live Provider Mode runs, confirm the route capability you are about to exercise is `true` (server `.env.local` has the key and the route flag is not `false`/`0`/`off`/`no`) and get explicit developer approval because live calls can spend provider credits (Icypeas email-search 1 credit/found, phone-search 20 credits/found, find-people 0.02 credit/result, email-verification 0.1 credit). Tomba is an optional last-resort fallback when both `TOMBA_API_KEY` and `TOMBA_SECRET_KEY` are set and may spend Tomba credits if Icypeas is unconfigured or fails.

## Drive

Deterministic backend tests (mocked provider HTTP, no network, fast):

```powershell
cd api/bricks-api
cmd /c npm test
```

Live browser verification of all four Provider Mode options (uploads a one-row CSV, configures each column through the Formula Editor UI, executes cells, asserts cell outputs; prints results and writes evidence):

```powershell
cd api/bricks-api
cmd /c node tests/e2e/provider-mode.e2e.mjs
```

- The script uses Puppeteer. If Puppeteer's bundled Chrome is missing on a machine, pass an installed browser explicitly, e.g.:
  ```powershell
  $env:PUPPETEER_EXECUTABLE_PATH = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
  ```
- Optional env: `UI_URL` (default `http://127.0.0.1:8080`), `API_URL` (default `http://localhost:3000`), `EVIDENCE_DIR`, `SKIP_ACTIONS` (comma-separated target column names, e.g. `Phone Result`, to skip expensive live actions when credit budget is low).
- The script polls the sheet animation before clicking Radix tabs/selects, opens a column header's settings button, selects the `Provider Mode` tab, chooses an action, fills template inputs (`{ColumnName}` tokens), saves the formula, then clicks the cell's play button and waits for the value in the cell `title` attribute. Use those same user paths for manual or new feature journeys. Available Columns is rendered directly under each mode's feature description card (at the top when the mode has no card), above its inputs.

## Evidence

- `tests/e2e/provider-mode.e2e.mjs` writes `result.json`, `provider-mode-input.csv`, per-action configured screenshots, and `provider-mode-final.png` (or `provider-mode-failure.png`) to `EVIDENCE_DIR`, default `%TEMP%\bricks-verify-provider-mode\<timestamp>`. Phone assertions require either `not found` or a phone-shaped value (digits/`+`), and the helper refuses to report PASS when `SKIP_ACTIONS` leaves zero executed checks.
- Proof must show the real browser flow and resulting cell values (Find Email normalized `email + verified|catch_all|risky|invalid|unknown`, phone or `not found`, normalized plain-text people lead lines, verify status), plus `GET /api/provider-tools` before the run. `SKIP_ACTIONS` skips expensive actions; the helper refuses to report PASS when no action executed. Do not log API keys or print `.env.local` contents.
- Backend tests also prove 400 validation, 503 disabled/unconfigured behavior, 200 `all_failed` service errors, capability false cases, and key redaction without live calls.

## Cleanup

- Stop only the API and Vite processes you started (kill the exact PID/background shell you launched; never kill by process name).
- The e2e helper removes nothing from `EVIDENCE_DIR`; evidence must survive cleanup. Delete only scratch files you created outside the evidence directory if needed.
- If a run fails, keep the failure screenshot + `result.json` and fix the cause instead of weakening the assertions.

## Features

See [features/README.md](./features/README.md) and:
- [features/provider-mode.md](./features/provider-mode.md)
- [features/provider-tool-gating.md](./features/provider-tool-gating.md)
- [features/job-sourcing-routes.md](./features/job-sourcing-routes.md)
