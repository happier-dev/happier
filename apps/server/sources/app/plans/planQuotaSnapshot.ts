import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import type { AccountLimitsV1, AccountPlanQuotaV1 } from '@happier-dev/protocol';
import { ACCOUNT_PLAN_MONTHLY_QUOTA_LIMIT_KEYS, readAccountPlanMonthlyQuotaLimit } from '@happier-dev/protocol/plans/accountPlanV1';

import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { readHostedVoiceQuota } from '@/app/voice/hostedVoiceQuota';
import { findHomeComputerSource, readHomeComputerSourcesInTx, readSandboxWalletInTx, readTeamComputerUsageInTx } from '@/app/sandboxes/sandboxLedger';
import { readBackupVaultGenerationStartInTx } from '@/app/backupVault/lifecycle';
import { measuredVaultBytes } from '@/app/economics/operatorCosts';
import { countConcurrentAutomationRunsInTx, countConcurrentInteractiveRunsInTx, countRegisteredPersistentMachinesInTx,
    readHostedAccountLimitsInTx, readHostedTeamLimitsInTx, type HostedAccountLimitsResult, TEAM_LIMIT_SCALING_DIMENSION } from './accountPlanEntitlement';
import { resolveAccountAllowances } from './accountLimits';
import { isPersonalAccountQuotaMeter, resolveAccountQuotaOwner } from './accountQuotaOwner';
import { readPrepaidBalanceInTx } from './creditLedgerFacade';
import { formatUtcUsagePeriod, MAX_HOSTED_USAGE_BUCKET_UNITS, RESETTABLE_HOSTED_USAGE_BUCKET_METRICS,
    utcUsagePeriodExpiresAt } from './hostedUsageBucket';

type BucketMetric = typeof RESETTABLE_HOSTED_USAGE_BUCKET_METRICS[number];

export function bucketLimit(limits: AccountLimitsV1, metric: BucketMetric, selfHosted: boolean): number | null {
    if (metric === 'hosted_ingress_events') {
        const ingress = resolveAccountAllowances(limits, { selfHosted }).hostedIngressEventsPerMonth;
        if (ingress.kind === 'unlimited') return null;
        return ingress.kind === 'limited' ? ingress.value : 0;
    }
    if (selfHosted) return null;
    return readAccountPlanMonthlyQuotaLimit(limits, metric) ?? 0;
}

export function bucketLimitIsPooledPerSeat(metric: BucketMetric): boolean {
    return TEAM_LIMIT_SCALING_DIMENSION[ACCOUNT_PLAN_MONTHLY_QUOTA_LIMIT_KEYS[metric][0]] === 'pooled_per_seat';
}

