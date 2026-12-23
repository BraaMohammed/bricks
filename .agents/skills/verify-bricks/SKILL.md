---
name: verify-bricks
description: "End-to-end verification for Bricks: launch the local Vite UI (grid at http://localhost:8080/app) with the local Next.js API (http://localhost:3000), drive the AI Writer Agent flow in a real browser with agent-browser, and prove writer/reviewer iterations, overrides, reviewer settings, legacy formula compatibility, offline errors, provider status/model routes, and static gates. Use after editing Bricks or before any handoff or PR."
---

# verify-bricks

Bricks is a local-first spreadsheet for lead enrichment. The Vite/React UI (grid at `/app`; `/` is the marketing landing page) edits and runs column formulas; the Next.js API (`api/bricks-api`, port 3000) executes AI work server-side. Treat the browser UI as the primary surface and API responses/server logs as supporting evidence. Never drive an instance you did not start.

## When to use

- Any change to the Formula Editor, AI Writer Agent mode, `src/lib/aiAgents.ts`, `runAIAgents`, provider/model selectors, or backend AI routes.
- As the committed verification run required by `AGENTS.md` before handoff/PR. Run this skill after every edit; a run that skips the browser flow is not verified.

## Prerequisites and setup

- Node 18+ and npm. `node_modules` must be local on the worktree drive for Next dev. Do not use cross-drive junctions (e.g. C: worktree → D: original checkout): they crash `api/bricks-api` `npm run dev` with Turbopack/webpack resolving errors. When lockfiles match, copy `node_modules` locally (e.g. `robocopy` from the original checkout into the worktree and `api/bricks-api`, leaving the original checkout untouched), or run `npm install` in the repo root and `api/bricks-api`.
- `api/bricks-api/.env.local` is gitignored and required. Fresh worktrees copy it from the original checkout. Never print, cat, echo, or commit it or any key; capture presence booleans only.
- On this machine `OPENCODE_GO_API_KEY` is configured; `OPENAI_API_KEY`, `GROQ_API_KEY`, and `ANTHROPIC_API_KEY` are not. Live generation therefore uses provider **OpenCode Go** (`opencode-go`) and model **`opencode-go/deepseek-v4.1-flash`** (UI: provider `OpenCode Go (Cloud)`, model `DeepSeek V4.1 Flash`). OpenAI/Groq/Anthropic live generation is `needs-validation`, never reported as verified.
- Key-presence check (prints only `True`): `(Select-String -Path api/bricks-api/.env.local -Pattern '^OPENCODE_GO_API_KEY=\S' -Quiet)`.
- From the repo root, create an out-of-repo evidence folder and use a dedicated browser session:
  ```powershell
  $Root = (Get-Location).Path
  $Evidence = Join-Path $env:TEMP "opencode\verify-bricks\$(Get-Date -Format 'yyyyMMdd-HHmmss')"
  New-Item -ItemType Directory -Force -Path $Evidence, "$Evidence\logs", "$Evidence\screens", "$Evidence\api" | Out-Null
  ```
  Named evidence below lives under `$Evidence` and survives cleanup.

## Launch

Start both dev servers (PowerShell; bash equivalent: `npm run dev > log 2>&1 & echo $!`), redirect logs, and record PIDs:
```powershell
$Ui = Start-Process npm.cmd -ArgumentList 'run','dev' -WorkingDirectory $Root -PassThru -WindowStyle Hidden -RedirectStandardOutput "$Evidence\logs\ui.out.log" -RedirectStandardError "$Evidence\logs\ui.err.log"
$Api = Start-Process npm.cmd -ArgumentList 'run','dev' -WorkingDirectory "$Root\api\bricks-api" -PassThru -WindowStyle Hidden -RedirectStandardOutput "$Evidence\logs\api.out.log" -RedirectStandardError "$Evidence\logs\api.err.log"
"$($Ui.Id) $($Api.Id)" | Set-Content "$Evidence\pids.txt"
```
- Ready means usable: `curl.exe -sS -H "Origin: http://localhost:8080" http://localhost:3000/api/ai/v1/models` returns JSON with `"object":"list"` and a `data` array (may be empty), and `curl.exe -sS -o NUL -w "%{http_code}" http://localhost:8080/app` returns `200`. Next compiles routes on first hit; allow 30–60s and retry. If startup fails, read `$Evidence\logs\*.err.log` (redact secrets), check `node_modules` are local same-drive copies (not cross-drive junctions), and fix launch before driving.
- Teardown: `taskkill /PID $Ui.Id /T /F` and `taskkill /PID $Api.Id /T /F` (only your recorded PIDs; never kill by process name). Confirm ports 3000 and 8080 no longer listen.

## Doctor

