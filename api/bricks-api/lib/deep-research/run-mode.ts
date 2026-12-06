import {
  parseOutputSchema,
  validateEnrichmentSchema,
} from './output-schema';
import type {
  DeepResearchRunExecution,
  DeepResearchRunMode,
  OutputSchema,
  RunStatus,
} from './types';

export function parseRunMode(value: unknown): DeepResearchRunMode | null {
  if (value === undefined || value === null) return 'new_run';
  return value === 'new_run' ||
    value === 'more_records' ||
    value === 'enrich_records'
    ? value
    : null;
}

/** Only enrichment requires a non-empty table; more_records may start from 0. */
export function runModeRequiresExistingRecords(
  mode: DeepResearchRunMode,
): boolean {
  return mode === 'enrich_records';
}

export interface ResolveRunExecutionInput {
  mode: DeepResearchRunMode;
  existingCount: number;
  requestedTarget?: number;
  defaultTarget: number;
  maxRecords: number;
  status?: RunStatus;
  priorExecution?: DeepResearchRunExecution | null;
}

export interface ResolvedRunExecution {
  /** Final total Records for this execution. */
  targetCount: number;
  /** The additional count requested by a more_records instruction. */
  requestedAdditional?: number;
}

/**
 * Resolves the final table size for a run start.
 * - new_run: targetCount is the desired total.
 * - more_records: requestedTarget is ADDITIONAL records (final = existing + it).
 * - enrich_records: the existing row count; enrichment never trims.
 *
 * A retry of an unfinished execution resumes the persisted final target, so a
 * partially completed "5 more" from 10 still aims for 15 rather than 20.
 */
export function resolveRunExecution(
  input: ResolveRunExecutionInput,
): ResolvedRunExecution {
  const maxRecords = Math.max(0, Math.floor(input.maxRecords));
  const existing = Math.max(0, Math.floor(input.existingCount));
  const requested = Math.max(
    0,
    Math.floor(input.requestedTarget ?? input.defaultTarget),
  );
  const prior = input.priorExecution;
  const resumable = input.status !== 'completed';

  if (input.mode === 'enrich_records') {
    return { targetCount: existing };
  }

  if (input.mode === 'more_records') {
    const sameRequest =
      resumable &&
      prior?.mode === 'more_records' &&
      Number.isInteger(prior.targetCount) &&
      prior.targetCount > 0 &&
      (input.requestedTarget === undefined ||
        prior.requestedAdditional === undefined ||
        prior.requestedAdditional === requested);
    if (sameRequest && prior) {
      return {
        targetCount: Math.max(existing, Math.min(maxRecords, prior.targetCount)),
        ...(prior.requestedAdditional !== undefined
          ? { requestedAdditional: prior.requestedAdditional }
          : {}),
      };
    }
    return {
      targetCount: Math.max(existing, Math.min(maxRecords, existing + requested)),
      requestedAdditional: requested,
    };
  }

  const priorTarget =
    resumable &&
    existing > 0 &&
    prior?.mode === 'new_run' &&
    Number.isInteger(prior.targetCount) &&
    prior.targetCount > 0 &&
    input.requestedTarget === undefined
      ? prior.targetCount
      : requested;
  return {
    targetCount: Math.max(existing, Math.min(maxRecords, priorTarget)),
  };
}

export function resolveRunTargetCount(input: {
  mode: DeepResearchRunMode;
  existingCount: number;
  requestedTarget?: number;
  defaultTarget: number;
  maxRecords: number;
  status?: RunStatus;
  priorExecution?: DeepResearchRunExecution | null;
}): number {
  return resolveRunExecution(input).targetCount;
}

export function resolveRunSchema(
  mode: DeepResearchRunMode,
  storedValue: unknown,
  proposedValue: unknown,
): { schema?: OutputSchema; baseSchema?: OutputSchema; error?: string } {
  const stored = parseOutputSchema(storedValue);

  if (mode === 'more_records') {
    if (!stored) return { error: 'The stored run has no valid Output Schema.' };
    if (stored.identityColumns.length === 0) {
      return { error: 'At least one Identity Column is required.' };
    }
    return { schema: stored, baseSchema: stored };
  }

  if (mode === 'new_run') {
    const proposed = parseOutputSchema(proposedValue);
    if (!proposed) {
      return { error: 'outputSchema must contain at least one valid field.' };
    }
    if (proposed.identityColumns.length === 0) {
      return { error: 'At least one Identity Column is required.' };
    }
    return { schema: proposed, baseSchema: proposed };
  }

  if (!stored) return { error: 'The stored run has no valid Output Schema.' };
  const proposed = proposedValue
    ? parseOutputSchema(proposedValue)
    : stored;
  if (!proposed) return { error: 'The enrichment Output Schema is invalid.' };
  const additiveError = validateEnrichmentSchema(stored, proposed);
  if (additiveError) return { error: additiveError };
  if (proposed.identityColumns.length === 0) {
    return { error: 'At least one Identity Column is required.' };
  }
  return { schema: proposed, baseSchema: stored };
}
