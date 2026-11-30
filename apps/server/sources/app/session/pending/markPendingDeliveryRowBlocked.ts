import {
    isPendingDeliveryStatusTransitionAllowedV1,
    normalizePendingDeliveryStatusV1,
    pendingDeliveryStatusV1ToPersistedFields,
    readPendingLocalId,
    type PendingDeliveryBlockedReason,
} from "@happier-dev/protocol";

import type { Tx } from "@/storage/inTx";

/** Returns the blocked-count delta, or null if the observed row could not be blocked. */
export async function markPendingDeliveryRowBlocked(tx: Tx, params: Readonly<{
    sessionId: string;
    row: Readonly<{
        localId: string;
        status: string;
        deliveryState: string | null;
        deliveryBlockedReason?: string | null;
        discardedReason?: string | null;
        updatedAt?: Date;
    }>;
    reason: PendingDeliveryBlockedReason;
}>): Promise<number | null> {
    const { row, sessionId, reason } = params;
    const current = normalizePendingDeliveryStatusV1(row);
    const target = { status: "blocked", reason } as const;
    if (readPendingLocalId(row.localId) === null || !isPendingDeliveryStatusTransitionAllowedV1(current, target)) {
        return null;
    }

    const persisted = pendingDeliveryStatusV1ToPersistedFields(target);
    const updated = await tx.sessionPendingMessage.updateMany({
        where: {
            sessionId,
            localId: row.localId,
            status: "queued",
            deliveryState: row.deliveryState,
            ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
        },
        data: { deliveryState: persisted.deliveryState, deliveryBlockedReason: persisted.deliveryBlockedReason },
    });
    if (updated.count === 0) return null;
    return current.status === "blocked" ? 0 : 1;
}