async function readBucketMetersInTx(tx: Tx, input: Readonly<{
    ownerKind: 'account' | 'team'; ownerId: string; limits: AccountLimitsV1; selfHosted: boolean; now: Date;
    personalQuota?: { accountId: string; limits: AccountLimitsV1 };
    includeVoiceGrant?: boolean;
}>) {
    const period = formatUtcUsagePeriod(input.now);
    const metrics = [...RESETTABLE_HOSTED_USAGE_BUCKET_METRICS];
    const owner = { ownerKind: input.ownerKind, ownerId: input.ownerId };
    const scopes = input.personalQuota ? [
        { ...owner, metrics: metrics.filter(metric => !isPersonalAccountQuotaMeter(metric)) },
        { ownerKind: 'account', ownerId: input.personalQuota.accountId, metrics: metrics.filter(isPersonalAccountQuotaMeter) },
    ] : [{ ...owner, metrics }];
    const grantScopes = input.includeVoiceGrant
        ? scopes.map((scope, index) => (input.personalQuota ? index === 1 : index === 0)
            ? { ...scope, metrics: [...scope.metrics, 'voice_seconds'] } : scope)
        : scopes;
    const buckets = await tx.hostedUsageBucket.findMany({ where: { period,
        OR: scopes.map(({ metrics, ...owner }) => ({ ...owner, metric: { in: metrics } })) },
        select: { metric: true, reserved: true, settled: true } });
    const grants = await tx.usageGrant.groupBy({ by: ['meter'], where: { period,
        OR: grantScopes.map(({ metrics, ...owner }) => ({ ...owner, meter: { in: metrics } })),
        status: { in: ['applied', 'redeemed'] }, expiresAt: { gt: input.now } }, _sum: { amount: true } });
    const usedByMetric = new Map(buckets.map(row => [row.metric, row.reserved + row.settled]));
    const grantedByMetric = new Map(grants.map(row => [row.meter, row._sum.amount ?? 0]));
    const meters = RESETTABLE_HOSTED_USAGE_BUCKET_METRICS.map(metric => {
        const personalQuota = isPersonalAccountQuotaMeter(metric) ? input.personalQuota : undefined;
        const limits = personalQuota?.limits ?? input.limits;
        const ownerKind = personalQuota ? 'account' : input.ownerKind;
        const baseLimit = bucketLimit(limits, metric, input.selfHosted);
        const granted = grantedByMetric.get(metric) ?? 0;
        const limit = baseLimit === null ? null : Math.min(MAX_HOSTED_USAGE_BUCKET_UNITS, baseLimit + granted);
        const used = usedByMetric.get(metric) ?? 0;
        return { metric, ownerKind, used, baseLimit, granted, limit, remaining: limit === null ? null : Math.max(0, limit - used) };
    });
    return { meters, voiceGrantSeconds: grantedByMetric.get('voice_seconds') ?? 0 };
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
    const { teamPool } = entitlement;
    const teamId = teamPool?.teamId ?? null;
    const owner = resolveAccountQuotaOwner(input.accountId, teamId);
    const limits = teamPool?.limits ?? entitlement.limits;
    const { meters, voiceGrantSeconds } = await readBucketMetersInTx(tx, { ...owner, limits, selfHosted: entitlement.selfHosted, now,
        includeVoiceGrant: true,
        ...(teamPool ? { personalQuota: { accountId: input.accountId, limits: entitlement.limits } } : {}) });
    const voice = await readHostedVoiceQuota(tx, input.accountId, input.env, now, entitlement, {
        monthlyGrantSeconds: voiceGrantSeconds,
    });
    const connectedMachines = await countRegisteredPersistentMachinesInTx(tx, input.accountId, entitlement.registeredMachinePool, now);
    const concurrentAgents = await countConcurrentInteractiveRunsInTx(tx, input.accountId, teamPool);
    const workflowRuns = await countConcurrentAutomationRunsInTx(tx, input.accountId, teamPool);
    const sources = await readHomeComputerSourcesInTx(tx, input.accountId, input.env, now);
    const personalAllowance = findHomeComputerSource(sources, null)?.allowance ?? { kind: 'disabled' };
    const personalWallet = await readSandboxWalletInTx(tx, { accountId: input.accountId, teamId: null }, personalAllowance, now);
    const planAllowance = teamId === null ? personalAllowance : findHomeComputerSource(sources, teamId)?.allowance;
    const availableIncluded = teamId === null ? personalWallet.availableIncluded
        : planAllowance ? (await readSandboxWalletInTx(tx, { accountId: input.accountId, teamId }, planAllowance, now)).availableIncluded
        : 0;
    const included = Number.isFinite(availableIncluded) ? Math.max(0, availableIncluded) : null;
    const vault = await tx.accountDailyCostRollup.findFirst({ where: { accountId: input.accountId }, orderBy: { dayKey: 'desc' },
        select: { dayKey: true, vaultBytes: true, measuredMask: true } });
    const vaultGenerationStart = input.vaultGenerationStart === undefined
        ? await readBackupVaultGenerationStartInTx(tx, input.accountId) : input.vaultGenerationStart;
    const resets = await tx.usageGrant.findMany({ where: { ownerKind: 'account', ownerId: input.accountId,
        accountId: input.accountId, status: 'unredeemed', expiresAt: { gt: now } },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        select: { id: true, meter: true, amount: true, expiresAt: true } });
    if (!voice.ok) return null;
    const granted = voice.monthlyGrantSeconds;
    const limit = voice.balance.sessionLimitSeconds === undefined ? voice.balance.monthlyIncludedSeconds : null;
    return { period: formatUtcUsagePeriod(now), expiresAt: utcUsagePeriodExpiresAt(now).toISOString(),
        resets: resets.flatMap(grant => grant.expiresAt
            && resolveAccountQuotaOwner(input.accountId, teamId, grant.meter).ownerKind === 'account'
            ? [{ grantId: grant.id, meter: grant.meter, amount: grant.amount, claimExpiresAt: grant.expiresAt.toISOString() }]
            : []),
        live: { connectedMachines, concurrentAgents, workflowRuns, activeVoiceSessions: voice.activeSessions,
            ...(input.extraAlwaysOnServers !== undefined && { extraAlwaysOnServers: input.extraAlwaysOnServers }),
            // The included row follows the plan's seat; added hours are the Account's own prepaid hours.
            sandboxAvailableMillicredits: included === null ? null : included + Math.max(0, personalWallet.availablePurchased),
            // An exhausted allowance is a zero balance. Where the source grants none, omit an empty balance.
            ...(included !== 0 || (planAllowance && planAllowance.kind !== 'disabled')
                ? { sandboxIncludedMillicredits: included } : {}),
            sandboxPurchasedMillicredits: await readPrepaidBalanceInTx(tx, { meter: 'sandbox_credits', accountId: input.accountId }, now),
            // Daily estimates have no generation. The retirement day can include the prior repository.
            ...(vault && (!vaultGenerationStart || vault.dayKey > vaultGenerationStart.slice(0, 10))
                && (vault.measuredMask & measuredVaultBytes) !== 0
                && vault.vaultBytes <= BigInt(Number.MAX_SAFE_INTEGER)
                && { backupVaultBytesEstimate: Number(vault.vaultBytes), backupVaultMeasuredDay: vault.dayKey }) },
        meters: [...meters, { metric: 'voice_seconds', ownerKind: 'account', used: voice.monthlyUsedSeconds,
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
    const { meters } = await readBucketMetersInTx(tx, { ownerKind: 'team', ownerId: input.teamId,
        limits: entitlement.value.pooledLimits, selfHosted: false, now });
    const attribution = await tx.hostedUsageAttribution.findMany({ where: { ownerKind: 'team', ownerId: input.teamId, period },
        select: { accountId: true, metric: true, reserved: true, settled: true } });
    type MemberUsage = { accountId: string; meters: Array<{ metric: string; reserved: number; settled: number }>;
        teamProviderStandardHoursThisMonth?: number; teamProviderEstimatedCostUsdThisMonth?: number };
    const members = new Map<string, MemberUsage>();
    for (const { accountId, metric, reserved, settled } of attribution) {
        const member = members.get(accountId) ?? { accountId, meters: [] };
        member.meters.push({ metric, reserved, settled });
        members.set(accountId, member);
    }
    for (const [accountId, { plan, teamProvider, estimatedCostUsd }] of await readTeamComputerUsageInTx(tx, input.teamId, now)) {
        const member: MemberUsage = members.get(accountId) ?? { accountId, meters: [] };
        if (plan > 0) member.meters.push({ metric: 'sandbox_credits', reserved: 0, settled: plan });
        if (teamProvider > 0) {
            member.teamProviderStandardHoursThisMonth = teamProvider / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR;
            if (estimatedCostUsd !== null) member.teamProviderEstimatedCostUsdThisMonth = estimatedCostUsd;
        }
        members.set(accountId, member);
    }
    return { quota: { period, expiresAt: utcUsagePeriodExpiresAt(now).toISOString(), meters },
        members: [...members.values()] };
}
