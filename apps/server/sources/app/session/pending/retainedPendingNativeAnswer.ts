import { isDeepStrictEqual } from 'node:util';
import { isStoredContentKindAllowedForSessionByStoragePolicy } from '@happier-dev/protocol/encryption/storagePolicyDecisions';
import type { ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import { supportsMachineSessionInputAdmissionProtocolVersion } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import type { SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { StrictSessionStoredMessageContentEnvelopeSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import {
    PENDING_NATIVE_ANSWER_DAEMON_VERSION, PENDING_NATIVE_ANSWER_REQUESTED_ACTION, PENDING_NATIVE_ANSWER_UNSUPPORTED,
    readPendingNativeAnswerV1, type PendingNativeAnswerOutcomeV1, type PendingNativeAnswerV1, type PendingNativeAnswerReadResultV1,
    type PendingNativeAnswerSettleResultV1,
} from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import { readEncryptionFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import type { CurrentSessionPublisherAuthority } from '@/app/presence/sessionPublisherPresence';
import { resolveSessionAccountChangePublications } from '@/app/session/changeTracking/markAccountChangesForSessionAccounts';
import {
    readCurrentCommittedSessionInputMachineTargetForSessionInTx, readStoredSessionMachineBinding, sameMachineTarget,
} from '@/app/session/messages/sessionInputAdmission';
import { readRemainingNativeRequestCountsInTx } from '@/app/session/personal/pendingRequestAttention';
import { isStoredSessionProcessLost } from '@/app/session/turns/parseSessionTurnState';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { logger } from '@/utils/logging/log';
import { applyPendingSessionStateChange } from './applyPendingSessionStateChange';
import { fenceExactCurrentPublisherAuthorityInTx } from './hasExactCurrentPublisherAuthorityInTx';
import { NATIVE_ANSWER_WITHDRAWN_REASON, pendingNativeAnswerWhere } from './pendingQueueVisibility';
import { emitPendingChanged } from './publishPendingMutation';
import { inPendingQueuePositionTx, peekNextPendingQueuePosition } from './reserveNextPendingQueuePosition';
import { readRetainedPendingNativeAnswerReceipt, type RetainedPendingNativeAnswerReceipt } from './retainedPendingNativeAnswerReceipt';

type RetainedAnswerRefusal = 'invalid_request' | 'pending_answer_conflict' | 'target_unavailable'
    | 'permission_request_not_found' | typeof PENDING_NATIVE_ANSWER_UNSUPPORTED;

function refusal(errorCode: RetainedAnswerRefusal) {
    return { ok: false as const, error: errorCode, errorCode, effectAttempted: false as const };
}

async function publishNativeAnswerChangeInTx(tx: Tx, input: Readonly<{
    sessionId: string; changedByAccountId: string; position?: number;
}>) {
    const state = await applyNativeAnswerChangeInTx(tx, input.sessionId, input.position);
    afterTx(tx, () => {
        void emitPendingChanged({
            ...state, sessionId: input.sessionId, changedByAccountId: input.changedByAccountId,
            recipientCursors: resolveSessionAccountChangePublications(state.recipientCursors),
        })
            .catch(error => logger.warn({ module: 'session-pending-publication', sessionId: input.sessionId, error },
                'Failed to publish native answer Pending change'));
    });
    return state;
}

async function applyNativeAnswerChangeInTx(tx: Tx, sessionId: string, position?: number) {
    const state = await applyPendingSessionStateChange({ tx, sessionId, pendingQueueSeq: position });
    const remainingNativeRequestCountsV1 = await readRemainingNativeRequestCountsInTx(tx, sessionId);
    return { ...state, remainingNativeRequestCountsV1 };
}

export async function withdrawRetainedPendingNativeAnswerInTx(tx: Tx, input: Readonly<{
    sessionId: string; localId: string; authorAccountId: string;
}>) {
    const { sessionId } = input;
    // Keep the receipt for idempotent answer replay. An answer already read by a runner cannot be taken back.
    const removed = await tx.sessionPendingMessage.updateMany({
        where: { ...input, targetExecutionRunId: null, status: 'queued', deliveryState: null, ...pendingNativeAnswerWhere() },
        data: { status: 'discarded', discardedReason: NATIVE_ANSWER_WITHDRAWN_REASON, discardedAt: new Date() },
    });
    if (removed.count === 0) return null;
    return { ok: true as const, ...(await applyNativeAnswerChangeInTx(tx, sessionId)), outcome: 'removed' as const };
}

export async function retainPendingNativeAnswer(input: Readonly<{
    localId: string;
    method: PendingNativeAnswerV1['method'];
    authorization: PendingNativeAnswerV1['authorization'];
    callParams: unknown;
    observedAgentStateVersion?: number;
    readAdmittedWakeInTx: (tx: Tx, input: Readonly<{
        sessionId: string; localId: string; target: SessionInputMachineTargetV1; requestedAt: Date;
    }>) => Promise<Readonly<{
        target: ManagedWakeTargetV1;
        publishChanged: (state: { pendingCount: number; pendingVersion: number }) => Promise<void>;
    }> | 'not_started_by_answer' | undefined>;
}>) {
    const { localId, method, authorization } = input;
    const { sessionId } = authorization;
    return await inPendingQueuePositionTx(sessionId, async tx => {
        const session = await tx.session.findUnique({ where: { id: sessionId }, select: {
            accountId: true, archivedAt: true, runtimeMachineTarget: true, encryptionMode: true,
            publisherGenerationLastActiveAt: true, latestTurnStatus: true, latestTurnId: true, lastRuntimeIssue: true, agentStateVersion: true,
        } });
        if (!session) return refusal('target_unavailable');

        const mode = session.encryptionMode === 'plain' ? 'plain' : 'e2ee';
        const kind = mode === 'plain' ? 'plain' : 'encrypted';
        const envelope = StrictSessionStoredMessageContentEnvelopeSchema.safeParse(kind === 'plain'
            ? { t: kind, v: input.callParams } : { t: kind, c: input.callParams });
        if (!envelope.success || input.callParams === undefined || !isStoredContentKindAllowedForSessionByStoragePolicy(
            readEncryptionFeatureEnv(process.env).storagePolicy, mode, kind,
        )) return refusal('invalid_request');

        const existing = await tx.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } },
            select: { content: true, inputAdmissionReceipt: true } });
        if (existing) {
            const receipt = readRetainedPendingNativeAnswerReceipt(existing.inputAdmissionReceipt);
            return receipt?.method === method && isDeepStrictEqual(receipt.authorization, authorization)
                && isDeepStrictEqual(existing.content, envelope.data)
                ? { ok: true as const, pendingAnswerLocalId: localId }
                : refusal('pending_answer_conflict');
        }

        const target = await readCurrentCommittedSessionInputMachineTargetForSessionInTx(tx, { id: sessionId, ...session }, { admittedWork: true });
        if (!target || target.accountId !== session.accountId) return refusal('target_unavailable');
        const machine = await tx.machine.findUnique({ where: { id: target.machineId }, select: { operationProtocolCapabilities: true } });
        if (!supportsMachineSessionInputAdmissionProtocolVersion(machine?.operationProtocolCapabilities, PENDING_NATIVE_ANSWER_DAEMON_VERSION)) {
            return refusal(PENDING_NATIVE_ANSWER_UNSUPPORTED);
        }
        // Without a runner the answer waits until the person resumes the Session, unless its last turn was stopped.
        const waitsForResume = session.publisherGenerationLastActiveAt === null;
        if (waitsForResume && (session.archivedAt !== null || session.latestTurnStatus === 'cancelled')) return refusal('permission_request_not_found');
        // A question's words still reach the agent as a message; a permission has nothing left to act on once its process is known to be lost.
        if (method === RPC_METHODS.SESSION_PERMISSION_RESPOND && isStoredSessionProcessLost(session)) return refusal('permission_request_not_found');

        const requestedAt = new Date();
        const wake = waitsForResume ? undefined : await input.readAdmittedWakeInTx(tx, { sessionId, localId, target, requestedAt });
        // Accepting it would promise a start nobody makes; the App then starts the computer with the person's own press.
        if (wake === 'not_started_by_answer') return refusal(PENDING_NATIVE_ANSWER_UNSUPPORTED);
        const receipt: RetainedPendingNativeAnswerReceipt = {
            v: 1, kind: 'native_answer', method, authorization, target,
            ...(mode === 'e2ee' && input.observedAgentStateVersion === session.agentStateVersion ? {
                observedAgentStateVersion: input.observedAgentStateVersion,
                ...(session.latestTurnId ? { observedTurnId: session.latestTurnId } : {}),
            } : {}),
            ...(wake ? { managedWakeTarget: wake.target } : {}),
        };
        const position = await peekNextPendingQueuePosition(tx, sessionId);
        await tx.sessionPendingMessage.create({ data: {
            sessionId, localId, authorAccountId: authorization.actor.accountId,
            content: envelope.data, requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION,
            inputAdmissionReceipt: receipt, position, createdAt: requestedAt,
        } });
        const state = await publishNativeAnswerChangeInTx(tx, { sessionId, changedByAccountId: authorization.actor.accountId, position });
        await wake?.publishChanged(state);
        return { ok: true as const, pendingAnswerLocalId: localId };
    });
}

