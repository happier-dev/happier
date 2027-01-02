import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import { reopenHomeComputerInTx } from './homeComputeProviders';
import {
    anonymizeAccountProviderSpendInTx,
    beginHostedSandboxLeaseInTx,
    extendHostedSandboxLeaseInTx,
    readHomeComputeSpendInTx,
    readHomeProviderUsageInTx,
    recordSandboxCreditEntryInTx,
    recordHostedSandboxResourceInTx,
    readSandboxWalletInTx,
    planHostedSandboxStartInTx,
    readTeamComputerUsageInTx,
    readSettledSandboxPurchasedBalanceInTx,
    releaseHostedSandboxHold,
    reserveHostedSandboxLease,
    reserveHostedSandboxLeaseInTx,
    settleHostedSandboxLeaseInTx,
    sandboxCreditsForAwakeSeconds,
} from './sandboxLedger';

let harness: LightSqliteHarness | undefined;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'sandbox-ledger-',
    env: { HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'nobody' }) } }); }, 120_000);
afterAll(async () => { await harness?.close(); });
beforeEach(async () => { await db.hostedSandboxLease.deleteMany(); });

/** Nobody has hours of their own here: every hour in these tests is a recorded one. */
const none = { kind: 'disabled' } as const;

it('retains the current UTC day across Account erasure and discards it at the next midnight', async () => {
    const now = new Date('2029-02-02T00:31:00Z');
    const env = { ...process.env, HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'everyone', standardHoursPerPersonPerMonth: 10 }) };
    const outcomes = [];
    for (const [start, end] of [
        ['2029-02-01T23:45:00Z', '2029-02-02T00:30:00Z'],
        ['2029-02-01T22:45:00Z', '2029-02-01T23:30:00Z'],
    ]) {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const provider = randomUUID();
        const startedAt = new Date(start);
        const lease = await reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(), provider,
            resourceTier: 'large_4vcpu_8gb', now: startedAt, env });
        await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
            providerResourceId: lease.id, resource: { machineId: lease.id }, startedAt }));
        const read = async (at: Date) => (await inTx(tx => readHomeProviderUsageInTx(tx, [provider], at, { includeDailySpend: true }))).get(provider);
        const endedAt = new Date(end);
        if (endedAt.getUTCDate() !== startedAt.getUTCDate()) {
            expect(await read(new Date('2029-02-01T23:59:59Z'))).toMatchObject({ on: 1, dailyMillicredits: 250 });
            expect(await read(new Date('2029-02-02T00:00:00Z'))).toMatchObject({ on: 1, dailyMillicredits: 0 });
            expect(await read(endedAt)).toMatchObject({ on: 1, millicredits: 750, dailyMillicredits: 500 });
        }
        await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
            endedAt, status: 'settled' }));
        const entries = await db.sandboxCreditEntry.findMany({
            where: { accountId: account.id, kind: 'provider_spend' }, orderBy: { createdAt: 'asc' },
        });
        await inTx(async tx => {
            await anonymizeAccountProviderSpendInTx(tx, account.id, now);
            await tx.account.delete({ where: { id: account.id } });
        });
        expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id } })).toBe(0);
        expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(0);
        expect(await read(new Date('2029-02-03T00:00:00Z'))).toMatchObject({ millicredits: 750, dailyMillicredits: 0 });
        outcomes.push({ days: entries.map(entry => [entry.createdAt.toISOString().slice(0, 10), entry.credits]),
            retained: await read(now) });
    }
    const retained = { on: 0, millicredits: 750, unusedHoldMillicredits: 0 };
    expect(outcomes).toEqual([
        { days: [['2029-02-01', 250], ['2029-02-02', 500]], retained: { ...retained, dailyMillicredits: 500 } },
        { days: [['2029-02-01', 750]], retained: { ...retained, dailyMillicredits: 0 } },
    ]);
});

it('prices a settlement only once and keeps its amount through Account erasure', async () => {
    const startedAt = new Date('2029-03-01T10:00:00Z');
    const endedAt = new Date('2029-03-01T10:30:00Z');
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const provider = { id: randomUUID(), provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' },
        state: 'active', standardHourUsd: 2.001 } satisfies HomeComputeProviderV1;
    vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([provider]));
    vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'everyone', standardHoursPerPersonPerMonth: 10 }));
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const lease = await reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(), provider: provider.id,
        resourceTier: 'large_4vcpu_8gb', now: startedAt });
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: lease.id, resource: { machineId: lease.id }, startedAt }));
    const settle = () => inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        endedAt, status: 'settled' }));
    const outcomes = await Promise.allSettled([settle(), settle()]);
    expect(outcomes.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(settle()).rejects.toMatchObject({ code: 'lease_unavailable' });
    expect(await db.sandboxCreditEntry.findMany({ where: { accountId: account.id, kind: 'provider_spend' } }))
        .toMatchObject([{ credits: 500, settledSpendMilliUsd: 1001n }]);
    // A customer refund has no effect on the provider's measured spend.
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { accountId: account.id, key: randomUUID(),
        kind: 'refund', credits: 500, createdAt: endedAt }));
    const read = (monthlySpendUsd: number, entries: readonly HomeComputeProviderV1[] = [], at = endedAt) =>
        inTx(tx => readHomeComputeSpendInTx(tx, [], at, { entries, limits: { monthlySpendUsd } }));
    const check = async () => {
        await expect(read(1.001)).resolves.toMatchObject({
            refusal: { code: 'spend_limit_reached', spendingLimit: { period: 'month' } },
        });
        expect((await read(1.002, [{ ...provider, standardHourUsd: 50 }])).refusal).toBeUndefined();
    };
    await check();
    await inTx(async tx => {
        await anonymizeAccountProviderSpendInTx(tx, account.id, endedAt);
        await tx.account.delete({ where: { id: account.id } });
    });
    expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id } })).toBe(0);
    await check();
    expect((await read(1.001, [], new Date('2029-04-01T00:00:00Z'))).refusal).toBeUndefined();
});

