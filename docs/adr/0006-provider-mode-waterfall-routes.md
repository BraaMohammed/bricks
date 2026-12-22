# Provider Mode routes, capability flags, and polling

We add a Provider Mode to the table plus four server-side provider routes:

- `POST /api/validate-email` gains Icypeas email verification and then Tomba email verification appended last in its existing waterfall.
- `POST /api/find-email` finds a person's professional email through a provider waterfall.
- `POST /api/find-phone` finds phone numbers through a provider waterfall.
- `POST /api/find-people` searches a B2B people database through a provider waterfall.
- `GET /api/provider-tools` reports which of those four capabilities are available to the frontend.

Each route runs an ordered provider list behind a shared runner so new providers can be appended without changing route handlers. Route definitions + one generic waterfall-route handler own parsing/validation, flag checks, response shaping, and redaction/truncation (500-char error cap); a typed provider registry is the single source of default providers for both handlers and `GET /api/provider-tools`. Icypeas is the first configured provider for the three new routes, with Tomba appended as an optional last-resort fallback for find-email and find-phone (Tomba has no people-search endpoint, so find-people stays Icypeas-only). Request JSON is capped at 64 KiB with per-field/query/depth/array/token limits and profile URL validation; provider responses are capped at 2 MiB with 25-result bounds applied before mapping, canonical string truncation, and strict pagination parsing.

## Environment flags and agent tools

Each route has an enable flag defaulting to `true`: `FIND_PEOPLE_ENABLED`, `FIND_EMAIL_ENABLED`, `FIND_PHONE_ENABLED`, and `VERIFY_EMAIL_ENABLED`. A route is available only when its flag is enabled **and** at least one provider for that route has credentials configured on the server.

The browser never sees provider API keys. It reads the boolean capability response and only adds `find_people`, `find_email`, `find_phone`, and `validate_email` tools to agent runs when the corresponding capability is available. This keeps agents from calling routes that would only fail with "no providers configured". Provider Mode uses the same capability hook to warn when an option is unavailable.

## Provider Mode cell contract

The eighth formula editor mode encodes its option and row templates as `@provider: <option>` plus a JSON body. A single descriptor table (`providerModeFields.ts`) owns option fields/labels/placeholders/hints/input kinds, simple-filter mappings, validation, request assembly, store values, and generic editor rendering so adding a field does not require parallel switch/setter edits. Options and inputs:

- **Find People**: Job title, Company, Company domain (`currentCompanyWebsite`), Company LinkedIn / ID (`currentCompanyId` — Icypeas accepts a company website/domain, company LinkedIn URL, URN, or vanity name as-is), Location, Keyword templates mapped to Icypeas `include` filters, plus optional Advanced Query JSON for the full filter schema. There is no page-size control: Provider Mode always requests `pagination.size: 1` (max 0.02 credit). Providers normalize leads into a canonical shape `{ fullName, firstName, lastName, headline, profileUrl, jobTitle, companyName, companyWebsite, companyLinkedin, location }` (all strings) before returning them; the cell formats the single returned lead as plain text lines (`Name — Headline`, `Company: Name (website)`, `Location: ...`, `LinkedIn: ...`), never JSON.
- **Find Email**: First name, Last name, Domain or company templates. Each returned candidate carries a normalized status across future providers: Icypeas `ultra_sure`/`very_sure` → `verified`, `probable` → `risky`, `undeliverable` → `invalid`, `not_found`/unknown → `unknown` (and future providers map their own `catch_all`/`risky`/etc. into the same enum). Icypeas gives `not_found` different meanings per endpoint: in email search it means no email was found (`unknown`), while in verification it means the mail server won't say, e.g. a catch-all domain (`catch_all`); verified validation `not_found` therefore remains `catch_all`.
- **Find Phone Number**: one Email or profile URL template; values containing `@` call the email field, otherwise the profile URL field.
- **Verify Email**: one Email template.