async function readNativeAnswerPublisherTargetInTx(tx: Tx, authority: CurrentSessionPublisherAuthority) {
    const session = await tx.session.findUnique({ where: { id: authority.sessionId },
        select: { accountId: true, archivedAt: true, runtimeMachineTarget: true } });
    const target = session && readStoredSessionMachineBinding({ id: authority.sessionId, ...session });
    if (target?.accountId === authority.accountId && target.machineId === authority.machineId) return target;
}

const nativeAnswerRowSelect = { localId: true, content: true, inputAdmissionReceipt: true, deliveryState: true } as const;

export async function readPendingNativeAnswerForPublisherInTx(tx: Tx, input: Readonly<{
    authority: CurrentSessionPublisherAuthority; waitingLocalIds?: readonly string[];
}>): Promise<PendingNativeAnswerReadResultV1> {
    const { authority } = input;
    if (!await fenceExactCurrentPublisherAuthorityInTx(
        tx, authority, authority.accountId, authority.sessionId, { admittedWork: true },
    )) return { ok: false, error: 'forbidden' };
    const target = await readNativeAnswerPublisherTargetInTx(tx, authority);
    if (!target) return { ok: false, error: 'forbidden' };

    const rows = await tx.sessionPendingMessage.findMany({
        where: { sessionId: authority.sessionId, status: 'queued', ...pendingNativeAnswerWhere() },
        orderBy: [{ position: 'asc' }, { localId: 'asc' }], select: nativeAnswerRowSelect,
    });
    for (const row of rows) {
        if (input.waitingLocalIds?.includes(row.localId)) continue;
        const receipt = readRetainedPendingNativeAnswerReceipt(row.inputAdmissionReceipt);
        if (!receipt || !sameMachineTarget(receipt.target, target)) continue;
        const answer = readPendingNativeAnswerV1({ localId: row.localId, content: row.content,
            method: receipt.method, authorization: receipt.authorization });
        if (!answer) continue;
        if (row.deliveryState === null) await tx.sessionPendingMessage.update({
            where: { sessionId_localId: { sessionId: authority.sessionId, localId: row.localId } },
            data: { deliveryState: 'delivering' },
        });
        return { ok: true, answer };
    }
    return { ok: true, answer: null };
}

