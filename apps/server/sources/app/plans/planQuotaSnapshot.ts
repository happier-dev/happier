import type { AccountLimitsV1, AccountPlanQuotaV1 } from '@happier-dev/protocol';

import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { readHostedVoiceQuota } from '@/app/voice/hostedVoiceQuota';
import { readSandboxWalletInTx } from '@/app/sandboxes/sandboxLedger';
import { readBackupVaultGenerationStartInTx } from '@/app/backupVault/lifecycle';
import { measuredVaultBytes } from '@/app/economics/operatorCosts';
import { countRegisteredPersistentMachinesInTx, readHostedAccountLimitsInTx, readHostedTeamLimitsInTx, type HostedAccountLimitsResult,
    TEAM_LIMIT_SCALING_DIMENSION } from './accountPlanEntitlement';
import { formatUtcUsagePeriod, MAX_HOSTED_USAGE_BUCKET_UNITS, RESETTABLE_HOSTED_USAGE_BUCKET_METRICS,
    utcUsagePeriodExpiresAt } from './hostedUsageBucket';

type BucketMetric = typeof RESETTABLE_HOSTED_USAGE_BUCKET_METRICS[number];

// Analytics charged to a Team resource is shown in that workspace's separate quota.
export function isPersonalAccountQuotaMeter(meter?: string): boolean {
    return meter === 'voice_seconds' || meter === 'analytics_events';
}

/** Hosted buckets follow the winning Team except for Account-scoped usage. */
export function resolveAccountQuotaOwner(accountId: string, team: Readonly<{ id: string }> | null, meter?: string) {
    return team && !isPersonalAccountQuotaMeter(meter)
        ? { ownerKind: 'team' as const, ownerId: team.id }
        : { ownerKind: 'account' as const, ownerId: accountId };
}

const BUCKET_LIMIT_KEYS = {
    hosted_ingress_events: 'hostedIngressEventsPerMonth',
    growth_crawl_pages: 'growthCrawlPagesPerMonth',
    growth_gsc_syncs: 'growthGscSyncsPerMonth',
    growth_social_jobs: 'growthSocialJobsPerMonth',
    analytics_events: 'hostedAnalyticsEventsPerMonth',
} as const satisfies Record<BucketMetric, keyof AccountLimitsV1>;

export function bucketLimit(limits: AccountLimitsV1, metric: BucketMetric, selfHosted: boolean): number | null {
    if (selfHosted) return null;
    return limits[BUCKET_LIMIT_KEYS[metric]]
        ?? (metric === 'hosted_ingress_events' ? limits.webhookDeliveriesPerMonth : undefined) ?? 0;
}

export function bucketLimitIsPooledPerSeat(metric: BucketMetric): boolean {
    return TEAM_LIMIT_SCALING_DIMENSION[BUCKET_LIMIT_KEYS[metric]] === 'pooled_per_seat';
}

async function readBucketMetersInTx(tx: Tx, input: Readonly<{
    ownerKind: 'account' | 'team'; ownerId: string; limits: AccountLimitsV1; selfHosted: boolean; now: Date;
    personalQuota?: { accountId: string; limits: AccountLimitsV1 };
}>) {
    const period = formatUtcUsagePeriod(input.now);
    const metrics = [...RESETTABLE_HOSTED_USAGE_BUCKET_METRICS];
    const owner = { ownerKind: input.ownerKind, ownerId: input.ownerId };
    const scopes = input.personalQuota ? [
        { ...owner, metrics: metrics.filter(metric => !isPersonalAccountQuotaMeter(metric)) },
        { ownerKind: 'account', ownerId: input.personalQuota.accountId, metrics: metrics.filter(isPersonalAccountQuotaMeter) },
    ] : [{ ...owner, metrics }];
    const [buckets, grants] = await Promise.all([
        tx.hostedUsageBucket.findMany({ where: { period,
            OR: scopes.map(({ metrics, ...owner }) => ({ ...owner, metric: { in: metrics } })) },
            select: { metric: true, reserved: true, settled: true } }),
        tx.usageGrant.groupBy({ by: ['meter'], where: { period,
            OR: scopes.map(({ metrics, ...owner }) => ({ ...owner, meter: { in: metrics } })),
            status: { in: ['applied', 'redeemed'] }, expiresAt: { gt: input.now } }, _sum: { amount: true } }),
    ]);
    const usedByMetric = new Map(buckets.map(row => [row.metric, row.reserved + row.settled]));
    const grantedByMetric = new Map(grants.map(row => [row.meter, row._sum.amount ?? 0]));
    return RESETTABLE_HOSTED_USAGE_BUCKET_METRICS.map(metric => {
        const limits = input.personalQuota && isPersonalAccountQuotaMeter(metric) ? input.personalQuota.limits : input.limits;
        const baseLimit = bucketLimit(limits, metric, input.selfHosted);
        const granted = grantedByMetric.get(metric) ?? 0;
        const limit = baseLimit === null ? null : Math.min(MAX_HOSTED_USAGE_BUCKET_UNITS, baseLimit + granted);
        const used = usedByMetric.get(metric) ?? 0;
        return { metric, used, baseLimit, granted, limit, remaining: limit === null ? null : Math.max(0, limit - used) };
    });
}

