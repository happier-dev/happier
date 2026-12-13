import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import { HOSTED_COMPUTE_SIZES } from '@happier-dev/protocol/plans/hostedComputeSizes';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { prepaidLotBalance } from '@/app/plans/prepaidLotBalance';
import { readAccountPlanLapseStateInTx } from '@/app/plans/accountPlanEntitlement';
import { ManagedMachineError } from '@/app/machines/managed/managedRows';
import { isHostedMachineProvider } from '@/app/workers/hostedMachineProvisionerTargets';

// Keep the stored names of the first two tiers readable.
const resourceSizes = {
    standard_2vcpu_4gb: HOSTED_COMPUTE_SIZES.small,
    large_4vcpu_8gb: HOSTED_COMPUTE_SIZES.standard,
    '8vcpu_16gb': HOSTED_COMPUTE_SIZES.large,
    '16vcpu_32gb': HOSTED_COMPUTE_SIZES.xlarge,
} as const;
export type SandboxResourceTier = keyof typeof resourceSizes;
const hostedComputeSizeToTier = {
    small: 'standard_2vcpu_4gb',
    standard: 'large_4vcpu_8gb',
    large: '8vcpu_16gb',
    xlarge: '16vcpu_32gb',
} as const satisfies Record<keyof typeof HOSTED_COMPUTE_SIZES, SandboxResourceTier>;

export function resolveSandboxResourceTier(candidate: unknown): SandboxResourceTier {
    if (typeof candidate !== 'string') throw new SandboxCreditError('lease_unavailable');
    if (Object.hasOwn(resourceSizes, candidate)) return candidate as SandboxResourceTier;
    if (Object.hasOwn(HOSTED_COMPUTE_SIZES, candidate)) {
        return hostedComputeSizeToTier[candidate as keyof typeof HOSTED_COMPUTE_SIZES];
    }
    throw new SandboxCreditError('lease_unavailable');
}
export type SandboxFunding = NonNullable<ManagedMachinePresetContentV1['funding']>;
export type SandboxCredentialSource = 'user_saved_secret' | 'happier_compute_pool';
export function sandboxCredentialSource(funding: SandboxFunding): SandboxCredentialSource {
    return funding.kind === 'customerProviderAccount' ? 'user_saved_secret' : 'happier_compute_pool';
}
export function isSandboxPoolEnabled(env: NodeJS.ProcessEnv): boolean {
    return env.HAPPIER_CLOUD_SANDBOX_POOL_ENABLED === 'true';
}

/** Canonical admission check for hosted preset funding. */
export function assertHostedPoolFundingAdmitted(
    funding: SandboxFunding | undefined,
    env: NodeJS.ProcessEnv,
): SandboxCredentialSource {
    if (!funding) return 'user_saved_secret';
    const source = sandboxCredentialSource(funding);
    if (source === 'happier_compute_pool') {
        if (funding.kind !== 'happierCredits' || !isSandboxPoolEnabled(env)) {
            throw new ManagedMachineError('acquisition_disabled');
        }
    }
    return source;
}

export class SandboxCreditError extends Error {
    constructor(readonly code: 'insufficient_credits' | 'spend_limit_reached' | 'lease_unavailable' | 'plan_lapsed') {
        super(code);
        this.name = 'SandboxCreditError';
    }
}

const activeStatuses = ['reserved', 'running'] as const;
const measuredSpendKind = 'provider_spend';

function utcDayStart(date: Date): Date {
    const start = new Date(date);
    start.setUTCHours(0, 0, 0, 0);
    return start;
}

function nextUtcDay(date: Date): Date {
    const next = new Date(date);
    next.setUTCDate(next.getUTCDate() + 1);
    return next;
}

type SandboxWalletEntryRow = Readonly<{ bucket: string; credits: number; createdAt: Date }>;
type ActiveSandboxLeaseHoldRow = Readonly<{ reservedCredits: number; includedReservedCredits: number; createdAt: Date }>;
type GlobalActiveSandboxLeaseRow = ActiveSandboxLeaseHoldRow & Readonly<{
    accountId: string;
    provider: string;
    resourceTier: string;
    startedAt: Date | null;
}>;

