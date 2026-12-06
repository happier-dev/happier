import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { adjustPrepaidCreditsInTx, readPrepaidBalanceInTx, reversePrepaidCreditsInTx } from './creditLedgerFacade';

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