/** Demand-only Account quota projection; ordinary plan reads never call it. */
export async function readAccountQuotaSnapshotInTx(tx: Tx, input: Readonly<{
    accountId: string; env: NodeJS.ProcessEnv; now?: Date; extraAlwaysOnServers?: number;
    entitlement?: HostedAccountLimitsResult;
    vaultGenerationStart?: string | null;
}>): Promise<AccountPlanQuotaV1 | null> {
    const now = input.now ?? new Date();
    const entitlement = input.entitlement
        ?? await readHostedAccountLimitsInTx(tx, input.accountId, input.env, now, { includeVoiceBilling: true });
    if (!entitlement.ok) return null;
    const owner = resolveAccountQuotaOwner(input.accountId, entitlement.team);
    const teamLimits = entitlement.team
        ? await readHostedTeamLimitsInTx(tx, entitlement.team.id, input.env, now) : null;
    if (teamLimits && !teamLimits.ok) return null;
    const limits = teamLimits?.ok ? teamLimits.value.pooledLimits : entitlement.limits;
    const [meters, voice, connectedMachines, concurrentAgents, workflowRuns, wallet, vault, vaultGenerationStart, resets] = await Promise.all([
        readBucketMetersInTx(tx, { ...owner, limits, selfHosted: entitlement.selfHosted, now,
            ...(entitlement.team ? { personalQuota: { accountId: input.accountId, limits: entitlement.limits } } : {}) }),
        readHostedVoiceQuota(tx, input.accountId, input.env, now, entitlement),
        countRegisteredPersistentMachinesInTx(tx, input.accountId, entitlement.registeredMachinePool, now),
        tx.sessionTurn.count({ where: { status: 'in_progress', workDepth: 0,
            session: { accountId: input.accountId } } }),
        tx.automationRun.count({ where: { accountId: input.accountId,
            state: { in: ['queued', 'claimed', 'running'] } } }),
        readSandboxWalletInTx(tx, input.accountId, now),
        tx.accountDailyCostRollup.findFirst({ where: { accountId: input.accountId }, orderBy: { dayKey: 'desc' },
            select: { dayKey: true, vaultBytes: true, measuredMask: true } }),
        input.vaultGenerationStart === undefined
            ? readBackupVaultGenerationStartInTx(tx, input.accountId) : input.vaultGenerationStart,
        tx.usageGrant.findMany({ where: { ownerKind: 'account', ownerId: input.accountId,
            accountId: input.accountId, status: 'unredeemed', expiresAt: { gt: now } },
            orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
            select: { id: true, meter: true, amount: true, expiresAt: true } }),
    ]);
    if (!voice.ok) return null;
    const granted = voice.monthlyGrantSeconds;
    const limit = voice.balance.sessionLimitSeconds === undefined ? voice.balance.monthlyIncludedSeconds : null;
    return { period: formatUtcUsagePeriod(now), expiresAt: utcUsagePeriodExpiresAt(now).toISOString(),
        resets: resets.flatMap(grant => grant.expiresAt ? [{ grantId: grant.id, meter: grant.meter,
            amount: grant.amount, claimExpiresAt: grant.expiresAt.toISOString() }] : []),
        live: { connectedMachines, concurrentAgents, workflowRuns, activeVoiceSessions: voice.activeSessions,
            ...(input.extraAlwaysOnServers !== undefined && { extraAlwaysOnServers: input.extraAlwaysOnServers }),
            sandboxAvailableMillicredits: Math.max(0, wallet.availableIncluded + wallet.availablePurchased),
            // Daily estimates have no generation. The retirement day can include the prior repository.
            ...(vault && (!vaultGenerationStart || vault.dayKey > vaultGenerationStart.slice(0, 10))
                && (vault.measuredMask & measuredVaultBytes) !== 0
                && vault.vaultBytes <= BigInt(Number.MAX_SAFE_INTEGER)
                && { backupVaultBytesEstimate: Number(vault.vaultBytes), backupVaultMeasuredDay: vault.dayKey }) },
        meters: [...meters, { metric: 'voice_seconds', used: voice.monthlyUsedSeconds,
            baseLimit: limit === null ? null : Math.max(0, limit - granted), granted, limit,
            remaining: limit === null ? null : Math.max(0, limit - voice.monthlyUsedSeconds),
            ...(voice.balance.packNextExpiry && { packNextExpiry: voice.balance.packNextExpiry }) }] };
}

export async function getPlanQuotaSnapshot(input: Readonly<{ accountId: string; env: NodeJS.ProcessEnv; now?: Date }>) {
    return inReadSnapshot(tx => readAccountQuotaSnapshotInTx(tx, input));
}

export async function readTeamQuotaSnapshotInTx(tx: Tx, input: Readonly<{
    teamId: string; env: NodeJS.ProcessEnv; now?: Date;
}>) {
    const now = input.now ?? new Date();
    const entitlement = await readHostedTeamLimitsInTx(tx, input.teamId, input.env, now);
    if (!entitlement.ok) return null;
    const period = formatUtcUsagePeriod(now);
    const [meters, attribution] = await Promise.all([
        readBucketMetersInTx(tx, { ownerKind: 'team', ownerId: input.teamId,
            limits: entitlement.value.pooledLimits, selfHosted: false, now }),
        tx.hostedUsageAttribution.findMany({ where: { ownerKind: 'team', ownerId: input.teamId, period },
            select: { accountId: true, metric: true, reserved: true, settled: true } }),
    ]);
    const members = new Map<string, { accountId: string; meters: Array<{ metric: string; reserved: number; settled: number }> }>();
    for (const row of attribution) {
        const member = members.get(row.accountId) ?? { accountId: row.accountId, meters: [] };
        member.meters.push({ metric: row.metric, reserved: row.reserved, settled: row.settled });
        members.set(row.accountId, member);
    }
    return { quota: { period, expiresAt: utcUsagePeriodExpiresAt(now).toISOString(), meters },
        members: [...members.values()] };
}