function computeSandboxWallet(
    entries: readonly SandboxWalletEntryRow[],
    active: readonly ActiveSandboxLeaseHoldRow[],
    now: Date,
) {
    const included = entries.filter(entry => entry.bucket === 'included').reduce((sum, entry) => sum + entry.credits, 0);
    const purchased = prepaidLotBalance([
        ...entries.filter(entry => entry.bucket === 'purchased')
            .map(entry => ({ amount: entry.credits, createdAt: entry.createdAt })),
        ...active.map(lease => ({ amount: -(lease.reservedCredits - lease.includedReservedCredits),
            createdAt: lease.createdAt })),
    ], now);
    const availableIncluded = included - active.reduce((sum, lease) => sum + lease.includedReservedCredits, 0);
    const availablePurchased = purchased.balance;
    return { availableIncluded, availablePurchased };
}

/** Available balance is the ledger total less credits held by active leases. */
export async function readSandboxWalletInTx(tx: Tx, accountId: string, now: Date = new Date()) {
    const entries = await tx.sandboxCreditEntry.findMany({
        where: { accountId, bucket: { in: ['included', 'purchased'] } },
        select: { bucket: true, credits: true, createdAt: true },
    });
    const active = await tx.hostedSandboxLease.findMany({
        where: { accountId, status: { in: [...activeStatuses] } },
        select: { reservedCredits: true, includedReservedCredits: true, createdAt: true },
    });
    return computeSandboxWallet(entries, active, now);
}

/** One standard hour is `SANDBOX_MILLICREDITS_PER_STANDARD_HOUR` integer millicredits; elapsed seconds round up. */
export function sandboxCreditsForAwakeSeconds(seconds: number, tier: string): number {
    if (!Number.isSafeInteger(seconds) || seconds < 0) throw new RangeError('Invalid awake seconds');
    if (!Object.hasOwn(resourceSizes, tier)) throw new SandboxCreditError('lease_unavailable');
    return Math.ceil(seconds * (SANDBOX_MILLICREDITS_PER_STANDARD_HOUR * resourceSizes[tier as SandboxResourceTier].multiplier) / 3600);
}

export async function recordSandboxCreditEntryInTx(tx: Tx, input: Readonly<{
    key: string;
    accountId: string;
    kind: 'included' | 'purchased' | 'refund' | 'chargeback' | 'adjustment';
    credits: number;
    bucket?: 'included' | 'purchased';
    createdAt?: Date;
}>) {
    if (!Number.isSafeInteger(input.credits) || input.credits === 0) throw new RangeError('Invalid credit entry');
    if ((input.kind === 'included' || input.kind === 'purchased') && input.credits < 0)
        throw new RangeError('Credit grants must be positive');
    if ((input.kind === 'included' || input.kind === 'purchased')
        && input.bucket !== undefined && input.bucket !== input.kind) {
        throw new RangeError('Credit grant bucket must match its kind');
    }
    const bucket = input.bucket ?? (input.kind === 'included' ? 'included' : 'purchased');
    return await tx.sandboxCreditEntry.create({ data: { ...input, bucket } });
}

/** Reuse the hold for a pending provision only while its reservation remains live. */
export async function readPendingHostedSandboxReservation(managedMachineId: string, now: () => Date) {
    const lease = await db.hostedSandboxLease.findUnique({
        where: { managedMachineId },
        select: { id: true, fenceToken: true, status: true, expiresAt: true },
    });
    if (!lease) return null;
    if (lease.status !== 'reserved' || lease.expiresAt <= now()) throw new SandboxCreditError('lease_unavailable');
    return { id: lease.id, fenceToken: lease.fenceToken };
}