it('counts a rental settled without a price once the operator sets one', async () => {
    const startedAt = new Date('2029-05-01T10:00:00Z');
    const endedAt = new Date('2029-05-01T10:30:00Z');
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const provider = { id: randomUUID(), provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' },
        state: 'active' } satisfies HomeComputeProviderV1;
    vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([provider]));
    vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'everyone', standardHoursPerPersonPerMonth: 10 }));
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const lease = await reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(), provider: provider.id,
        resourceTier: 'large_4vcpu_8gb', now: startedAt });
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: lease.id, resource: { machineId: lease.id }, startedAt }));
    await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken, endedAt, status: 'settled' }));
    const spend = await inTx(tx => readHomeComputeSpendInTx(tx, [], endedAt, {
        entries: [{ ...provider, standardHourUsd: 2 }], limits: { monthlySpendUsd: 1 },
    }));
    expect(spend.refusal).toMatchObject({ code: 'spend_limit_reached', spendingLimit: { period: 'month' } });
    const check = (standardHourUsd?: number, monthlySpendUsd = 1) => inTx(tx => readHomeComputeSpendInTx(tx,
        [{ ...provider, standardHourUsd, monthlySpendUsd }], endedAt, { entries: [] }));
    expect((await check(2)).monthlyLimitedProviders.has(provider.id)).toBe(true);
    expect((await check()).monthlyLimitedProviders.has(provider.id)).toBe(false);
    expect((await check(0)).monthlyLimitedProviders.has(provider.id)).toBe(false);
    expect((await check(0, 0)).monthlyLimitedProviders.has(provider.id)).toBe(true);
});

it.each(['wake', 'renewal'] as const)('refuses %s after the payer removes a settled provider', async operation => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const startedAt = new Date('2029-04-02T10:00:00Z');
    const endedAt = new Date('2029-04-02T10:30:00Z');
    const providers = [2, 0].map(standardHourUsd => ({
        id: randomUUID(), provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' },
        state: 'active', standardHourUsd,
    } satisfies HomeComputeProviderV1));
    vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'everyone', standardHoursPerPersonPerMonth: 10 }));
    vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify(providers));
    onTestFinished(() => { vi.unstubAllEnvs(); });

    const [used, current] = await Promise.all(providers.map(async provider => {
        const lease = await reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(), provider: provider.id,
            resourceTier: 'large_4vcpu_8gb', now: startedAt });
        await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
            providerResourceId: lease.id, resource: { machineId: lease.id }, startedAt }));
        return lease;
    }));
    const settle = (lease: typeof used, status: 'settled' | 'hibernated') =>
        inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken, endedAt, status }));
    await settle(used, 'settled');
    if (operation === 'wake') await settle(current, 'hibernated');
    vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([providers[1]]));
    vi.stubEnv('HAPPIER_COMPUTE_MONTHLY_SPEND_USD', '1');
    const input = { accountId: account.id, managedMachineId: current.managedMachineId, now: endedAt };
    const refusal = operation === 'wake' ? inTx(tx => reopenHomeComputerInTx(tx, input))
        : inTx(tx => extendHostedSandboxLeaseInTx(tx, input));
    await expect(refusal).rejects.toMatchObject({ code: 'spend_limit_reached', spendingLimit: { period: 'month' } });
});

it.each([
    { operation: 'wake', standardHourUsd: 0.5, monthlySpendUsd: 1, erase: false },
    { operation: 'renewal', standardHourUsd: 0.5, monthlySpendUsd: 1, erase: true },
    { operation: 'wake', standardHourUsd: 4, monthlySpendUsd: 1.01, erase: true },
    { operation: 'renewal', standardHourUsd: 4, monthlySpendUsd: 5.01, erase: false },
] as const)('uses the settled amount for $operation at $standardHourUsd (erased: $erase)', async ({
    operation, standardHourUsd, monthlySpendUsd, erase,
}) => {
    const startedAt = new Date('2029-08-03T10:00:00Z');
    const now = new Date('2029-08-03T10:30:00Z');
    const spender = await db.account.create({ data: { encryptionMode: 'plain' } });
    const requester = await db.account.create({ data: { encryptionMode: 'plain' } });
    const entry = { id: randomUUID(), provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' },
        state: 'active', standardHourUsd: 2, monthlySpendUsd } satisfies HomeComputeProviderV1;
    vi.stubEnv('HAPPIER_COMPUTE_ACCESS', JSON.stringify({ who: 'everyone', standardHoursPerPersonPerMonth: 10 }));
    vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([entry]));
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const start = async (accountId: string, at: Date) => {
        const lease = await reserveHostedSandboxLease({ accountId, managedMachineId: randomUUID(), provider: entry.id,
            resourceTier: 'large_4vcpu_8gb', now: at });
        await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
            providerResourceId: lease.id, resource: { machineId: lease.id }, startedAt: at }));
        return lease;
    };
    const settle = (lease: Awaited<ReturnType<typeof start>>, status: 'settled' | 'hibernated') =>
        inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: now, status }));
    await settle(await start(spender.id, startedAt), 'settled');
    expect(await db.sandboxCreditEntry.findMany({ where: { accountId: spender.id, bucket: entry.id } }))
        .toMatchObject([{ credits: 500, settledSpendMilliUsd: 1000n }]);
    if (erase) {
        await inTx(async tx => {
            await anonymizeAccountProviderSpendInTx(tx, spender.id, now);
            await tx.account.delete({ where: { id: spender.id } });
        });
        expect(await db.sandboxCreditEntry.count({ where: { accountId: spender.id } })).toBe(0);
    }
    const standing = await start(requester.id, now);
    if (operation === 'wake') await settle(standing, 'hibernated');
    vi.stubEnv('HAPPIER_COMPUTE_PROVIDERS', JSON.stringify([{ ...entry, standardHourUsd }]));

    const input = { accountId: requester.id, managedMachineId: standing.managedMachineId, now };
    const admit = operation === 'wake' ? inTx(tx => reopenHomeComputerInTx(tx, input))
        : inTx(tx => extendHostedSandboxLeaseInTx(tx, input));
    if (monthlySpendUsd === 1) {
        await expect(admit).rejects.toMatchObject({ code: 'spend_limit_reached',
            spendingLimit: { period: 'month', providerId: entry.id } });
        expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: standing.id } }))
            .toMatchObject({ status: operation === 'wake' ? 'hibernated' : 'running', expiresAt: standing.expiresAt });
    } else {
        await expect(admit).resolves.toMatchObject({ expiresAt: operation === 'wake' ? standing.expiresAt
            : new Date(standing.expiresAt.getTime() + 3_600_000) });
    }
});

