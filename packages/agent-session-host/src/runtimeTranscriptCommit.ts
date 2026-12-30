import { z } from 'zod/mini';
import type { SessionTranscriptObservationProvenanceV1, ToolNormalizationSourceV3 } from '@happier-dev/protocol';
import { FollowPolicyV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';

import type { EphemeralSendResult } from './ephemeralSendOutcome.js';
import { RuntimeTranscriptRequiredAdmissionError } from './runtimeTranscriptAdmissionError.js';
import type { HolderReplayCommit } from './sessionHolderReplayPosition.js';
import type { ACPMessageData, ACPProvider } from './sessionMessageTypes.js';
import { HOLDER_REPLAY_METADATA_KEY } from './streamedTranscriptWriter/holderReplayCoverage.js';
import {
  CommittedTranscriptAdmissionExpiredError,
  type CommittedTranscriptAdmission,
  type CommittedTranscriptMessageOptions,
} from './transcriptPort.js';

/** Private source-to-original-owner contribution. Rule definitions and identities never leave the evaluator. */
export const SessionActivityChangedResultSchema = z.strictObject({
    personalFollow: z.optional(z.strictObject({
        sourceSessionId: z.string().check(z.minLength(1)),
        /** Proven existing source-backed Inbox effect, never a provider callback. */
        accepted: z.optional(z.literal(true)),
        requests: z.optional(z.array(z.strictObject({
            requestId: z.string().check(z.minLength(1)),
            policies: z.array(FollowPolicyV1Schema),
        }))),
        sourceMessage: z.optional(z.strictObject({
            localId: z.string().check(z.minLength(1)),
            seq: z.number().check(z.int(), z.positive()),
            policies: z.array(FollowPolicyV1Schema),
        })),
    })),
});
export type SessionActivityChangedResult = z.infer<typeof SessionActivityChangedResultSchema>;

/** Source-local notification continuation; the outbox still owns commit and cancellation. */
export type SessionPersonalFollowCommit = Readonly<{ localId: string; committedSequence: number;
  personalFollow?: SessionActivityChangedResult['personalFollow'] }>;

export type TranscriptMessageCommitResult = Readonly<{
  persisted: boolean;
  delivered: boolean;
  committedSequence?: number;
  personalFollow?: SessionActivityChangedResult['personalFollow'];
  whenCommitted?: Promise<SessionPersonalFollowCommit | null>;
}>;

export type RuntimeTranscriptProjectionSession = Readonly<{
  sessionId: string;
  /** Recover an exact committed root assistant receipt from a Cloud Session's transcript. */
  readCommittedCloudReplySequence?: (localId: string, signal?: AbortSignal) => Promise<number | undefined>;
  /** Run-scoped transcript targets require a durable marker even for zero-output turns. */
  requiresDurableTurnCompletionMarker?: true;
  /** Joins the exact host publication only when its runtime listener received this completion. */
  readHostTurnCompletionPublication?: (turnId: string) => Promise<void> | undefined;
  /** A Workflow step reads what its Turn used from the transcript; no other Turn keeps that there. */
  isWorkflowTurn?: (turnId: string) => boolean;
  enqueueUserTextMessageCommitted?: (
    text: string,
    opts: CommittedTranscriptMessageOptions,
  ) => Promise<TranscriptMessageCommitResult>;
  enqueueAgentMessageCommitted?: (
    provider: ACPProvider,
    body: ACPMessageData,
    opts: CommittedTranscriptMessageOptions,
  ) => Promise<TranscriptMessageCommitResult>;
  sendAgentMessageEphemeral?: (
    provider: ACPProvider,
    body: ACPMessageData,
    opts: Readonly<{
      localId: string;
      createdAt: number;
      updatedAt?: number;
      meta?: Record<string, unknown>;
      toolNormalizationSource?: ToolNormalizationSourceV3;
    }>,
  ) => EphemeralSendResult;
  getEphemeralStreamConnectionEpoch?: () => number;
}>;

export function assertRequiredTranscriptAdmission(
  admission: CommittedTranscriptAdmission | undefined,
  eventKind: string,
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
  throw new RuntimeTranscriptRequiredAdmissionError('admission_expired', eventKind);
}

export async function commitRequiredRuntimeTranscriptMessage(params: Readonly<{
  session: RuntimeTranscriptProjectionSession;
  provider: ACPProvider;
  body: ACPMessageData;
  toolNormalizationSource?: ToolNormalizationSourceV3;
  localId: string;
  meta?: Record<string, unknown>;
  createdAt?: number;
  updatedAt?: number;
  provenance: SessionTranscriptObservationProvenanceV1;
  eventKind: string;
  admission?: CommittedTranscriptAdmission;
  awaitDelivery?: boolean;
  retainOnPersistenceFailure?: false;
  holderReplay?: HolderReplayCommit;
}>): Promise<TranscriptMessageCommitResult> {
  assertRequiredTranscriptAdmission(params.admission, params.eventKind);
  const opts: CommittedTranscriptMessageOptions = {
    localId: params.localId,
    ...(params.holderReplay ? {
      meta: { ...params.meta, [HOLDER_REPLAY_METADATA_KEY]: { v: 1, ranges: [params.holderReplay.range] } },
    } : params.meta ? { meta: params.meta } : {}),
    ...(params.createdAt === undefined ? {} : { createdAt: params.createdAt }),
    ...(params.updatedAt === undefined ? {} : { updatedAt: params.updatedAt }),
    provenance: params.provenance,
    ...(params.toolNormalizationSource ? { toolNormalizationSource: params.toolNormalizationSource } : {}),
    ...(params.admission === undefined ? {} : { admission: params.admission }),
    ...(params.awaitDelivery === undefined ? {} : { awaitDelivery: params.awaitDelivery }),
    ...(params.retainOnPersistenceFailure === undefined ? {} : { retainOnPersistenceFailure: params.retainOnPersistenceFailure }),
  };
  if (!params.session.enqueueAgentMessageCommitted) {
    throw new RuntimeTranscriptRequiredAdmissionError(
      'durable_enqueue_unavailable',
      params.eventKind,
    );
  }
  try {
    const result = await params.session.enqueueAgentMessageCommitted(params.provider, params.body, opts);
    assertRequiredTranscriptAdmission(params.admission, params.eventKind);
    if (params.admission?.requireDelivery && !result.delivered) {
      throw new RuntimeTranscriptRequiredAdmissionError('delivery_not_confirmed', params.eventKind);
    }
    if (!result.persisted) {
      throw new RuntimeTranscriptRequiredAdmissionError(
        'durable_custody_rejected',
        params.eventKind,
      );
    }
    params.holderReplay?.onCommitted();
    return result;
  } catch (error) {
    if (error instanceof RuntimeTranscriptRequiredAdmissionError) throw error;
    if (error instanceof CommittedTranscriptAdmissionExpiredError) {
      throw new RuntimeTranscriptRequiredAdmissionError('admission_expired', params.eventKind, { cause: error });
    }
    throw new RuntimeTranscriptRequiredAdmissionError(
      'durable_enqueue_failed',
      params.eventKind,
      { cause: error },
    );
  }
}

export async function commitRequiredRuntimeTranscriptUserText(params: Readonly<{
  session: RuntimeTranscriptProjectionSession;
  text: string;
  localId: string;
  meta?: Record<string, unknown>;
  createdAt?: number;
  updatedAt?: number;
  provenance?: SessionTranscriptObservationProvenanceV1;
  eventKind: string;
  admission?: CommittedTranscriptAdmission;
}>): Promise<TranscriptMessageCommitResult> {
  assertRequiredTranscriptAdmission(params.admission, params.eventKind);
  if (!params.session.enqueueUserTextMessageCommitted) {
    throw new RuntimeTranscriptRequiredAdmissionError('durable_enqueue_unavailable', params.eventKind);
  }
  try {
    const result = await params.session.enqueueUserTextMessageCommitted(params.text, {
      localId: params.localId,
      ...(params.meta ? { meta: params.meta } : {}),
      ...(params.createdAt === undefined ? {} : { createdAt: params.createdAt }),
      ...(params.updatedAt === undefined ? {} : { updatedAt: params.updatedAt }),
      provenance: params.provenance ?? { kind: 'non_dependent', source: 'external' },
      ...(params.admission === undefined ? {} : { admission: params.admission }),
    });
    assertRequiredTranscriptAdmission(params.admission, params.eventKind);
    if (params.admission?.requireDelivery && !result.delivered) {
      throw new RuntimeTranscriptRequiredAdmissionError('delivery_not_confirmed', params.eventKind);
    }
    if (!result.persisted) {
      throw new RuntimeTranscriptRequiredAdmissionError('durable_custody_rejected', params.eventKind);
    }
    return result;
  } catch (error) {
    if (error instanceof RuntimeTranscriptRequiredAdmissionError) throw error;
    if (error instanceof CommittedTranscriptAdmissionExpiredError) {
      throw new RuntimeTranscriptRequiredAdmissionError('admission_expired', params.eventKind, { cause: error });
    }
    throw new RuntimeTranscriptRequiredAdmissionError('durable_enqueue_failed', params.eventKind, { cause: error });
  }
}
