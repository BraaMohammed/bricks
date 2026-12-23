# Provider Mode

Provider Mode is the eighth Formula Editor tab. It lets a column call a configured server-side provider waterfall route row by row without an LLM: Find People, Find Email, Find Phone Number, or Verify Email. Cells receive normalized strings (Find Email `email + verified|catch_all|risky|invalid|unknown` candidates joined by `, `, phones joined by `, `, verification status, normalized plain-text people lead lines, or `not found`); failures write `ERROR: <reason>`.

## Sub-features

- `PM-find-email`: finds professional email candidates from first name / last name / domain-or-company templates; each candidate adds a normalized `status` across providers.
- `PM-find-phone`: finds phone numbers from a single email-or-profile-URL template (auto-detected by `@`).
- `PM-find-people`: runs a people query from Job title, Company, Company domain (`currentCompanyWebsite`), Company LinkedIn / ID (`currentCompanyId`), Location, Keyword, and/or Advanced Query JSON; always requests one result (`size: 1`) and writes normalized plain-text lines (`Name — Headline`, `Company: Name (website)`, `Location: ...`, `LinkedIn: ...`), never JSON.
- `PM-verify-email`: verifies an email template and writes `valid`/`invalid`/`catch_all`/`service_error`.
- `PM-capability-warning`: the editor shows Available/Unavailable from `GET /api/provider-tools` and warns when the selected action has no configured provider or is disabled.
- Available Columns sits directly under each mode's feature description card (at the top when a mode has no feature card), above its inputs; Agent Mode, Email Finder, Provider Mode, and Puppeteer Mode all use the shared `ColumnBadges` component.

## How to get to it (user POV)

1. Open `http://127.0.0.1:8080/app`.
2. Upload a CSV with the columns you will use as placeholders and target columns for results.
3. Hover a target column header and click its settings (gear) button; the `Edit Formula: <column>` sheet opens.
4. Click the **Provider Mode** tab, choose an action in the **Provider action** select, fill template fields with `{ColumnName}` tokens (or static values), and click **Save Formula**.
5. Hover a cell in that column and click its play button to execute that row's formula.

## Driving it with Puppeteer

Preconditions: backend + frontend running, `GET /api/provider-tools` returns the capability true for the actions under test, and live credit spend is approved.

- Launch browser + navigate: `node tests/e2e/provider-mode.e2e.mjs` from `api/bricks-api` (set `PUPPETEER_EXECUTABLE_PATH` if needed); or use the recipe below.
- Upload CSV: wait for `Drop your CSV` in `document.body.textContent`, call `input[type="file"].uploadFile(csvPath)`, wait for `Data table`.
- Open editor: find the `thead th` whose `span` text equals the column name, click its second `<button>` (gear; first is sort), wait for `Edit Formula: <column>` plus the `Provider Mode` tab rect inside the viewport (sheet slide-in is ~500ms).
- Layout proof: after switching to Provider Mode, assert the feature description card's bottom <= `Available Columns` heading top < `#provider-option` top (the e2e helper checks this: Available Columns sits directly under the feature description card and above inputs).
- Switch tab: real-click `button[role="tab"]` with text `Provider Mode`, wait for `Provider action`.
- Pick action: click `#provider-option`, wait for `[role="option"]`, click the option label (`Find People`, `Find Email`, `Find Phone Number`, `Verify Email`).
- Fill inputs by placeholder: `{First Name}`, `{Last Name}`, `{Company Domain}` for Find Email; `{Email or LinkedIn URL}` for Find Phone Number; `{Email}` for Verify Email; `{Company}` for Find People (optional `{Company Domain}`, `{Company LinkedIn}`; no page-size input). Use the native value setter + `input` event for React inputs.
- Save: click the visible footer `Save Formula` button; wait for the sheet title to disappear.
- Execute one row: find `tbody tr:first-child td` at the column index (+1 for the row-number cell), click its first button (play), then poll the cell's `[title]` attribute until non-empty and not `running…`.
- Expected live values from the one-row Icypeas fixture (`Pierre-Baptiste`, `Landoin`, `icypeas.com`, `pierre.landoin@icypeas.com`): Find Email matches `email + verified|catch_all|risky|invalid|unknown`; Phone Result is a phone or `not found` with no `ERROR:` prefix; People Result is non-empty plain text containing `Pierre-Baptiste Landoin`, `Company: Icypeas`, and its LinkedIn URL (must not start with `{` or `[`); Verify Result is one of `valid`, `invalid`, `catch_all`, `service_error`.

## Gotchas

- `npm run dev` (Turbopack) panics when `node_modules` is linked from another checkout; use `npx next dev -H 127.0.0.1 -p 3000`.
- Wait for the sheet slide-in animation or Puppeteer throws "Node is either not clickable or not an Element" on far-right tabs.
- Radix tabs activate on mousedown, so use a real Puppeteer click after animation; hidden inactive tab panels can still contain text in the DOM.
- Live runs spend credits: the e2e helper's default one-row CSV uses Icypeas email-search (≤1), phone-search (≤20 if found), find-people with size 1 (≤0.02), and validate-email. Tomba is an optional last-resort fallback when both `TOMBA_API_KEY` and `TOMBA_SECRET_KEY` are configured and can spend Tomba credits if Icypeas is unconfigured or fails. Use `SKIP_ACTIONS=Phone Result` to skip the 20-credit phone call when needed; never rerun fresh live tests without approval.
- Cell text is truncated visually; assert on the `[title]` attribute.