it('keeps the month and treats legacy erased spend as zero for the day', async () => {
    const provider = randomUUID();
    await db.simpleCache.create({ data: {
        key: `home-compute-erased-spend:${provider}`, value: JSON.stringify({ month: '2029-02', millicredits: 750 }),
    } });
    const usage = await inTx(tx => readHomeProviderUsageInTx(tx, [provider], new Date('2029-02-02T00:31:00Z'), { includeDailySpend: true }));
    expect(usage.get(provider)).toMatchObject({ millicredits: 750, dailyMillicredits: 0 });
});

it.each([
    { scenario: 'exactly at the combined daily limit', daily: '2', month: 10, refuse: true },
    { scenario: 'just below the combined daily limit', daily: '2.001', month: 10, refuse: false },
    { scenario: 'on the next UTC day', daily: '2', month: 10, rollover: true, refuse: false },
    { scenario: 'with the daily limit blank', daily: undefined, month: 10, refuse: false },
    { scenario: 'over the month with the daily limit blank', daily: undefined, month: 1, refuse: true },
])('renews only within the configured thresholds $scenario', async ({ daily, month, rollover, refuse }) => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const startedAt = new Date(rollover ? '2029-07-02T23:00:00Z' : '2029-07-02T10:00:00Z');
    const providers = [1, 2].map(standardHourUsd => ({
        id: randomUUID(), provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' },
        state: 'active' as const, standardHourUsd, monthlySpendUsd: standardHourUsd === 1 ? month : 10,
    } satisfies HomeComputeProviderV1));
    const env = {
        ...process.env,
        HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'everyone', standardHoursPerPersonPerMonth: 10 }),
        HAPPIER_COMPUTE_PROVIDERS: JSON.stringify(providers),
        HAPPIER_COMPUTE_DAILY_SPEND_USD: daily,
    };
    const leases = [];
    for (const provider of providers) {
        const lease = await reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(), provider: provider.id,
            resourceTier: 'large_4vcpu_8gb', now: startedAt, env });
        await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
            providerResourceId: lease.id, resource: { machineId: lease.id }, startedAt }));
        leases.push(lease);
    }
    const [running, settled] = leases;
    await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: settled.id, fenceToken: settled.fenceToken,
        endedAt: new Date(startedAt.getTime() + 1_800_000), status: 'settled' }));
    await reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(), provider: providers[1].id,
        resourceTier: 'large_4vcpu_8gb', now: running.expiresAt, env });
    const renewal = inTx(tx => extendHostedSandboxLeaseInTx(tx, { managedMachineId: running.managedMachineId,
        now: running.expiresAt, env }));
    if (refuse) await expect(renewal).rejects.toMatchObject({ code: 'spend_limit_reached' });
    else await expect(renewal).resolves.toEqual({ expiresAt: new Date(running.expiresAt.getTime() + 3_600_000) });
});

it('meters Boat sizes against one 4 vCPU / 8 GB standard hour', () => {
    expect(sandboxCreditsForAwakeSeconds(3600, 'standard_2vcpu_4gb')).toBe(500);
    expect(sandboxCreditsForAwakeSeconds(3600, 'large_4vcpu_8gb')).toBe(1000);
    expect(sandboxCreditsForAwakeSeconds(3600, '8vcpu_16gb')).toBe(2000);
    expect(sandboxCreditsForAwakeSeconds(3600, '16vcpu_32gb')).toBe(5560);
});

it('records all overrun usage and releases the hold without charging beyond the reservation', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const start = new Date('2026-03-01T00:00:00Z');
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', credits: 2500, createdAt: start }));
    const lease = await reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(), provider: 'fly',
        resourceTier: 'large_4vcpu_8gb', now: start, });
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: 'overrun', resource: { machineId: 'overrun' }, startedAt: start }));
    const end = new Date(start.getTime() + 7200_000);
    await expect(inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        endedAt: end, status: 'settled' }))).resolves.toMatchObject({ status: 'settled', settledCredits: 2000 });
    expect(await inTx(tx => readSandboxWalletInTx(tx, { accountId: account.id, teamId: null }, none, end))).toMatchObject({ availableIncluded: 1500 });
});

