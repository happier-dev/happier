import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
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
} from './sandboxLedger';

let harness: LightSqliteHarness | undefined;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'sandbox-ledger-' }); }, 120_000);
afterAll(async () => { await harness?.close(); });

it('reserves an hour, settles measured awake time, and releases unused credit', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', credits: 1000 }));
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'purchased', credits: 2000 }));
    const start = new Date('2026-01-01T00:00:00.000Z');
    const lease = await reserveHostedSandboxLease({ funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
        accountId: account.id, managedMachineId: randomUUID(),
        provider: 'fly', resourceTier: 'standard_2vcpu_4gb', now: start,
        maxLeaseSeconds: 3600, globalLimitCredits: 5000 });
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
        provider: 'fly', resourceTier: 'standard_2vcpu_4gb', now: new Date(start.getTime() + 901_000),
        maxLeaseSeconds: 3600, globalLimitCredits: 5000 });
    expect(next).toMatchObject({ includedReservedCredits: 750, reservedCredits: 1000 });
});

it('refuses insufficient balance before creating a lease or debiting credit', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', credits: 999 }));
    await expect(reserveHostedSandboxLease({ funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
        accountId: account.id, managedMachineId: randomUUID(),
        provider: 'e2b', resourceTier: 'standard_2vcpu_4gb', now: new Date(),
        maxLeaseSeconds: 3600, globalLimitCredits: 5000 })).rejects.toMatchObject({ code: 'insufficient_credits' });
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
        resourceTier: 'standard_2vcpu_4gb', now, maxLeaseSeconds: 3600, globalLimitCredits: 1_000_000 });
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
        resourceTier: 'standard_2vcpu_4gb', now: new Date('2027-01-02T00:00:00Z'),
        maxLeaseSeconds: 3600, globalLimitCredits: 1_000_000 });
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
        maxLeaseSeconds: 3600, globalLimitCredits: 4000 });
    const owner = await reserve(managedMachineId);
    await expect(reserve(managedMachineId)).rejects.toMatchObject({ code: 'lease_unavailable' });
    await expect(reserve(randomUUID())).rejects.toMatchObject({ code: 'spend_limit_reached' });
    await inTx(tx => recordHostedSandboxResourceInTx(tx, { leaseId: owner.id, fenceToken: owner.fenceToken,
        providerResourceId: 'failed-start', resource: { sandboxId: 'failed-start' } }));
    const failed = await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: owner.id,
        fenceToken: owner.fenceToken, endedAt: new Date(), status: 'failed' }));
    expect(failed).toMatchObject({ settledCredits: 0, status: 'failed' });
    expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id } })).toBe(1);
    await expect(reserve(randomUUID())).resolves.toMatchObject({ reservedCredits: 2000, status: 'reserved' });
});

it('keeps included grants in the included bucket', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await expect(inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'included', bucket: 'purchased', credits: 1000 }))).rejects.toThrow(RangeError);
    expect(await db.sandboxCreditEntry.count({ where: { accountId: account.id } })).toBe(0);
});

it('keeps settled spend in the global circuit breaker', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await inTx(tx => recordSandboxCreditEntryInTx(tx, { key: randomUUID(), accountId: account.id,
        kind: 'purchased', credits: 3000 }));
    const spent = await db.hostedSandboxLease.aggregate({ where: { status: { in: ['settled', 'hibernated'] } },
        _sum: { settledCredits: true } });
    const active = await db.hostedSandboxLease.aggregate({ where: { status: { in: ['reserved', 'running'] } },
        _sum: { reservedCredits: true } });
    const globalLimitCredits = (spent._sum.settledCredits ?? 0) + (active._sum.reservedCredits ?? 0) + 1000;
    const reserve = () => reserveHostedSandboxLease({ funding: { kind: 'happierCredits', meter: 'awakeSeconds' },
        accountId: account.id, managedMachineId: randomUUID(), provider: 'fly',
        resourceTier: 'standard_2vcpu_4gb', now: new Date(), maxLeaseSeconds: 3600, globalLimitCredits });
    const lease = await reserve();
    const startedAt = new Date();
    await inTx(tx => beginHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        providerResourceId: 'spent-machine', resource: { machineId: 'spent-machine' }, startedAt }));
    await inTx(tx => settleHostedSandboxLeaseInTx(tx, { leaseId: lease.id, fenceToken: lease.fenceToken,
        endedAt: new Date(startedAt.getTime() + 3_600_000), status: 'settled' }));
    await expect(reserve()).rejects.toMatchObject({ code: 'spend_limit_reached' });
});