export async function reserveHostedSandboxLease(input: Readonly<{
    funding: Extract<SandboxFunding, { kind: 'happierCredits' }>;
    accountId: string;
    managedMachineId: string;
    provider: string;
    resourceTier: SandboxResourceTier;
    now: Date;
    maxLeaseSeconds: number;
    globalDailyLimitUsd: number;
    providerRates: Readonly<Record<string, number>>;
    allowReopenHibernated?: boolean;
    env?: NodeJS.ProcessEnv;
}>) {
    if (!isHostedMachineProvider(input.provider)) throw new SandboxCreditError('lease_unavailable');
    const reservedCredits = sandboxCreditsForAwakeSeconds(input.maxLeaseSeconds, input.resourceTier);
    return await inTx(async tx => {
        const lapse = await readAccountPlanLapseStateInTx(tx, input.accountId, input.env ?? process.env, input.now);
        if (lapse.lapsed) throw new SandboxCreditError('plan_lapsed');
        const existing = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
        if (existing && (!input.allowReopenHibernated || existing.status !== 'hibernated' || existing.accountId !== input.accountId)) {
            throw new SandboxCreditError('lease_unavailable');
        }
        // Read active leases once and reuse them for both this account wallet hold and global daily spend accounting.
        const creditEntries = await tx.sandboxCreditEntry.findMany({
            where: { accountId: input.accountId, bucket: { in: ['included', 'purchased'] } },
            select: { bucket: true, credits: true, createdAt: true },
        });
        const activeLeases = await tx.hostedSandboxLease.findMany({
            where: { status: { in: [...activeStatuses] } },
            select: {
                accountId: true,
                provider: true,
                resourceTier: true,
                reservedCredits: true,
                includedReservedCredits: true,
                createdAt: true,
                startedAt: true,
            },
        });
        const accountActiveLeases = activeLeases.filter(lease => lease.accountId === input.accountId);
        const { availableIncluded, availablePurchased } = computeSandboxWallet(creditEntries, accountActiveLeases, input.now);
        if (availableIncluded + availablePurchased < reservedCredits) throw new SandboxCreditError('insufficient_credits');
        await assertGlobalDailySandboxSpendInTx(tx, { ...input, reservedCredits, activeLeases });
        const includedReservedCredits = Math.min(Math.max(availableIncluded, 0), reservedCredits);
        if (existing) {
            return await tx.hostedSandboxLease.update({
                where: { id: existing.id },
                data: {
                    provider: input.provider,
                    resourceTier: input.resourceTier,
                    reservedCredits,
                    includedReservedCredits,
                    fenceToken: randomUUID(),
                    status: 'reserved',
                    startedAt: null,
                    endedAt: null,
                    createdAt: input.now,
                    expiresAt: new Date(input.now.getTime() + input.maxLeaseSeconds * 1000),
                },
            });
        }
        return await tx.hostedSandboxLease.create({ data: {
            accountId: input.accountId, managedMachineId: input.managedMachineId,
            provider: input.provider, resourceTier: input.resourceTier,
            reservedCredits, includedReservedCredits, settledCredits: 0,
            fenceToken: randomUUID(), status: 'reserved',
            createdAt: input.now,
            expiresAt: new Date(input.now.getTime() + input.maxLeaseSeconds * 1000),
        } });
    }, { isolationLevel: 'Serializable', transactionClass: 'sandbox-credit-reserve' });
}