it('reserves an hour, settles measured awake time, and releases unused credit', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', credits: 1000 }));
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'purchased', credits: 2000 }));
    const start = new Date('2026-01-01T00:00:00.000Z');
    const lease = await reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(),
        provider: 'fly', resourceTier: 'large_4vcpu_8gb', now: start, });
    expect(lease).toMatchObject({ reservedCredits: 1000, includedReservedCredits: 1000, status: 'reserved' });
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: 'fly-machine', resource: { machineId: 'fly-machine' }, startedAt: start }));
    const result = await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id,
        fenceToken: lease.fenceToken, endedAt: new Date(start.getTime() + 900_000), status: 'settled' }));
    expect(result).toMatchObject({ status: 'settled', settledCredits: 250, reservedCredits: 1000 });
    const entries = await db.sandboxCreditEntry.findMany({ where: { accountId: account.id }, orderBy: { createdAt: 'asc' } });
    expect(entries.filter(entry => entry.kind === 'adjustment').map(entry => ({ bucket: entry.bucket, credits: entry.credits })))
        .toEqual([{ bucket: 'included', credits: -250 }]);
    const next = await reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(),
        provider: 'fly', resourceTier: 'large_4vcpu_8gb', now: new Date(start.getTime() + 901_000), });
    expect(next).toMatchObject({ includedReservedCredits: 750, reservedCredits: 1000 });
});

it('holds no more than what is left, and refuses when nothing is', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', credits: 500 }));
    const now = new Date();
    const reserve = () => reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(),
        provider: 'first', resourceTier: 'large_4vcpu_8gb', now });
    expect(await reserve()).toMatchObject({ reservedCredits: 500, expiresAt: new Date(now.getTime() + 30 * 60_000) });
    await expect(reserve()).rejects.toMatchObject({ code: 'insufficient_credits' });
    expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(1);
});

it('does not reserve a sandbox against an expired purchased lot', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.sandboxCreditEntry.create({ data: { key: randomUUID(), accountId: account.id,
        kind: 'purchased', bucket: 'purchased', credits: 1000, createdAt: new Date('2027-01-01T00:00:00Z') } });
    const reserve = (now: Date) => reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(), provider: 'fly',
        resourceTier: 'large_4vcpu_8gb', now, });
    await expect(reserve(new Date('2028-01-01T00:00:00Z')))
        .rejects.toMatchObject({ code: 'insufficient_credits' });
    expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(0);
});

it('keeps an older active reservation from consuming a newer purchased lot', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.sandboxCreditEntry.create({ data: { key: randomUUID(), accountId: account.id,
        kind: 'purchased', bucket: 'purchased', credits: 1000, createdAt: new Date('2027-01-01T00:00:00Z') } });
    await reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(), provider: 'fly',
        resourceTier: 'large_4vcpu_8gb', now: new Date('2027-01-02T00:00:00Z'), });
    await db.sandboxCreditEntry.create({ data: { key: randomUUID(), accountId: account.id,
        kind: 'purchased', bucket: 'purchased', credits: 1000, createdAt: new Date('2028-01-02T00:00:00Z') } });
    expect(await inTx(tx => readSandboxWalletInTx(tx, { accountId: account.id, teamId: null }, none, new Date('2028-01-02T00:00:00Z'))))
        .toMatchObject({ availablePurchased: 1000 });
    await db.hostedSandboxLease.updateMany({ where: { accountId: account.id }, data: { status: 'hibernated' } });
});

it('gives one worker exclusive reservation ownership and releases failed-start credit', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'purchased', credits: 5000 }));
    const managedMachineId = randomUUID();
    const reserve = (id: string) => reserveHostedSandboxLease({ accountId: account.id, managedMachineId: id,
        provider: 'e2b', resourceTier: 'large_4vcpu_8gb' as const, now: new Date(), });
    const owner = await reserve(managedMachineId);
    await expect(reserve(managedMachineId)).rejects.toMatchObject({ code: 'lease_unavailable' });
    await inTx(tx => recordHostedSandboxResourceInTx(tx, { leaseId: owner.id, fenceToken: owner.fenceToken,
        providerResourceId: 'failed-start', resource: { sandboxId: 'failed-start' } }));
    const failed = await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: owner.id,
        fenceToken: owner.fenceToken, endedAt: new Date(), status: 'failed' }));
    expect(failed).toMatchObject({ settledCredits: 0, status: 'failed' });
    expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id, bucket: { in: ['included', 'purchased'] } } })).toBe(1);
    await expect(reserve(randomUUID())).resolves.toMatchObject({ reservedCredits: 1000, status: 'reserved' });
});

it.each([true, false])('records failed-start gross spend only with an allocated resource (allocated=%s)', async (allocated) => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const start = new Date('2029-02-01T23:45:00Z');
    const endedAt = new Date('2029-02-02T00:30:00Z');
    for (const kind of ['included', 'purchased'] as const) {
        await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
            kind, credits: 500, createdAt: start }));
    }
    const lease = await reserveHostedSandboxLease({ accountId: account.id, managedMachineId: randomUUID(), provider: 'fly',
        resourceTier: 'large_4vcpu_8gb', now: start, });
    if (allocated) {
        await inTx(tx => recordHostedSandboxResourceInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
            providerResourceId: 'failed-bootstrap', resource: { machineId: 'failed-bootstrap' } }));
    }
    const failed = await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id,
        fenceToken: lease.fenceToken, endedAt, status: 'failed' }));
    expect(failed).toMatchObject({ status: 'failed', startedAt: null, endedAt, settledCredits: 0 });
    const entries = await db.sandboxCreditEntry.findMany({ where: { accountId: account.id }, orderBy: { createdAt: 'asc' } });
    expect(entries.filter(entry => entry.kind === 'adjustment')).toEqual([]);
    expect(await inTx(tx => readSandboxWalletInTx(tx, { accountId: account.id, teamId: null }, none, endedAt)))
        .toMatchObject({ availableIncluded: 500, availablePurchased: 500 });
    expect(entries.filter(entry => entry.kind === 'provider_spend').map(({ key, bucket, credits, createdAt }) =>
        ({ key, bucket, credits, createdAt }))).toEqual(allocated ? [
        { key: `sandbox:provider-spend:${lease.id}:${lease.fenceToken}:2029-02-01`, bucket: 'fly', credits: 250,
            createdAt: new Date('2029-02-01T00:00:00Z') },
        { key: `sandbox:provider-spend:${lease.id}:${lease.fenceToken}:2029-02-02`, bucket: 'fly', credits: 500,
            createdAt: new Date('2029-02-02T00:00:00Z') },
    ] : []);
});

