import type { EphemeralSendFailureReason, EphemeralSendOutcome } from '../ephemeralSendOutcome.js';
import type { ReadStreamEnvironment } from './env.js';
import type { CommittedTranscriptAdmission, TranscriptSessionPort } from '../transcriptPort.js';
import type { HolderReplayCommit } from '../sessionHolderReplayPosition.js';
import type { StreamedTranscriptSegmentKind } from './segmentKey.js';
import type { StreamedTranscriptSegmentState } from './segmentRuntime.js';

export type StreamedTranscriptWriterSession = TranscriptSessionPort;

export type StreamedTranscriptCheckpoint = Readonly<{
  localId: string;
  startedAtMs: number;
  text: string;
  textGeneration: number;
}>;

export type StreamedTranscriptWriter = Readonly<{
  restoreCheckpoint: (kind: StreamedTranscriptSegmentKind, checkpoint: StreamedTranscriptCheckpoint, streamMessageId?: string) => void;
  appendAssistantDelta: (deltaText: string, opts?: { sidechainId?: string | null; meta?: Readonly<Record<string, unknown>>; holderReplay?: HolderReplayCommit; sourceMessageId?: string; streamMessageId?: string }) => void;
  appendThinkingDelta: (deltaText: string, opts?: { sidechainId?: string | null; holderReplay?: HolderReplayCommit }) => void;
  overrideAssistantText: (text: string, opts?: { sidechainId?: string | null; sourceMessageId?: string; streamMessageId?: string }) => boolean;
  overrideThinkingText: (text: string, opts?: { sidechainId?: string | null }) => boolean;
  enableDurableCommits: () => void;
  discard: () => void;
  hasPendingSegments: () => boolean;
  finalizeSegment: (opts: {
    kind: StreamedTranscriptSegmentKind;
    sidechainId: string | null;
    text: string | undefined;
    sourceMessageId: string;
    holderReplay?: HolderReplayCommit;
    admission?: CommittedTranscriptAdmission;
    /** Keep the acknowledged segment until its existing foreground boundary consumes it. */
    retainForTurnEnd?: boolean;
    /** A row-local tail may replace text only while the row is open. */
    textForOpenSegmentOnly?: true;
    /** Clear all retained rows named by this source ID. */
    withdrawn?: true;
  }) => Promise<StreamedTranscriptFlushSummary | null>;
  flushAll: (opts: {
    reason: 'tool-call-boundary' | 'turn-end' | 'abort' | 'handover';
    interruptedReason?: string;
    admission?: CommittedTranscriptAdmission;
    keepOpen?: boolean;
    retainNamedForTurnEnd?: true;
  }) => Promise<StreamedTranscriptFlushSummary>;
}>;

export type StreamedTranscriptSegmentFlushSummary = Readonly<{
  localId: string;
  meta?: Readonly<Record<string, unknown>>;
  kind: StreamedTranscriptSegmentKind;
  sidechainId: string | null;
  sawText: boolean;
  withdrawn?: true;
  didDurablyFlush: boolean;
  /** The final snapshot reached Home, rather than only the local durable outbox. */
  didDeliver: boolean;
  /** Home's receipt for this exact snapshot; absent for journal-only custody. */
  committedSequence?: number;
  lastCommittedState: StreamedTranscriptSegmentState | null;
  /** The cut-off reply's identities and the way to attach the committed source to its row. */
  interrupted?: Readonly<{
    text: string;
    sourceMessageId?: string;
    streamMessageId?: string;
    nameSource: (sourceMessageId: string, admission?: CommittedTranscriptAdmission) => Promise<StreamedTranscriptFlushSummary>;
  }>;
}>;

export type StreamedTranscriptFlushSummary = Readonly<{
  assistant: Readonly<{ sawText: boolean; didDurablyFlush: boolean }>;
  assistantRoot: Readonly<{ sawText: boolean; didDurablyFlush: boolean }>;
  thinking: Readonly<{ sawText: boolean; didDurablyFlush: boolean }>;
  thinkingRoot: Readonly<{ sawText: boolean; didDurablyFlush: boolean }>;
  segments: ReadonlyArray<StreamedTranscriptSegmentFlushSummary>;
  /** Previously acknowledged rows this withdrawal revised, even when the revision is queued locally. */
  withdrawnMessageSeqs?: readonly number[];
}>;

export type StreamedTranscriptWriterRuntime = Readonly<{
  readEnvironment: ReadStreamEnvironment;
  createEphemeralSendFailure: (reason: EphemeralSendFailureReason, epoch: unknown, error?: unknown) => Extract<EphemeralSendOutcome, { accepted: false }>;
  normalizeEphemeralSendOutcome: (outcome: unknown, epoch: unknown) => EphemeralSendOutcome;
  serializeError: (error: unknown) => Record<string, unknown>;
  logger: Readonly<{
    debug: (message: string, details: Record<string, unknown>) => void;
    infoFile: (message: string, details: Record<string, unknown>) => void;
  }>;
}>;