/** Count unsettled holds and measured awake time overlapping the current UTC day. */
async function assertGlobalDailySandboxSpendInTx(tx: Tx, input: Readonly<{
    provider: string;
    reservedCredits: number;
    now: Date;
    globalDailyLimitUsd: number;
    providerRates: Readonly<Record<string, number>>;
    activeLeases: readonly GlobalActiveSandboxLeaseRow[];
}>) {
    const limit = Math.floor(input.globalDailyLimitUsd * 1_000_000);
    if (!Number.isSafeInteger(limit) || limit < 0) throw new SandboxCreditError('spend_limit_reached');
    const cost = (provider: string, credits: number) => {
        const rate = Object.hasOwn(input.providerRates, provider) ? input.providerRates[provider] : undefined;
        const microsPerHour = Math.round((rate ?? NaN) * 1_000_000);
        if (!Number.isSafeInteger(microsPerHour) || microsPerHour <= 0) throw new SandboxCreditError('spend_limit_reached');
        return Math.ceil(credits / SANDBOX_MILLICREDITS_PER_STANDARD_HOUR * microsPerHour);
    };
    let projected = cost(input.provider, input.reservedCredits);
    const dayStart = utcDayStart(input.now);
    const dayEnd = nextUtcDay(dayStart);
    const activeLeases = input.activeLeases;
    const settledTodayLeases = await tx.hostedSandboxLease.findMany({
        where: { status: { in: ['settled', 'hibernated'] }, endedAt: { gt: dayStart }, startedAt: { lt: dayEnd } },
        select: { id: true, provider: true, resourceTier: true, startedAt: true, endedAt: true, fenceToken: true },
    });
    const spendEntries = await tx.sandboxCreditEntry.findMany({
        where: {
            createdAt: { gte: dayStart, lt: dayEnd },
            OR: [
                { kind: measuredSpendKind },
                { kind: 'adjustment', credits: { lt: 0 }, key: { startsWith: 'sandbox:lease:' } },
            ],
        },
        select: { key: true, kind: true, bucket: true, credits: true },
    });
    for (const lease of activeLeases) {
        const endAt = Math.min(input.now.getTime(), dayEnd.getTime());
        const seconds = lease.startedAt ? Math.ceil(Math.max(0, endAt
            - Math.max(dayStart.getTime(), lease.startedAt.getTime())) / 1000) : 0;
        const measuredCredits = sandboxCreditsForAwakeSeconds(seconds, lease.resourceTier);
        const credits = Math.max(lease.reservedCredits, measuredCredits);
        if (credits > 0) projected += cost(lease.provider, credits);
    }
    const debitsByLeaseId = new Map<string, number>();
    const measuredIntervals = new Set<string>();
    for (const entry of spendEntries) {
        if (entry.kind === measuredSpendKind) {
            measuredIntervals.add(entry.key);
            projected += cost(entry.bucket, entry.credits);
            continue;
        }
        const leaseId = entry.key.split(':')[2];
        if (!leaseId) continue;
        debitsByLeaseId.set(leaseId, (debitsByLeaseId.get(leaseId) ?? 0) + (-entry.credits));
    }
    const settledLeaseById = new Map(settledTodayLeases.map(lease => [lease.id, lease] as const));
    const missingProviderLeaseIds = [...debitsByLeaseId.keys()].filter(id => !settledLeaseById.has(id));
    const providerByLeaseId = new Map<string, string>(settledTodayLeases.map(lease => [lease.id, lease.provider] as const));
    for (const chunk of portableQueryChunks({ values: missingProviderLeaseIds, bindingsPerValue: 1 })) {
        const rows = await tx.hostedSandboxLease.findMany({
            where: { id: { in: [...chunk] } },
            select: { id: true, provider: true },
        });
        for (const row of rows) providerByLeaseId.set(row.id, row.provider);
    }
    const countedLeaseIds = new Set<string>();
    for (const lease of settledTodayLeases) {
        if (measuredIntervals.has(providerSpendKey(lease.id, lease.fenceToken, dayStart))) continue;
        countedLeaseIds.add(lease.id);
        const endAt = Math.min((lease.endedAt ?? input.now).getTime(), dayEnd.getTime());
        const seconds = lease.startedAt ? Math.ceil(Math.max(0, endAt
            - Math.max(dayStart.getTime(), lease.startedAt.getTime())) / 1000) : 0;
        const measuredCredits = sandboxCreditsForAwakeSeconds(seconds, lease.resourceTier);
        const debitedCredits = debitsByLeaseId.get(lease.id) ?? 0;
        // Existing leases may have only the last measured interval and capped debit entries.
        const credits = Math.max(measuredCredits, debitedCredits);
        if (credits > 0) projected += cost(lease.provider, credits);
    }
    for (const [leaseId, debitedCredits] of debitsByLeaseId) {
        if (countedLeaseIds.has(leaseId) || debitedCredits <= 0) continue;
        const provider = providerByLeaseId.get(leaseId) ?? input.provider;
        projected += cost(provider, debitedCredits);
    }
    if (projected > limit) throw new SandboxCreditError('spend_limit_reached');
}

function providerSpendKey(leaseId: string, fenceToken: string, day: Date): string {
    return `sandbox:provider-spend:${leaseId}:${fenceToken}:${day.toISOString().slice(0, 10)}`;
}