it('preserves hibernation and writes no provider spend for a failed wake', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const start = new Date('2029-02-03T22:00:00Z');
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', credits: 2000, createdAt: start }));
    const reserve = (now: Date) => reserveHostedSandboxLease({ accountId: account.id, managedMachineId: account.id, provider: 'fly',
        resourceTier: 'large_4vcpu_8gb', now, allowReopenHibernated: true });
    const first = await reserve(start);
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: first.id, fenceToken: first.fenceToken,
        providerResourceId: 'hibernated', resource: { machineId: 'hibernated' }, startedAt: start }));
    const hibernatedAt = new Date('2029-02-03T22:30:00Z');
    await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: first.id, fenceToken: first.fenceToken,
        endedAt: hibernatedAt, status: 'hibernated' }));
    const priorEntries = await db.sandboxCreditEntry.findMany({ where: { accountId: account.id }, orderBy: { key: 'asc' } });
    const wake = await reserve(new Date('2029-02-03T23:45:00Z'));
    const endedAt = new Date('2029-02-04T00:30:00Z');
    const failed = await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: wake.id, fenceToken: wake.fenceToken,
        endedAt, status: 'failed' }));
    expect(failed).toMatchObject({ status: 'hibernated', hibernatedAt, endedAt: hibernatedAt,
        settledCredits: 500, providerResourceId: 'hibernated', startedAt: null });
    expect(await db.sandboxCreditEntry.findMany({ where: { accountId: account.id }, orderBy: { key: 'asc' } }))
        .toEqual(priorEntries);
    expect(await inTx(tx => readSandboxWalletInTx(tx, { accountId: account.id, teamId: null }, none, endedAt)))
        .toMatchObject({ availableIncluded: 1500, availablePurchased: 0 });
});

it('keeps included grants in the included bucket', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await expect(inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', bucket: 'purchased', credits: 1000 }))).rejects.toThrow(RangeError);
    expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id } })).toBe(0);
});

it('gives the included hours again each month and counts what a running computer holds', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const env = { ...process.env, HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'everyone', standardHoursPerPersonPerMonth: 1 }) };
    const reserve = (now: Date) => inTx(tx => reserveHostedSandboxLeaseInTx(tx, { accountId: account.id, managedMachineId: randomUUID(),
        provider: 'first', resourceTier: 'large_4vcpu_8gb', now, env }));
    const start = new Date('2029-03-10T08:00:00Z');
    const lease = await reserve(start);
    await expect(reserve(start)).rejects.toMatchObject({ code: 'insufficient_credits' });
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: 'one', resource: { machineId: 'one' }, startedAt: start }));
    await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        endedAt: new Date('2029-03-10T09:00:00Z'), status: 'settled' }));
    await expect(reserve(new Date('2029-03-31T23:00:00Z'))).rejects.toMatchObject({ code: 'insufficient_credits' });
    await expect(reserve(new Date('2029-04-01T00:00:00Z'))).resolves.toMatchObject({ status: 'reserved' });
});

it('counts a stay over the end of a month in each month for what was used in it', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const env = { ...process.env, HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'everyone', standardHoursPerPersonPerMonth: 10 }) };
    const allowance = { kind: 'limited', value: 10 } as const;
    const left = async (at: string) => (await inTx(tx => readSandboxWalletInTx(tx, { accountId: account.id, teamId: null }, allowance, new Date(at)))).availableIncluded;
    const startedAt = new Date('2029-05-31T23:30:00Z');
    const lease = await inTx(tx => reserveHostedSandboxLeaseInTx(tx, { accountId: account.id, managedMachineId: randomUUID(),
        provider: 'first', resourceTier: 'large_4vcpu_8gb', now: startedAt, env }));
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: 'one', resource: { machineId: 'one' }, startedAt }));
    expect(await left('2029-05-31T23:59:00Z')).toBe(9_000);
    await inTx(tx => extendHostedSandboxLeaseInTx(tx, { managedMachineId: lease.managedMachineId, now: new Date('2029-06-01T00:30:00Z'), env }));
    // One and a half of the two held hours are in June.
    expect(await left('2029-06-01T00:30:00Z')).toBe(8_500);
    await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        endedAt: new Date('2029-06-01T01:00:00Z'), status: 'hibernated' }));
    expect(await left('2029-06-01T01:00:00Z')).toBe(9_000);
    const debits = await db.sandboxCreditEntry.findMany({ where: { accountId: account.id, kind: 'adjustment' }, orderBy: { createdAt: 'asc' } });
    expect(debits.map(({ credits, createdAt }) => [createdAt.toISOString().slice(0, 7), credits])).toEqual([['2029-05', -500], ['2029-06', -1_000]]);
});

