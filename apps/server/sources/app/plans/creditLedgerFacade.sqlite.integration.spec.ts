import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { recordVoicePackDebitInTx } from '@/app/voice/voicePackLedger';
import { db } from '@/storage/db';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { adjustPrepaidCreditsInTx, readPrepaidBalanceInTx, reconcileVoicePackOrdersInTx,
    reversePrepaidCreditsInTx } from './creditLedgerFacade';
import { getPlanQuotaSnapshot } from './planQuotaSnapshot';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'paid-credits-' }); }, 120_000);
afterAll(async () => { await harness.close(); });

it('adjusts and reverses only the paid voice and sandbox balances with idempotent billing keys', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const key = randomUUID();
    expect(await inTx(tx => adjustPrepaidCreditsInTx(tx, { meter: 'voice_seconds', accountId: account.id, key: `${key}:voice`, amount: 120 })))
        .toEqual({ created: true });
    expect(await inTx(tx => adjustPrepaidCreditsInTx(tx, { meter: 'sandbox_credits', accountId: account.id, key: `${key}:sandbox`, amount: 1000 })))
        .toEqual({ created: true });
    expect(await inTx(tx => adjustPrepaidCreditsInTx(tx, { meter: 'voice_seconds', accountId: account.id, key: `${key}:voice`, amount: 120 })))
        .toEqual({ created: false });
    expect(await inTx(tx => adjustPrepaidCreditsInTx(tx, { meter: 'sandbox_credits', accountId: account.id, key: `${key}:sandbox`, amount: 1000 })))
        .toEqual({ created: false });
    await inTx(tx => reversePrepaidCreditsInTx(tx, { meter: 'voice_seconds', accountId: account.id, key: `${key}:voice-refund`, amount: 20 }));
    await inTx(tx => reversePrepaidCreditsInTx(tx, { meter: 'sandbox_credits', accountId: account.id, key: `${key}:sandbox-refund`, amount: 250 }));
    await inTx(tx => adjustPrepaidCreditsInTx(tx, { meter: 'sandbox_credits', accountId: account.id, key: `${key}:sandbox-adjust`, amount: -50 }));
    await expect(inTx(tx => adjustPrepaidCreditsInTx(tx, { meter: 'voice_seconds', accountId: account.id, key: `${key}:voice`, amount: 121 })))
        .rejects.toThrow('Conflicting paid credit key');
    const balances = await inTx(async tx => ({
        voice: await readPrepaidBalanceInTx(tx, { meter: 'voice_seconds', accountId: account.id }),
        sandbox: await readPrepaidBalanceInTx(tx, { meter: 'sandbox_credits', accountId: account.id }),
    }));
    expect(balances).toEqual({ voice: 100, sandbox: 700 });
    expect(await db.sandboxCreditEntry.findMany({ where: { accountId: account.id }, select: { bucket: true } }))
        .toEqual([{ bucket: 'purchased' }, { bucket: 'purchased' }, { bucket: 'purchased' }]);
    expect(await db.voicePackCreditEntry.count({ where: { accountId: account.id } })).toBe(2);
});

it('shows included and purchased cloud hours apart, and the purchased ones as the billing balance before and after a credit', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain', plan: 'pro', planSource: 'admin' } });
    const now = new Date();
    await db.sandboxCreditEntry.createMany({ data: [
        { key: randomUUID(), accountId, kind: 'adjustment', bucket: 'included', credits: -20_000, createdAt: now },
        { key: randomUUID(), accountId, kind: 'purchased', bucket: 'purchased', credits: 10_000, createdAt: now },
    ] });
    // A computer that is on holds some of both.
    await db.hostedSandboxLease.create({ data: { accountId, managedMachineId: randomUUID(), provider: 'boat', resourceTier: 'large_4vcpu_8gb',
        reservedCredits: 1000, includedReservedCredits: 400, fenceToken: randomUUID(), status: 'running', createdAt: now,
        expiresAt: new Date(now.getTime() + 3_600_000) } });
    const live = async () => (await getPlanQuotaSnapshot({ accountId, env: { ...process.env, HAPPIER_PLANS__CONFIG: 'cloud' }, now }))?.live;
    expect(await live()).toMatchObject({ sandboxAvailableMillicredits: 19_000, sandboxIncludedMillicredits: 9_600, sandboxPurchasedMillicredits: 10_000 });
    const balance = await inTx(async tx => {
        await adjustPrepaidCreditsInTx(tx, { meter: 'sandbox_credits', accountId, key: randomUUID(), amount: 5000 });
        return await readPrepaidBalanceInTx(tx, { meter: 'sandbox_credits', accountId });
    });
    expect(balance).toBe(15_000);
    expect(await live()).toMatchObject({ sandboxIncludedMillicredits: 9_600, sandboxPurchasedMillicredits: balance });
});