export async function beginHostedSandboxLeaseInTx(tx: Tx, input: Readonly<{
    leaseId: string;
    fenceToken: string;
    providerResourceId: string;
    resource: Prisma.InputJsonValue;
    startedAt: Date;
}>) {
    const changed = await tx.hostedSandboxLease.updateMany({ where: {
        id: input.leaseId, fenceToken: input.fenceToken, status: 'reserved', expiresAt: { gt: input.startedAt },
    }, data: { status: 'running', providerResourceId: input.providerResourceId,
        resource: input.resource, startedAt: input.startedAt } });
    if (changed.count !== 1) throw new SandboxCreditError('lease_unavailable');
    return await tx.hostedSandboxLease.findUniqueOrThrow({ where: { id: input.leaseId } });
}

/** Record an acquired resource before bootstrap, so failed-start cleanup can find it. */
export async function recordHostedSandboxResourceInTx(tx: Tx, input: Readonly<{
    leaseId: string;
    fenceToken: string;
    providerResourceId: string;
    resource: Prisma.InputJsonValue;
}>) {
    const changed = await tx.hostedSandboxLease.updateMany({ where: {
        id: input.leaseId, fenceToken: input.fenceToken, status: 'reserved', providerResourceId: null,
    }, data: { providerResourceId: input.providerResourceId, resource: input.resource } });
    if (changed.count !== 1) throw new SandboxCreditError('lease_unavailable');
}

export type LoadedHostedSandboxLeaseForSettlement = Readonly<{
    id: string;
    accountId: string;
    provider: string;
    resourceTier: string;
    reservedCredits: number;
    includedReservedCredits: number;
    settledCredits: number;
    fenceToken: string;
    status: string;
    createdAt: Date;
    startedAt: Date | null;
    hibernatedAt: Date | null;
    providerResourceId: string | null;
}>;

type SandboxCreditEntryInsert = {
    key: string;
    accountId: string;
    kind: string;
    bucket: string;
    credits: number;
    createdAt: Date;
};