it('takes a stay over the end of a month from the hours in the order they were held', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const env = { ...process.env, HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'everyone', standardHoursPerPersonPerMonth: 1 }) };
    const allowance = { kind: 'limited', value: 1 } as const;
    const left = async (at: string) => {
        const wallet = await inTx(tx => readSandboxWalletInTx(tx, { accountId: account.id, teamId: null }, allowance, new Date(at)));
        return [wallet.availableIncluded, wallet.availablePurchased];
    };
    const startedAt = new Date('2029-06-30T23:00:00Z');
    // June's hour is used up, so the stay begins on a bought one.
    for (const [kind, credits, createdAt] of [['adjustment', -1_000, '2029-06-02T00:00:00Z'], ['purchased', 1_000, '2029-06-03T00:00:00Z']] as const) {
        await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id, kind, credits,
            bucket: kind === 'purchased' ? 'purchased' : 'included', createdAt: new Date(createdAt) }));
    }
    const lease = await inTx(tx => reserveHostedSandboxLeaseInTx(tx, { accountId: account.id, managedMachineId: randomUUID(),
        provider: 'first', resourceTier: 'large_4vcpu_8gb', now: startedAt, env }));
    expect(lease).toMatchObject({ reservedCredits: 1_000, includedReservedCredits: 0 });
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: 'one', resource: { machineId: 'one' }, startedAt }));
    await inTx(tx => extendHostedSandboxLeaseInTx(tx, { managedMachineId: lease.managedMachineId, now: new Date('2029-07-01T00:00:00Z'), env }));
    expect(await left('2029-07-01T00:00:00Z')).toEqual([0, 0]);
    await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        endedAt: new Date('2029-07-01T00:15:00Z'), status: 'settled' }));
    const debits = await db.sandboxCreditEntry.findMany({ where: { accountId: account.id, key: { startsWith: 'sandbox:customer-debit:' } } });
    expect(debits.map(({ bucket, credits, createdAt }) => [createdAt.toISOString().slice(0, 7), bucket, credits]).sort())
        .toEqual([['2029-06', 'purchased', -1_000], ['2029-07', 'included', -250]]);
    expect(await left('2029-07-01T00:15:00Z')).toEqual([750, 0]);
});

it.each([
    { scenario: 'below the spend limit', state: 'active', monthlySpendUsd: 1.01, startedAt: '2029-05-30T12:00:00Z' },
    { scenario: 'at the concurrent machine limit', state: 'active', machinesAtOnce: 1, monthlySpendUsd: 1.01, startedAt: '2029-05-30T12:00:00Z' },
    { scenario: 'without a spend limit', state: 'active', startedAt: '2029-05-30T12:00:00Z' },
    { scenario: 'at a draining provider', state: 'draining', monthlySpendUsd: 1.01, startedAt: '2029-05-30T12:00:00Z' },
    { scenario: 'at a paused provider', state: 'paused', monthlySpendUsd: 1.01, startedAt: '2029-05-30T12:00:00Z' },
    { scenario: 'after entering a new UTC month', state: 'active', monthlySpendUsd: 1, startedAt: '2029-05-31T23:00:00Z' },
] as const)('extends a running hold $scenario', async ({ scenario, startedAt: start, ...limits }) => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const startedAt = new Date(start);
    const entry = {
        id: 'renewal', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, standardHourUsd: 1, ...limits,
    } satisfies HomeComputeProviderV1;
    const env = {
        ...process.env,
        HAPPIER_COMPUTE_ACCESS: JSON.stringify({ who: 'everyone', standardHoursPerPersonPerMonth: 10 }),
        HAPPIER_COMPUTE_PROVIDERS: JSON.stringify([entry]),
    };
    const lease = await reserveHostedSandboxLease({
        accountId: account.id, managedMachineId: randomUUID(), provider: entry.id, resourceTier: 'large_4vcpu_8gb', now: startedAt, env,
    });
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: 'one', resource: { machineId: 'one' }, startedAt }));
    await expect(inTx(tx => extendHostedSandboxLeaseInTx(tx, { managedMachineId: lease.managedMachineId, now: lease.expiresAt, env })))
        .resolves.toEqual({ expiresAt: new Date(lease.expiresAt.getTime() + 3600_000) });
});

const HOUR = 3600_000;
const settledPurchased = (accountId: string, now: Date) => inTx(tx => readSettledSandboxPurchasedBalanceInTx(tx, accountId, now));
const availablePurchased = async (accountId: string, now: Date) =>
    (await inTx(tx => readSandboxWalletInTx(tx, { accountId, teamId: null }, none, now))).availablePurchased;

/** A person with bought hours only, and one computer of one standard hour per hour. */
async function createPurchasedComputer() {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const managedMachineId = randomUUID();
    return {
        accountId, managedMachineId,
        buy: (credits: number, at: Date) => inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId, kind: 'purchased', credits, createdAt: at })),
        start: async (at: Date) => {
            const lease = await reserveHostedSandboxLease({ accountId, managedMachineId, provider: 'fly', resourceTier: 'large_4vcpu_8gb',
                now: at, allowReopenHibernated: true });
            return await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
                providerResourceId: 'one', resource: { machineId: 'one' }, startedAt: at }));
        },
        extend: (at: Date) => inTx(tx => extendHostedSandboxLeaseInTx(tx, { managedMachineId, now: at })),
        stop: async (at: Date) => {
            const lease = await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId } });
            return await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: at, status: 'hibernated' }));
        },
        debits: async () => (await db.sandboxCreditEntry.findMany({ where: { accountId, kind: 'adjustment', bucket: 'purchased' }, orderBy: { createdAt: 'asc' } }))
            .map(({ credits, createdAt }) => [createdAt.toISOString(), credits]),
    };
}

it('pays a later hour from credit bought after the start, and gives back what the last hour did not use', async () => {
    const computer = await createPurchasedComputer();
    const start = new Date('2027-01-10T08:00:00Z');
    const at = (hours: number) => new Date(start.getTime() + hours * HOUR);
    await computer.buy(1000, start);
    await computer.start(start);
    await computer.buy(1000, at(0.5));
    await computer.extend(at(0.9));
    expect(await availablePurchased(computer.accountId, at(0.9))).toBe(0);
    await expect(computer.extend(at(0.95))).rejects.toMatchObject({ code: 'insufficient_credits' });
    await computer.stop(at(1.25));
    expect(await computer.debits()).toEqual([[start.toISOString(), -1000], [at(0.9).toISOString(), -250]]);
    expect(await availablePurchased(computer.accountId, at(1.25))).toBe(750);
    expect(await settledPurchased(computer.accountId, at(1.25))).toBe(750);
});

