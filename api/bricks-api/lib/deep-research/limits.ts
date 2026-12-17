/**
 * limits.ts
 *
 * Shared record-limit rule for checkpoints, provider-loop final tables and the
 * bricks Table Builder: min(maxRecords, targetCount), clamped to at least one.
 */

export function resolveRecordLimit(
  maxRecords: number,
  targetCount: number,
): number {
  const cap = Number.isFinite(maxRecords) ? Math.floor(maxRecords) : 1;
  const target = Number.isFinite(targetCount) ? Math.floor(targetCount) : 1;
  return Math.min(Math.max(1, cap), Math.max(1, target));
}
