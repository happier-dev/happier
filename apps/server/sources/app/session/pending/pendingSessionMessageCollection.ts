import { isDeepStrictEqual } from 'node:util';
import { DEFAULT_PENDING_REQUESTED_ACTION_V1, PendingRequestedActionV1StoredSchema, resolvePendingPriorityInvocation } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { readManagedSessionWorkInTx } from '@/app/session/awareness/sessionManagerProjection';
import { isSessionFollowReport } from '@/app/session/follow/sessionFollowRuleProgress';
import { readStoredSessionInputAdmissionReceipt, readVerifiedSessionInputActorAccountId } from '@/app/session/messages/sessionInputAdmission';
import type { Tx } from '@/storage/inTx';

import { wasRefusedInputSentAgain } from './selectPendingProviderInvocation';

type CollectionRow = Readonly<{
    localId: string;
    inputAdmissionReceipt: unknown;
    autonomousExchangeCause: string | null;
    requestedAction: unknown;
    predecessorLocalId: string | null;
    deliveryFailure: unknown;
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

type CollectionCause = Pick<CollectionRow, 'autonomousExchangeCause'>
    & Readonly<{ replySourceSessionId?: string | null; replySourceTurnId?: string | null }>;

function readPendingCollectionKind(receipt: StoredReceipt, cause: CollectionCause) {
    const follow = receipt?.followDeliveryV1;
    if (receipt?.nextTurnNote || follow?.delivery === 'next_turn') {
        return { kind: 'quiet' } as const;
    }
    if (cause.autonomousExchangeCause === 'returned_answer') return { kind: 'urgent' } as const;
    if (follow && 'event' in follow && follow.event.kind === 'finished' && 'sourceTurn' in follow.original) {
        return { kind: 'finish', sourceSessionId: follow.original.sourceSessionId } as const;
    }
    if ((follow && isSessionFollowReport(follow)) || receipt?.mayWait === true) {
        return { kind: 'ordinary' } as const;
    }
    if (cause.replySourceSessionId && cause.replySourceTurnId) {
        return { kind: 'question', sourceSessionId: cause.replySourceSessionId } as const;
    }
    return { kind: 'urgent' } as const;
}

function isTogetherInput(receipt: StoredReceipt): receipt is NonNullable<StoredReceipt> {
    return Boolean(receipt && !receipt.sentByEmbedVisitor && !receipt.followDeliveryV1 && !receipt.nextTurnNote
        && !(receipt.issuer === 'authenticatedAccount' ? receipt.eventKind : receipt.discussionAddressing));
}

function isTogetherPeerInput(receipt: NonNullable<StoredReceipt>): boolean {
    return !receipt.followSetByAnotherPerson
        && (receipt.issuer !== 'authenticatedMachine' || !receipt.startedWorkReturn);
}

export function readPendingTogetherCandidatePredicate(
    openingInputAdmissionReceipt: unknown,
    sessionPeersFor: string | undefined,
    sessionPeersOnly: boolean,
): ((candidate: CollectionCause & Readonly<{ inputAdmissionReceipt: unknown }>) => boolean) | undefined {
    const opening = readStoredSessionInputAdmissionReceipt(openingInputAdmissionReceipt);
    if (!isTogetherInput(opening)) return undefined;
    const openingRights = readCollectionRights(opening);
    if (!openingRights) return undefined;
    const openingActor = readVerifiedSessionInputActorAccountId(opening);
    const allowPeers = sessionPeersFor !== undefined && isTogetherPeerInput(opening);
    if (!openingActor && !allowPeers) return undefined;
    return candidate => {
        const receipt = readStoredSessionInputAdmissionReceipt(candidate.inputAdmissionReceipt);
        if (!isTogetherInput(receipt)) return false;
        const candidateActor = readVerifiedSessionInputActorAccountId(receipt);
        const samePresentActor = openingActor !== null && openingActor === candidateActor;
        if (sessionPeersOnly || !samePresentActor) {
            if (!allowPeers || !isTogetherPeerInput(receipt)) return false;
            const classification = readPendingCollectionKind(receipt, candidate);
            if (classification.kind !== 'ordinary'
                && !(classification.kind === 'question' && classification.sourceSessionId !== sessionPeersFor)) return false;
        }
        return samePendingCollectionRights(openingRights, readCollectionRights(receipt));
    };
}

/** A previously claimed finish keeps its eligibility if its fellow worker finishes between claims. */
export function canRetainCollectedPendingInput(row: Pick<CollectionRow, 'inputAdmissionReceipt' | 'autonomousExchangeCause'>): boolean {
    const { kind } = readPendingCollectionKind(readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt), row);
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
        const classification = readPendingCollectionKind(receipt, row);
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
        const retried = row.predecessorLocalId !== null || wasRefusedInputSentAgain(row.requestedAction);
        const quietFollow = eligible && !retried && row.deliveryFailure === null
            && receipt?.followDeliveryV1?.delivery === 'next_turn' && isTogetherPeerInput(receipt)
            && requested === 'enqueue' && rights !== null;
        return [row.localId, { rights, canTakeAsContext, mayWait, canOpen, releasesWait: canOpen && !mayWait, retried, quietFollow,
            verifiedPresentUser: receipt?.verifiedPresentUser === true }] as const;
    }));
}
