import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import {
    beginHostedSandboxLeaseInTx,
    recordSandboxCreditEntryInTx,
    recordHostedSandboxResourceInTx,
    readSandboxWalletInTx,
    reserveHostedSandboxLease,
    settleHostedSandboxLeaseInTx,
    sandboxCreditsForAwakeSeconds,
} from './sandboxLedger';

let harness: LightSqliteHarness | undefined;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'sandbox-ledger-' }); }, 120_000);
afterAll(async () => { await harness?.close(); });
beforeEach(async () => { await db.hostedSandboxLease.deleteMany(); });

const providerRates = { fly: 0.1, daytona: 0.35, e2b: 0.4 };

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
    const lease = await reserveHostedSandboxLease({ funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
        accountId: account.id, managedMachineId: randomUUID(), provider: 'fly',
        resourceTier: 'large_4vcpu_8gb', now: start, maxLeaseSeconds: 3600,
        globalDailyLimitUsd: 1, providerRates });
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: 'overrun', resource: { machineId: 'overrun' }, startedAt: start }));
    const end = new Date(start.getTime() + 7200_000);
    await expect(inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        endedAt: end, status: 'settled' }))).resolves.toMatchObject({ status: 'settled', settledCredits: 2000 });
    expect(await inTx(tx => readSandboxWalletInTx(tx, account.id, end))).toMatchObject({ availableIncluded: 1500 });
});

it('reserves an hour, settles measured awake time, and releases unused credit', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', credits: 1000 }));
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'purchased', credits: 2000 }));
    const start = new Date('2026-01-01T00:00:00.000Z');
    const lease = await reserveHostedSandboxLease({ funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
        accountId: account.id, managedMachineId: randomUUID(),
        provider: 'fly', resourceTier: 'large_4vcpu_8gb', now: start,
        maxLeaseSeconds: 3600, globalDailyLimitUsd: 1, providerRates });
    expect(lease).toMatchObject({ reservedCredits: 1000, includedReservedCredits: 1000, status: 'reserved' });
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: 'fly-machine', resource: { machineId: 'fly-machine' }, startedAt: start }));
    const result = await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id,
        fenceToken: lease.fenceToken, endedAt: new Date(start.getTime() + 900_000), status: 'settled' }));
    expect(result).toMatchObject({ status: 'settled', settledCredits: 250, reservedCredits: 1000 });
    const entries = await db.sandboxCreditEntry.findMany({ where: { accountId: account.id }, orderBy: { createdAt: 'asc' } });
    expect(entries.filter(entry => entry.kind === 'adjustment').map(entry => ({ bucket: entry.bucket, credits: entry.credits })))
        .toEqual([{ bucket: 'included', credits: -250 }]);
    const next = await reserveHostedSandboxLease({ funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
        accountId: account.id, managedMachineId: randomUUID(),
        provider: 'fly', resourceTier: 'large_4vcpu_8gb', now: new Date(start.getTime() + 901_000),
        maxLeaseSeconds: 3600, globalDailyLimitUsd: 1, providerRates });
    expect(next).toMatchObject({ includedReservedCredits: 750, reservedCredits: 1000 });
});

it('refuses insufficient balance before creating a lease or debiting credit', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', credits: 999 }));
    await expect(reserveHostedSandboxLease({ funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
        accountId: account.id, managedMachineId: randomUUID(),
        provider: 'e2b', resourceTier: 'large_4vcpu_8gb', now: new Date(),
        maxLeaseSeconds: 3600, globalDailyLimitUsd: 1, providerRates })).rejects.toMatchObject({ code: 'insufficient_credits' });
    expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(0);
    expect(await db.sandboxCreditEntry.aggregate({ where: { accountId: account.id }, _sum: { credits: true } }))
        .toMatchObject({ _sum: { credits: 999 } });
});

it('does not reserve a sandbox against an expired purchased lot', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.sandboxCreditEntry.create({ data: { key: randomUUID(), accountId: account.id,
        kind: 'purchased', bucket: 'purchased', credits: 1000, createdAt: new Date('2027-01-01T00:00:00Z') } });
    const reserve = (now: Date) => reserveHostedSandboxLease({ funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
        accountId: account.id, managedMachineId: randomUUID(), provider: 'fly',
        resourceTier: 'large_4vcpu_8gb', now, maxLeaseSeconds: 3600, globalDailyLimitUsd: 1, providerRates });
    await expect(reserve(new Date('2028-01-01T00:00:00Z')))
        .rejects.toMatchObject({ code: 'insufficient_credits' });
    expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(0);
});

it('keeps an older active reservation from consuming a newer purchased lot', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.sandboxCreditEntry.create({ data: { key: randomUUID(), accountId: account.id,
        kind: 'purchased', bucket: 'purchased', credits: 1000, createdAt: new Date('2027-01-01T00:00:00Z') } });
    await reserveHostedSandboxLease({ funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
        accountId: account.id, managedMachineId: randomUUID(), provider: 'fly',
        resourceTier: 'large_4vcpu_8gb', now: new Date('2027-01-02T00:00:00Z'),
        maxLeaseSeconds: 3600, globalDailyLimitUsd: 1, providerRates });
    await db.sandboxCreditEntry.create({ data: { key: randomUUID(), accountId: account.id,
        kind: 'purchased', bucket: 'purchased', credits: 1000, createdAt: new Date('2028-01-02T00:00:00Z') } });
    expect(await inTx(tx => readSandboxWalletInTx(tx, account.id, new Date('2028-01-02T00:00:00Z'))))
        .toMatchObject({ availablePurchased: 1000 });
    await db.hostedSandboxLease.updateMany({ where: { accountId: account.id }, data: { status: 'hibernated' } });
});

