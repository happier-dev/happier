import type { CurrentSessionPublisherAuthority } from '@/app/presence/sessionPublisherPresence';
import type { HomeSessionPublisherAuthority } from './hasExactCurrentPublisherAuthorityInTx';
import { isSessionInputTargetCurrentForPublisherInTx, readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/sessionInputAdmission';
import type { SessionInputAdmissionReceiptV1 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readSessionFollowWakeCoalescingSourceV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';

export function readPendingFollowWakeCoalescingSource(inputAdmissionReceipt: unknown): string | undefined {
    return readSessionFollowWakeCoalescingSourceV1(readStoredSessionInputAdmissionReceipt(inputAdmissionReceipt)?.followDeliveryV1);
}

function isQuietPendingContext(receipt: SessionInputAdmissionReceiptV1 | undefined, autonomousExchangeCause: string | null): boolean {
    return receipt?.nextTurnNote === 'file_review_note.v1'
        || receipt?.followDeliveryV1?.delivery === 'next_turn'
        || autonomousExchangeCause === 'returned_answer';
}

/** Match the publisher's in-memory custody to exact, still-claimed informational inputs. */
export async function readInheritedQuietPendingContextInTx(
    tx: Tx,
    sessionId: string,
    localIds: readonly string[],
): Promise<string[]> {
    const distinctLocalIds = [...new Set(localIds)];
    if (distinctLocalIds.length === 0) return [];
    const matched: string[] = [];
    for (const chunk of portableQueryChunks({ values: distinctLocalIds, bindingsPerValue: 1, fixedBindings: 3 })) {
        const claimed = await tx.sessionPendingMessage.findMany({
            where: { sessionId, localId: { in: [...chunk] }, status: 'queued', deliveryState: 'delivering', targetExecutionRunId: null },
            select: { localId: true, inputAdmissionReceipt: true, autonomousExchangeCause: true },
        });
        for (const row of claimed) {
            if (isQuietPendingContext(readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt), row.autonomousExchangeCause)) {
                matched.push(row.localId);
            }
        }
    }
    return matched;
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
): Promise<boolean> {
    const receipt = readStoredSessionInputAdmissionReceipt(row.inputAdmissionReceipt);
    return row.status === 'queued'
        && row.targetExecutionRunId === null
        && (row.deliveryState === 'delivering' || (row.deliveryState === 'blocked'
            && row.deliveryBlockedReason === 'delivery_outcome_uncertain'))
        && (isQuietPendingContext(receipt, row.autonomousExchangeCause)
            || (followWakeSource !== undefined && row.deliveryState === 'delivering'
                && readSessionFollowWakeCoalescingSourceV1(receipt?.followDeliveryV1) === followWakeSource))
        && await isSessionInputTargetCurrentForPublisherInTx(tx, row.inputAdmissionReceipt, publisher);
}
