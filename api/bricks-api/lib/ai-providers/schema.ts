/**
 * JSON Schema helper for providers with structured output enforcement.
 */

/**
 * Returns a deep copy of `schema` with `additionalProperties: false` on every
 * object schema. Anthropic's JSON output schema rejects object schemas that do
 * not set it.
 */
export function withAdditionalPropertiesFalse(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  return addAdditionalPropertiesFalse(schema) as Record<string, unknown>;
}

function addAdditionalPropertiesFalse(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(addAdditionalPropertiesFalse);
  }
  if (!value || typeof value !== 'object') return value;

  const source = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(source)) {
    out[key] = addAdditionalPropertiesFalse(child);
  }
  if (
    out.type === 'object' ||
    'properties' in out ||
    'additionalProperties' in out
  ) {
    out.additionalProperties = false;
  }
  return out;
}