Run this read-only check first whenever anything looks off; fix launch rather than testing against someone else's server:
- `curl.exe -sS -H "Origin: http://localhost:8080" http://localhost:3000/api/ai/providers/status` returns JSON `{ "providers": { "<id>": { "configured": bool, "envVar": "..." } } }`; OpenCode Go is configured, OpenAI/Groq/Anthropic are not.
- `curl.exe -sS -H "Origin: http://localhost:8080" http://localhost:3000/api/ai/providers/opencode-go/models` returns 200 with a model list (the UI hook may also call `/api/ai/opencode-go/models`).
- Browser readiness: `agent-browser --session verify-bricks open http://localhost:8080/app` then `snapshot -i` returns a snapshot showing `Drop your CSV` (fresh session) or the grid. `agent-browser doctor --offline --quick` hung >45s with no output on this machine; skip it, or wrap it in a timeout (`timeout` / PowerShell job timeout) if ever tried.

## Drive with agent-browser

Use one isolated session `verify-bricks` so no user localStorage/IndexedDB is touched. Re-snapshot after every page change; Radix dialogs, sheets, switches, and Selects render portals, so click then re-snapshot. Save UI proof with `screenshot` and `snapshot -i`.

PowerShell quirks:
- Always quote agent-browser element refs (`click '@e3'`, `fill '@e5' 'Outreach'`). Bare `@e3` is splatted away by PowerShell and becomes a broken argument.
- Avoid double quotes inside `fill` arguments: PowerShell strips them. A legacy formula filled with `"` became invalid JS. Use single-quoted JS strings, a single-quoted here-string, or `eval --stdin` where appropriate, then verify the textarea value before saving.
- Prefer clicking real element refs (`click '@eN'`) over the `eval --stdin` DOM-click fallback; the fallback returned `null` and did not open the dialog in verification. If a DOM fallback is unavoidable, re-snapshot to confirm a dialog actually opened.

1. Seed data: write `$Evidence\sample.csv` (verification fixture), then open the empty grid page and upload it:
   ```csv
   FirstName,Role,Company,Notes
   Maya,Head of Sales,Northwind Logistics,"Hiring 5 SDRs in Q3; still researches leads by hand. Offer: Bricks, a local spreadsheet that enriches 500 lead rows per column with AI. Proof: Meridian Logistics cut lead research from 20 minutes to 2 minutes per lead."
   ```
   `agent-browser --session verify-bricks open http://localhost:8080/app` → `snapshot -i` shows `Drop your CSV` → `upload 'input[type=file]' "$Evidence\sample.csv"` → `wait --text "YOUR GRID"` (the rendered heading is uppercase; `"Your grid"` timed out). If a table is already loaded, do not clear user data; use a fresh session.
2. Add an output column: click `Add column` (toolbar), fill the `Enter column name...` input with `Outreach`, click `Add Column`. Adding a column auto-opens the formula editor for that column.
3. If the formula editor did not auto-open, hover the `Outreach` header (`find text "Outreach" hover`), then click the gear button in that `th` (second button: sort is first, gear second, ▶ third, trash fourth). Icon-only buttons have no accessible name; click the real snapshot ref for the button (`click '@eN'`) rather than the unreliable `eval --stdin` DOM fallback.
   The sheet titled `Edit Formula: Outreach` opens. (Once a formula exists, clicking the cell opens `Cell Details`, which also has `Edit Formula`.)
4. Select the `AI Writer Agent` tab. Defaults: cards `Writer Agent` and `Roleplay Agent`, switch `Enable Roleplay Agent` on, `Max Iterations` slider visible, switch `Add reviewer prompt` off, and `Lead Profile & Instructions` textarea hidden.
5. Configure both agents: in each card open the `AI Provider` combobox showing `OpenAI (Cloud)` and pick `OpenCode Go (Cloud)`; confirm each `AI Model` dropdown shows `DeepSeek V4.1 Flash` (select it if not). The amber `Backend isn't configured for this provider yet` hint must disappear.
6. Fill the Writer Agent `Custom Instructions & Context` textarea with the scenario prompt below. Optional reviewer prompt goes in `Lead Profile & Instructions` only after turning on `Add reviewer prompt`.
7. Save: click `Save Formula` in the sheet footer. The sheet closes, toast `Formula Saved` appears, and the header shows the `f(x)` badge.
8. Run: hover the `Outreach` header and click its ▶ button ref (third button in that `th`) → dialog `Execute Formula` → default `All Rows` → click `Execute`. Wait until `running…` clears and toast `Formula Executed` appears. To read the full cell, click it; `Cell Details` shows the complete `Content` (grid cells truncate at 200px). For single-cell re-runs, use `Cell Details` → `Run Formula`.
9. Capture backend evidence: after each run copy the API log slice and grep it, e.g. `Select-String -Path "$Evidence\logs\api.*.log" -Pattern 'writer-agent|iteration|approved|feedback|roleplay'`, into that scenario's named log file. Never copy `.env.local`.

