# Provider tool gating

Provider routes are exposed to browser agents only when they are actually usable. Each route has an env flag and needs at least one configured provider key; the backend returns booleans at `GET /api/provider-tools`, and agent tool builders only include enabled tools.

## Sub-features

- `PTG-flags`: `FIND_PEOPLE_ENABLED`, `FIND_EMAIL_ENABLED`, `FIND_PHONE_ENABLED`, `VERIFY_EMAIL_ENABLED` default true; `false`/`0`/`off`/`no` disables the route.
- `PTG-booleans`: capability endpoint returns only `{ findPeople, findEmail, findPhone, verifyEmail }`, never secrets.
- `PTG-agent-tools`: AI Agent and Email Finder tools omit unavailable provider tools; `validate_email` is absent when `verifyEmail` is false; `find_email` results include normalized per-candidate `status` (`verified`/`catch_all`/`risky`/`invalid`/`unknown`).
- `PTG-route-errors`: calling a disabled or unconfigured route returns a clean `503` normalized `service_error` (or the existing validate-email no-services 200 shape) instead of crashing, and invalid input returns `400`.

## How to get to it (user POV)

- A user or agent sees Provider Mode availability in the Formula Editor badge/warning; agents only get provider tools listed in the capability response.
- Direct API callers hit the routes at `/api/find-email`, `/api/find-phone`, `/api/find-people`, and `/api/validate-email` on `http://localhost:3000`.

## Driving it with Puppeteer / tests

Preconditions: backend running.

- Capability check: `curl.exe -s -H "Origin: http://localhost:8080" http://localhost:3000/api/provider-tools` and verify four booleans; no key values appear.
- UI badge: in Provider Mode editor, after selecting an action, the badge reads `Available` when true or `Unavailable` with the warning card when false.
- Deterministic tests: from `api/bricks-api`, `cmd /c npm test` covers flag combinations, no-key 503s, invalid-input 400s, key redaction, and `buildProviderTools`/`buildSearchTools`/`buildEmailFinderTools` key sets for capability booleans.
- Agent tool proof: with capabilities all false, `resolveSearchAgentTools()` returns only `search_web`, `read_url`, `parallel_read_url` and `resolveEmailFinderTools()` returns only `search_web`, `read_url`; both fetch `/api/provider-tools` once and pass the flags to their builders. With `verifyEmail:true`, `validate_email` is present.

## Gotchas

- Do not test flags only by editing the shared `.env.local` without restoring it; pass env per handler in tests or restart the dev server with the intended flag state.
- `VERIFY_EMAIL_ENABLED=false` disables the whole validate-email route even when other verifier keys exist.
- Changing backend env while the dev server is running may require a restart before `GET /api/provider-tools` reflects it.
