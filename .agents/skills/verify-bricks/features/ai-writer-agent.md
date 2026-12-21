# AI Writer Agent

The `AI Writer Agent` formula mode turns row data and writer instructions into an outreach message, optionally pressure-testing drafts through a `Roleplay Agent` reviewer loop, then saves a formula that runs through the backend.

## Sub-features

- `writer-mode` opens `AI Writer Agent` with `Writer Agent` and `Roleplay Agent` cards.
- `roleplay-toggle` (`Enable Roleplay Agent`) shows/hides the reviewer card and `Max Iterations` slider; off yields a single writer pass.
- `reviewer-prompt-toggle` (`Add reviewer prompt`) shows/hides the `Lead Profile & Instructions` textarea (hidden by default).
- `writer-loop` runs writer/reviewer iterations with all-round feedback until approval or max iterations.
- `override-instructions` applies explicit tone/length/capitalization/punctuation instructions while keeping other safeguards.
- `legacy-runAIAgents` executes old formulas containing `runAIAgents(config, row)` through the backend.
- `offline-error` surfaces a readable `Error: ...` cell value when the backend is stopped.

## How to get to it (user POV)

- Import a table, add a column, open `Edit Formula: <column>` from the header gear, and choose the `AI Writer Agent` tab.
- Pick providers/models in the `Writer Agent` card and (when enabled) `Roleplay Agent` card, write `Custom Instructions & Context`, optionally set `Max Iterations`, and click `Save Formula`.
- Run the column ▶ → `Execute` or open a cell's `Cell Details` → `Run Formula`.

## Driving it with agent-browser

Preconditions:

- Startup and Doctor/browser-readiness checks pass; `$Evidence\sample.csv` is loaded into a fresh `verify-bricks` session (grid at `http://localhost:8080/app`); column `Outreach` exists and its formula editor is open on the `AI Writer Agent` tab (adding a column auto-opens its editor).
- Both cards configured to provider `OpenCode Go (Cloud)` and model `DeepSeek V4.1 Flash`; the amber provider hint is gone.
- Reviewer prompt cases: `Add reviewer prompt` is off unless the case says to enable it.

- **Writer prompt (minimal).** Fill `Custom Instructions & Context` with `write an outreach email to {FirstName} at {Company} about our offer. Only use these facts: {Role}; {Notes}`; click `Save Formula`; run ▶ → `Execute`; click the cell. `Cell Details` shows the full message; toast `Formula Saved` and `Formula Executed` were seen. Evidence: `01-minimal-*`.
- **Writer prompt (override).** Replace instructions with `Use a formal tone with proper punctuation and capitalization. Write a 250-word email to {FirstName} at {Company} about our offer. Only use these facts: {Role}; {Notes}`; save and re-run. Output is formal, capitalized, punctuated, and about 250 words. Evidence: `02-override-*`.
- **Disable Roleplay Agent.** Toggle `Enable Roleplay Agent` off. The `Roleplay Agent` card and `Max Iterations` slider disappear. Save and run: cell fills after one writer pass; server log shows no reviewer call and response `iterations` = 1. Evidence: `03-roleplay-off-*`.
- **Reviewer prompt toggle + rubric.** With Roleplay on, confirm `Lead Profile & Instructions` is absent while `Add reviewer prompt` is off; turn the switch on → textarea appears; turn off → hidden again. Turn on, enter a strict rubric such as `You are a strict Head of Sales. Reject (approved=false) any draft without a specific proof fact from the lead notes and a single clear call to action. Give one sentence of feedback each round; approve only when both are present.` Set `Max Iterations` to 3 (focus slider, press ArrowLeft twice; counter shows 3). Set weak Writer prompt `write an outreach email to {FirstName} about our offer`, save, run. Server log shows rejection(s); iteration 2+ writer prompt evidence includes feedback from all previous rounds; final message improves or loop stops at `iterations` = 3 with last message in cell. Evidence: `04-reviewer-*`, `04-feedback-*`.
- **Legacy formula.** Add column `LegacyOutreach` (editor auto-opens), open `Code Mode`, and paste the legacy `runAIAgents` formula from `../SKILL.md` (no `roleplayEnabled` key, provider `opencode-go`, single-quoted JS strings so PowerShell does not strip double quotes). Verify the textarea value before `Save Formula`, then run. Cell fills via backend. Then stop only the API process tree, re-run the cell/column: cell shows `Error: ...`, UI stays usable; restart API. Evidence: `05-legacy-*`, `05-offline-*`.

## Gotchas

- Default provider is `OpenAI (Cloud)`; without `OPENAI_API_KEY` the amber hint appears and live generation cannot run. Switch both cards to OpenCode Go and `DeepSeek V4.1 Flash`.
- The `Roleplay Agent` card, `Add reviewer prompt` switch, and `Max Iterations` card only exist while `Enable Roleplay Agent` is on; the reviewer textarea additionally requires `Add reviewer prompt`.
- Do not confuse the unused `Save AI Writer Agent` footer component with the visible editor's `Save Formula` button.
- If the reviewer approves the first draft too easily, use a stricter reviewer prompt or weaker writer prompt; never skip the all-round-feedback check.
- `runAIAgents` direct API calls are supporting evidence only; the proof for scenarios 1–5 must come from the browser cell and backend log.
- PowerShell: quote element refs (`'@eN'`) and avoid double quotes inside `fill` arguments (they get stripped, producing invalid JS); prefer real ref clicks over the `eval --stdin` DOM fallback, and verify the formula textarea value after filling.
