# Provider status and model routes

Bricks reports which AI providers are configured on the local backend, proxies live model lists, returns readable JSON errors when a provider key is missing, and falls back to its static model catalog in the UI instead of crashing.

## Sub-features

- `provider-status` reports each provider's configured boolean and env-var name.
- `opencode-go-models` returns the live OpenCode Go model list using the backend key.
- `missing-key-error` returns non-2xx JSON naming the missing env var (`OPENAI_API_KEY`, etc.).
- `ui-fallback` keeps the model dropdown populated from the static catalog when a live provider route errors.

## How to get to it (user POV)

- Call `GET http://localhost:3000/api/ai/providers/status`, `GET http://localhost:3000/api/ai/providers/opencode-go/models`, and `GET http://localhost:3000/api/ai/providers/openai/models` (also `/api/ai/opencode-go/models` for the OpenCode Go proxy).
- In the Formula Editor's `AI Writer Agent` mode, change a card's `AI Provider` and open its `AI Model` dropdown.

## Driving it with agent-browser

Preconditions:

- Startup and Doctor/browser-readiness checks pass; `api/bricks-api/.env.local` has `OPENCODE_GO_API_KEY` set and no `OPENAI_API_KEY` (verify by boolean only, never print values).
- A table is loaded in a fresh `verify-bricks` session (grid at `http://localhost:8080/app`) and the `AI Writer Agent` formula editor is open (adding a column auto-opens its editor).

- **Provider status.** Run `curl.exe -sS -H "Origin: http://localhost:8080" http://localhost:3000/api/ai/providers/status -o "$Evidence\api\07-provider-status.json"`. JSON has a `providers` object; `opencode-go` has `configured: true`, while `openai`, `groq`, and `anthropic` have `configured: false` and name their env vars.
- **Live OpenCode Go models.** Run `curl.exe -sS -H "Origin: http://localhost:8080" -w "%{http_code}" http://localhost:3000/api/ai/providers/opencode-go/models -o "$Evidence\api\07-opencode-go-models.json"`. HTTP 200; body lists a model id containing `deepseek-v4.1-flash`.
- **Missing-key error.** Run `curl.exe -sS -H "Origin: http://localhost:8080" -w "%{http_code}" http://localhost:3000/api/ai/providers/openai/models -o "$Evidence\api\07-openai-models.json"`. Status is non-2xx and the JSON error message names `OPENAI_API_KEY` (not a stack trace or empty body).
- **UI fallback.** In the open `AI Writer Agent` editor set one card's `AI Provider` to `OpenAI (Cloud)`. The amber hint reads `Backend isn't configured for this provider yet — set OPENAI_API_KEY in api/bricks-api/.env.local.` Open `AI Model`: static choices such as `GPT-6.3 Astra (Flagship)` are listed; capture `screens/07-ui-model-fallback.png`. Run `agent-browser --session verify-bricks errors` and confirm no page errors. Restore the card to `OpenCode Go (Cloud)` / `DeepSeek V4.1 Flash`.
- **Record limits.** Mark OpenAI/Groq/Anthropic live generation `needs-validation` (keys unset); only OpenCode Go generation is live-verified on this machine.

## Gotchas

- Never dump `.env.local`, Authorization headers, or full localStorage; capture only configured booleans and error strings naming env vars.
- The UI's OpenCode Go selector uses `/api/ai/opencode-go/models` and `/api/ai/opencode-go/status`; the generic `/api/ai/providers/<id>/models` route serves the other providers. Check both if one path changes.
- Selecting an unconfigured provider is expected to show the amber hint and static models; do not try live generation with it.
- Model dropdowns are Radix Selects rendered in portals; re-snapshot after opening them.
