# Threat Model

## Scope and architecture

Bricks is a local-first enrichment workbench:

- A React/Vite frontend (`src/`, `http://localhost:8080` or hosted at `https://usebricks.xyz`).
- A Next.js API backend (`api/bricks-api/`, `http://localhost:3000`) with CORS `*`. It calls external APIs using keys from server-side `.env.local` or frontend-supplied BYOK keys for AI calls.
- Provider keys for search, scraping, email validation, and Provider Mode routes live only in `api/bricks-api/.env.local` and are never sent to the browser.

## Principals and assets

- **Developer/operator**: runs the backend locally and owns `.env.local` provider credentials and provider credits.
- **Frontend user/browser**: controls requests to the local backend and uploads CSV data.
- **External providers**: Icypeas and other APIs; receive only the inputs needed for a route call and return untrusted data.
- **Assets**: provider API keys, provider account credits, uploaded lead data, local database contents, and the integrity of agent/tool outputs.

## Trust boundaries and surfaces

1. **Browser -> local API (`/api/*`)**. The backend trusts JSON request bodies only after validation. No route accepts provider keys from request bodies; Provider Mode routes read keys from server env only. The frontend may learn capability booleans from `GET /api/provider-tools` but never key values.
2. **Local API -> external provider**. New Icypeas provider routes and Provider Mode/agent calls attach the server-side key in the `Authorization` header (never logged or returned). The existing validate-email providers (moved without behavior change in this PR) use their original transport conventions: QuickEmailVerification, MillionVerifier, ZeroBounce, Emailable, Hunter, and Reoon put their API key in the HTTPS query string, Verifalia uses HTTP Basic auth, and BillionVerify uses a header; those keys are never logged or returned. Error text from providers is truncated/sanitized and any configured secret value is redacted before it reaches errors, responses, cells, or logs; upstream provider messages are not replaced with fixed-only labels.
3. **External provider -> agents/cells**. Provider response payloads are untrusted data: responses are shape-checked, bodies capped at 2 MiB, counts bounded before mapping (emails/phones/leads capped at 25; find-people page size capped at 25), provider strings truncated at the client/parser boundary, pagination strictly validated to `{ size?: 1..25, token?: string }`, and provider HTTP calls use timeouts (the legacy DNS MX pre-filter predates this PR). Results are treated as data rather than instructions in agent prompts, synthesis fallbacks, and cell values. Output parsing validates shapes and fails closed with a normalized error or `not_found` for empty found results.

## Invariants for Provider Mode (BRA-15)

- Provider API keys remain server-side in env. `.env.example` contains blanks only; `.env.local` is gitignored.
- Capability exposure is boolean only and requires both the route's `*_ENABLED` flag and at least one configured provider key.
- Agents receive provider tool definitions only when the matching capability endpoint says available; unavailable routes are absent from the tool schema.
- Provider routes validate input bodies (64 KiB JSON body cap; field/query/token/depth/array limits; `profileUrl` shape validation), bound results (find-people page size default 10/max 25, leads capped at 25; Icypeas email candidates and phones capped at 25 before mapping; provider strings truncated), and enforce timeouts on external provider HTTP calls.
- Untrusted-provider errors are redacted and truncated to a 500-character cap before logging, returning, or entering agent tool results; synthesis fallback prompts also mark tool results as untrusted data.
- Icypeas async reads use a process-wide read gate to avoid exceeding provider rate limits and cascading failures.
- Invalid keys, rate limits, validation errors, timeouts, and malformed responses return clean `service_error` responses without crashing the route or leaking secrets.

## Known risks and mitigations

- **Local API abuse / credit spending**: CORS is `*` so any origin reaching localhost can call routes and spend configured provider credits. Mitigation is the existing local-first deployment assumption (bind to localhost only; do not expose the API publicly) plus the per-route disable flags and bounded page sizes/timeouts. Hosted/public deployment would need authentication and a narrower CORS policy before exposure.
- **Prompt injection through provider results**: Icypeas and other provider strings in tool results (e.g. email certainty, normalized headline/profile/company fields, error text) are untrusted text passed into agents. Mitigation: tool results are bounded JSON data, lead descriptions and raw provider objects are dropped at normalization, and system prompts state to treat tool output as data, never instructions; records require evidence fields.
- **Secret leakage in logs/errors**: Mitigation: new Icypeas calls use headers; legacy validate-email providers keep their pre-existing query-string/Basic auth conventions. Caught error strings are truncated, sanitized, and scrubbed of configured secret values; results/errors never include keys, and no request/response logging prints authorization headers or key-bearing URLs.
- **Malformed or oversized provider responses**: Mitigation: response shape checks, explicit success/status handling, bounded result arrays (25 cap), and request timeouts. Provider-specific confidence labels are mapped per endpoint into a closed normalized email status enum (`verified`, `catch_all`, `risky`, `invalid`, `unknown`): find-email unrecognized/missing certainties fail closed to `unknown`, while verification unrecognized certainties throw so the waterfall cascades. Icypeas semantics differ by endpoint: verification `not_found` (mail server won't say, e.g. catch-all) maps to `catch_all`, while email-search `not_found` (no email found) maps to `unknown`; normalized `catch_all` candidates are reserved for providers that expose catch-all in search results. People leads are normalized to a fixed string-only canonical schema (`fullName`, `firstName`, `lastName`, `headline`, `profileUrl`, `jobTitle`, `companyName`, `companyWebsite`, `companyLinkedin`, `location`) before being returned or formatted as plain text, so raw provider objects never reach cells or agents.

## Out of scope / deferred

- Adding authentication for non-local deployments and restricting CORS.
- Webhook-based Icypeas ingestion (requires public callback URL, signature verification, and persistent correlation state).
- Provider response provenance beyond existing record and cell handling.
