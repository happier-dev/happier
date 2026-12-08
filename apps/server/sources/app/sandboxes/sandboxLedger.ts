import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { SANDBOX_MILLICREDITS_PER_STANDARD_HOUR } from '@happier-dev/protocol/plans/accountPlanV1';
import { inTx, type Tx } from '@/storage/inTx';
import { prepaidLotBalance } from '@/app/plans/prepaidLotBalance';

export type SandboxProvider = 'fly' | 'vercel' | 'e2b';
export type SandboxResourceTier = 'standard_2vcpu_4gb' | 'large_4vcpu_8gb';
export type SandboxFunding = NonNullable<ManagedMachinePresetContentV1['funding']>;
export type SandboxCredentialSource = 'user_saved_secret' | 'happier_compute_pool';
export function sandboxCredentialSource(funding: SandboxFunding): SandboxCredentialSource {
    return funding.kind === 'customerProviderAccount' ? 'user_saved_secret' : 'happier_compute_pool';
}
export function isSandboxPoolEnabled(env: NodeJS.ProcessEnv): boolean {
    return env.HAPPIER_CLOUD_SANDBOX_POOL_ENABLED === 'true';
}

export class SandboxCreditError extends Error {
    constructor(readonly code: 'insufficient_credits' | 'spend_limit_reached' | 'lease_unavailable') {
        super(code);
        this.name = 'SandboxCreditError';
    }
}

const activeStatuses = ['reserved', 'running'] as const;
const tierMultiplier = (tier: SandboxResourceTier) => tier === 'large_4vcpu_8gb' ? 2 : 1;

/** Available balance is the ledger total less credits held by active leases. */
export async function readSandboxWalletInTx(tx: Tx, accountId: string, now: Date = new Date()) {
    const [entries, active] = await Promise.all([
        tx.sandboxCreditEntry.findMany({ where: { accountId }, select: { bucket: true, credits: true, createdAt: true } }),
        tx.hostedSandboxLease.findMany({ where: { accountId, status: { in: [...activeStatuses] } },
            select: { reservedCredits: true, includedReservedCredits: true, createdAt: true } }),
    ]);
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

/** One standard hour is `SANDBOX_MILLICREDITS_PER_STANDARD_HOUR` integer millicredits; elapsed seconds round up. */
export function sandboxCreditsForAwakeSeconds(seconds: number, tier: SandboxResourceTier): number {
    if (!Number.isSafeInteger(seconds) || seconds < 0) throw new RangeError('Invalid awake seconds');
    return Math.ceil(seconds * SANDBOX_MILLICREDITS_PER_STANDARD_HOUR * tierMultiplier(tier) / 3600);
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

export async function reserveHostedSandboxLease(input: Readonly<{
    funding: Extract<SandboxFunding, { kind: 'happierCredits' }>;
    accountId: string;
    managedMachineId: string;
    provider: SandboxProvider;
    resourceTier: SandboxResourceTier;
    now: Date;
    maxLeaseSeconds: number;
    globalLimitCredits: number;
}>) {
    const reservedCredits = sandboxCreditsForAwakeSeconds(input.maxLeaseSeconds, input.resourceTier);
    if (!Number.isSafeInteger(input.globalLimitCredits) || input.globalLimitCredits < 0)
        throw new SandboxCreditError('spend_limit_reached');
    return await inTx(async tx => {
        const existing = await tx.hostedSandboxLease.findUnique({ where: { managedMachineId: input.managedMachineId } });
        if (existing) throw new SandboxCreditError('lease_unavailable');
        const { availableIncluded, availablePurchased } = await readSandboxWalletInTx(tx, input.accountId, input.now);
        if (availableIncluded + availablePurchased < reservedCredits) throw new SandboxCreditError('insufficient_credits');
        const globallyActive = await tx.hostedSandboxLease.aggregate({ where: { status: { in: [...activeStatuses] } },
            _sum: { reservedCredits: true } });
        const globallySettled = await tx.hostedSandboxLease.aggregate({ where: {
            status: { in: ['settled', 'hibernated'] },
        }, _sum: { settledCredits: true } });
        if ((globallySettled._sum.settledCredits ?? 0) + (globallyActive._sum.reservedCredits ?? 0)
            + reservedCredits > input.globalLimitCredits)
            throw new SandboxCreditError('spend_limit_reached');
        const includedReservedCredits = Math.min(Math.max(availableIncluded, 0), reservedCredits);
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

export async function beginHostedSandboxLeaseInTx(tx: Tx, input: Readonly<{
    leaseId: string;
    fenceToken: string;
    providerResourceId: string;
    resource: Prisma.InputJsonValue;
    startedAt: Date;
}>) {
    const changed = await tx.hostedSandboxLease.updateMany({ where: {
        id: input.leaseId, fenceToken: input.fenceToken, status: 'reserved',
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

export async function settleHostedSandboxLeaseInTx(tx: Tx, input: Readonly<{
    leaseId: string;
    fenceToken: string;
    endedAt: Date;
    status: 'settled' | 'hibernated' | 'failed';
}>) {
    const lease = await tx.hostedSandboxLease.findUnique({ where: { id: input.leaseId } });
    if (!lease || lease.fenceToken !== input.fenceToken || !activeStatuses.includes(lease.status as typeof activeStatuses[number]))
        throw new SandboxCreditError('lease_unavailable');
    if (input.status === 'failed' && lease.status !== 'reserved') throw new SandboxCreditError('lease_unavailable');
    const seconds = lease.startedAt ? Math.ceil(Math.max(0, input.endedAt.getTime() - lease.startedAt.getTime()) / 1000) : 0;
    // A provider resource that never reached a usable sandbox is an operator loss.
    const settledCredits = input.status === 'failed' ? 0
        : sandboxCreditsForAwakeSeconds(seconds, lease.resourceTier as SandboxResourceTier);
    if (settledCredits > lease.reservedCredits) throw new SandboxCreditError('lease_unavailable');
    const includedDebit = Math.min(settledCredits, lease.includedReservedCredits);
    const purchasedDebit = settledCredits - includedDebit;
    const changed = await tx.hostedSandboxLease.updateMany({ where: {
        id: lease.id, fenceToken: input.fenceToken, status: lease.status,
    }, data: { status: input.status, endedAt: input.endedAt, settledCredits,
        ...(input.status === 'hibernated' ? { hibernatedAt: input.endedAt } : {}) } });
    if (changed.count !== 1) throw new SandboxCreditError('lease_unavailable');
    if (includedDebit > 0) await recordSandboxCreditEntryInTx(tx, { key: `sandbox:lease:${lease.id}:included`,
        accountId: lease.accountId, kind: 'adjustment', bucket: 'included', credits: -includedDebit,
        createdAt: lease.createdAt });
    if (purchasedDebit > 0) await recordSandboxCreditEntryInTx(tx, { key: `sandbox:lease:${lease.id}:purchased`,
        accountId: lease.accountId, kind: 'adjustment', bucket: 'purchased', credits: -purchasedDebit,
        createdAt: lease.createdAt });
    return await tx.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } });
}
