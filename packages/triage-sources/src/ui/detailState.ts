import type { TriageSourceEntrySnapshotV1 } from '@happier-dev/triage-protocol/v1';

type DetailState = Pick<TriageSourceEntrySnapshotV1['state'], 'presentation' | 'nativeLabel'>;

/** The header already shows the observation. The source story reports only a change found by its own read. */
export function projectTriageDetailStateChangeV1(observed: DetailState, live: DetailState) {
  const nativeLabel = live.nativeLabel ?? null;
  return observed.presentation === live.presentation && (observed.nativeLabel ?? null) === nativeLabel
    ? null
    : { presentation: live.presentation, nativeLabel };
}