it('gives one worker exclusive reservation ownership and releases failed-start credit', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'purchased', credits: 5000 }));
    const managedMachineId = randomUUID();
    const reserve = (id: string) => reserveHostedSandboxLease({ funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
        accountId: account.id, managedMachineId: id,
        provider: 'e2b', resourceTier: 'large_4vcpu_8gb' as const, now: new Date(),
        maxLeaseSeconds: 3600, globalDailyLimitUsd: 0.7, providerRates });
    const owner = await reserve(managedMachineId);
    await expect(reserve(managedMachineId)).rejects.toMatchObject({ code: 'lease_unavailable' });
    await expect(reserve(randomUUID())).rejects.toMatchObject({ code: 'spend_limit_reached' });
    await inTx(tx => recordHostedSandboxResourceInTx(tx, { leaseId: owner.id, fenceToken: owner.fenceToken,
        providerResourceId: 'failed-start', resource: { sandboxId: 'failed-start' } }));
    const failed = await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: owner.id,
        fenceToken: owner.fenceToken, endedAt: new Date(), status: 'failed' }));
    expect(failed).toMatchObject({ settledCredits: 0, status: 'failed' });
    expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id } })).toBe(1);
    await expect(reserve(randomUUID())).resolves.toMatchObject({ reservedCredits: 1000, status: 'reserved' });
});

it('keeps included grants in the included bucket', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await expect(inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', bucket: 'purchased', credits: 1000 }))).rejects.toThrow(RangeError);
    expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id } })).toBe(0);
});

it('blocks by provider dollars for the UTC day and admits again after midnight', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const now = new Date('2029-01-01T22:00:00Z');
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', credits: 5000, createdAt: now }));
    const reserve = (provider: 'fly' | 'daytona', start: Date) => reserveHostedSandboxLease({
        funding: { kind: 'happierCredits', meter: 'awakeSeconds' }, accountId: account.id,
        managedMachineId: randomUUID(), provider, resourceTier: 'large_4vcpu_8gb', now: start,
        maxLeaseSeconds: 3600, globalDailyLimitUsd: 0.4, providerRates,
    });
    const lease = await reserve('fly', now);
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: 'fly-machine', resource: { machineId: 'fly-machine' }, startedAt: now }));
    await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        endedAt: new Date('2029-01-01T23:00:00Z'), status: 'settled' }));
    await expect(reserve('daytona', new Date('2029-01-01T23:00:00Z'))).rejects.toMatchObject({ code: 'spend_limit_reached' });
    await expect(reserve('daytona', new Date('2029-01-02T00:00:00Z'))).resolves.toMatchObject({ status: 'reserved' });
});

it('counts prior measured overrun after the same Machine resumes', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const start = new Date('2029-01-03T08:00:00Z');
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'purchased', credits: 5000, createdAt: start }));
    const managedMachineId = randomUUID();
    const reserve = (now: Date, id = managedMachineId, globalDailyLimitUsd = 0.35) => reserveHostedSandboxLease({
        funding: { kind: 'happierCredits', meter: 'awakeSeconds' }, accountId: account.id,
        managedMachineId: id, provider: 'fly', resourceTier: 'large_4vcpu_8gb', now,
        maxLeaseSeconds: 3600, globalDailyLimitUsd, providerRates, allowReopenHibernated: true,
    });
    const first = await reserve(start);
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: first.id, fenceToken: first.fenceToken,
        providerResourceId: 'resumable', resource: { machineId: 'resumable' }, startedAt: start }));
    const stoppedAt = new Date('2029-01-03T10:00:00Z');
    await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: first.id, fenceToken: first.fenceToken,
        endedAt: stoppedAt, status: 'hibernated' }));
    const next = await reserve(stoppedAt);
    expect(next.id).toBe(first.id);

    await expect(reserve(stoppedAt, randomUUID())).rejects.toMatchObject({ code: 'spend_limit_reached' });
    await expect(reserve(new Date('2029-01-04T00:00:00Z'), randomUUID())).resolves.toMatchObject({ status: 'reserved' });
});

it('fails closed without a rate for a declared provider', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', credits: 1000 }));
    await expect(reserveHostedSandboxLease({
        funding: { kind: 'happierCredits', meter: 'awakeSeconds' }, accountId: account.id,
        managedMachineId: randomUUID(), provider: 'daytona', resourceTier: 'large_4vcpu_8gb',
        now: new Date(), maxLeaseSeconds: 3600, globalDailyLimitUsd: 1, providerRates: {},
    })).rejects.toMatchObject({ code: 'spend_limit_reached' });
    expect(await db.hostedSandboxLease.count({ where: { accountId: account.id } })).toBe(0);
});
