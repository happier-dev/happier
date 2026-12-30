import { getDbProviderFromEnv } from '@/storage/prisma';
import type { Tx } from '@/storage/inTx';
import type { AccountStatusV1 } from '@happier-dev/protocol/home/governance';

type ActiveBrokerJobRow = Readonly<{
    tokenEpoch: number | bigint;
    status: AccountStatusV1;
    enabled: number | bigint;
    quotaVisible: number | bigint;
    brokerMachineId: string | null;
    brokerPoolId: string | null;
    sessionAccountId: string | null;
    sessionActive: number | bigint;
    sessionArchived: number | bigint;
    sessionPublisherFenceCurrent: number | bigint;
    latestTurnId: string | null;
    latestTurnStatus: string | null;
    requestPolicyJson?: string | null;
    turnId: string | null;
    usageActorAccountId: string | null;
    teamCredentialResourceId: string | null;
    credentialDeliveryMode: string | null;
    brokerMachineFoundId?: string | null;
    brokerRevokedAt?: Date | string | null;
    brokerReplacedByMachineId?: string | null;
    brokerCapabilities?: unknown;
    brokerCapabilitiesRevision?: number | bigint | null;
}> & (Readonly<{
    resourceId: string;
    teamId: string | null;
    custodianAccountId: string;
    revision: number | bigint;
    sourceBindingJson: string;
}> | Readonly<{
    resourceId: null;
    teamId: null;
    custodianAccountId: null;
    revision: null;
    sourceBindingJson: null;
}>);

// One indexed read of the admitted job, not another permission evaluation.
// Values remain bound parameters; only the database dialect changes SQL syntax.
export async function readActiveBrokerJobRowsInTx(tx: Tx, input: Readonly<{
    accountId: string;
    resourceId: string;
    sessionId: string | null;
    includeRequestPolicy?: true;
    brokerMachineId?: string;
}>): Promise<ActiveBrokerJobRow | null> {
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const includeBroker = input.brokerMachineId !== undefined;
    const query = `SELECT a."tokenEpoch", a."status",
        r."id" AS "resourceId", r."teamId", r."custodianAccountId",
        CASE WHEN r."enabled" THEN 1 ELSE 0 END AS "enabled",
        CASE WHEN r."quotaVisible" THEN 1 ELSE 0 END AS "quotaVisible",
        r."revision", r."sourceBindingJson", r."brokerMachineId", r."brokerPoolId",
        ${input.includeRequestPolicy ? 'r."requestPolicyJson",' : ''}
        ${includeBroker ? 'bm."id" AS "brokerMachineFoundId", bm."revokedAt" AS "brokerRevokedAt", bm."replacedByMachineId" AS "brokerReplacedByMachineId", bm."operationProtocolCapabilities" AS "brokerCapabilities", bm."operationProtocolCapabilitiesRevision" AS "brokerCapabilitiesRevision",' : ''}
        s."accountId" AS "sessionAccountId",
        CASE WHEN s."active" THEN 1 ELSE 0 END AS "sessionActive",
        CASE WHEN s."archivedAt" IS NOT NULL THEN 1 ELSE 0 END AS "sessionArchived",
        CASE WHEN s."publisherGenerationLastActiveAt" = s."lastActiveAt" THEN 1 ELSE 0 END AS "sessionPublisherFenceCurrent",
        s."latestTurnId", s."latestTurnStatus", t."turnId", t."usageActorAccountId",
        t."teamCredentialResourceId", t."credentialDeliveryMode"
        FROM "Account" a
        LEFT JOIN "TeamCredentialResource" r ON r."id" = $1
        ${includeBroker ? 'LEFT JOIN "Machine" bm ON bm."id" = $4 AND bm."accountId" = r."custodianAccountId"' : ''}
        LEFT JOIN "Session" s ON s."id" = $2
        LEFT JOIN "SessionTurn" t ON t."sessionId" = s."id"
            AND t."turnId" = s."latestTurnId" AND t."status" = 'in_progress'
        WHERE a."id" = $3`;
    const sql = provider === 'mysql' ? query.replaceAll('"', '`').replace(/\$[1234]/g, '?')
        : provider === 'sqlite' ? query.replace(/\$[1234]/g, '?') : query;
    const params = includeBroker
        ? [input.resourceId, input.brokerMachineId, input.sessionId, input.accountId]
        : [input.resourceId, input.sessionId, input.accountId];
    // For postgres ($1..$4), parameter order matches $1..$4 directly.
    const orderedParams = provider === 'postgres'
        ? (includeBroker ? [input.resourceId, input.sessionId, input.accountId, input.brokerMachineId] : [input.resourceId, input.sessionId, input.accountId])
        : params;
    const [row] = await tx.$queryRawUnsafe<ActiveBrokerJobRow[]>(sql, ...orderedParams);
    return row ?? null;
}
