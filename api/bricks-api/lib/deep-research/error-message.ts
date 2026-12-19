/**
 * Shared human-readable error formatting for Deep Research logs and terminal
 * events. Includes an Error/string cause when present without losing the base
 * message or throwing on non-serializable values.
 */
export function errorMessageOf(value: unknown): string {
  let base: string;
  if (value instanceof Error) {
    base = value.message;
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.message === 'string') {
      base = record.message;
    } else {
      try {
        base = JSON.stringify(value);
      } catch {
        base = String(value);
      }
    }
  } else {
    base = String(value);
  }

  const cause =
    value && typeof value === 'object'
      ? (value as { cause?: unknown }).cause
      : undefined;
  const causeText =
    cause instanceof Error
      ? cause.message
      : typeof cause === 'string'
        ? cause
        : '';
  return causeText ? `${base} (${causeText})` : base;
}