Cells receive: Find Email candidates as `email + <normalized status>` (`verified`/`catch_all`/`risky`/`invalid`/`unknown`) joined by `, `, or `not found`; phones joined by `, ` or `not found`; `valid`/`invalid`/`catch_all`/`service_error` for verification; one normalized lead as plain text lines (or `not found`) for people search. Failures write `ERROR: <reason>`. The backend `/api/find-people` keeps optional pagination for agents/future callers; only Provider Mode fixes it to one result.

No AI ranking is added to Provider Mode: it stays deterministic and direct per BRA-15. Relevance selection/agentic ranking stays in AI Agent and Deep Research, where the model can call the provider tools.

## Icypeas polling instead of webhooks

Icypeas email verification and email search are asynchronous: `POST` returns a search `_id`, then results are read from `POST /bulk-single-searchs/read`. We poll at 3 second intervals with a 45 second timeout, behind a process-wide read gate that spaces reads at least 2.1 seconds apart to respect Icypeas's 30 reads/minute limit. Timeouts and terminal provider errors cascade in the waterfall and surface as `service_error`.

Considered and rejected for now: webhooks. They need a public HTTPS URL that Icypeas can reach, plus correlation storage and signature verification; local-first Bricks commonly runs on localhost where that is impossible without a tunnel or hosted deployment. The transport is isolated in the Icypeas client so a webhook path can be added later.

## Tomba fallback

Tomba (`https://api.tomba.io/v1`) is configured only when both `TOMBA_API_KEY` and `TOMBA_SECRET_KEY` are non-empty; calls are GET with `X-Tomba-Key` and `X-Tomba-Secret` headers and a 45-second request timeout. Fallback semantics are unchanged: Tomba runs only when earlier configured providers throw, error, or time out; a `not_found` result from an earlier provider remains definitive. Endpoint mapping: `/email-finder` (domain vs company, first/last or full name; statuses `valid` → `verified`, `accept_all` → `catch_all`, `invalid` → `invalid`, `unknown` → `risky`, missing/unrecognized → `unknown`), `/email-verifier` (`valid`/`invalid`/`accept_all`/`disposable`, unknown or unrecognized throws so the waterfall continues), and `/phone-finder` (`full=true`; email or LinkedIn profile URL only; prefers `e164_format`). Provider errors are mapped by status/type (`401`/`400` auth naming both env keys, `402` quota, `408` timeout, `429` rate limit, otherwise bounded type/message), both secrets are redacted, bodies are capped at 2 MiB, and errors are truncated to 500 characters.

## Provider failure and empty results

Missing/invalid input returns `400`. Disabled or unconfigured providers return `503` with a normalized `service_error` response and no secrets. Empty provider results are definitive `not_found` responses, not errors. Provider API errors, invalid keys, timeouts, and malformed payloads are caught, sanitized (never including the API key), and reported through the normalized response shape; if every provider fails the route returns `status: "service_error"` with `service: "all_failed"`.

## Verification

Backend behavior is covered by deterministic Node tests with mocked Icypeas/Tomba HTTP and fixture payloads, including characterization tests for the moved legacy verification providers, route-handler factory/registry behavior, input/body/response bounds, strict pagination, and error truncation. Frontend route contracts are parsed/formatted through one shared route client/parser used by both agent tools and Provider Mode (legacy lead aliases removed), and AI Agent/Email Finder tools share base URL resolution and capability metadata. Pure Provider Mode formula/request/format logic, descriptor behavior, capability fallback, tool schemas/gating, executor wiring, prompt composition, and synthesis guards are unit tested with `node:test` and `tsx`. The verify-bricks-api skill drives the real app through the browser and, with approved live credits, uploads a CSV, saves Provider Mode columns, executes cells against the real backend, checks the Available Columns layout, and records named evidence; disabled-flag and unconfigured capability gating are covered by deterministic backend/frontend tests (the live helper can skip costly actions via `SKIP_ACTIONS` and refuses to report PASS when no action executes).
