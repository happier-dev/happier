import type { Socket } from 'socket.io';
import { isActiveHomeAccountStatus, type AccountStatusV1 } from '@happier-dev/protocol/home/governance';
import type { ClientConnection } from '@/app/events/eventPayloadTypes';
import { isSessionCollaborationEnabled } from '@/app/session/access/sessionAccess';
import { readCurrentSessionPublicationAudienceInTx } from '@/app/session/access/sessionRecipients';
import {
    isSessionTranscriptShareable,
    type SessionTranscriptPublicationFields,
} from '@/app/session/sessionTranscriptPublicationPolicy';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { holdSessionPublicationAudience } from './sessionConsumption';
import { isMachineBoundPublisherSocketForSession } from './sessionScopedBinding';

type PostgresSessionPublicationAudienceRow = Readonly<{
    id: string;
    accountId: string;
    seq: number | bigint;
    currentStorageState: string;
    acceptedThroughServerSeq: number | bigint | null;
    materializationPublicationId: string | null;
    materializedThroughSourceAt: bigint | number | string | null;
    publishedThroughServerSeq: number | bigint | null;
    accountStatus: AccountStatusV1;
    directRecipientAccountIds: readonly string[] | null;
    hasCollectiveGrants: boolean;
}>;

const POSTGRES_SESSION_PUBLICATION_AUDIENCE_SQL = `SELECT
    s."id",
    s."accountId",
    s."seq",
    s."currentStorageState",
    s."acceptedThroughServerSeq",
    s."materializationPublicationId",
    s."materializedThroughSourceAt",
    s."publishedThroughServerSeq",
    CAST(owner_acc."status" AS TEXT) AS "accountStatus",
    COALESCE((
        SELECT array_agg(DISTINCT g."sharedWithUserId" ORDER BY g."sharedWithUserId")
        FROM "SessionShare" g
        INNER JOIN "Account" ga ON ga."id" = g."sharedWithUserId" AND ga."status" = 'active'
        WHERE g."sessionId" = s."id"
          AND g."principalKind" = 'account'
          AND g."sharedWithUserId" IS NOT NULL
    ), ARRAY[]::text[]) AS "directRecipientAccountIds",
    ($2::boolean AND EXISTS (
        SELECT 1
        FROM "SessionShare" g
        LEFT JOIN "Team" t ON g."principalKind" = 'team' AND t."id" = g."teamId"
        LEFT JOIN "TeamGroup" tg ON g."principalKind" = 'group' AND tg."id" = g."teamGroupId"
        LEFT JOIN "Team" tgt ON tgt."id" = tg."teamId"
        WHERE g."sessionId" = s."id"
          AND (
              (g."principalKind" = 'team' AND t."id" IS NOT NULL AND t."archivedAt" IS NULL)
              OR (g."principalKind" = 'group' AND tg."id" IS NOT NULL AND tg."archivedAt" IS NULL
                  AND tgt."id" IS NOT NULL AND tgt."archivedAt" IS NULL)
          )
    )) AS "hasCollectiveGrants"
FROM "Session" s
INNER JOIN "Account" owner_acc ON owner_acc."id" = s."accountId"
WHERE s."id" = $1`;

async function tryReadCurrentSessionPublicationAudiencePostgres(
    sessionId: string,
): Promise<Readonly<{
    publication: SessionTranscriptPublicationFields;
    recipientAccountIds: readonly string[];
}> | null> {
    if (resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres')) !== 'postgres') {
        return null;
    }
    const rows = await inReadSnapshot(async (tx: Tx) => {
        if (typeof (tx as { $queryRawUnsafe?: unknown }).$queryRawUnsafe !== 'function') {
            return null;
        }
        return tx.$queryRawUnsafe<PostgresSessionPublicationAudienceRow[]>(
            POSTGRES_SESSION_PUBLICATION_AUDIENCE_SQL,
            sessionId,
            isSessionCollaborationEnabled(),
        );
    }, { singleStatementRead: true });
    if (rows === null) return null;
    const row = rows[0];
    if (!row) {
        return {
            publication: { currentStorageState: 'legacy_external_unknown' },
            recipientAccountIds: [],
        };
    }
    const publication: SessionTranscriptPublicationFields = {
        accountId: row.accountId,
        seq: Number(row.seq),
        currentStorageState: row.currentStorageState,
        acceptedThroughServerSeq: row.acceptedThroughServerSeq === null ? null : Number(row.acceptedThroughServerSeq),
        materializationPublicationId: row.materializationPublicationId,
        materializedThroughSourceAt: row.materializedThroughSourceAt === null
            ? null
            : typeof row.materializedThroughSourceAt === 'bigint'
                ? row.materializedThroughSourceAt
                : BigInt(row.materializedThroughSourceAt),
        publishedThroughServerSeq: row.publishedThroughServerSeq === null ? null : Number(row.publishedThroughServerSeq),
    };
    const shareable = isSessionTranscriptShareable(publication);
    // Delegate collective Team/Group horizon & membership resolution to the canonical owner.
    if (shareable && row.hasCollectiveGrants) {
        return null;
    }
    const recipients = new Set<string>();
    if (isActiveHomeAccountStatus(row.accountStatus)) {
        recipients.add(row.accountId);
    }
    if (shareable && Array.isArray(row.directRecipientAccountIds)) {
        for (const accountId of row.directRecipientAccountIds) {
            if (accountId) recipients.add(accountId);
        }
    }
    return {
        publication,
        recipientAccountIds: [...recipients].sort(),
    };
}

/**
 * Connect admitted this exact Machine-bound publisher. Grant withdrawal keeps
 * admitted work alive; resource invalidation still evicts its socket. New input
 * and reconnect have their own admission. Event recipients are the audience owner's census,
 * read once and held until the committed Session access change retires it or
 * the event opens a new segment.
 */
export async function admitCurrentSessionPublication<T>(params: Readonly<{
    socket: Socket;
    connection: ClientConnection;
    sessionId: string;
    parse: () => T | null;
    opensSegment?: (value: T) => boolean;
}>): Promise<Readonly<{
    value: T;
    recipientAccountIds: readonly string[];
    publication: SessionTranscriptPublicationFields;
}> | null> {
    if (!isMachineBoundPublisherSocketForSession(params)) return null;
    const value = params.parse();
    if (value === null) return null;
    const opensSegment = params.opensSegment?.(value) === true;
    const audience = await holdSessionPublicationAudience(params.socket, params.sessionId, opensSegment, async () => {
        const fast = await tryReadCurrentSessionPublicationAudiencePostgres(params.sessionId);
        if (fast !== null) return fast;
        return inReadSnapshot(tx => readCurrentSessionPublicationAudienceInTx(tx, { sessionId: params.sessionId }));
    });
    if (audience.recipientAccountIds.length === 0) return null;
    return { value, ...audience };
}
