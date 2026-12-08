import { createHash, randomBytes, randomUUID } from 'node:crypto';

import type { Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';
import { portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { readHostedAccountLimitsInTx } from './accountPlanEntitlement';
import { formatUtcUsagePeriod, RESETTABLE_HOSTED_USAGE_BUCKET_METRICS, utcUsagePeriodExpiresAt } from './hostedUsageBucket';
import { resolveAccountQuotaOwner } from './planQuotaSnapshot';

export const RESETTABLE_USAGE_METRICS = [...RESETTABLE_HOSTED_USAGE_BUCKET_METRICS, 'voice_seconds'] as const;
export type ResettableUsageMetric = typeof RESETTABLE_USAGE_METRICS[number];

interface GrantInput {
    ownerKind: 'account' | 'team';
    ownerId: string;
    meter: ResettableUsageMetric;
    amount: number;
    now: Date;
    batchId?: string;
}

// Every inserted row binds the thirteen persisted scalar fields below.
export const USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE = portableQueryMaxChunkSize({ bindingsPerValue: 13 });

function currentMonthGrantData(input: Readonly<GrantInput>) {
    return {
        ownerKind: input.ownerKind, ownerId: input.ownerId,
        accountId: input.ownerKind === 'account' ? input.ownerId : null,
        teamId: input.ownerKind === 'team' ? input.ownerId : null,
        meter: input.meter, amount: input.amount,
        period: formatUtcUsagePeriod(input.now), expiresAt: utcUsagePeriodExpiresAt(input.now),
        status: 'applied', batchId: input.batchId ?? null,
    };
}

/** Adds allowance to the current UTC month. The paid pack ledgers are separate. */
export async function applyUsageGrantInTx(tx: Tx, input: Readonly<GrantInput>) {
    const data = currentMonthGrantData(input);
    if (!input.batchId) return tx.usageGrant.create({ data });
    return input.ownerKind === 'account'
        ? tx.usageGrant.upsert({ where: { batchId_accountId_meter: {
            batchId: input.batchId, accountId: input.ownerId, meter: input.meter,
        } }, create: data, update: {} })
        : tx.usageGrant.upsert({ where: { batchId_teamId_meter: {
            batchId: input.batchId, teamId: input.ownerId, meter: input.meter,
        } }, create: data, update: {} });
}

type BatchGrantInput = Readonly<Pick<GrantInput, 'meter' | 'amount' | 'now'> & { batchId: string } & (
    { owners: readonly Pick<GrantInput, 'ownerKind' | 'ownerId'>[] }
    | { ownerKind: GrantInput['ownerKind']; ownerIds: readonly string[] }
)>;

/** One idempotent set insert for a provider-bound chunk, including mixed Account and Team owners. */
export async function applyUsageGrantsInTx(tx: Tx, input: BatchGrantInput): Promise<number> {
    const owners = 'owners' in input ? input.owners
        : input.ownerIds.map(ownerId => ({ ownerKind: input.ownerKind, ownerId }));
    if (owners.length === 0) return 0;
    if (owners.length > USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE) {
        throw new Error('Usage grant chunk exceeds the portable SQL bind boundary');
    }
    const { sql, identifier, mysql } = storageSql();
    const storedAt = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite' ? input.now.getTime() : input.now;
    const columns = ['id', 'ownerKind', 'ownerId', 'accountId', 'teamId', 'meter', 'period', 'amount',
        'expiresAt', 'status', 'batchId', 'createdAt', 'updatedAt'].map(identifier);
    const rows = owners.map(owner => {
        const grant = currentMonthGrantData({ ...owner,
            meter: input.meter, amount: input.amount, now: input.now, batchId: input.batchId });
        return sql.sql`(${randomUUID()}, ${grant.ownerKind}, ${grant.ownerId}, ${grant.accountId}, ${grant.teamId},
            ${grant.meter}, ${grant.period}, ${grant.amount},
            ${storedAt instanceof Date ? grant.expiresAt : grant.expiresAt.getTime()}, ${grant.status},
            ${grant.batchId}, ${storedAt}, ${storedAt})`;
    });
    const insert = sql.raw(mysql ? 'INSERT IGNORE INTO' : 'INSERT INTO');
    const onConflict = sql.raw(mysql ? '' : 'ON CONFLICT DO NOTHING');
    return tx.$executeRaw(sql.sql`${insert} ${identifier('UsageGrant')} (${sql.join(columns)})
        VALUES ${sql.join(rows)} ${onConflict}`);
}

/** Issues one Account-bound token; only its hash is stored. */
export async function issueUsageResetTokenInTx(tx: Tx, input: Readonly<{
    accountId: string;
    meter: ResettableUsageMetric;
    amount: number;
    now: Date;
    claimExpiresAt?: Date;
}>) {
    const token = randomBytes(32).toString('base64url');
    const claimExpiresAt = input.claimExpiresAt ?? new Date(input.now.getTime() + 90 * 86_400_000);
    const grant = await tx.usageGrant.create({ data: {
        ownerKind: 'account', ownerId: input.accountId, accountId: input.accountId,
        meter: input.meter, amount: input.amount, status: 'unredeemed',
        expiresAt: claimExpiresAt, tokenHash: createHash('sha256').update(token).digest('hex'),
    } });
    return { token, grantId: grant.id, claimExpiresAt };
}

export type RedeemUsageResetResult =
    | Readonly<{ ok: true; amount: number; meter: string; period: string; expiresAt: Date }>
    | Readonly<{ ok: false; error: 'reset_token_not_found' | 'reset_token_expired' | 'plan_config_unavailable' }>;

/** The CAS is the one redemption authority; a retry returns its original period. */
export async function redeemUsageResetTokenInTx(tx: Tx, input: Readonly<{
    accountId: string;
    env: NodeJS.ProcessEnv;
    now: Date;
} & ({ token: string; grantId?: never } | { grantId: string; token?: never })>): Promise<RedeemUsageResetResult> {
    const grant = input.grantId !== undefined
        ? await tx.usageGrant.findUnique({ where: { id: input.grantId } })
        : await tx.usageGrant.findUnique({ where: {
            tokenHash: createHash('sha256').update(input.token).digest('hex'),
        } });
    if (!grant || grant.accountId !== input.accountId) return { ok: false, error: 'reset_token_not_found' };
    if (grant.status === 'redeemed' && grant.period && grant.expiresAt) {
        return { ok: true, amount: grant.amount, meter: grant.meter, period: grant.period, expiresAt: grant.expiresAt };
    }
    if (grant.status !== 'unredeemed') return { ok: false, error: 'reset_token_not_found' };
    if (!grant.expiresAt || grant.expiresAt <= input.now) return { ok: false, error: 'reset_token_expired' };
    const entitlement = await readHostedAccountLimitsInTx(tx, input.accountId, input.env, input.now, { includeVoiceBilling: false });
    if (!entitlement.ok) return { ok: false, error: entitlement.error === 'account_not_found'
        ? 'reset_token_not_found' : entitlement.error };
    const owner = resolveAccountQuotaOwner(input.accountId, entitlement.team, grant.meter);
    const period = formatUtcUsagePeriod(input.now);
    const expiresAt = utcUsagePeriodExpiresAt(input.now);
    const won = await tx.usageGrant.updateMany({
        where: { id: grant.id, accountId: input.accountId, status: 'unredeemed', expiresAt: { gt: input.now } },
        // Keep accountId as the claim binding, including for retries of a Team-owned allowance.
        data: { ...owner, teamId: owner.ownerKind === 'team' ? owner.ownerId : null,
            status: 'redeemed', period, redeemedAt: input.now, expiresAt },
    });
    if (won.count === 0) {
        const replay = await tx.usageGrant.findUnique({ where: { id: grant.id } });
        return replay?.status === 'redeemed' && replay.period && replay.expiresAt
            ? { ok: true, amount: replay.amount, meter: replay.meter, period: replay.period, expiresAt: replay.expiresAt }
            : { ok: false, error: 'reset_token_expired' };
    }
    return { ok: true, amount: grant.amount, meter: grant.meter, period, expiresAt };
}
