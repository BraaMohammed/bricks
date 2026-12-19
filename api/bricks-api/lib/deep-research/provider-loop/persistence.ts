import * as repository from '../repository';
import type {
  DeepResearchProviderState,
  ResearchRecord,
} from '../types';

/**
 * Persists one provider full-table snapshot. Production `repository` always
 * exports `saveRunProgress`; the fallback is an isolated compatibility seam for
 * legacy PR #13 repro scripts that inject a partial repository module exposing
 * only `replaceRunRecords` (see THREAT-MODEL.md legacy internal-mock waiver).
 */
export async function persistProviderSnapshot(
  runId: string,
  records: ResearchRecord[],
  providerState: DeepResearchProviderState,
): Promise<void> {
  if (typeof repository.saveRunProgress === 'function') {
    await repository.saveRunProgress(runId, records, providerState);
    return;
  }
  await repository.replaceRunRecords(runId, records);
}