it('charges both hours in full when both were used, and a second start for itself', async () => {
    const computer = await createPurchasedComputer();
    const start = new Date('2027-01-10T08:00:00Z');
    const at = (hours: number) => new Date(start.getTime() + hours * HOUR);
    await computer.buy(1000, start);
    await computer.start(start);
    await computer.buy(1000, at(0.5));
    await computer.extend(at(0.9));
    await computer.stop(at(2));
    expect(await settledPurchased(computer.accountId, at(2))).toBe(0);

    await computer.buy(1000, at(5));
    await computer.start(at(6));
    await computer.buy(1000, at(6.5));
    await computer.extend(at(6.9));
    expect(await availablePurchased(computer.accountId, at(6.9))).toBe(0);
    await computer.stop(at(7.5));
    expect(await computer.debits()).toEqual([[start.toISOString(), -1000], [at(0.9).toISOString(), -1000],
        [at(6).toISOString(), -1000], [at(6.9).toISOString(), -500]]);
    expect(await availablePurchased(computer.accountId, at(7.5))).toBe(500);
    expect(await settledPurchased(computer.accountId, at(7.5))).toBe(500);
});

it('takes an hour held after a purchase expired from the next purchase', async () => {
    const computer = await createPurchasedComputer();
    const expiry = new Date('2028-01-01T00:00:00Z');
    const at = (hours: number) => new Date(expiry.getTime() + hours * HOUR);
    await computer.buy(2500, new Date('2027-01-01T00:00:00Z'));
    await computer.buy(1500, new Date('2027-06-01T00:00:00Z'));
    await computer.start(at(-1));
    // The first purchase ended with 1500 unused.
    expect(await availablePurchased(computer.accountId, expiry)).toBe(1500);
    await computer.extend(expiry);
    expect(await availablePurchased(computer.accountId, expiry)).toBe(500);
    await computer.stop(at(1));
    expect(await availablePurchased(computer.accountId, at(1))).toBe(500);
    expect(await settledPurchased(computer.accountId, at(1))).toBe(500);
});

it('keeps a released Team plan hold and another member’s spend on the Home provider in the plan meter', async () => {
    const team = await db.team.create({ data: { name: 'Team plan usage' } });
    const first = await db.account.create({ data: { encryptionMode: 'plain' } });
    const second = await db.account.create({ data: { encryptionMode: 'plain' } });
    const provider = randomUUID();
    const createdAt = new Date('2029-03-05T10:00:00Z');
    const now = new Date('2029-03-05T10:30:00Z');
    const lease = await db.hostedSandboxLease.create({ data: {
        teamId: team.id, accountId: first.id, managedMachineId: randomUUID(), provider, resourceTier: 'large_4vcpu_8gb',
        status: 'reserved', providerResourceId: randomUUID(), reservedCredits: 1_000, includedReservedCredits: 1_000,
        fenceToken: randomUUID(), createdAt, expiresAt: new Date('2029-03-05T11:00:00Z'),
    } });
    await db.sandboxCreditEntry.create({ data: { key: randomUUID(), teamId: team.id, accountId: second.id,
        kind: 'provider_spend', bucket: provider, credits: 600, createdAt } });
    await releaseHostedSandboxHold(lease.managedMachineId);
    expect((await db.hostedSandboxLease.findUniqueOrThrow({ where: { id: lease.id } })).reservedCredits).toBe(0);
    const read = () => inTx(tx => readTeamComputerUsageInTx(tx, team.id, now));
    expect.soft((await read()).get(second.id)).toMatchObject({ plan: 600, teamProvider: 0 });
    const admissionUsage = await inTx(tx => readTeamComputerUsageInTx(tx, team.id, now, { accountId: first.id }));
    expect.soft(admissionUsage.get(first.id)).toBeUndefined();
    await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken, endedAt: now, status: 'failed' }));
    expect.soft((await read()).get(first.id)).toMatchObject({ plan: 500, teamProvider: 0 });
    expect.soft((await read()).get(second.id)).toMatchObject({ plan: 600, teamProvider: 0 });
    expect((await db.sandboxCreditEntry.findMany({ where: { teamId: team.id, accountId: first.id } })).map(row => row.kind))
        .toEqual(['provider_spend']);
});

