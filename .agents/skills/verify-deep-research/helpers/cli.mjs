export function usage() {
  console.log(`Usage:
  node .agents/skills/verify-deep-research/helpers/verify-deep-research.mjs <command> [flags]

Commands:
  launch   --run-dir <dir> [--api-port 3107] [--ui-port 8117] [--data-port 55432]
           [--mock-provider] [--mock-port 3199] [--reuse-data]
  doctor   --run-dir <dir>
  drive    --run-dir <dir> --evidence <dir> --scenario <clarify-schema|run-records|push-to-enrichment|provider-model|stop-run>
           [--model <canonicalModelId>]
  stop     --run-dir <dir> [--keep-run-dir]

The --mock-provider flag starts a loopback OpenAI-compatible mock at the Ollama
provider boundary (OLLAMA_BASE_URL) for deterministic keyless verification.
Real provider keys in api/bricks-api/.env.local are used when --mock-provider is omitted.`);
}

export function parseCli(argv) {
  const flags = {};
  let command = '';
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) {
      if (!command) command = token;
      continue;
    }
    const name = token.slice(2);
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[name] = true;
    } else {
      flags[name] = next;
      index += 1;
    }
  }
  return { command, flags };
}

export function flagString(flags, name, fallback) {
  const value = flags[name];
  if (value === undefined) return fallback;
  if (value === true) throw new Error(`--${name} requires a value`);
  return String(value);
}

export function flagInt(flags, name, fallback) {
  const raw = flagString(flags, name, String(fallback));
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`--${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

export function flagBool(flags, name) {
  return flags[name] === true || flags[name] === 'true';
}
