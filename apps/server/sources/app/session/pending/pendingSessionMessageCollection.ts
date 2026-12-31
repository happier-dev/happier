import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1, PendingRequestedActionV1StoredSchema, resolvePendingPriorityInvocation } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { readManagedSessionWorkInTx } from '@/app/session/awareness/sessionManagerProjection';
import { isSessionFollowReport } from '@/app/session/follow/sessionFollowRuleProgress';
import { readStoredSessionInputAdmissionReceipt, readVerifiedSessionInputActorAccountId } from '@/app/session/messages/sessionInputAdmission';
import type { Tx } from '@/storage/inTx';

type CollectionRow = Readonly<{
    localId: string;
    inputAdmissionReceipt: unknown;
    autonomousExchangeCause: string | null;
    requestedAction: unknown;
    deliveryState: string | null;
    deliveryBlockedReason: string | null;
}>;

type StoredReceipt = ReturnType<typeof readStoredSessionInputAdmissionReceipt>;

export function readPendingCollectionRights(inputAdmissionReceipt: unknown) {
    return readCollectionRights(readStoredSessionInputAdmissionReceipt(inputAdmissionReceipt));
}

function readCollectionRights(receipt: StoredReceipt) {
    if (!receipt || receipt.sentByEmbedVisitor) return null;
    const accountId = receipt.collectionAccountId ?? readVerifiedSessionInputActorAccountId(receipt);
    if (!accountId) return null;
    return { accountId, admittedTarget: receipt.admittedTarget, callerInputConstraints: receipt.callerInputConstraints };
}

export type PendingCollectionRights = NonNullable<ReturnType<typeof readPendingCollectionRights>>;

export function samePendingCollectionRights(left: PendingCollectionRights | null, right: PendingCollectionRights | null): boolean {
    return left !== null && right !== null && isDeepStrictEqual(left, right);
}

function readPendingCollectionKind(receipt: StoredReceipt, autonomousExchangeCause: string | null) {
    const follow = receipt?.followDeliveryV1;
    if (receipt?.nextTurnNote || follow?.delivery === 'next_turn') {
        return { kind: 'quiet' } as const;
    }
    if (autonomousExchangeCause === 'returned_answer') return { kind: 'urgent' } as const;
    if (follow && 'event' in follow && follow.event.kind === 'finished' && 'sourceTurn' in follow.original) {
        return { kind: 'finish', sourceSessionId: follow.original.sourceSessionId } as const;
    }
    if ((follow && isSessionFollowReport(follow)) || receipt?.mayWait === true) {
        return { kind: 'ordinary' } as const;
    }
    return { kind: 'urgent' } as const;
}

/** A previously claimed finish keeps its eligibility if its fellow worker finishes between claims. */
export function canRetainCollectedPendingInput(row: Pick<CollectionRow, 'inputAdmissionReceipt' | 'autonomousExchangeCause'>): boolean {
    const { kind } = readPendingCollectionKind(readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt), row.autonomousExchangeCause);
    return kind === 'ordinary' || kind === 'finish';
}

export async function readPendingCollectionCandidatesInTx(
    tx: Tx,
    sessionId: string,
    rows: readonly CollectionRow[],
    nowMs: number,
) {
    const candidates = rows.map(row => {
        const receipt = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt);
        const rights = readCollectionRights(receipt);
        const classification = readPendingCollectionKind(receipt, row.autonomousExchangeCause);
        return { row, receipt, rights, classification };
    });
    const managedWork = candidates.some(({ row, rights, classification }) => rights && classification.kind === 'finish'
        && row.deliveryState === null)
        ? await readManagedSessionWorkInTx(tx, sessionId, nowMs) : undefined;
    const workingCount = managedWork ? [...managedWork.values()].filter(Boolean).length : 0;

    return new Map(candidates.map(({ row, receipt, rights, classification }) => {
        const requested = PendingRequestedActionV1StoredSchema.safeParse(row.requestedAction ?? DEFAULT_PENDING_REQUESTED_ACTION_V1).data?.kind;
        const eligible = row.deliveryState === null && row.deliveryBlockedReason === null;
        const nonLastFinish = classification.kind === 'finish' && managedWork?.has(classification.sourceSessionId)
            && workingCount > Number(managedWork.get(classification.sourceSessionId));
        const canOpen = eligible && classification.kind !== 'quiet' && requested !== undefined
            && (requested === 'enqueue' || requested === 'steer_if_active'
                || (requested !== 'recover_execution_run' && resolvePendingPriorityInvocation(requested, 'ready', false) === 'send'));
        const canTakeAsContext = canOpen && requested !== 'steer_now' && rights !== null
            && (classification.kind === 'ordinary' || nonLastFinish === true);
        const mayWait = canTakeAsContext && (requested === 'enqueue' || requested === 'steer_if_active');
        return [row.localId, { rights, canTakeAsContext, mayWait, canOpen, releasesWait: canOpen && !mayWait,
            verifiedPresentUser: receipt?.verifiedPresentUser === true }] as const;
    }));
}
