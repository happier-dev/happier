import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import type { HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';
import {
    beginHostedSandboxLeaseInTx,
    extendHostedSandboxLeaseInTx,
    recordSandboxCreditEntryInTx,
    recordHostedSandboxResourceInTx,
    readSandboxWalletInTx,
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