/** Settle an already-loaded lease inside the same transaction without redundant re-reads. */
export async function settleLoadedHostedSandboxLeaseInTx(
    tx: Tx,
    lease: LoadedHostedSandboxLeaseForSettlement,
    input: Readonly<{
        fenceToken: string;
        endedAt: Date;
        status: 'settled' | 'hibernated' | 'failed';
    }>,
    options?: Readonly<{
        skipReadback?: boolean;
        pendingEntries?: SandboxCreditEntryInsert[];
    }>,
) {
    if (lease.fenceToken !== input.fenceToken || !activeStatuses.includes(lease.status as typeof activeStatuses[number]))
        throw new SandboxCreditError('lease_unavailable');
    if (input.status === 'failed' && lease.status !== 'reserved') throw new SandboxCreditError('lease_unavailable');
    // A failed wake of an already hibernated Machine releases the hold and preserves hibernation.
    if (input.status === 'failed' && lease.hibernatedAt !== null) {
        const reverted = await tx.hostedSandboxLease.updateMany({
            where: { id: lease.id, fenceToken: input.fenceToken, status: 'reserved' },
            data: { status: 'hibernated', endedAt: lease.hibernatedAt },
        });
        if (reverted.count !== 1) throw new SandboxCreditError('lease_unavailable');
        return options?.skipReadback ? undefined : await tx.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
    }
    const seconds = lease.startedAt ? Math.ceil(Math.max(0, input.endedAt.getTime() - lease.startedAt.getTime()) / 1000) : 0;
    // A provider resource that never reached a usable sandbox is an operator loss.
    const sessionCredits = input.status === 'failed' ? 0
        : sandboxCreditsForAwakeSeconds(seconds, lease.resourceTier);
    // The operator owns time beyond the authorized hold. Keep it in measured usage
    // without borrowing credits reserved for another lease or purchased later.
    const debit = Math.min(sessionCredits, lease.reservedCredits);
    const includedDebit = Math.min(debit, lease.includedReservedCredits);
    const purchasedDebit = debit - includedDebit;
    const changed = await tx.hostedSandboxLease.updateMany({ where: {
        id: lease.id, fenceToken: input.fenceToken, status: lease.status,
    }, data: { status: input.status, endedAt: input.endedAt, settledCredits: lease.settledCredits + sessionCredits,
        ...(input.status === 'hibernated' ? { hibernatedAt: input.endedAt } : {}) } });
    if (changed.count !== 1) throw new SandboxCreditError('lease_unavailable');
    const entries: SandboxCreditEntryInsert[] = [];
    const spendStart = lease.startedAt ?? (lease.providerResourceId ? lease.createdAt : null);
    if (spendStart) {
        for (let day = utcDayStart(spendStart); day < input.endedAt; day = nextUtcDay(day)) {
            const overlap = Math.min(input.endedAt.getTime(), nextUtcDay(day).getTime())
                - Math.max(spendStart.getTime(), day.getTime());
            entries.push({ key: providerSpendKey(lease.id, lease.fenceToken, day), accountId: lease.accountId,
                kind: measuredSpendKind, bucket: lease.provider,
                credits: sandboxCreditsForAwakeSeconds(Math.ceil(overlap / 1000), lease.resourceTier), createdAt: day });
        }
    }
    // Breaker accounting for these intervals comes from measured spend. The customer debit is capped independently.
    const keyBase = `sandbox:customer-debit:${lease.id}:${lease.fenceToken}`;
    if (includedDebit > 0) {
        entries.push({ key: `${keyBase}:included`, accountId: lease.accountId, kind: 'adjustment',
            bucket: 'included', credits: -includedDebit, createdAt: lease.createdAt });
    }
    if (purchasedDebit > 0) {
        entries.push({ key: `${keyBase}:purchased`, accountId: lease.accountId, kind: 'adjustment',
            bucket: 'purchased', credits: -purchasedDebit, createdAt: lease.createdAt });
    }
    if (entries.length > 0) {
        if (options?.pendingEntries) {
            options.pendingEntries.push(...entries);
        } else {
            await tx.sandboxCreditEntry.createMany({ data: entries });
        }
    }
    return options?.skipReadback ? undefined : await tx.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
}

export async function settleHostedSandboxLeaseInTx(tx: Tx, input: Readonly<{
    leaseId: string;
    fenceToken: string;
    endedAt: Date;
    status: 'settled' | 'hibernated' | 'failed';
}>) {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { id: input.leaseId } });
    if (!lease) throw new SandboxCreditError('lease_unavailable');
    return (await settleLoadedHostedSandboxLeaseInTx(tx, lease, input))!;
}

export type HostedSandboxLeasePruneCursor = Readonly<{
    expiresAt: Date;
    id: string;
}>;

export type PruneExpiredTerminalHostedSandboxLeasesResult = Readonly<{
    deleted: number;
    examined: number;
    hasMore: boolean;
    nextCursor?: HostedSandboxLeasePruneCursor;
}>;

/**
 * Sweeps terminal (`settled` / `failed`) operational `HostedSandboxLease` rows
 * whose lease expiry and UTC daily-spend accounting day have both passed and
 * whose `ManagedMachine` is absent, archived, or `confirmed-absent`. Active
 * (`reserved` / `running`), `hibernated`, same-UTC-day, and live-machine leases
 * are always preserved.
 *
 * Accepts an optional keyset cursor (`after`) ordered by `(expiresAt ASC, id ASC)`
 * so older leases owned by live `ManagedMachine`s never starve pruning of newer
 * eligible leases within a sweep or across budget-limited sweeps.
 */
