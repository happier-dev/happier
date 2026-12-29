import type { StreamedTranscriptSegmentKey, StreamedTranscriptSegmentKind } from './segmentKey.js';
import type { LiveDeliveryState } from './liveDeliveryState.js';
import type { HolderReplayCommit, HolderReplayRange } from '../sessionHolderReplayPosition.js';

export type DurableCommitFailureIncident = {
  firstError: Record<string, unknown>;
  count: number;
  suppressedCount: number;
};

export type StreamedTranscriptSegmentState = 'streaming' | 'complete' | 'interrupted';

export type StreamedTranscriptSegmentRuntime = {
  key: StreamedTranscriptSegmentKey;
  kind: StreamedTranscriptSegmentKind;
  sidechainId: string | null;
  segmentLocalId: string;
  /** Captured when the segment starts; delayed writes keep that input's correlation. */
  meta?: Readonly<Record<string, unknown>>;
  sourceMessageId?: string;
  streamMessageId?: string;
  startedAtMs: number;
  accumulatedText: string;
  finishFromStream?: true;
  holderReplayRanges?: HolderReplayRange[];
  pendingHolderReplayCommits?: HolderReplayCommit[];
  textVersion: number;
  /** Bumped by each non-append rewrite; receivers never splice text of different generations. */
  textGeneration: number;
  didWriteDurable: boolean;
  appendOnlySinceLastDurableSnapshot: boolean;
  lastDurableText: string;
  lastCheckpointAtMs: number;
  lastCheckpointTextLen: number;
  lastCommittedTextVersion: number;
  lastCommittedState: StreamedTranscriptSegmentState | null;
  lastCommittedDelivered: boolean;
  lastCommittedSequence?: number;
  /** Source `updatedAt` of the last Home-acknowledged commit: the base a durable append names. */
  lastCommittedSourceUpdatedAtMs?: number;
  lastCommitFailedAtMs: number;
  durableCommitFailure: DurableCommitFailureIncident | null;
  durableRetryNotBeforeMs: number;
  liveDelivery: LiveDeliveryState;
  durableCheckpointTimer: ReturnType<typeof setTimeout> | null;
  liveSnapshotTimer: ReturnType<typeof setTimeout> | null;
  terminalIntent: {
    state: 'complete' | 'interrupted';
    interruptedReason?: string;
    withdrawn?: true;
  } | null;
  isCommittingDurable: boolean;
  pendingDurableCommit: { state: StreamedTranscriptSegmentState; interruptedReason?: string } | null;
  idleWaiters: Array<() => void>;
};

export function waitForSegmentDrain(segment: StreamedTranscriptSegmentRuntime): Promise<void> {
  if (!segment.isCommittingDurable && !segment.pendingDurableCommit) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    segment.idleWaiters.push(resolve);
  });
}