export async function settlePendingNativeAnswerForPublisherInTx(tx: Tx, input: Readonly<{
    authority: CurrentSessionPublisherAuthority; localId: string; outcome: PendingNativeAnswerOutcomeV1;
}>): Promise<PendingNativeAnswerSettleResultV1> {
    const { authority, localId } = input;
    const { accountId, sessionId } = authority;
    if (!await fenceExactCurrentPublisherAuthorityInTx(tx, authority, accountId, sessionId, { admittedWork: true })) {
        return { ok: false, error: 'forbidden' };
    }
    const target = await readNativeAnswerPublisherTargetInTx(tx, authority);
    const row = target && await tx.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId, localId } },
        select: { status: true, ...nativeAnswerRowSelect } });
    const receipt = readRetainedPendingNativeAnswerReceipt(row?.inputAdmissionReceipt);
    if (!target || !row || !receipt || !sameMachineTarget(receipt.target, target)) return { ok: false, error: 'not_found' };
    if (row.status === 'discarded') return { ok: true };
    if (row.deliveryState !== 'delivering') return { ok: false, error: 'not_found' };
    const discardedReason = input.outcome === 'applied' ? 'native_answer_applied' : input.outcome;
    await tx.sessionPendingMessage.update({ where: { sessionId_localId: { sessionId, localId } },
        data: { status: 'discarded', deliveryState: null, discardedReason, discardedAt: new Date() } });
    await publishNativeAnswerChangeInTx(tx, { sessionId, changedByAccountId: receipt.authorization.actor.accountId });
    return { ok: true };
}

export async function retirePendingNativeAnswersForPublisherInTx(tx: Tx, input: Readonly<{
    sessionId: string; accountId: string;
}>): Promise<void> {
    const { sessionId, accountId } = input;
    const retired = await tx.sessionPendingMessage.updateMany({
        where: { sessionId, status: 'queued', ...pendingNativeAnswerWhere() },
        data: { status: 'discarded', deliveryState: null, discardedReason: 'permission_request_not_found', discardedAt: new Date() },
    });
    if (retired.count > 0) await publishNativeAnswerChangeInTx(tx, { sessionId, changedByAccountId: accountId });
}

/** A Stop of a Session whose runner is gone. A Session resumed meanwhile has a new runner, and its answers stay. */
export async function retireAnswersOfStoppedSession(sessionId: string): Promise<void> {
    await inTx(async tx => {
        const session = await tx.session.findFirst({ where: { id: sessionId, publisherGenerationLastActiveAt: null },
            select: { accountId: true } });
        if (session) await retirePendingNativeAnswersForPublisherInTx(tx, { sessionId, accountId: session.accountId });
    });
}
