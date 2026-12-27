import { PENDING_DELIVERY_HIDDEN_DISCARDED_REASONS_V1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import { getActivePrismaRuntime } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { readPendingMessageActionAndDeliveryStatus } from './mapPendingMessageRow';

export function pendingNativeAnswerWhere() {
    return { requestedAction: jsonPathEquals(['kind'], PENDING_NATIVE_ANSWER_REQUESTED_ACTION.kind) };
}

export function ordinaryPendingMessageWhere() {
    return { OR: [
        { NOT: pendingNativeAnswerWhere() },
        { requestedAction: { equals: getActivePrismaRuntime().JsonNull } },
    ] };
}

/** The same exclusion for raw SQL. `row` is the alias of a "SessionPendingMessage" row. */
export function ordinaryPendingMessageSql(row: string, provider = getDbProviderFromEnv(process.env, 'postgres')): string {
    const column = provider === 'mysql' ? `${row}.\`requestedAction\`` : `${row}."requestedAction"`;
    const path = provider === 'mysql' || provider === 'sqlite' ? '$.kind' : 'kind';
    return `COALESCE(${column} ->> '${path}', '') <> '${PENDING_NATIVE_ANSWER_REQUESTED_ACTION.kind}'`;
}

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
            AND: ordinaryPendingMessageWhere(),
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
