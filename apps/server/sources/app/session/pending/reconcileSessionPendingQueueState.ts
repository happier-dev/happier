import { getDbProviderFromEnv, resolveDbSqlDialect } from "@/config/databaseProvider";
import { inTx, type Tx } from "@/storage/inTx";
import { acquireSessionAccountCursorLocksInTx } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";
import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { ordinaryPendingMessageWhere } from './pendingQueueVisibility';

export type ReconciledSessionPendingQueueState = Readonly<{
    pendingCount: number;
    pendingBlockedCount: number;
    pendingVersion: number;
    didRepair: boolean;
}>;

type PendingStateInput = Readonly<{
    sessionId: string;
    pendingCount: number;
    pendingBlockedCount?: number;
    pendingVersion: number;
}>;

type PostgresReconcilePendingRow = Readonly<{
    pendingCount: number | bigint;
    pendingBlockedCount: number | bigint;
    pendingVersion: number | bigint;
    didRepair: boolean;
}>;

const POSTGRES_RECONCILE_PENDING_QUEUE_STATE_SQL = `WITH counts AS (
    SELECT
        COUNT(*)::int AS "pendingCount",
        COUNT(*) FILTER (WHERE "deliveryState" = 'blocked')::int AS "pendingBlockedCount"
    FROM "SessionPendingMessage"
    WHERE "sessionId" = $1
      AND "targetExecutionRunId" IS NULL
      AND "status" = 'queued'
      AND "requestedAction"->>'kind' IS DISTINCT FROM $2::text
),
current_session AS (
    SELECT s."id", s."pendingCount", s."pendingBlockedCount", s."pendingVersion"
    FROM "Session" s
    WHERE s."id" = $1
),
repaired AS (
    UPDATE "Session" s
    SET "pendingCount" = c."pendingCount",
        "pendingBlockedCount" = c."pendingBlockedCount",
        "pendingVersion" = s."pendingVersion" + 1
    FROM counts c, current_session cur
    WHERE s."id" = cur."id"
      AND (cur."pendingCount" <> c."pendingCount" OR cur."pendingBlockedCount" <> c."pendingBlockedCount")
    RETURNING s."pendingCount", s."pendingBlockedCount", s."pendingVersion"
)
SELECT
    COALESCE(r."pendingCount", cur."pendingCount") AS "pendingCount",
    COALESCE(r."pendingBlockedCount", cur."pendingBlockedCount") AS "pendingBlockedCount",
    COALESCE(r."pendingVersion", cur."pendingVersion") AS "pendingVersion",
    (r."pendingVersion" IS NOT NULL) AS "didRepair"
FROM current_session cur
LEFT JOIN repaired r ON TRUE`;

export async function reconcileSessionPendingQueueState(
    params: PendingStateInput,
): Promise<ReconciledSessionPendingQueueState> {
    return await inTx(async (tx) => await reconcileSessionPendingQueueStateInTx(tx, params.sessionId));
}

export async function reconcileSessionPendingQueueStateInTx(
    tx: Tx,
    sessionId: string,
): Promise<ReconciledSessionPendingQueueState> {
    await acquireSessionAccountCursorLocksInTx(tx, [sessionId]);
    if (
        resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres"
        && typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe === "function"
    ) {
        const rows = await tx.$queryRawUnsafe<PostgresReconcilePendingRow[]>(
            POSTGRES_RECONCILE_PENDING_QUEUE_STATE_SQL,
            sessionId,
            PENDING_NATIVE_ANSWER_REQUESTED_ACTION.kind,
        );
        const row = rows[0];
        if (row) {
            return {
                pendingCount: Number(row.pendingCount),
                pendingBlockedCount: Number(row.pendingBlockedCount),
                pendingVersion: Number(row.pendingVersion),
                didRepair: row.didRepair === true,
            };
        }
    }
    const pendingCount = await tx.sessionPendingMessage.count({
        where: { sessionId, targetExecutionRunId: null, status: "queued", AND: ordinaryPendingMessageWhere() },
    });
    const blockedCount = await tx.sessionPendingMessage.count({
        where: { sessionId, targetExecutionRunId: null, status: "queued", deliveryState: "blocked", AND: ordinaryPendingMessageWhere() },
    });

    const current = await tx.session.findUniqueOrThrow({
        where: { id: sessionId },
        select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
    });

    if (pendingCount === current.pendingCount && blockedCount === current.pendingBlockedCount) {
        return {
            pendingCount: current.pendingCount,
            pendingBlockedCount: current.pendingBlockedCount,
            pendingVersion: current.pendingVersion,
            didRepair: false,
        };
    }

    const repair = await tx.session.updateMany({
        where: {
            id: sessionId,
            pendingCount: current.pendingCount,
            pendingBlockedCount: current.pendingBlockedCount,
            pendingVersion: current.pendingVersion,
        },
        data: { pendingCount, pendingBlockedCount: blockedCount, pendingVersion: { increment: 1 } },
    });

    if (repair.count <= 0) {
        const latest = await tx.session.findUniqueOrThrow({
            where: { id: sessionId },
            select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
        });

        return {
            pendingCount: latest.pendingCount,
            pendingBlockedCount: latest.pendingBlockedCount,
            pendingVersion: latest.pendingVersion,
            didRepair: false,
        };
    }

    const repaired = await tx.session.findUniqueOrThrow({
        where: { id: sessionId },
        select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
    });

    return {
        pendingCount: repaired.pendingCount,
        pendingBlockedCount: repaired.pendingBlockedCount,
        pendingVersion: repaired.pendingVersion,
        didRepair: true,
    };
}
