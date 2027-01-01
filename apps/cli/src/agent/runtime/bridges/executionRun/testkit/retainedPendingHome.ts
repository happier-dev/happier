import { z } from 'zod';
import type { SessionMessageContent } from '@/api/types';
import type { SessionInputAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import {
  SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1,
  SessionPendingAdmissionSettlementRequestV1Schema,
  SessionPendingAdmissionSettlementResponseV1Schema,
} from '@happier-dev/protocol/sessions/messages/sessionPendingAdmissionSettlementV1';
import {
  SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2,
  SESSION_PENDING_EXECUTION_RUN_ACCEPTED_EVENT_V2,
  SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2,
  SessionPendingExecutionRunBlockRequestV2Schema,
  SessionPendingExecutionRunBlockResponseV2Schema,
  SessionExecutionRunPendingEnqueueRequestV1Schema,
  SessionPendingExecutionRunMaterializeNextRequestV2Schema,
  SessionPendingExecutionRunMaterializeNextResponseV2Schema,
  SessionPendingExecutionRunAcceptedRequestV2Schema,
  SessionPendingExecutionRunAcceptedResponseV2Schema,
  type SessionPendingExecutionRunMaterializeNextRequestV2,
} from '@happier-dev/protocol/sessions/messages/sessionPendingExecutionRunMachineAdmissionV2';
import {
  SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1,
  SESSION_MESSAGE_REPLY_RELEASE_SOURCE_TURN_EVENT_V1,
  SessionMessageReplyAccountMutationV1Schema,
  SessionMessageReplyMutationResultV1Schema,
  SessionMessageReplyMutationV1Schema,
  SessionMessageReplyReadResultV1Schema,
  type SessionMessageReplyAdmissionV1,
  type SessionMessageReplyProgressV1,
  type SessionMessageReplyReadResultV1,
} from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import {
  SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1,
  PendingMessageRequestedActionV1Schema,
  PendingNativeAnswerReadRequestV1Schema,
  resolvePendingPriorityInvocation,
  type PendingForegroundState,
  type PendingNativeAnswerReadResultV1,
  type PendingRequestedActionV1,
} from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import type { PendingDeliveryBlockedReason } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import type { PendingProviderAction } from '@happier-dev/protocol/sessions/pending/pendingProviderAction';
import type { SessionMessageDeliveryResolutionV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageDeliveryResolutionV1';

type PendingInput = {
  localId: string;
  content: SessionMessageContent;
  requestedAction?: PendingRequestedActionV1;
  reply?: SessionMessageReplyAdmissionV1;
  inputAdmissionReceipt?: SessionInputAdmissionReceiptV1 | null;
};
/** `blocked` is what the person reads beside an input nobody can take: the reason and its cause. */
type TargetInput = PendingInput & { blocked?: { reason: PendingDeliveryBlockedReason; runtimeIssueV1?: SessionRuntimeIssueV1 } };
type CommittedInput = PendingInput & { id: string; seq: number; createdAt: number; updatedAt: number;
  deliveryResolution?: SessionMessageDeliveryResolutionV1 };

/** Home HTTP/Socket.IO boundary extracted from the retained-target recovery
 * fixture. SessionClient still owns admission, materialization and native custody. */
export function createRetainedPendingHome(options: Readonly<{
  sessionId: string;
  authorAccountId: string | null;
  inputAdmissionReceipt: SessionInputAdmissionReceiptV1;
  onEnqueued(runId: string, pendingVersion: number): void;
  commit(input: PendingInput & { sidechainId: string; authorAccountId: string | null; deliveryResolution?: SessionMessageDeliveryResolutionV1 }): CommittedInput;
  onAccepted?(): void;
  onReplySettled?(requestLocalId: string): void;
  onMaterialize?(request: SessionPendingExecutionRunMaterializeNextRequestV2): void;
  onRejected?(code: string): void;
  refuseClaimAdmissionForLocalId?: string;
}>) {
  const targets = new Map<string, { rows: TargetInput[]; claimed?: TargetInput; claimedAction?: PendingProviderAction;
    version: number; claimCount: number }>();
  /** What a sender that asked for a reply can read about its original message. */
  const replies = new Map<string, SessionMessageReplyProgressV1>();
  const target = (runId: string) => {
    let current = targets.get(runId);
    if (!current) {
      current = { rows: [], version: 0, claimCount: 0 };
      targets.set(runId, current);
    }
    return current;
  };
  const waiting = (runId: string) => target(runId).rows.filter(row => !row.blocked);
  /** As the Server: a claimed input is a hard predecessor, "wait for turn" is held until the Agent is ready,
   * and an input that asks for the working turn goes before those that wait. */
  const selectNext = (runId: string, foreground: PendingForegroundState) => {
    const state = target(runId);
    if (state.claimed) return { input: state.claimed, action: state.claimedAction ?? 'send' as const };
    const priority = waiting(runId).map(input => ({ input,
      action: resolvePendingPriorityInvocation(input.requestedAction?.kind ?? 'enqueue', foreground, true) }))
      .find((row): row is { input: TargetInput; action: PendingProviderAction } => row.action !== null);
    const ordinary = foreground === 'ready' ? waiting(runId)[0] : undefined;
    return priority ?? (ordinary && { input: ordinary, action: 'send' as const });
  };
  const assertSession = (sessionId: string) => {
    if (sessionId !== options.sessionId) throw new Error('Pending request belongs to another fixture Session');
  };
  const admit = (runId: string, input: PendingInput, inputAdmissionReceipt?: SessionInputAdmissionReceiptV1 | null) => {
    const state = target(runId);
    state.rows.push({ localId: input.localId, content: input.content, requestedAction: input.requestedAction, inputAdmissionReceipt });
    if (input.reply) replies.set(input.localId, { v: 1, ...input.reply, disposition: 'observing' });
    state.version += 1;
    options.onEnqueued(runId, state.version);
    return { didWrite: true, terminal: false };
  };
  return {
    /** The input Home still holds for this Run: the claimed one, else the first waiting one. */
    readPending: (runId: string): PendingInput | undefined => target(runId).claimed ?? waiting(runId)[0],
    /** Every input Home still shows for this Run, with the state the App renders. */
    readRows: (runId: string) => target(runId).rows.map(({ blocked, inputAdmissionReceipt, ...row }) => {
      const receipt = inputAdmissionReceipt === undefined ? options.inputAdmissionReceipt : inputAdmissionReceipt;
      return {
        ...row, status: 'queued' as const,
        ...(receipt?.verifiedPresentUser && receipt.sessionRelationship === 'owner'
          && !receipt.sentByEmbedVisitor && !receipt.callerInputConstraints ? { personMessageAt: 1 } : {}),
        ...(inputAdmissionReceipt?.issuer === 'authenticatedMachine' && inputAdmissionReceipt.startedWorkReturn
          ? { startedWorkReturnAdmitted: true as const } : {}),
        deliveryStatus: blocked ? { status: 'blocked' as const, ...blocked }
          : { status: row.localId === target(runId).claimed?.localId ? 'delivering' as const : 'queued' as const },
      };
    }),
    withdraw(runId: string, localId: string) {
      const state = target(runId);
      const row = state.rows.find(input => input.localId === localId);
      if (!row || row === state.claimed) return 'delivery_unknown' as const;
      state.rows = state.rows.filter(input => input !== row);
      options.onEnqueued(runId, ++state.version);
      return 'removed' as const;
    },
    readClaimed: (runId: string) => target(runId).claimed,
    readClaimCount: (runId: string) => target(runId).claimCount,
    readReply: (localId: string): SessionMessageReplyReadResultV1 => {
      const progress = replies.get(localId);
      return SessionMessageReplyReadResultV1Schema.parse(progress ? { v: 1, status: 'available', progress } : { v: 1, status: 'none' });
    },
    /** The waiting sender takes the settled answer inline, or lets go of it. */
    observeReply(localId: string, raw: unknown) {
      const { kind } = SessionMessageReplyAccountMutationV1Schema.parse(raw);
      const reply = replies.get(localId);
      if (!reply || (kind !== 'inline' && kind !== 'release') || kind === 'inline' && !reply.outcome) {
        return SessionMessageReplyMutationResultV1Schema.parse({ v: 1, ok: false, error: reply ? 'conflict' : 'unavailable' });
      }
      const progress = { ...reply, disposition: kind === 'inline' ? 'inline' as const : 'released' as const };
      replies.set(localId, progress);
      return SessionMessageReplyMutationResultV1Schema.parse({ v: 1, ok: true, progress });
    },
    inputAdmissionReceipt: options.inputAdmissionReceipt,
    admit,
    enqueue(runId: string, raw: unknown) {
      const input = SessionExecutionRunPendingEnqueueRequestV1Schema.parse(raw);
      return admit(runId, input);
    },
    updateAction(runId: string, localId: string, raw: unknown) {
      const { requestedAction } = z.strictObject({ requestedAction: PendingMessageRequestedActionV1Schema }).parse(raw);
      const state = target(runId);
      const input = state.rows.find(row => row.localId === localId);
      if (!input || input === state.claimed) return null;
      input.requestedAction = requestedAction;
      state.version += 1;
      options.onEnqueued(runId, state.version);
      return { ok: true, didUpdate: true, requestedAction, pendingVersion: state.version,
        recipient: { kind: 'execution_run', runId } };
    },
    answer(event: string, raw: unknown): unknown | null {
      if (event === SESSION_PENDING_NATIVE_ANSWER_READ_EVENT_V1) {
        PendingNativeAnswerReadRequestV1Schema.parse(raw);
        return { ok: true, answer: null } satisfies PendingNativeAnswerReadResultV1;
      }
      if (event === SESSION_PENDING_EXECUTION_RUN_MATERIALIZE_NEXT_EVENT_V2) {
        const request = SessionPendingExecutionRunMaterializeNextRequestV2Schema.parse(raw);
        assertSession(request.sessionId);
        options.onMaterialize?.(request);
        const state = target(request.recipient.runId);
        const next = selectNext(request.recipient.runId, request.foregroundState);
        const input = next?.input;
        const base = { v: 2, ok: true, recipient: request.recipient, sidechainId: request.sidechainId,
          authorAccountId: options.authorAccountId, pendingCount: 0, pendingBlockedCount: 0,
          pendingVersion: state.version, deliveryState: { mode: 'provider', unresolved: Boolean(input) } };
        if (!next || !input) return SessionPendingExecutionRunMaterializeNextResponseV2Schema.parse({ ...base, didMaterialize: false });
        if (!state.claimed) state.claimCount += 1;
        state.claimed = input;
        state.claimedAction = next.action;
        return SessionPendingExecutionRunMaterializeNextResponseV2Schema.parse({ ...base,
          didMaterialize: true, didWrite: false, message: { id: null, seq: null, localId: input.localId, content: input.content,
            inputAdmissionReceipt: input.inputAdmissionReceipt === undefined ? options.inputAdmissionReceipt : input.inputAdmissionReceipt,
            messageRole: 'user', providerAction: next.action,
            requestedAction: input.requestedAction ?? { v: 1, kind: 'enqueue' }, createdAt: 1, updatedAt: state.claimCount } });
      }
      if (event === SESSION_PENDING_ADMISSION_SETTLEMENT_EVENT_V1) {
        const request = SessionPendingAdmissionSettlementRequestV1Schema.parse(raw);
        assertSession(request.sessionId);
        if (request.localId === options.refuseClaimAdmissionForLocalId) {
          return SessionPendingAdmissionSettlementResponseV1Schema.parse({ v: 1,
            result: { status: 'rejected', code: 'session_input_source_authority_mismatch' } });
        }
        if (request.decision.kind === 'reject') {
          options.onRejected?.(request.decision.code);
          return SessionPendingAdmissionSettlementResponseV1Schema.parse({ v: 1,
            result: { status: 'rejected', code: request.decision.code } });
        }
        const row = [...targets.values()].flatMap(value => value.rows).find(input => input.localId === request.localId);
        if (row) row.content = request.decision.finalContent;
        return SessionPendingAdmissionSettlementResponseV1Schema.parse({ v: 1,
          result: { status: 'accepted', localId: request.localId } });
      }
      if (event === SESSION_PENDING_EXECUTION_RUN_ACCEPTED_EVENT_V2) {
        const request = SessionPendingExecutionRunAcceptedRequestV2Schema.parse(raw);
        assertSession(request.sessionId);
        const state = target(request.recipient.runId);
        if (!state.claimed) throw new Error('Expected accepted delivery content');
        // Mirror pendingMessageService's committed provider acceptance. The real
        // durable reader must see the host's facts on the stored transcript row.
        const message = options.commit({ ...state.claimed, localId: request.localId, sidechainId: request.sidechainId,
          inputAdmissionReceipt: state.claimed.inputAdmissionReceipt === undefined ? options.inputAdmissionReceipt : state.claimed.inputAdmissionReceipt,
          authorAccountId: options.authorAccountId,
          ...(request.acceptedDelivery === undefined ? {} : { deliveryResolution: {
            v: 1, kind: 'provider_accepted', content: request.acceptedDelivery,
          } }) });
        const reply = replies.get(request.localId);
        if (reply && request.acceptedTurn) replies.set(request.localId, { ...reply, acceptedTurnId: request.acceptedTurn.turnId });
        const { requestedAction = { v: 1, kind: 'enqueue' }, localId } = state.claimed;
        state.rows = state.rows.filter(row => row.localId !== localId);
        state.claimed = undefined;
        state.version += 1;
        options.onAccepted?.();
        return SessionPendingExecutionRunAcceptedResponseV2Schema.parse({ v: 2,
          recipient: request.recipient, sidechainId: request.sidechainId,
          result: { ok: true, didResolve: true, pendingCount: 0, pendingBlockedCount: 0, pendingVersion: state.version,
            message: { ...message, providerAction: 'send', requestedAction } } });
      }
      if (event === SESSION_PENDING_EXECUTION_RUN_BLOCK_EVENT_V2) {
        const request = SessionPendingExecutionRunBlockRequestV2Schema.parse(raw);
        assertSession(request.sessionId);
        if (request.recipient.kind !== 'execution_run') throw new Error('Expected an execution Run recipient');
        const { runId } = request.recipient;
        const state = target(runId);
        const row = state.rows.find(input => input.localId === request.localId);
        if (request.reason === 'preparation_pending') {
          const result = !row ? { ok: false as const, error: 'not-found' as const }
            : !state.claimed ? { ok: true as const, didUpdate: false }
            : state.claimed !== row || request.claimUpdatedAt !== state.claimCount
              ? { ok: false as const, error: 'delivery-settlement-conflict' as const }
              : { ok: true as const, didUpdate: true };
          if (result.ok && result.didUpdate) {
            state.claimed = undefined;
            state.claimedAction = undefined;
            options.onEnqueued(runId, ++state.version);
          }
          return SessionPendingExecutionRunBlockResponseV2Schema.parse({ v: 2, recipient: request.recipient,
            localId: request.localId, result: { ...result, ...(result.ok ? {
              pendingCount: 0, pendingBlockedCount: 0, pendingVersion: state.version,
            } : {}) } });
        }
        // As the Server: an added message the Agent could not take now goes back to wait for its own turn.
        const waits = request.reason === 'conditional_steer_unavailable';
        if (row && waits) {
          if (state.claimed !== row || state.claimedAction !== 'steer' || row.requestedAction?.kind !== 'steer_if_active') {
            throw new Error('Only a claimed added message can go back to waiting');
          }
          row.requestedAction = { v: 1, kind: 'enqueue' };
          state.version += 1;
        } else if (row) row.blocked = { reason: request.reason, ...(request.runtimeIssueV1 ? { runtimeIssueV1: request.runtimeIssueV1 } : {}) };
        if (state.claimed === row) state.claimed = undefined;
        return SessionPendingExecutionRunBlockResponseV2Schema.parse({ v: 2, recipient: request.recipient, localId: request.localId,
          result: { ok: true, didUpdate: Boolean(row), pendingCount: 0, pendingBlockedCount: 0, pendingVersion: state.version } });
      }
      if (event === SESSION_MESSAGE_REPLY_MUTATE_EVENT_V1) {
        const request = SessionMessageReplyMutationV1Schema.parse(raw);
        assertSession(request.requestSessionId);
        const reply = replies.get(request.requestLocalId);
        // Only the accepted turn answers, and its first answer stays.
        if (!reply || request.operation.kind !== 'fulfill' || request.operation.turnId !== reply.acceptedTurnId || reply.outcome) {
          return SessionMessageReplyMutationResultV1Schema.parse({ v: 1, ok: false, error: reply ? 'conflict' : 'unavailable' });
        }
        const progress = { ...reply, outcome: request.operation.outcome };
        replies.set(request.requestLocalId, progress);
        options.onReplySettled?.(request.requestLocalId);
        return SessionMessageReplyMutationResultV1Schema.parse({ v: 1, ok: true, progress });
      }
      if (event === SESSION_MESSAGE_REPLY_RELEASE_SOURCE_TURN_EVENT_V1) return { v: 1, ok: true };
      return null;
    },
  };
}
