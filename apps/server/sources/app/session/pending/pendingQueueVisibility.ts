import { PENDING_DELIVERY_HIDDEN_DISCARDED_REASONS_V1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';

import type { Tx } from '@/storage/inTx';
import { readPendingMessageActionAndDeliveryStatus } from './mapPendingMessageRow';

export function buildVisiblePendingDiscardedWhere(sessionId: string, targetExecutionRunId: string | null) {
    return {
        sessionId,
        status: 'discarded' as const,
        targetExecutionRunId,
        OR: [
            { discardedReason: null },
            { discardedReason: { notIn: [...PENDING_DELIVERY_HIDDEN_DISCARDED_REASONS_V1] } },
        ],
    };
}

/** Projects the Pending list's visible statuses for the main publisher's held local IDs. */
export async function readPendingCustodyDeliveryStatusesInTx(tx: Tx, params: Readonly<{
    sessionId: string;
    localIds: readonly string[];
}>) {
    if (params.localIds.length === 0) return [];
    const rows = await tx.sessionPendingMessage.findMany({
        where: {
            sessionId: params.sessionId,
            targetExecutionRunId: null,
            localId: { in: [...new Set(params.localIds)] },
            OR: [
                { status: 'queued' },
                buildVisiblePendingDiscardedWhere(params.sessionId, null),
            ],
        },
        select: {
            localId: true, status: true, deliveryState: true, deliveryBlockedReason: true,
            deliveryFailure: true, discardedReason: true, requestedAction: true,
        },
    });
    return rows.map(row => ({ localId: row.localId, deliveryStatus: readPendingMessageActionAndDeliveryStatus(row).deliveryStatus }));
}
