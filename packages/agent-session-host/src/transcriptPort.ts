import type { ACPMessageData, ACPProvider } from './sessionMessageTypes.js';
import type { TurnAssistantTextSnapshotStore } from './assistantTextSnapshot.js';
import type { EphemeralSendResult } from './ephemeralSendOutcome.js';
import type { SessionTranscriptObservationProvenanceV1, ToolNormalizationSourceV3 } from '@happier-dev/protocol';
import type { SessionFollowTerminalAckFactsV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';

export function buildAcpTranscriptAgentEnvelope(opts: {
  provider: string;
  body: unknown;
  meta: Record<string, unknown>;
}): {
  role: 'agent';
  content: { type: 'acp'; agentId: string; data: unknown };
  meta: Record<string, unknown>;
} {
  return {
    role: 'agent',
    content: {
      type: 'acp',
      agentId: opts.provider,
      data: opts.body,
    },
    meta: opts.meta,
  };
}

export function buildUserTextTranscriptEnvelope<Meta extends Record<string, unknown>>(
  text: string,
  meta: Meta,
): { role: 'user'; content: { type: 'text'; text: string }; meta: Meta } {
  return { role: 'user', content: { type: 'text', text }, meta };
}

export function resolveCommittedAcpTranscriptTimestamps(
  opts: Pick<CommittedTranscriptMessageOptions, 'createdAt' | 'updatedAt' | 'meta'>,
): { createdAt: number; updatedAt: number } {
    const streamSegmentMeta = opts.meta?.happierStreamSegmentV1;
    const metaRecord = streamSegmentMeta && typeof streamSegmentMeta === 'object'
        ? streamSegmentMeta as Record<string, unknown> : null;
    const createdAt = typeof opts.createdAt === 'number' && Number.isFinite(opts.createdAt)
        ? Math.max(0, Math.trunc(opts.createdAt))
        : metaRecord && typeof metaRecord.startedAtMs === 'number' && Number.isFinite(metaRecord.startedAtMs)
            ? Math.max(0, Math.trunc(metaRecord.startedAtMs)) : Date.now();
    const updatedAt = typeof opts.updatedAt === 'number' && Number.isFinite(opts.updatedAt)
        ? Math.max(createdAt, Math.trunc(opts.updatedAt))
        : metaRecord && typeof metaRecord.updatedAtMs === 'number' && Number.isFinite(metaRecord.updatedAtMs)
            ? Math.max(createdAt, Math.trunc(metaRecord.updatedAtMs))
            : createdAt;
    return { createdAt, updatedAt };
}

export function resolveCommittedUserTranscriptTimestamps(
  opts: Pick<CommittedTranscriptMessageOptions, 'createdAt' | 'updatedAt'>,
): { createdAt: number; updatedAt: number } {
    const createdAt = typeof opts.createdAt === 'number' && Number.isFinite(opts.createdAt)
        ? Math.max(0, Math.trunc(opts.createdAt)) : Date.now();
    const updatedAt = typeof opts.updatedAt === 'number' && Number.isFinite(opts.updatedAt)
        ? Math.max(createdAt, Math.trunc(opts.updatedAt)) : createdAt;
    return { createdAt, updatedAt };
}

export type CommittedTranscriptAdmission = Readonly<{
  signal: AbortSignal;
  deadlineAtMs?: number;
  /** Ordered live terminal observations must reach Home before later input acceptance. */
  requireDelivery?: boolean;
  /**
   * Aborts when the owner stops waiting for Home: a required delivery then ends once the row is in the
   * local outbox, which still sends it. Unlike `signal`, it never prevents the row from being stored.
   */
  localCustodySuffices?: AbortSignal;
  /** Initial native replay can reuse an identical source identity the journal already owns. */
  reconcileNativeReplay?: true;
}>;

export class CommittedTranscriptAdmissionExpiredError extends Error {
  readonly code = 'committed_transcript_admission_expired';

  constructor() {
    super('Committed transcript admission expired');
    this.name = 'CommittedTranscriptAdmissionExpiredError';
  }
}

export function assertCommittedTranscriptAdmission(
  admission: CommittedTranscriptAdmission | undefined,
): void {
  if (
    !admission
    || (
      !admission.signal.aborted
      && (
        admission.deadlineAtMs === undefined
        || Date.now() < admission.deadlineAtMs
      )
    )
  ) {
    return;
  }
  throw new CommittedTranscriptAdmissionExpiredError();
}

/** Whether a commit result is all this admission waits for. */
export function isCommittedTranscriptAdmissionSatisfied(
  admission: CommittedTranscriptAdmission | undefined,
  result: Readonly<{ persisted: boolean; delivered: boolean }>,
): boolean {
  return result.persisted
    && (result.delivered || !admission?.requireDelivery || admission.localCustodySuffices?.aborted === true);
}

export type CommittedTranscriptDeliveryOptions = Readonly<{
  admission?: CommittedTranscriptAdmission;
  /** Observe the existing outbox ACK without delaying local publication. */
  observeCommitSignal?: AbortSignal;
  /** Resolve after durable local custody even when Home delivery is still in flight. */
  awaitDelivery?: boolean;
  /** An unadmitted projection can become false if its owner settles on an admission error. */
  retainOnPersistenceFailure?: false;
}>;

export type CommittedTranscriptMessageOptions = CommittedTranscriptDeliveryOptions & Readonly<{
  /** Selected runtime provenance; independent of the transcript transport codec. */
  toolNormalizationSource?: ToolNormalizationSourceV3;
  localId: string;
  meta?: Record<string, unknown>;
  createdAt?: number;
  updatedAt?: number;
  provenance: SessionTranscriptObservationProvenanceV1;
  /** What changed since this localId's last Home-acknowledged commit; Home still stores `body`. */
  append?: CommittedTranscriptAppend;
}>;

/**
 * The text appended since the writer's last Home-acknowledged commit of the same localId. Home
 * relays it to live consumers in place of the whole message when its stored row is that base.
 */
export type CommittedTranscriptAppend = Readonly<{
  /** The full message's record shape carrying only the appended text (and the current meta). */
  body: ACPMessageData;
  /** Text length of the acknowledged base commit. */
  baseLength: number;
  /** The acknowledged base commit's source `updatedAt` (its segment meta `updatedAtMs`). */
  baseUpdatedAt: number;
  /** Text length after the append; sealed with `baseLength` and the localId inside the append. */
  length: number;
}>;

export type CommittedTranscriptOriginal = Readonly<{ localId: string; committedSequence: number;
  /** Home's terminal follow facts from this write's ack; consumed only by the Follow notification of this commit. */
  followRoutes?: SessionFollowTerminalAckFactsV1 }>;

/** Native child input observations retain their Run's existing transcript sidechain. */
export type CommittedTranscriptUserMessageOptions = CommittedTranscriptMessageOptions & Readonly<{
  sidechainId?: string;
}>;

export type TranscriptSessionPort = Readonly<{
  turnAssistantTextSnapshotStore?: TurnAssistantTextSnapshotStore;
  sendAgentMessageEphemeral?: (
    provider: ACPProvider,
    body: ACPMessageData,
    opts: {
      toolNormalizationSource?: ToolNormalizationSourceV3;
      localId: string;
      meta?: Record<string, unknown>;
      createdAt: number;
      updatedAt?: number;
      /** Live-stream tick this full snapshot corresponds to (delta-chaining checkpoint anchor). */
      tick?: number;
    },
  ) => EphemeralSendResult;
  /**
   * Emit a live delta tick: `body` carries ONLY the text appended since the previous live emission
   * for this segment. Sessions that do not implement this receive full snapshots on every live
   * emission (the pre-delta behavior); the streamed transcript writer only emits deltas when this
   * method exists.
   */
  sendAgentMessageEphemeralDelta?: (
    provider: ACPProvider,
    body: ACPMessageData,
    opts: {
      toolNormalizationSource?: ToolNormalizationSourceV3;
      localId: string;
      tick: number;
      baseLength: number;
      createdAt: number;
      updatedAt?: number;
      meta?: Record<string, unknown>;
      /** The segment's full current body, observed locally only (never sent). */
      snapshotBody?: ACPMessageData;
    },
  ) => EphemeralSendResult;
  /**
   * Monotonic counter that increases whenever the underlying live transport (re)connects. The
   * streamed transcript writer emits a full snapshot after an epoch change so receivers resync
   * after reconnects.
   */
  getEphemeralStreamConnectionEpoch?: () => number;
  enqueueAgentMessageCommitted?: (
    provider: ACPProvider,
    body: ACPMessageData,
    opts: CommittedTranscriptMessageOptions,
  ) => Promise<Readonly<{ persisted: boolean; delivered: boolean; committedSequence?: number }>>;
}>;
