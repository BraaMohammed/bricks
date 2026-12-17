export const DISCARD_DRAFT_FAILED_TITLE = 'Could not discard draft run';
export const DISCARD_DRAFT_FAILED_DESCRIPTION =
  'The empty draft run will be cleaned up later; your current run is unchanged.';

export interface DiscardFailureNotice {
  title: string;
  description: string;
  variant: 'destructive';
}

/**
 * Dismissing a new-run replacement draft deletes the empty draft. A failed
 * cleanup leaves the visible old run intact and tells the user the draft will
 * be cleaned up later.
 */
export async function discardDraftRunWithNotice(
  draftRunId: string | null | undefined,
  discardDraftRun: (id: string) => Promise<boolean>,
  notify: (notice: DiscardFailureNotice) => void,
): Promise<boolean> {
  if (!draftRunId) return false;
  const discarded = await discardDraftRun(draftRunId);
  if (!discarded) {
    notify({
      title: DISCARD_DRAFT_FAILED_TITLE,
      description: DISCARD_DRAFT_FAILED_DESCRIPTION,
      variant: 'destructive',
    });
  }
  return discarded;
}
