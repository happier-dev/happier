import * as React from 'react';

import { createChangedFilesReviewDiffStateSource } from '@/components/workspaces/scm/review/ChangedFilesReviewDiffStore';
import type { ReviewDiffState } from '@/components/workspaces/scm/review/ChangedFilesReviewDiffBlock';
import { SCM_REVIEW_PREFETCH_CONCURRENCY } from '@/components/workspaces/scm/review/useChangedFilesReviewPrefetch';
import {
  useChangedFilesReviewFind,
  type ChangedFilesReviewFindModel,
  type ReviewFindTarget,
} from '@/components/workspaces/scm/review/useChangedFilesReviewFind';

import type { WalkthroughReading } from './walkthroughReading';

/**
 * Find across a walkthrough's captured code, through the Files review's Find owner. Each place the reading
 * shows code is one Find key: a stop's hunks of one file, or a file's hunks left outside every stop. Keys keep
 * reading order, so stepping walks the stops and then the other changes.
 */
const SEPARATOR = '\u0000';
export function walkthroughStopFindKey(stopId: string, path: string): string {
  return `stop${SEPARATOR}${stopId}${SEPARATOR}${path}`;
}
export function walkthroughOtherFindKey(path: string): string {
  return `other${SEPARATOR}${path}`;
}
export function isWalkthroughOtherFindKey(key: string): boolean { return key.startsWith(`other${SEPARATOR}`); }
function filePathOf(key: string): string {
  return key.slice(key.lastIndexOf(SEPARATOR) + 1);
}

type Connection = Parameters<ChangedFilesReviewFindModel['connect']>[0];

function walkthroughFindInput(
  code: WalkthroughReading['code'],
  reveal: (target: ReviewFindTarget | null) => void,
  canLoadEvidence = false,
): Connection & { deferredPaths: ReadonlySet<string> } {
  const states: Array<readonly [string, ReviewDiffState]> = [];
  const keys: string[] = [];
  const deferredPaths = new Set<string>();
  const add = (key: string, file: { path: string; unifiedDiff: string; unavailableReason: string | null; deferred?: boolean }) => {
    keys.push(key);
    const { unifiedDiff: diff, unavailableReason } = file;
    const pending = canLoadEvidence && file.deferred;
    if (pending) deferredPaths.add(file.path);
    states.push([
      key,
      diff
        ? { status: 'loaded', diff, error: null }
        : pending ? { status: 'idle', diff: '', error: null }
        : {
            status: 'error',
            diff: '',
            error: unavailableReason ?? 'unavailable',
          },
    ]);
  };
  for (const stop of code.stops)
    for (const file of stop.files)
      add(walkthroughStopFindKey(stop.id, file.path), file);
  for (const other of code.others)
    add(walkthroughOtherFindKey(other.path), other);
  return { paths: keys, diffStateSource: createChangedFilesReviewDiffStateSource(states), reveal, filePathOf, deferredPaths };
}

/** Connects the canonical review Find model to one reading (tests and the view use the same projection). */
export function connectWalkthroughFind(
  model: ChangedFilesReviewFindModel,
  reading: WalkthroughReading,
  reveal: (target: ReviewFindTarget | null) => void,
): () => void {
  return model.connect(walkthroughFindInput(reading.code, reveal));
}

export function useWalkthroughFind(
  reading: WalkthroughReading,
  reveal: (target: ReviewFindTarget | null) => void,
  presentEvidence?: (path: string) => Promise<void> | undefined,
): ChangedFilesReviewFindModel {
  const code = reading.code;
  const canLoadEvidence = Boolean(presentEvidence);
  const input = React.useMemo(
    () => walkthroughFindInput(code, reveal, canLoadEvidence),
    [code, reveal, canLoadEvidence],
  );
  const model = useChangedFilesReviewFind(input);
  const isSearching = () => model.getSnapshot().status.kind === 'searching';
  const searching = React.useSyncExternalStore(model.subscribe, isSearching, isSearching);
  // Keep the admitted reads across projection updates and close/reopen. Only the current search can refill their slots.
  const queue = React.useRef({ inFlight: new Set<Promise<void>>(), refill: null as (() => void) | null });
  React.useEffect(() => {
    if (!searching || !presentEvidence) return;
    const pending = input.deferredPaths.values();
    const current = queue.current;
    const refill = () => {
      if (model.getSnapshot().status.kind !== 'searching') return;
      while (current.inFlight.size < SCM_REVIEW_PREFETCH_CONCURRENCY) {
        const next = pending.next();
        if (next.done) return;
        const read = presentEvidence(next.value);
        if (!read || current.inFlight.has(read)) continue;
        current.inFlight.add(read);
        const settle = () => {
          current.inFlight.delete(read);
          current.refill?.();
        };
        void read.then(settle, settle);
      }
    };
    current.refill = refill;
    refill();
    return () => { current.refill = null; };
  }, [input.deferredPaths, model, presentEvidence, searching]);
  return model;
}