export async function pruneExpiredTerminalHostedSandboxLeases(params: Readonly<{
    batchSize: number;
    now: Date;
    after?: HostedSandboxLeasePruneCursor;
}>): Promise<PruneExpiredTerminalHostedSandboxLeasesResult> {
    const limit = Math.max(1, Math.floor(params.batchSize));
    const cutoff = utcDayStart(params.now);
    const after = params.after;
    const andClauses: Prisma.HostedSandboxLeaseWhereInput[] = [
        { OR: [{ endedAt: null }, { endedAt: { lte: cutoff } }] },
    ];
    if (after) {
        andClauses.push({
            OR: [
                { expiresAt: { gt: after.expiresAt } },
                { expiresAt: after.expiresAt, id: { gt: after.id } },
            ],
        });
    }
    const candidates = await db.hostedSandboxLease.findMany({
        where: {
            status: { in: ['settled', 'failed'] },
            expiresAt: after ? { gte: after.expiresAt, lte: cutoff } : { lte: cutoff },
            createdAt: { lt: cutoff },
            AND: andClauses,
        },
        orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
        select: { id: true, expiresAt: true, managedMachineId: true },
        take: limit,
    });
    if (candidates.length === 0) return { deleted: 0, examined: 0, hasMore: false };

    const lastCandidate = candidates[candidates.length - 1]!;
    const nextCursor: HostedSandboxLeasePruneCursor = {
        expiresAt: lastCandidate.expiresAt,
        id: lastCandidate.id,
    };
    const hasMore = candidates.length >= limit;

    const distinctMachineIds = [...new Set(candidates.map(row => row.managedMachineId))];
    const liveMachineIds = new Set<string>();
    for (const chunk of portableQueryChunks({ values: distinctMachineIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const machines = await db.managedMachine.findMany({
            where: {
                id: { in: [...chunk] },
                archivedAt: null,
                allocation: { not: 'confirmed-absent' },
            },
            select: { id: true },
        });
        for (const machine of machines) liveMachineIds.add(machine.id);
    }

    const eligibleIds = candidates
        .filter(row => !liveMachineIds.has(row.managedMachineId))
        .map(row => row.id);
    if (eligibleIds.length === 0) {
        return { deleted: 0, examined: candidates.length, hasMore, nextCursor };
    }

    let deleted = 0;
    for (const chunk of portableQueryChunks({ values: eligibleIds, bindingsPerValue: 1, fixedBindings: 6 })) {
        const result = await db.hostedSandboxLease.deleteMany({
            where: {
                id: { in: [...chunk] },
                status: { in: ['settled', 'failed'] },
                expiresAt: { lte: cutoff },
            },
        });
        deleted += result.count;
    }
    return { deleted, examined: candidates.length, hasMore, nextCursor };
}

/** Release Account-erasure holds only after the recorded resource is absent. */
export async function settleErasedHostedSandboxLeasesInTx(tx: Tx, accountId: string, endedAt: Date): Promise<boolean> {
    const leases = await tx.hostedSandboxLease.findMany({ where: { accountId, status: { in: [...activeStatuses, 'hibernated'] } } });
    if (leases.length === 0) return true;
    const distinctMachineIds = [...new Set(leases.map(lease => lease.managedMachineId))];
    const machinesById = new Map<string, Readonly<{ custodianAccountId: string; allocation: string }>>();
    for (const chunk of portableQueryChunks({ values: distinctMachineIds, bindingsPerValue: 1 })) {
        const machines = await tx.managedMachine.findMany({
            where: { id: { in: [...chunk] } },
            select: { id: true, custodianAccountId: true, allocation: true },
        });
        for (const machine of machines) machinesById.set(machine.id, machine);
    }
    let pending = false;
    const pendingEntries: SandboxCreditEntryInsert[] = [];
    for (const lease of leases) {
        const machine = machinesById.get(lease.managedMachineId) ?? null;
        const absent = machine?.custodianAccountId === accountId && machine.allocation === 'confirmed-absent';
        const neverStarted = !machine && lease.status === 'reserved' && !lease.providerResourceId && lease.resource === null;
        if (!absent && !neverStarted) {
            pending = true;
            continue;
        }
        if (lease.status === 'hibernated') continue;
        await settleLoadedHostedSandboxLeaseInTx(tx, lease, {
            fenceToken: lease.fenceToken,
            endedAt,
            status: lease.status === 'running' ? 'settled' : 'failed',
        }, { skipReadback: true, pendingEntries });
    }
    if (pendingEntries.length > 0) {
        await tx.sandboxCreditEntry.createMany({ data: pendingEntries });
    }
    return !pending;
}
