# Configure model and Search Provider

The Deep Research composer exposes a Research model selector and a Search Provider selector, defaulting to `Bricks (local)`, listing all supported Search Providers with availability hints, and listing selectable models.

## Sub-features

- `provider-default` shows `Bricks (local)` as the default Search Provider trigger.
- `provider-menu` opens the Search Provider menu and lists `Bricks (local)`, `Exa`, `Firecrawl`, and `Parallel`.
- `provider-config-state` shows a `No key` badge plus the mapped env-var hint (`EXA_API_KEY`, `FIRECRAWL_KEY`, or `PARALLEL_API_KEY`) for unconfigured paid Search Providers while keeping `Bricks (local)` selectable; configured providers show no missing-key badge.
- `model-menu` opens the Research model menu and lists selectable model options.

## How to get to it (user POV)

- Open `/deep-research`.
- Inspect the composer bottom bar: the `Research model` select trigger (`#research-model`) and the `Search provider` trigger (`#search-provider`, default `Bricks (local)`).
- Open the Search provider trigger to see `Bricks (local)` plus the agentic providers and their reasoning levels / `No key` badges.
- Open the Research model trigger to see free Bricks Gateway models and paid OpenCode Go models (disabled when the backend has no OpenCode Go key).

## Driving it with verify-deep-research

Preconditions:

- Instance healthy (`doctor` returns `ok: true`); provider keys are optional for this selector scenario.
- The app backend is reachable at the launched API URL (`backend_api_url` seeded by the helper).

- **Open both selectors.** Run:
  `node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive --run-dir <scratch-run-dir> --evidence <evidence-dir> --scenario provider-model --model qwen-3.6-35b`
  The scenario opens `/deep-research` and waits for `#search-provider` and `#research-model`.
- **Check default Search Provider.** The scenario reads the `#search-provider` trigger text and asserts it includes `Bricks (local)`.
- **Open Search Provider menu and assert mapped hints.** It clicks `#search-provider`, waits for `Exa`, and captures `01-provider-menu.png`/`01-provider-menu.txt`; it requires `Bricks (local)`, `Exa`, `Firecrawl`, and `Parallel` in the menu text. It fetches `/api/deep-research/providers` and asserts every provider item matches its backend `configured` state (`configured` shows no `No key`; unconfigured shows `No key` plus its mapped env-var hint), then closes with Escape.
- **Open Research model menu and assert mapped state.** It clicks `#research-model`, waits for `[data-model-id]`, captures `02-model-menu.png`/`02-model-menu.txt`, and records `modelOptions`, `providerStates`, and `goConfigured`. It fetches `/api/ai/opencode-go/status`; OpenCode Go entries must be `disabled-no-key` when unconfigured (with an `OPENCODE_GO_API_KEY` hint) or `available` when configured.
- **Proof.** Exit code `0` and `<evidence-dir>/scenario-result.json` with `scenario: "provider-model", ok: true`, `defaultProviderTrigger`, `providerStates`, `goConfigured`, `modelOptions`, and artifacts.

## Gotchas

- Paid Search Providers without keys render disabled with a `No key` badge and the mapped env-var hint (`EXA_API_KEY`, `FIRECRAWL_KEY`, or `PARALLEL_API_KEY`) in the menu; selecting them is not part of this scenario. These assertions follow the live backend status, so a keyed environment expects configured providers to omit the badge rather than assuming all three are missing.
- Research model availability depends on configured backend providers; do not assert a specific model label unless you know the keys present.
- The helper seeds the model via localStorage when `--model` is passed; proving manual model switching requires a separate interaction beyond this selector probe.
- Opening the Research model menu is a read-only probe; close it with Escape so later scenarios start with the composer unobstructed.
