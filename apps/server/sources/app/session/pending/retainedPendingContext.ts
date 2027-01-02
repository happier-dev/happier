import { isPendingDeliveryAwaitingSuccessorV1, normalizePendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { reopenUnacceptedSessionInputReplyAfterRefusalInTx } from '@/app/session/messages/sessionMessageReply';
import { getActivePrismaRuntime } from '@/storage/db';

import type { CurrentSessionPublisherAuthority } from '@/app/presence/sessionPublisherPresence';
import type { HomeSessionPublisherAuthority } from './hasExactCurrentPublisherAuthorityInTx';
import { isSessionInputTargetCurrentForPublisherInTx, readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import type { SessionInputAdmissionReceiptV1, SessionInputMachineTargetV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { inTx, transactionResult, type Tx } from '@/storage/inTx';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import type { SessionPublisherBinding } from '@/app/presence/sessionPublisherPresence';
import { resolveSessionAccountChangePublications } from '@/app/session/changeTracking/markAccountChangesForSessionAccounts';
import { acquireSessionAccountCursorLocksInTx } from '@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx';
import { readRetainedSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import type { Prisma } from '@prisma/client';
import { applyPendingSessionStateChange } from './applyPendingSessionStateChange';
import { emitPendingChanged } from './publishPendingMutation';
import { readSessionFollowWakeCoalescingSourceV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { PendingRequestedActionV1StoredSchema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { RETURNED_CONDITIONAL_STEER_REASON } from './selectPendingProviderInvocation';
import { ordinaryPendingMessageWhere } from './pendingQueueVisibility';
import { canRetainCollectedPendingInput, readPendingCollectionRights } from './pendingSessionMessageCollection';

export function readPendingFollowWakeCoalescingSource(
    inputAdmissionReceipt: unknown,
    role?: Parameters<typeof readSessionFollowWakeCoalescingSourceV1>[1],
): string | undefined {
    return readSessionFollowWakeCoalescingSourceV1(readStoredSessionInputAdmissionReceipt(inputAdmissionReceipt)?.followDeliveryV1, role);
}

function isQuietPendingContext(receipt: SessionInputAdmissionReceiptV1 | undefined, autonomousExchangeCause: string | null): boolean {
    return receipt?.nextTurnNote === 'file_review_note.v1'
        || receipt?.followDeliveryV1?.delivery === 'next_turn'
        || autonomousExchangeCause === 'returned_answer';
}

/**
 * Match the reconnecting publisher's own report to exact, still-claimed inputs. The publisher reports only
 * inputs it holds and has not handed to its Agent, so none of them can have had an effect.
 */
export async function readInheritedUndispatchedPendingInTx(
    tx: Tx,
    sessionId: string,
    localIds: readonly string[],
): Promise<string[]> {
    const distinctLocalIds = [...new Set(localIds)];
    if (distinctLocalIds.length === 0) return [];
    const matched: string[] = [];
    for (const chunk of portableQueryChunks({ values: distinctLocalIds, bindingsPerValue: 1, fixedBindings: 6 })) {
        const claimed = await tx.sessionPendingMessage.findMany({
            where: { sessionId, localId: { in: [...chunk] }, status: 'queued', deliveryState: 'delivering', targetExecutionRunId: null,
                AND: ordinaryPendingMessageWhere() },
            select: { localId: true },
        });
        for (const row of claimed) matched.push(row.localId);
    }
    return matched;
}

/**
 * A claim whose runner is gone may already have reached the Agent, so it needs the person's decision.
 * Only the inputs a surviving runner itself reports as undispatched keep their claim.
 */
export async function blockUnprovenPendingClaimsInTx(
    tx: Tx,
    sessionId: string,
    retainedLocalIds: readonly string[] = [],
    deliveryFailure?: Prisma.InputJsonValue,
): Promise<number> {
    const claimed = { sessionId, status: 'queued', deliveryState: 'delivering', AND: ordinaryPendingMessageWhere() } as const;
    const data = { deliveryState: 'blocked', deliveryBlockedReason: 'delivery_outcome_uncertain',
        ...(deliveryFailure === undefined ? {} : { deliveryFailure }) } as const;
    if (retainedLocalIds.length <= portableQueryMaxChunkSize({ bindingsPerValue: 1, fixedBindings: 8 })) {
        return (await tx.sessionPendingMessage.updateMany({
            where: { ...claimed, ...(retainedLocalIds.length ? { localId: { notIn: [...retainedLocalIds] } } : {}) }, data })).count;
    }
    const retained = new Set(retainedLocalIds);
    const ids = (await tx.sessionPendingMessage.findMany({ where: claimed, select: { id: true, localId: true } }))
        .filter(row => row.localId === null || !retained.has(row.localId)).map(row => row.id);
    let count = 0;
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 8 })) {
        count += (await tx.sessionPendingMessage.updateMany({ where: { ...claimed, id: { in: [...chunk] } }, data })).count;
    }
    return count;
}

/**
 * The computer saw this Session's runner end. When no other runner takes over, nobody else would ever
 * settle what the dead one had claimed, and the person would keep reading that it is being delivered.
 */
export async function settleEndedRunnerPendingClaims(binding: SessionPublisherBinding): Promise<void> {
    const { sessionId } = binding;
    const settled = await inTx(async tx => {
        await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
        const session = await tx.session.findUnique({ where: { id: sessionId },
            select: { active: true, archivedAt: true, accountId: true, runtimeMachineTarget: true } });
        if (!session || session.active) return null;
        // A Session that moved on has its claims with the runner on its new computer.
        const placed = readRetainedSessionMachineBinding({ ...session, id: sessionId });
        if (placed && placed.machineId !== binding.machineId) return null;
        const blocked = await tx.sessionPendingMessage.count({ where: { sessionId, targetExecutionRunId: null,
            status: 'queued', deliveryState: 'delivering', AND: ordinaryPendingMessageWhere() } });
        if (await blockUnprovenPendingClaimsInTx(tx, sessionId) === 0) return null;
        const change = await applyPendingSessionStateChange({ tx, sessionId, pendingBlockedCountDelta: blocked });
        return transactionResult(() => ({ ...change, recipientCursors: resolveSessionAccountChangePublications(change.recipientCursors) }));
    });
    if (settled) await emitPendingChanged({ sessionId, changedByAccountId: binding.accountId, ...settled });
}

/** Release the inputs the retiring publisher never dispatched, including those a failed replacement left waiting. */
export async function releaseUndispatchedPendingInputsInTx(
    tx: Tx,
    sessionId: string,
    target?: SessionInputMachineTargetV1,
): Promise<number> {
    const where = {
        sessionId,
        targetExecutionRunId: null,
        status: 'queued',
        deliveryState: 'blocked',
        deliveryBlockedReason: { in: ['host_retired_before_dispatch', 'runtime_config_blocked'] },
    } satisfies Prisma.SessionPendingMessageWhereInput;
    const data = { deliveryState: null, deliveryBlockedReason: null, providerAction: null,
        deliveryFailure: getActivePrismaRuntime().DbNull };

    const blocked = await tx.sessionPendingMessage.findMany({
        where,
        select: { id: true, localId: true, deliveryBlockedReason: true, deliveryFailure: true, inputAdmissionReceipt: true },
    });
    const held = blocked.filter(row => isPendingDeliveryAwaitingSuccessorV1(normalizePendingDeliveryStatusV1({
        ...row, status: 'queued', deliveryState: 'blocked',
    })));
    for (const row of held) {
        await reopenPendingReplyAfterSuccessorHoldInTx(tx, sessionId, row);
    }
    if (!target) {
        for (const ids of portableQueryChunks({ values: held.map(row => row.id), bindingsPerValue: 1, fixedBindings: 0 })) {
            if (ids.length) await tx.sessionPendingMessage.updateMany({ where: { id: { in: [...ids] } }, data });
        }
        return held.length;
    }
    for (const row of held) {
        const receipt = placeInputAdmissionReceipt(row.inputAdmissionReceipt, target);
        await tx.sessionPendingMessage.update({
            where: { id: row.id },
            data: { ...data, ...(receipt ? { inputAdmissionReceipt: receipt } : {}) },
            select: { id: true },
        });
    }
    return held.length;
}

/**
 * Messages nobody took yet belong to their Session and go with it when it moves to another computer. Without this
 * the new computer may not take them, and they hold up everything behind them. A message a runner took stays with
 * that computer, because it may have reached the Agent there.
 */
export async function moveWaitingInputsToMachineInTx(tx: Tx, target: SessionInputMachineTargetV1): Promise<void> {
    const waiting = await tx.sessionPendingMessage.findMany({
        where: { sessionId: target.sessionId, targetExecutionRunId: null, status: 'queued', deliveryState: null,
            AND: ordinaryPendingMessageWhere() },
        select: { id: true, inputAdmissionReceipt: true, requestedAction: true },
    });
    for (const row of waiting) {
        const receipt = placeInputAdmissionReceipt(row.inputAdmissionReceipt, target);
        const action = PendingRequestedActionV1StoredSchema.safeParse(row.requestedAction);
        // The source turn is gone. Keep its waiting conditional steers on their own turns
        // at the destination, with their original request and position intact.
        const waitForOwnTurn = action.success && action.data.kind === 'steer_if_active';
        if (receipt || waitForOwnTurn) await tx.sessionPendingMessage.update({
            where: { id: row.id },
            data: {
                ...(receipt ? { inputAdmissionReceipt: receipt } : {}),
                ...(waitForOwnTurn ? { deliveryBlockedReason: RETURNED_CONDITIONAL_STEER_REASON } : {}),
            },
            select: { id: true },
        });
    }
}

/** Older Homes could settle an original while still holding it for the next publisher. */
export async function reopenPendingReplyAfterSuccessorHoldInTx(
    tx: Tx, sessionId: string, row: Readonly<{ localId: string; deliveryBlockedReason: string | null; deliveryFailure: unknown }>,
): Promise<void> {
    const delivery = normalizePendingDeliveryStatusV1({ ...row, status: 'queued', deliveryState: 'blocked' });
    if (delivery.status === 'blocked' && delivery.runtimeIssueV1 && isPendingDeliveryAwaitingSuccessorV1(delivery)) {
        await reopenUnacceptedSessionInputReplyAfterRefusalInTx(tx, sessionId, row.localId, delivery.runtimeIssueV1, { exact: true });
    }
}

/** The same admission on the Session's present computer. A message that names no computer stays as it is. */
export function placeInputAdmissionReceipt(stored: unknown, target: SessionInputMachineTargetV1 | undefined): SessionInputAdmissionReceiptV1 | undefined {
    const receipt = readStoredSessionInputAdmissionReceipt(stored);
    return receipt?.admittedTarget && target ? { ...receipt, admittedTarget: target } : undefined;
}

/** Claimed information may stay queued while a natural input omits it from context. */
export async function isRetainedPendingContextForPublisherInTx(
    tx: Tx,
    row: Readonly<{
        status: string;
        targetExecutionRunId: string | null;
        deliveryState: string | null;
        deliveryBlockedReason: string | null;
        inputAdmissionReceipt: unknown;
        autonomousExchangeCause: string | null;
    }>,
    publisher: CurrentSessionPublisherAuthority | HomeSessionPublisherAuthority,
    followWakeSource?: string,
    quietReport = false,
): Promise<boolean> {
    const receipt = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt);
    return row.status === 'queued'
        && row.targetExecutionRunId === null
        && (row.deliveryState === 'delivering' || (row.deliveryState === 'blocked'
            && row.deliveryBlockedReason === 'delivery_outcome_uncertain'))
        && (quietReport || isQuietPendingContext(receipt, row.autonomousExchangeCause)
            || (followWakeSource !== undefined && row.deliveryState === 'delivering'
                && readSessionFollowWakeCoalescingSourceV1(receipt?.followDeliveryV1, 'held_wake') === followWakeSource))
        && await isSessionInputTargetCurrentForPublisherInTx(tx, row.inputAdmissionReceipt, publisher);
}

/** A collection continuation may carry only protected, already claimed collection originals. */
export function readRetainedPendingCollectionRights(row: Readonly<{
    status: string;
    deliveryState: string | null;
    providerAction: string | null;
    inputAdmissionReceipt: unknown;
    autonomousExchangeCause: string | null;
}>) {
    return row.status === 'queued' && row.deliveryState === 'delivering' && row.providerAction === 'send'
        && canRetainCollectedPendingInput(row) ? readPendingCollectionRights(row.inputAdmissionReceipt) : null;
}
