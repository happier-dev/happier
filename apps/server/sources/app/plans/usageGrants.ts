import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';

import { readLegacyServerMasterSecret } from '@/modules/serverKeyring';
import type { Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';
import { portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { publishTeamsChangedInTx } from '@/app/teams/teamChanges';
import { markAccountChangedForPlanInTx, markAccountsChangedForPlanInTx } from './accountPlanState';
import { readHostedAccountLimitsInTx } from './accountPlanEntitlement';
import { resolveAccountQuotaOwner } from './accountQuotaOwner';
import { formatUtcUsagePeriod, RESETTABLE_HOSTED_USAGE_BUCKET_METRICS, utcUsagePeriodExpiresAt } from './hostedUsageBucket';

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

type GrantOwner = Readonly<Pick<GrantInput, 'ownerKind' | 'ownerId'>>;

export async function publishUsageGrantChangesInTx(tx: Tx, owners: readonly GrantOwner[]): Promise<void> {
    const accountIds = owners.filter(owner => owner.ownerKind === 'account').map(owner => owner.ownerId);
    const teamIds = owners.filter(owner => owner.ownerKind === 'team').map(owner => owner.ownerId);
    if (teamIds.length) {
        const members = await tx.teamMembership.findMany({ where: { teamId: { in: teamIds }, status: 'active' },
            select: { accountId: true } });
        accountIds.push(...members.map(member => member.accountId));
        await publishTeamsChangedInTx(tx, { teamIds }, { discussions: 'unchanged' });
    }
    await markAccountsChangedForPlanInTx(tx, accountIds);
}

export function usageResetRequestId(kind: 'grant' | 'token', actorAccountId: string, accountId: string, key?: string): string | undefined {
    if (key === undefined) return undefined;
    return 'reset-' + createHash('sha256').update(JSON.stringify([kind, actorAccountId, accountId, key])).digest('hex');
}

export async function readUsageResetRequestInTx(tx: Tx, id: string) {
    return await tx.usageGrant.findUnique({ where: { id }, select: { id: true, expiresAt: true, redeemedAt: true } });
}

/** Adds allowance to the current UTC month. The paid pack ledgers are separate. */
export async function applyUsageGrantInTx(tx: Tx, input: Readonly<Omit<GrantInput, 'batchId'> & { requestId?: string }>) {
    const grant = await tx.usageGrant.create({ data: { ...currentMonthGrantData(input), id: input.requestId } });
    await publishUsageGrantChangesInTx(tx, [input]);
    return grant;
}

type BatchGrantInput = Readonly<Pick<GrantInput, 'meter' | 'amount' | 'now'> & { batchId: string; owners: readonly GrantOwner[] }>;

/** One idempotent set insert for a provider-bound chunk, including mixed Account and Team owners. */
export async function applyUsageGrantsInTx(tx: Tx, input: BatchGrantInput): Promise<readonly GrantOwner[]> {
    const { owners } = input;
    if (owners.length === 0) return [];
    if (owners.length > USAGE_GRANT_BATCH_OWNER_CHUNK_SIZE) {
        throw new Error('Usage grant chunk exceeds the portable SQL bind boundary');
    }
    const { sql, identifier, mysql } = storageSql();
    const storedAt = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite' ? input.now.getTime() : input.now;
    const columns = ['id', 'ownerKind', 'ownerId', 'accountId', 'teamId', 'meter', 'period', 'amount',
        'expiresAt', 'status', 'batchId', 'createdAt', 'updatedAt'].map(identifier);
    const ids = owners.map(() => randomUUID());
    const rows = owners.map((owner, index) => {
        const grant = currentMonthGrantData({ ...owner,
            meter: input.meter, amount: input.amount, now: input.now, batchId: input.batchId });
        return sql.sql`(${ids[index]}, ${grant.ownerKind}, ${grant.ownerId}, ${grant.accountId}, ${grant.teamId},
            ${grant.meter}, ${grant.period}, ${grant.amount},
            ${storedAt instanceof Date ? grant.expiresAt : grant.expiresAt.getTime()}, ${grant.status},
            ${grant.batchId}, ${storedAt}, ${storedAt})`;
    });
    const insert = sql.raw(mysql ? 'INSERT IGNORE INTO' : 'INSERT INTO');
    const onConflict = sql.raw(mysql ? '' : 'ON CONFLICT DO NOTHING');
    const inserted = await tx.$executeRaw(sql.sql`${insert} ${identifier('UsageGrant')} (${sql.join(columns)})
        VALUES ${sql.join(rows)} ${onConflict}`);
    if (inserted === 0) return [];
    if (inserted === owners.length) return owners;
    const grants = await tx.usageGrant.findMany({ where: { id: { in: ids } },
        select: { ownerId: true, accountId: true } });
    return grants.map(grant => ({ ownerId: grant.ownerId, ownerKind: grant.accountId ? 'account' : 'team' }));
}

/** The same request names the same token, so a repeat after a lost answer shows it again without storing it. */
function usageResetToken(requestId: string | undefined, env: NodeJS.ProcessEnv): string {
    if (requestId === undefined) return randomBytes(32).toString('base64url');
    const secret = readLegacyServerMasterSecret(env);
    if (!secret) throw new Error('HANDY_MASTER_SECRET is required');
    return createHmac('sha256', secret).update('happier.usage-reset-token.v1\0').update(requestId).digest('base64url');
}

/** Issues one Account-bound token; only its hash is stored. */
export async function issueUsageResetTokenInTx(tx: Tx, input: Readonly<{
    accountId: string;
    meter: ResettableUsageMetric;
    amount: number;
    now: Date;
    claimExpiresAt?: Date;
    requestId?: string;
    env: NodeJS.ProcessEnv;
}>) {
    const existing = input.requestId === undefined ? null : await readUsageResetRequestInTx(tx, input.requestId);
    if (existing?.redeemedAt) {
        return {
            result: { grantId: existing.id, status: 'redeemed' as const, redeemedAt: existing.redeemedAt.getTime() },
            replayed: true,
        };
    }
    const token = usageResetToken(input.requestId, input.env);
    if (existing) {
        return {
            result: { token, grantId: existing.id, claimExpiresAt: existing.expiresAt!.getTime() },
            replayed: true,
        };
    }
    const claimExpiresAt = input.claimExpiresAt ?? new Date(input.now.getTime() + 90 * 86_400_000);
    const grant = await tx.usageGrant.create({ data: {
        id: input.requestId, ownerKind: 'account', ownerId: input.accountId, accountId: input.accountId,
        meter: input.meter, amount: input.amount, status: 'unredeemed',
        expiresAt: claimExpiresAt, tokenHash: createHash('sha256').update(token).digest('hex'),
    }, select: { id: true } });
    await markAccountChangedForPlanInTx(tx, input.accountId);
    return { result: { token, grantId: grant.id, claimExpiresAt: claimExpiresAt.getTime() }, replayed: false };
}

export type RedeemUsageResetResult =
    | Readonly<{ ok: true; amount: number; meter: string; period: string; expiresAt: Date }>
    | Readonly<{ ok: false; error: 'reset_token_not_found' | 'reset_token_expired' | 'reset_meter_team_paid' | 'plan_config_unavailable' }>;

/** First use follows the meter's payer. The CAS claims the reset and a retry returns its original period. */
export async function redeemUsageResetTokenInTx(tx: Tx, input: Readonly<{
    accountId: string;
    env: NodeJS.ProcessEnv;
    now: Date;
} & ({ token: string; grantId?: never } | { grantId: string; token?: never })>): Promise<RedeemUsageResetResult> {
    const redeemSelect = { id: true, accountId: true, status: true, period: true, expiresAt: true, amount: true, meter: true } as const;
    const grant = input.grantId !== undefined
        ? await tx.usageGrant.findUnique({ where: { id: input.grantId }, select: redeemSelect })
        : await tx.usageGrant.findUnique({ where: {
            tokenHash: createHash('sha256').update(input.token).digest('hex'),
        }, select: redeemSelect });
    if (!grant || grant.accountId !== input.accountId) return { ok: false, error: 'reset_token_not_found' };
    if (grant.status === 'redeemed' && grant.period && grant.expiresAt) {
        return { ok: true, amount: grant.amount, meter: grant.meter, period: grant.period, expiresAt: grant.expiresAt };
    }
    if (grant.status !== 'unredeemed') return { ok: false, error: 'reset_token_not_found' };
    if (!grant.expiresAt || grant.expiresAt <= input.now) return { ok: false, error: 'reset_token_expired' };
    const entitlement = await readHostedAccountLimitsInTx(tx, input.accountId, input.env, input.now, { includeVoiceBilling: false });
    if (!entitlement.ok) {
        return { ok: false, error: entitlement.error === 'account_not_found' ? 'reset_token_not_found' : entitlement.error };
    }
    const owner = resolveAccountQuotaOwner(input.accountId, entitlement.teamPool?.teamId ?? null, grant.meter);
    if (owner.ownerKind === 'team') return { ok: false, error: 'reset_meter_team_paid' };
    const period = formatUtcUsagePeriod(input.now);
    const expiresAt = utcUsagePeriodExpiresAt(input.now);
    const won = await tx.usageGrant.updateMany({
        where: { id: grant.id, accountId: input.accountId, status: 'unredeemed', expiresAt: { gt: input.now } },
        // The issued grant already names the Account that owns the allowance.
        data: { status: 'redeemed', period, redeemedAt: input.now, expiresAt },
    });
    if (won.count === 0) {
        const replay = await tx.usageGrant.findUnique({ where: { id: grant.id }, select: redeemSelect });
        return replay?.status === 'redeemed' && replay.period && replay.expiresAt
            ? { ok: true, amount: replay.amount, meter: replay.meter, period: replay.period, expiresAt: replay.expiresAt }
            : { ok: false, error: 'reset_token_expired' };
    }
    await markAccountChangedForPlanInTx(tx, input.accountId);
    return { ok: true, amount: grant.amount, meter: grant.meter, period, expiresAt };
}
