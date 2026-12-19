# Bricks verification map

This directory is the maintained source for verifying user-facing behavior of Bricks. Read this index before driving the UI, then use the matching feature file. `../SKILL.md` holds launch, doctor, scenario pass criteria, named evidence, and cleanup rules.

## Baseline preconditions

- Work from the worktree root; `node_modules` must be local same-drive copies (not cross-drive junctions) or Next dev fails to resolve modules. Launch the UI grid at `http://localhost:8080/app` (`/` is the marketing landing page) and the API at `http://localhost:3000` using the Launch commands in `../SKILL.md`, then pass the Doctor/browser-readiness checks.
- `api/bricks-api/.env.local` exists and configures `OPENCODE_GO_API_KEY` (check presence as a boolean only; never print its contents). `OPENAI_API_KEY`, `GROQ_API_KEY`, and `ANTHROPIC_API_KEY` are unset on this machine.
- Use a fresh, throwaway browser session named `verify-bricks`; never attach to a user profile or reuse someone else's dev server.
- Store evidence outside the repo under `$Evidence` as named in `../SKILL.md`. The one-row fixture is `$Evidence\sample.csv`.
- If a precondition is missing, report the failure and its reason; never weaken a journey.

## Driving conventions

- Prefer accessibility snapshots and visible text; re-snapshot after opening any dialog, sheet, Select, or switch (Radix renders portals).
- Icon-only header buttons (gear, ▶, trash) have no accessible names; hover the header and click the real element ref (`'@eN'` quoted so PowerShell does not splat it) matching the documented button order. Avoid the `eval --stdin` DOM-click fallback; it returned null and failed to open dialogs.
- In PowerShell, avoid double quotes inside `fill` arguments (they get stripped); use single-quoted JS strings and verify the textarea value before saving.
- Capture screenshot + snapshot + full cell text. Grid cells truncate visually; read full values through `Cell Details`.
- Direct API requests only support contract checks (provider status/model lists, writer response shape); they never replace a UI entry point.
- Tag every artifact with its scenario ID. Report unreachable paths with the attempted command and unmet precondition; never report a skipped entry point as verified.

## Features

- [Import a CSV and run a formula](./import-and-run-formula.md) — empty-home upload, add column, open/save editor, execute on a row.
- [AI Writer Agent](./ai-writer-agent.md) — Writer/Roleplay configuration, reviewer prompt toggle, overrides, reviewer loop feedback, legacy `runAIAgents` formulas, offline error.
- [Provider status and model routes](./provider-models.md) — provider status, live OpenCode Go models, missing-key JSON error, UI static-catalog fallback.