it('reads settled Team usage by the recorded source even when the entries share a bucket', async () => {
    const team = await db.team.create({ data: { name: 'Recorded Team compute sources' } });
    const member = await db.account.create({ data: { encryptionMode: 'plain' } });
    const bucket = randomUUID();
    await db.teamComputeProvider.create({ data: { id: bucket, teamId: team.id, position: 0, revision: 1,
        entry: { id: bucket, state: 'active', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' } },
        encryptedSecrets: new Uint8Array() } });
    const now = new Date('2029-03-05T10:00:00Z');
    await db.sandboxCreditEntry.createMany({ data: [
        { key: randomUUID(), teamId: team.id, accountId: member.id, kind: 'provider_spend', bucket, credits: 600, createdAt: now },
        { key: randomUUID(), teamId: team.id, accountId: member.id, kind: 'team_provider_spend', bucket, credits: 400, createdAt: now },
    ] });
    expect((await inTx(tx => readTeamComputerUsageInTx(tx, team.id, now))).get(member.id))
        .toMatchObject({ plan: 600, teamProvider: 400 });
});

it('holds a Team member to the limit for a start in the last minute of a month', async () => {
    const team = await db.team.create({ data: { name: 'Month end',
        managedDefaults: { computeMemberLimit: { revision: 1, standardHoursPerMemberPerMonth: 1 } } } });
    const member = await db.account.create({ data: { encryptionMode: 'plain' } });
    const provider = randomUUID();
    await db.teamComputeProvider.create({ data: { id: provider, teamId: team.id, position: 0, revision: 1,
        entry: { id: provider, state: 'active', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' } },
        encryptedSecrets: new Uint8Array() } });
    const now = new Date('2029-12-31T23:59:00Z');
    const input = { accountId: member.id, teamId: team.id, resourceTier: 'large_4vcpu_8gb', now, env: process.env, suppliedByTeam: true } as const;
    expect(await inTx(tx => planHostedSandboxStartInTx(tx, input))).toMatchObject({ kind: 'ready', hold: { seconds: 3_600 } });
    await db.hostedSandboxLease.create({ data: { teamId: team.id, accountId: member.id, managedMachineId: randomUUID(), provider,
        resourceTier: 'large_4vcpu_8gb', status: 'reserved', reservedCredits: 0, includedReservedCredits: 0,
        fenceToken: randomUUID(), createdAt: now, expiresAt: new Date('2030-01-01T00:59:00Z') } });
    expect(await inTx(tx => planHostedSandboxStartInTx(tx, input))).toMatchObject({ kind: 'refused', error: { code: 'insufficient_credits' } });
});

it('lists only the purchased part of a hold, and nothing of one that was given back', async () => {
    const computer = await createPurchasedComputer();
    const start = new Date('2027-01-10T08:00:00Z');
    const at = (hours: number) => new Date(start.getTime() + hours * HOUR);
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: computer.accountId, kind: 'included', credits: 1400, createdAt: start }));
    await computer.start(start);
    await computer.buy(1000, at(0.5));
    await computer.extend(at(0.9));
    expect(await availablePurchased(computer.accountId, at(0.9))).toBe(400);
    await computer.stop(at(2));
    expect(await computer.debits()).toEqual([[at(0.9).toISOString(), -600]]);

    await reserveHostedSandboxLease({ accountId: computer.accountId, managedMachineId: computer.managedMachineId, provider: 'fly',
        resourceTier: 'large_4vcpu_8gb', now: at(3), allowReopenHibernated: true });
    expect(await availablePurchased(computer.accountId, at(3))).toBe(0);
    await releaseHostedSandboxHold(computer.managedMachineId);
    expect(await availablePurchased(computer.accountId, at(3))).toBe(400);
    expect(await db.hostedSandboxLease.findUniqueOrThrow({ where: { managedMachineId: computer.managedMachineId } }))
        .toMatchObject({ reservedCredits: 0, purchasedHolds: [] });
});

it('counts what an older Server held from the start, and later hours at their own time', async () => {
    const computer = await createPurchasedComputer();
    const start = new Date('2027-01-10T08:00:00Z');
    const at = (hours: number) => new Date(start.getTime() + hours * HOUR);
    await computer.buy(1000, start);
    await computer.start(start);
    await db.$executeRaw`UPDATE "HostedSandboxLease" SET "purchasedHolds" = NULL WHERE "managedMachineId" = ${computer.managedMachineId}`;
    expect(await availablePurchased(computer.accountId, at(0.1))).toBe(0);
    await computer.buy(1000, at(0.5));
    await computer.extend(at(0.9));
    expect(await availablePurchased(computer.accountId, at(0.9))).toBe(0);
    await computer.stop(at(1.5));
    expect(await computer.debits()).toEqual([[start.toISOString(), -1000], [at(0.9).toISOString(), -500]]);
    expect(await settledPurchased(computer.accountId, at(1.5))).toBe(500);

    await computer.start(at(3));
    await db.$executeRaw`UPDATE "HostedSandboxLease" SET "purchasedHolds" = NULL WHERE "managedMachineId" = ${computer.managedMachineId}`;
    await computer.stop(at(3.25));
    expect((await computer.debits()).at(-1)).toEqual([at(3).toISOString(), -250]);
});

it('counts each hour of a computer that stays on in the day it was used, whenever it was held and bought', async () => {
    const computer = await createPurchasedComputer();
    const start = new Date('2029-03-02T22:30:00Z');
    const at = (minutes: number) => new Date(start.getTime() + minutes * 60_000);
    const env = { ...process.env, HAPPIER_COMPUTE_DAILY_SPEND_USD: '1.25', HAPPIER_COMPUTE_PROVIDERS: JSON.stringify([{
        id: 'fly', provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' }, state: 'active', standardHourUsd: 1,
    } satisfies HomeComputeProviderV1]) };
    const extend = (now: Date) => inTx(tx => extendHostedSandboxLeaseInTx(tx, { managedMachineId: computer.managedMachineId, now, env }));
    const read = async (now: Date) => (await inTx(tx =>
        readHomeProviderUsageInTx(tx, ['fly'], now, { includeDailySpend: true, includeUnusedHolds: true }))).get('fly');
    await computer.buy(1000, start);
    await computer.start(start);
    await computer.buy(2000, at(30));
    await extend(at(50));
    // A renewal counts what was used that day: 80 minutes, of both hours.
    await expect(extend(at(80))).rejects.toMatchObject({ code: 'spend_limit_reached' });
    // After midnight only what is used or still held then counts, not the whole hour that was held the day before.
    expect(await read(at(90))).toMatchObject({ dailyMillicredits: 0, unusedHoldMillicredits: 500 });
    await extend(at(110));
    expect(await read(at(120))).toMatchObject({ dailyMillicredits: 500, unusedHoldMillicredits: 1000 });

    await computer.stop(at(150));
    expect(await computer.debits()).toEqual([[start.toISOString(), -1000], [at(50).toISOString(), -1000], [at(110).toISOString(), -500]]);
    expect(await read(at(150))).toMatchObject({ dailyMillicredits: 1000, unusedHoldMillicredits: 0 });
    const days = await db.sandboxCreditEntry.findMany({ where: { accountId: computer.accountId, kind: 'provider_spend' }, orderBy: { createdAt: 'asc' } });
    expect(days.map(({ createdAt, credits }) => [createdAt.toISOString().slice(0, 10), credits])).toEqual([['2029-03-02', 1500], ['2029-03-03', 1000]]);
});
