import { readStreamedTranscriptSourceMessageId } from './streamedTranscriptSourceMessageId.js';

import type { CommittedHolderReplayStream } from './streamedTranscriptWriter/holderReplayCoverage.js';

export type ObserveCommittedTranscriptMeta = (meta: unknown, seq?: unknown, openStream?: CommittedHolderReplayStream) => void;

export type CommittedTranscriptLocalIdBaseline = Readonly<{
  localIds: Set<string>;
  complete: boolean;
}>;

const committedLocalIdsBySession = new WeakMap<object, Set<string>>();
const readCurrentSessionByStandIn = new WeakMap<object, () => object>();

/** Live projection and follow retain the same custody identities for the Session lifetime. */
export function getSessionCommittedTranscriptLocalIds(session: object): Set<string> {
  const readCurrentSession = readCurrentSessionByStandIn.get(session);
  if (readCurrentSession) return getSessionCommittedTranscriptLocalIds(readCurrentSession());
  let localIds = committedLocalIdsBySession.get(session);
  if (!localIds) {
    localIds = new Set<string>();
    committedLocalIdsBySession.set(session, localIds);
  }
  return localIds;
}

/** An object that stands in for the current Session keeps no identities of its own: that Session's client reads them from Home. */
export function followCurrentSessionCommittedTranscriptLocalIds(standIn: object, readCurrentSession: () => object): void {
  readCurrentSessionByStandIn.set(standIn, readCurrentSession);
}

/** A new Run transcript target writes through its parent Session's durable identity owner. */
export function shareSessionCommittedTranscriptLocalIds(target: object, session: object): void {
  committedLocalIdsBySession.set(target, getSessionCommittedTranscriptLocalIds(session));
}

const launchCreationTimesByLocalIds = new WeakMap<object, Map<string, number>>();

/** Result rows that still hold only a background launch, with the creation time a later answer has to keep. */
export function getCommittedLaunchCreationTimes(localIds: Set<string>): Map<string, number> {
  let creationTimes = launchCreationTimesByLocalIds.get(localIds);
  if (!creationTimes) {
    creationTimes = new Map();
    launchCreationTimesByLocalIds.set(localIds, creationTimes);
  }
  return creationTimes;
}

type TranscriptLocalIdBaselinePage = Readonly<{
  messages: readonly Readonly<{
    seq?: unknown;
    localId?: unknown;
    meta?: unknown;
    openStream?: CommittedHolderReplayStream;
    /** The identity under which this stored row's source would replay it. */
    replayLocalId?: string;
    /** Set when this row acknowledges a background launch and holds no result yet. */
    launchCreatedAtMs?: number;
  }>[];
  hasMore: boolean;
  nextBeforeSeq: number | null;
}>;

export async function loadCommittedTranscriptLocalIdBaseline(params: Readonly<{
  localIds?: Set<string>;
  signal?: AbortSignal;
  deadlineAtMs?: number;
  observeCommittedMeta?: ObserveCommittedTranscriptMeta;
  fetchPage(input: Readonly<{
    limit: number;
    beforeSeq?: number;
    signal?: AbortSignal;
    deadlineAtMs?: number;
  }>): Promise<TranscriptLocalIdBaselinePage>;
}>): Promise<CommittedTranscriptLocalIdBaseline> {
  const localIds = params.localIds ?? new Set<string>();
  let beforeSeq: number | undefined;
  let complete = true;

  // Completeness belongs to the containing follow admission, not a total-row
  // cutoff. Keep only identities and discard each transport page after reading.
  for (;;) {
    params.signal?.throwIfAborted();
    const page = await params.fetchPage({
      limit: 500,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
      ...(params.signal === undefined ? {} : { signal: params.signal }),
      ...(params.deadlineAtMs === undefined
        ? {}
        : { deadlineAtMs: params.deadlineAtMs }),
    });
    for (const row of page.messages) {
      params.observeCommittedMeta?.(row.meta, row.seq, row.openStream);
      if (row.replayLocalId) localIds.add(row.replayLocalId);
      if (typeof row.localId === 'string' && row.localId.trim().length > 0) {
        localIds.add(row.localId);
        if (row.launchCreatedAtMs === undefined) getCommittedLaunchCreationTimes(localIds).delete(row.localId);
        else getCommittedLaunchCreationTimes(localIds).set(row.localId, row.launchCreatedAtMs);
        const sourceMessageId = readStreamedTranscriptSourceMessageId(row.localId, row.meta);
        if (sourceMessageId) localIds.add(sourceMessageId);
      }
    }
    if (!page.hasMore) break;
    if (
      page.messages.length === 0
      || page.nextBeforeSeq === null
      || (beforeSeq !== undefined && page.nextBeforeSeq >= beforeSeq)
    ) {
      complete = false;
      break;
    }
    beforeSeq = page.nextBeforeSeq;
  }

  return Object.freeze({
    localIds,
    complete,
  });
}
