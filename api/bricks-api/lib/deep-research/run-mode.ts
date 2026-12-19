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

/**
 * A new_run retry on a run that already has saved Records resumes as an append
 * continuation toward its persisted target instead of starting over.
 */
export function resolveContinuationMode(
  requestedMode: DeepResearchRunMode,
  storedCount: number,
): DeepResearchRunMode {
  return requestedMode === 'new_run' && storedCount > 0
    ? 'more_records'
    : requestedMode;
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
    prior?.mode === 'new_run' &&
    Number.isInteger(prior.targetCount) &&
    prior.targetCount > 0
      ? prior.targetCount
      : requested;
  return {
    targetCount: Math.max(existing, Math.min(maxRecords, priorTarget)),
  };
}

export interface ResolveRunSchemaOptions {
  /** Original schema persisted with a failed enrichment execution, if any. */
  persistedBaseSchema?: unknown;
}

export function resolveRunSchema(
  mode: DeepResearchRunMode,
  storedValue: unknown,
  proposedValue: unknown,
  options?: ResolveRunSchemaOptions,
): { schema?: OutputSchema; baseSchema?: OutputSchema; error?: string } {
  const stored = parseOutputSchema(storedValue);

  if (mode === 'more_records') {
    if (!stored) return { error: 'The stored run has no valid Output Schema.' };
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
  const persistedBase = options?.persistedBaseSchema
    ? parseOutputSchema(options.persistedBaseSchema)
    : null;
  const base = persistedBase ?? stored;
  const proposed = proposedValue ? parseOutputSchema(proposedValue) : stored;
  if (!proposed) return { error: 'The enrichment Output Schema is invalid.' };
  const additiveError = validateEnrichmentSchema(base, proposed);
  if (additiveError) return { error: additiveError };
  // Failed enrichment retries validate against the persisted original base,
  // but must never drop additive fields already stored on the run. Carry any
  // stored fields missing from the proposed schema forward, then validate
  // against the stored schema so stored descriptions/identities cannot be
  // repurposed.
  const proposedByName = new Map(
    proposed.fields.map((field) => [field.name.toLowerCase(), field]),
  );
  for (const field of stored.fields) {
    const key = field.name.toLowerCase();
    if (!proposedByName.has(key)) {
      proposed.fields.push({ ...field });
      proposedByName.set(key, field);
    }
  }
  const storedError = validateEnrichmentSchema(stored, proposed);
  if (storedError) return { error: storedError };
  if (proposed.identityColumns.length === 0) {
    return { error: 'At least one Identity Column is required.' };
  }
  return { schema: proposed, baseSchema: base };
}
