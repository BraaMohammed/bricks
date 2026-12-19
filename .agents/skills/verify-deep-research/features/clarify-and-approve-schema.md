# Clarify and approve the Output Schema

Clarify chat turns a free-text research goal into a streamed Orchestrator reply that proposes an editable Output Schema with sample rows and Identity Columns ("unique key"), ready for the user to approve.

## Sub-features

- `clarify-send` sends a goal from the composer and streams an Orchestrator reply.
- `schema-proposal` renders the editable Output Schema fields, descriptions, and unique-key controls.
- `schema-samples` expands the three illustrative sample rows and renders values under the proposed field names.
- `schema-start` exposes `Approve & start research` for an approved schema.

## How to get to it (user POV)

- Open `/deep-research` directly or choose `AI Deep Researcher` in the header.
- Type the research goal in the composer textarea (`Describe what you want to find — companies, people, job posts, anything…`) and choose `Send` (or press Enter).
- Wait for the Output Schema editor to appear below the chat.
- Choose `Sample rows` to expand the fake sample row preview.

## Driving it with verify-deep-research

Preconditions:

- Instance healthy (`doctor --run-dir <scratch-run-dir>` returns `ok: true`).
- Mock-provider instance launched with `--mock-provider` and driven with `--model qwen-3.6-35b`, or a real-provider instance with a working Research model.
- Evidence directory does not need to be empty; scenario artifacts overwrite by name.

- **Open Deep Research.** Run:
  `node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs drive --run-dir <scratch-run-dir> --evidence <evidence-dir> --scenario clarify-schema --model qwen-3.6-35b`
  The helper opens `/deep-research`, captures `00-start.png`/`00-start.txt`, and requires the `Research anything` heading and composer textarea.
- **Send a goal.** The scenario types `Find indie coffee roasters in Berlin with their website` and chooses `Send`. It waits for `Approve & start research` and captures `01-schema-proposal.png`/`01-schema-proposal.txt`.
- **Check editable schema controls.** The scenario asserts at least one `Name of field …` input exists and the page shows `Field name` and `Unique key`.
- **Expand sample rows.** The scenario chooses `Sample rows` and captures `02-schema-samples.png`/`02-schema-samples.txt`. With the mock provider it requires `Example Roastery 1` to render.
- **Proof.** Exit code `0`, JSON stdout `scenario: "clarify-schema", ok: true`, and `<evidence-dir>/scenario-result.json` record the action list, field input count, and artifacts.

## Gotchas

- The chat request needs a configured Research model on the backend; with the mock provider you must pass `--model qwen-3.6-35b` or the default `deepseek-v4.1-flash` is not mapped to Ollama.
- Do not use a pre-existing PGlite data directory from another run; launch fails unless a fresh worktree or `--reuse-data` is used.
- `clarify-schema` does not click `Approve & start research`; use the `run-records` scenario to prove the full run.
- A `net::ERR_CONNECTION_REFUSED` console entry from an optional local Ollama probe is unrelated to the schema flow.
