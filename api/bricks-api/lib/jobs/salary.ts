const PERIOD_ALIASES = new Map<string, string>([
  ['year', 'year'],
  ['yearly', 'year'],
  ['annual', 'year'],
  ['annually', 'year'],
  ['month', 'month'],
  ['monthly', 'month'],
  ['week', 'week'],
  ['weekly', 'week'],
  ['day', 'day'],
  ['daily', 'day'],
  ['hour', 'hour'],
  ['hourly', 'hour'],
]);

/** Normalizes structured pay interval labels without parsing free text. */
export function normalizeSalaryPeriod(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  return PERIOD_ALIASES.get(trimmed) ?? trimmed;
}
