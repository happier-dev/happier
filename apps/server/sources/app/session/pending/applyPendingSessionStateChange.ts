import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { markPendingStateChangedRecipients } from "@/app/session/pending/markPendingStateChangedRecipients";
import type { SessionRecipientPublication } from "@/app/session/changeTracking/markSessionProjectionRecipientsChanged";
import type { Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { SESSION_TRANSCRIPT_PUBLICATION_SELECT } from "@/app/session/sessionTranscriptPublicationPolicy";
import { acquireSessionAccountCursorLocksInTx, sessionAccountCursorLocksHoldSessionRows } from "@/app/session/changeTracking/acquireSessionAccountCursorLocksInTx";

type PostgresPendingSessionStateRow = Readonly<{
    accountId: string;
    pendingCount: number | string;
    pendingBlockedCount: number | string;
    pendingVersion: number | string;
}>;

const POSTGRES_APPLY_PENDING_STATE_SQL = `UPDATE "Session" AS s
SET
    "pendingVersion" = s."pendingVersion" + 1,
    "pendingCount" = GREATEST(0, s."pendingCount" + $2::integer),
    "pendingBlockedCount" = GREATEST(0, s."pendingBlockedCount" + $3::integer),
    "meaningfulActivityAt" = COALESCE(CAST($4 AS timestamp), s."meaningfulActivityAt"),
    "pendingQueueSeq" = CASE WHEN $6::integer IS NULL THEN s."pendingQueueSeq" ELSE GREATEST(s."pendingQueueSeq", $6::integer) END,
    "updatedAt" = CAST($5 AS timestamp)
WHERE s."id" = $1
RETURNING
    s."accountId",
    s."pendingCount",
    s."pendingBlockedCount",
    s."pendingVersion"`;

export async function applyPendingSessionStateChange(params: {
    tx: Tx;
    sessionId: string;
    pendingCountDelta?: number;
    pendingBlockedCountDelta?: number;
    pendingQueueSeq?: number;
    meaningfulActivityAt?: Date;
    activationTarget?: Readonly<{ accountId: string; requestId: string }>;
}): Promise<{
    pendingCount: number;
    pendingBlockedCount: number;
    pendingVersion: number;
    recipientCursors: SessionRecipientPublication[];
    meaningfulActivityAt?: Date;
}> {
    const { tx, sessionId, meaningfulActivityAt } = params;
    // Queue state bookkeeping adds no audience of its own: reuse an enclosing
    // transaction's held Session scope (e.g. `inPendingQueuePositionTx`) without
    // repeating the multi-table audience census.
    await acquireSessionAccountCursorLocksInTx(tx, [sessionId], [], { reuseHeldAudience: 'projection' });
    const pendingCountDelta = typeof params.pendingCountDelta === "number" && Number.isInteger(params.pendingCountDelta)
        ? params.pendingCountDelta
        : 0;
    const pendingBlockedCountDelta = typeof params.pendingBlockedCountDelta === "number" && Number.isInteger(params.pendingBlockedCountDelta)
        ? params.pendingBlockedCountDelta
        : 0;
    const hasMeaningfulActivityAt = meaningfulActivityAt instanceof Date && Number.isFinite(meaningfulActivityAt.getTime());
    const hasPendingQueueSeq = typeof params.pendingQueueSeq === "number"
        && Number.isInteger(params.pendingQueueSeq)
        && params.pendingQueueSeq > 0;

    if (
        resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) === "postgres"
        && typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe === "function"
    ) {
        const rows = await tx.$queryRawUnsafe<PostgresPendingSessionStateRow[]>(
            POSTGRES_APPLY_PENDING_STATE_SQL,
            sessionId,
            pendingCountDelta,
            pendingBlockedCountDelta,
            hasMeaningfulActivityAt ? meaningfulActivityAt.toISOString() : null,
            new Date().toISOString(),
            hasPendingQueueSeq ? params.pendingQueueSeq : null,
        );
        const row = Array.isArray(rows) ? rows[0] : undefined;
        if (row && typeof row.accountId === "string" && row.pendingVersion !== undefined) {
            const session = {
                pendingCount: Number(row.pendingCount),
                pendingBlockedCount: Number(row.pendingBlockedCount),
                pendingVersion: Number(row.pendingVersion),
            };
            const recipientCursors = await markPendingStateChangedRecipients({
                tx,
                sessionId,
                pendingVersion: session.pendingVersion,
                pendingCount: session.pendingCount,
                pendingBlockedCount: session.pendingBlockedCount,
                meaningfulActivityAt,
                activationTarget: params.activationTarget,
            });
            return {
                pendingCount: session.pendingCount,
                pendingBlockedCount: session.pendingBlockedCount,
                pendingVersion: session.pendingVersion,
                recipientCursors,
                ...(hasMeaningfulActivityAt ? { meaningfulActivityAt } : {}),
            };
        }
    }

    // SQLite keeps owner status stable across the write; row-locking providers
    // keep the existing post-update Account status read in the audience census.
    const reuseAudienceSession = !sessionAccountCursorLocksHoldSessionRows();
    const before = await tx.session.findUniqueOrThrow({
        where: { id: sessionId },
        select: withSessionContentSelect({
            id: reuseAudienceSession,
            ...SESSION_TRANSCRIPT_PUBLICATION_SELECT,
            account: reuseAudienceSession ? { select: { status: true } } : false,
            pendingCount: true,
            pendingBlockedCount: true,
            pendingVersion: true,
            pendingQueueSeq: true,
            pendingPermissionRequestCount: true,
            pendingUserActionRequestCount: true,
            active: true,
            archivedAt: true,
        }),
    }).then(decodeSessionStoredContent);
    const baseData: {
        pendingVersion: { increment: 1 };
        meaningfulActivityAt?: Date;
        pendingQueueSeq?: number;
    } = {
        pendingVersion: { increment: 1 },
    };
    if (hasMeaningfulActivityAt) {
        baseData.meaningfulActivityAt = meaningfulActivityAt;
    }
    if (hasPendingQueueSeq) {
        baseData.pendingQueueSeq = Math.max(before.pendingQueueSeq ?? 0, params.pendingQueueSeq!);
    }

    // The Session resource lock above (SQLite: the single writer) holds this row
    // from the read through the write, so the counters are written from `before`.
    const session = await tx.session.update({
        where: { id: sessionId },
        data: {
            ...baseData,
            pendingCount: Math.max(0, before.pendingCount + pendingCountDelta),
            pendingBlockedCount: Math.max(0, before.pendingBlockedCount + pendingBlockedCountDelta),
        },
        select: { pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
    });

    const recipientCursors = await markPendingStateChangedRecipients({
        tx,
        sessionId,
        ...(reuseAudienceSession ? { session: before } : {}),
        pendingVersion: session.pendingVersion,
        pendingCount: session.pendingCount,
        pendingBlockedCount: session.pendingBlockedCount,
        meaningfulActivityAt,
        activationTarget: params.activationTarget,
    });

    return {
        pendingCount: session.pendingCount,
        pendingBlockedCount: session.pendingBlockedCount,
        pendingVersion: session.pendingVersion,
        recipientCursors,
        ...(hasMeaningfulActivityAt ? { meaningfulActivityAt } : {}),
    };
}