Direct API checks (supporting contract evidence only; never a substitute for UI scenarios 1–4):
- `GET /api/ai/providers/status` and `GET /api/ai/providers/opencode-go/models` (save raw JSON under `$Evidence\api`).
- `POST /api/ai/writer-agent/run` with JSON body `{ "config": <AgentConfig>, "row": <row object> }`; expect 200 JSON `{ "message": string, "approved": boolean, "iterations": integer }`. `AgentConfig` fields: `creatorProvider`, `roleplayProvider`, `messageCreatorModel`, `leadRoleplayModel`, `messageCreatorInstructions`, `leadRoleplayInstructions`, `maxIterations`, plus optional `roleplayEnabled`, `roleplayPromptEnabled` (legacy `messageCreatorThinking`/`leadRoleplayThinking` fields are tolerated and ignored).

## Scenarios and pass criteria

Capture named evidence for every scenario; details in `features/ai-writer-agent.md`. Wait for each run to finish before starting the next.

1. **Minimal prompt** — Writer prompt: `write an outreach email to {FirstName} at {Company} about our offer. Only use these facts: {Role}; {Notes}`. Roleplay Agent on, `Add reviewer prompt` off. Evidence: `screens/01-minimal-cell.png`, `01-minimal-message.txt` (full cell text), `01-minimal-log.txt`, optional `api/01-minimal-response.json`. PASS: usable outreach copy appears in the `Outreach` cell; logs/response show `iterations` ≥ 1, `iterations` ≤ `maxIterations`, and `approved` true or max iterations reached. Copy has a clear CTA, no generic opener like "hope this finds you well", no long paragraphs, no invented facts or fake personalization (all names/metrics/proof trace to row data), no overpromising/guarantees, one calibrated proof, and default style (lowercase, no end-line punctuation) unless the user overrode it.
2. **Explicit override** — Writer prompt: `Use a formal tone with proper punctuation and capitalization. Write a 250-word email to {FirstName} at {Company} about our offer. Only use these facts: {Role}; {Notes}`. Evidence: `screens/02-override-cell.png`, `02-override-message.txt`, `02-override-log.txt`. PASS: capitalization, end punctuation, and formal tone follow the explicit instruction; length is about 250 words (accept 200–300); other criteria (accurate single proof, clear CTA, no invented facts/overpromising/generic opener) still hold.
3. **Roleplay Agent disabled** — Turn off `Enable Roleplay Agent`. Evidence: `screens/03-roleplay-off-ui.png` + snapshot showing the `Roleplay Agent` card, `Add reviewer prompt`, and `Max Iterations` slider/card are all absent; save and run. Evidence: `03-roleplay-off-message.txt`, `03-roleplay-off-log.txt`, optional `api/03-roleplay-off-response.json`. PASS: message appears in cell; logs show one writer pass and no reviewer/roleplay call; `iterations` is 1.
4. **Reviewer rubric and all-round feedback** — First verify the `Add reviewer prompt` toggle: default off hides the `Lead Profile & Instructions` textarea (`screens/04-reviewer-prompt-hidden.png`); turning it on reveals it; turning it off hides it again. Then leave it on and give a strict rubric, e.g. `You are a strict Head of Sales. Reject (approved=false) any draft without a specific proof fact from the lead notes and a single clear call to action. Give one sentence of feedback each round; approve only when both are present.` Use weak Writer prompt `write an outreach email to {FirstName} about our offer` (no `{Notes}`) and set `Max Iterations` to 3 (focus slider, press ArrowLeft twice; confirm counter reads 3). Evidence: `04-reviewer-toggle-on.png`, `04-reviewer-log.txt` (all rounds), `04-feedback-evidence.txt` (log lines or backend request prompt showing prior-round feedback), `04-final-message.txt`, optional `api/04-response.json`. PASS: at least one rejection (approved=false, score/feedback) before approval or max iterations; for iteration 2+, writer request/prompt evidence includes feedback from every previous round (1…n-1), not only the latest; final message improves over the rejected draft or the loop stops at `iterations` = `maxIterations` with the last message returned in the cell. If no rejection occurs, tighten the reviewer prompt (e.g. "Reject the first draft") and rerun; never drop the all-round feedback check.
5. **Legacy `runAIAgents` regression and backend offline** — Add column `LegacyOutreach` (its editor auto-opens), stay in `Code Mode`, and paste this legacy-shape formula (no `roleplayEnabled`/`roleplayPromptEnabled`; single-quoted JS strings avoid PowerShell stripping double quotes) into the `JavaScript Formula` textarea. Verify the textarea value matches before clicking `Save Formula`, then run it:
   ```js
   // @provider: opencode-go
   // @model: opencode-go/deepseek-v4.1-flash
   // AI Copy Agents Formula
   const config = {'creatorProvider':'opencode-go','roleplayProvider':'opencode-go','messageCreatorModel':'opencode-go/deepseek-v4.1-flash','leadRoleplayModel':'opencode-go/deepseek-v4.1-flash','messageCreatorInstructions':'write an outreach email to {FirstName} at {Company} about our offer. Only use these facts: {Role}; {Notes}','leadRoleplayInstructions':'','maxIterations':2};
   return await runAIAgents(config, row);
   ```
   Evidence: `05-legacy-message.txt`, `05-legacy-log.txt`, `screens/05-legacy-cell.png`. PASS: message is generated through the backend (server log shows the writer-agent run). Then stop only the API process tree, confirm `GET /api/ai/v1/models` refuses connections, re-run the cell/column, and capture `screens/05-offline-cell.png` + `05-offline-message.txt`; PASS: cell shows a readable `Error: ...` message (no blank cell, hang, or page crash) and the UI stays usable. Restart the API with the Launch command and record its new PID.