it('expires only unspent prepaid lots after their own purchase anniversaries', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await db.voicePackCreditEntry.createMany({ data: [
        { key: randomUUID(), accountId: account.id, seconds: 100, createdAt: new Date('2026-01-01T00:00:00Z') },
        { key: randomUUID(), accountId: account.id, seconds: 80, createdAt: new Date('2027-01-10T00:00:00Z') },
        { key: randomUUID(), accountId: account.id, seconds: -40, createdAt: new Date('2027-01-11T00:00:00Z') },
    ] });
    await db.sandboxCreditEntry.createMany({ data: [
        { key: randomUUID(), accountId: account.id, kind: 'purchased', bucket: 'purchased', credits: 100,
            createdAt: new Date('2026-01-01T00:00:00Z') },
        { key: randomUUID(), accountId: account.id, kind: 'purchased', bucket: 'purchased', credits: 80,
            createdAt: new Date('2027-01-10T00:00:00Z') },
        { key: randomUUID(), accountId: account.id, kind: 'adjustment', bucket: 'purchased', credits: -40,
            createdAt: new Date('2027-01-11T00:00:00Z') },
    ] });
    const read = async (now: string) => await inTx(async tx => ({
        voice: await readPrepaidBalanceInTx(tx, { meter: 'voice_seconds', accountId: account.id }, new Date(now)),
        sandbox: await readPrepaidBalanceInTx(tx, { meter: 'sandbox_credits', accountId: account.id }, new Date(now)),
    }));
    expect(await read('2027-12-06T23:59:59Z')).toEqual({ voice: 140, sandbox: 140 });
    expect(await read('2027-12-07T00:00:00Z')).toEqual({ voice: 80, sandbox: 80 });
    expect(await read('2028-01-10T00:00:00Z')).toEqual({ voice: 0, sandbox: 0 });
});

it('keeps the same paid Voice balance when SQLite returns the ledger in reverse order', async () => {
    const { id: accountId } = await db.account.create({ data: { encryptionMode: 'plain' } });
    const paidAt = new Date(Date.now() - 3_600_000);
    const spentAt = new Date(paidAt.getTime() + 1_000);
    const first = { id: randomUUID(), grantSeconds: 3600, purchasedAt: paidAt, refund: null };
    const second = { ...first, id: `${first.id}-second` };
    await inTx(tx => reconcileVoicePackOrdersInTx(tx, accountId, [first, second]));
    await inTx(tx => recordVoicePackDebitInTx(tx, accountId, randomUUID(), 3600, spentAt));
    await inTx(tx => reconcileVoicePackOrdersInTx(tx, accountId, [{ ...first, refund: 'full' }]));

    const now = new Date();
    const readBalance = () => inReadSnapshot(async tx => {
        await tx.$executeRaw`PRAGMA reverse_unordered_selects = OFF`;
        try {
            const normal = await readPrepaidBalanceInTx(tx, { meter: 'voice_seconds', accountId }, now);
            await tx.$executeRaw`PRAGMA reverse_unordered_selects = ON`;
            const reversed = await readPrepaidBalanceInTx(tx, { meter: 'voice_seconds', accountId }, now);
            return [normal, reversed];
        } finally {
            await tx.$executeRaw`PRAGMA reverse_unordered_selects = OFF`;
        }
    });
    expect(await readBalance()).toEqual([3600, 3600]);
});

it('dates reconciled voice grants from purchase and keeps a late refund on its order', async () => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    await inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id, [
        { id: 'old-order', grantSeconds: 60, purchasedAt: new Date('2027-01-10T00:00:00Z'), refund: null },
        { id: 'new-order', grantSeconds: 90, purchasedAt: new Date('2027-06-01T00:00:00Z'), refund: null },
    ]));
    await inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id, [
        { id: 'old-order', grantSeconds: 60, purchasedAt: new Date('2027-01-10T00:00:00Z'), refund: 'full' },
    ]));
    await db.voicePackCreditEntry.updateMany({ where: { polarOrderId: 'old-order', seconds: -60 },
        data: { createdAt: new Date('2027-06-02T00:00:00Z') } });
    expect(await inTx(tx => readPrepaidBalanceInTx(tx, {
        meter: 'voice_seconds', accountId: account.id }, new Date('2028-01-09T23:59:59Z')))).toBe(90);
    expect(await inTx(tx => readPrepaidBalanceInTx(tx, {
        meter: 'voice_seconds', accountId: account.id }, new Date('2028-06-01T00:00:00Z')))).toBe(0);
});

it.each([false, true])('restores a Voice purchase first seen fully refunded (legacy zero grant: %s)', async (legacy) => {
    const account = await db.account.create({ data: { encryptionMode: 'plain' } });
    const id = randomUUID();
    const purchasedAt = new Date();
    if (legacy) {
        await db.voicePackCreditEntry.create({
            data: { key: `polar:voice-pack:${id}`, accountId: account.id, polarOrderId: id, seconds: 0, createdAt: purchasedAt },
        });
    }
    const reconcile = (refund: 'full' | null) => inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id,
        [{ id, grantSeconds: 60, purchasedAt, refund }]));
    const balance = () => inTx(tx => readPrepaidBalanceInTx(tx, { meter: 'voice_seconds', accountId: account.id }));
    await reconcile('full');
    expect(await balance()).toBe(0);
    await reconcile(null);
    expect(await balance()).toBe(60);
    expect(await reconcile(null)).toEqual({ changed: false });
    expect(await balance()).toBe(60);
});
