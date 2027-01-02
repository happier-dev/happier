import { isPendingTerminalTeamRefusal, TEAM_ACCESS_REMOVED } from '@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason';
import { PENDING_DELIVERY_HIDDEN_DISCARDED_REASONS_V1, type PendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import { readStoredSessionInputAdmissionReceipt } from '@/app/session/messages/storedSessionInputAdmissionReceipt';
import { getActivePrismaRuntime } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { readPendingMessageActionAndDeliveryStatus } from './mapPendingMessageRow';

export const NATIVE_ANSWER_WITHDRAWN_REASON = 'cancelled';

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

export const claimedRunInputWhere = {
    status: 'queued',
    deliveryState: 'delivering',
    targetExecutionRunId: { not: null },
} as const;

export const primaryDeliveringInputWhere = {
    deliveryState: 'delivering',
    targetExecutionRunId: null,
    messageRole: 'user',
} as const;

const NEXT_TURN_DELIVERY = 'next_turn';
const FOLLOW_DELIVERY_PATH = ['followDeliveryV1', 'delivery'] as const;
const ADMITTED_TARGET_PATH = ['admittedTarget', 'sessionId'] as const;

export function isPendingNextTurnFollow(value: unknown): boolean {
    const receipt = readStoredSessionInputAdmissionReceipt(value);
    return receipt?.admittedTarget !== undefined && receipt.followDeliveryV1?.delivery === NEXT_TURN_DELIVERY;
}

export function pendingNextTurnFollowWhere(sessionId: string) {
    return { AND: [
        { inputAdmissionReceipt: jsonPathEquals(FOLLOW_DELIVERY_PATH, NEXT_TURN_DELIVERY) },
        { inputAdmissionReceipt: jsonPathEquals(ADMITTED_TARGET_PATH, sessionId) },
    ] };
}

/** Exact detail and live Pending publication share the queue's delivery predicate. */
export async function readPrimaryDeliveringInputAtInTx(tx: Tx, sessionIds: readonly string[]): Promise<Map<string, number>> {
    if (sessionIds.length === 0) return new Map();
    const rows = await tx.sessionPendingMessage.findMany({
        where: { sessionId: { in: [...sessionIds] }, status: 'queued', ...primaryDeliveringInputWhere, AND: ordinaryPendingMessageWhere() },
        select: { sessionId: true, updatedAt: true, inputAdmissionReceipt: true },
    });
    const result = new Map<string, number>();
    for (const row of rows) {
        if (isPendingNextTurnFollow(row.inputAdmissionReceipt)) continue;
        result.set(row.sessionId, Math.max(result.get(row.sessionId) ?? 0, row.updatedAt.getTime()));
    }
    return result;
}

/** The PostgreSQL exact-detail fast path uses the same predicate in its snapshot statement. */
export function primaryDeliveringInputPostgresSql(row: string): string {
    return Object.entries({ status: 'queued', ...primaryDeliveringInputWhere }).map(([field, value]) => value === null
        ? `${row}."${field}" IS NULL`
        : `${row}."${field}" = '${value}'`).concat(
            ordinaryPendingMessageSql(row, 'postgres'),
            `NOT (COALESCE(${row}."inputAdmissionReceipt" #>> '{${FOLLOW_DELIVERY_PATH.join(',')}}', '') = '${NEXT_TURN_DELIVERY}'`
                + ` AND COALESCE(${row}."inputAdmissionReceipt" #>> '{${ADMITTED_TARGET_PATH.join(',')}}', '') = ${row}."sessionId")`,
        ).join(' AND ');
}

/** Queue attention excludes settled refusals; history and custody reads keep them. */
export function activePendingMessageWhere() {
    return { status: 'queued' as const, AND: [
        ordinaryPendingMessageWhere(),
        { OR: [
            { deliveryState: null },
            { deliveryState: { not: 'blocked' } },
            { deliveryBlockedReason: null },
            { deliveryBlockedReason: { not: TEAM_ACCESS_REMOVED } },
        ] },
    ] };
}

export function activePendingMessageSql(row: string, provider = getDbProviderFromEnv(process.env, 'postgres')): string {
    const quote = provider === 'mysql' ? '`' : '"';
    return `${ordinaryPendingMessageSql(row, provider)} AND (COALESCE(${row}.${quote}deliveryState${quote}, '') <> 'blocked'
        OR COALESCE(${row}.${quote}deliveryBlockedReason${quote}, '') <> '${TEAM_ACCESS_REMOVED}')`;
}

export const autonomousCheckInPendingWhere = {
    deliveryState: 'blocked',
    deliveryBlockedReason: 'autonomous_check_in',
} as const;

/** Run check-ins also need the parent Session's attention. */
export function sessionPendingMessageCountPostgresSql(row: string): string {
    return `${row}."status" = 'queued' AND ${activePendingMessageSql(row, 'postgres')}
        AND (${row}."targetExecutionRunId" IS NULL
            OR (${row}."deliveryState" = '${autonomousCheckInPendingWhere.deliveryState}'
                AND ${row}."deliveryBlockedReason" = '${autonomousCheckInPendingWhere.deliveryBlockedReason}'))`;
}

export function pendingQueueCountChange(
    targetExecutionRunId: string | null | undefined,
    before: PendingDeliveryStatusV1,
    after: PendingDeliveryStatusV1,
) {
    const counts = (status: PendingDeliveryStatusV1) => targetExecutionRunId != null
        ? status.status === autonomousCheckInPendingWhere.deliveryState
            && status.reason === autonomousCheckInPendingWhere.deliveryBlockedReason
        : status.status !== 'discarded'
            && !isPendingTerminalTeamRefusal(status.status, status.status === 'blocked' ? status.reason : null);
    const countedBefore = counts(before);
    const countedAfter = counts(after);
    return {
        pendingCountDelta: Number(countedAfter) - Number(countedBefore),
        pendingBlockedCountDelta: Number(countedAfter && after.status === 'blocked') - Number(countedBefore && before.status === 'blocked'),
    };
}

/**
 * Computes both queued and blocked pending counts for one target in a single
 * `GROUP BY` query so both counts come from the exact same transaction snapshot.
 */
export async function readPendingQueueCountsInTx(
    tx: Tx,
    params: Readonly<{
        sessionId: string;
        targetExecutionRunId: string | null;
    }>,
): Promise<Readonly<{ pendingCount: number; pendingBlockedCount: number }>> {
    const groups = await tx.sessionPendingMessage.groupBy({
        by: ["deliveryState"],
        where: {
            sessionId: params.sessionId,
            ...activePendingMessageWhere(),
            ...(params.targetExecutionRunId === null
                ? { OR: [{ targetExecutionRunId: null }, autonomousCheckInPendingWhere] }
                : { targetExecutionRunId: params.targetExecutionRunId }),
        },
        _count: { _all: true },
    });
    let pendingCount = 0;
    let pendingBlockedCount = 0;
    for (const group of groups) {
        const count = group._count._all;
        pendingCount += count;
        if (group.deliveryState === "blocked") {
            pendingBlockedCount += count;
        }
    }
    return { pendingCount, pendingBlockedCount };
}

export function buildVisiblePendingDiscardedWhere(sessionId: string, targetExecutionRunId: string | null, includeNativeAnswers = false) {
    return {
        sessionId,
        status: 'discarded' as const,
        targetExecutionRunId,
        OR: [
            { discardedReason: null },
            { discardedReason: { notIn: [...PENDING_DELIVERY_HIDDEN_DISCARDED_REASONS_V1] },
                ...(includeNativeAnswers ? { OR: [ordinaryPendingMessageWhere(), { discardedReason: { not: NATIVE_ANSWER_WITHDRAWN_REASON } }] } : {}) },
        ],
    };
}

export function visibleMainPendingMessageWhere(sessionId: string) {
    return {
        sessionId,
        targetExecutionRunId: null,
        AND: ordinaryPendingMessageWhere(),
        OR: [{ status: 'queued' as const }, buildVisiblePendingDiscardedWhere(sessionId, null)],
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
            ...visibleMainPendingMessageWhere(params.sessionId),
            localId: { in: [...new Set(params.localIds)] },
        },
        select: {
            localId: true, status: true, deliveryState: true, deliveryBlockedReason: true,
            deliveryFailure: true, discardedReason: true, requestedAction: true,
        },
    });
    return rows.map(row => ({ localId: row.localId, deliveryStatus: readPendingMessageActionAndDeliveryStatus(row).deliveryStatus }));
}