6. **Static gates** — From repo root run `npm run lint` and `npm run build`; save complete stdout/stderr and exit codes to `06-lint.log` and `06-build.log` (build can take minutes). PASS: `npm run build` exits 0, and `npm run lint` introduces no new errors beyond the known pre-existing baseline debt (untouched `api/bricks-api/scripts/repro/*.ts` and unchanged source errors; lint itself exits non-zero on that baseline). Compare lint output against baseline debt rather than requiring clean lint, record exact output and whether this change introduced any new lint debt, and never edit app code here to force a pass.
7. **Provider status and model-route fallback** — Save `api/07-provider-status.json` (shows OpenCode Go configured; OpenAI/Groq/Anthropic unconfigured). Live route: `curl.exe -sS -H "Origin: http://localhost:8080" -w "%{http_code}" http://localhost:3000/api/ai/providers/opencode-go/models -o "$Evidence\api\07-opencode-go-models.json"` returns 200 and lists `deepseek-v4.1-flash`. Unconfigured route: `curl.exe -sS -H "Origin: http://localhost:8080" -w "%{http_code}" http://localhost:3000/api/ai/providers/openai/models -o "$Evidence\api\07-openai-models.json"` returns non-2xx JSON whose error message names `OPENAI_API_KEY`. UI fallback: in `AI Writer Agent`, set one card's provider to `OpenAI (Cloud)`; the amber hint names `OPENAI_API_KEY`, opening `AI Model` still lists the static catalog (e.g. `GPT-6.3 Astra (Flagship)`), and `agent-browser --session verify-bricks errors` is empty (`screens/07-ui-model-fallback.png`). Then restore OpenCode Go. PASS: all three hold; record OpenAI/Groq/Anthropic live generation as `needs-validation` (keys unset), not verified.

## Evidence

- Store every named artifact under `$Evidence` (never inside the repo). Write `$Evidence\summary.md`: per scenario `PASS`, `FAIL`, or `needs-validation`, artifact paths, exact commands, and any pre-existing caveats.
- Proof standard: exercise the real user path in the browser and capture the action plus resulting state (screenshot + snapshot + full cell text + backend log/response). Side effects (cell updated, backend route hit, iterations) must be observable alongside the UI. Only external provider/model-list failures may be simulated, and only where a production boundary already isolates them; on this machine the unconfigured-OpenAI route gives a real fallback test without mocking.
- Never weaken a journey to make it pass: if a criterion fails (style, tone, feedback visibility, offline error, exit code), record the failure and exact output. If a step is blocked by missing keys or unavailable route, report `needs-validation` or `FAIL`, never PASS. Never expose secrets in artifacts.

## Cleanup

- Keep `$Evidence` intact. Stop both dev servers via `taskkill /PID <recorded-pid> /T /F` and verify ports 3000/8080 are free; close the browser with `agent-browser --session verify-bricks close`.
- After stopping the servers, remove untracked/generated build artifacts the dev servers produced (e.g. `.next`, Vite cache) only if they are untracked and safe to delete; confirm `git status` shows no changes except the intended app edits.
- Because `verify-bricks` is a throwaway session, closing it removes its test table, rows, formulas, and saved tables. If you used a saved table, delete only `verify-bricks*` entries; never clear pre-existing user data. Remove downloaded exports, but retain `$Evidence\sample.csv` and all proof files.

## Helpers

No helper scripts are shipped; every command above is literal PowerShell or agent-browser CLI. If a command fails on your shell, adapt only the shell syntax (quoting/process launch), not the user journey or pass criteria.
