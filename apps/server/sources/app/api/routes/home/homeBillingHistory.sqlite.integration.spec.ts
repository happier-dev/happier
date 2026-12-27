import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createDisabledAuthEmailDelivery } from '@/app/auth/email/authEmailAdapters';
import { recordVerifiedPolarDispute, recordVerifiedPolarRefund } from '@/app/billing/revenueLedger';
import { listHomeBillingHistoryInTx } from '@/app/home/audit/homeBillingHistory';
import { db, getDbProviderFromEnv } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { registerHomeSettingsRoutes } from './homeSettingsRoutes';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'home-billing-history-', initAuth: false, initEncrypt: true });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('pages one Account’s verified movements and billing audit events under the billing read authority', async () => {
    const [owner, person, other] = await Promise.all((['owner', 'member', 'member'] as const).map(homeRole =>
        db.account.create({ data: { publicKey: randomUUID(), homeRole } })));
    const subject = person!.id;
    const at = (day: number) => new Date(Date.UTC(2028, 3, day, 0, 0, 0, 321));
    await db.billingRevenueEntry.createMany({ data: [
        { id: 'charge', accountId: subject, kind: 'order', grossCents: 1599, currency: 'chf', occurredAt: at(1) },
        { id: 'refund', accountId: subject, kind: 'refund', grossCents: -219, currency: 'chf', occurredAt: at(3) },
        { id: 'reversal', accountId: subject, kind: 'refund_reversed', grossCents: 219, currency: 'chf', occurredAt: at(4) },
        { id: 'pending', accountId: subject, kind: 'refund_pending', grossCents: 0, currency: 'chf', occurredAt: at(7) },
        { id: 'other-charge', accountId: other!.id, kind: 'order', grossCents: 9999, currency: 'usd', occurredAt: at(8) },
    ].map(row => ({ ...row, externalId: row.id, provider: 'polar', netCents: row.grossCents })) });
    const order = {
        id: 'disputed-order', status: 'paid', paid: true, net_amount: 2500, currency: 'chf',
        created_at: at(1).toISOString(), metadata: { reference_id: subject }, customer: { external_id: subject },
    };
    const env = { HAPPIER_PLANS__CONFIG: 'cloud' };
    const dispute = (id: string, status: 'lost' | 'won', day: number) => recordVerifiedPolarDispute(order,
        { id, status, order_id: order.id, amount: 300, currency: 'chf', modified_at: at(day).toISOString() }, env);
    const refund = (id: string, day: number) => recordVerifiedPolarRefund(order,
        { id, status: 'succeeded', order_id: order.id, amount: 300, currency: 'chf',
            created_at: at(day).toISOString(), dispute: { id } }, 'refund.created', env);
    await dispute('lost', 'lost', 5);
    await dispute('won-only', 'won', 6);
    await refund('already-covered', 6);
    await dispute('already-covered', 'lost', 7);
    await dispute('covered-later', 'lost', 8);
    await refund('covered-later', 9);
    await db.homeAdministrationEvent.createMany({ data: [
        { id: 'billing-event', action: 'billing.resync', summary: { changed: true }, at: at(3) },
        { id: 'unrelated', action: 'account.role.set', summary: { from: 'member', to: 'admin' }, at: at(9) },
        { id: 'other-audit', action: 'billing.resync', summary: { changed: true }, at: at(3), targetId: other!.id },
    ].map(row => ({ targetId: subject, ...row, actorKind: 'account', actorAccountId: owner!.id, targetKind: 'account' })) });
    const app = createAuthenticatedTestApp();
    registerHomeSettingsRoutes(app, { authEmailDelivery: createDisabledAuthEmailDelivery() });
    const list = (accountId: string, payload: object) => app.inject({
        method: 'POST', url: '/v1/home/audit/list',
        headers: { 'x-test-user-id': accountId }, payload,
    });
    const input = { targetId: subject, billingHistory: true, limit: 1 };
    const expected = [
        { kind: 'movement', id: 'polar:refund:covered-later', at: at(9).getTime(), grossCents: -300, movement: 'refund' },
        { kind: 'movement', id: 'polar:refund:already-covered', at: at(6).getTime(), grossCents: -300, movement: 'refund' },
        { kind: 'movement', id: 'polar:dispute:lost:lost', at: at(5).getTime(), grossCents: -300, currency: 'chf', movement: 'dispute' },
        { kind: 'movement', id: 'reversal', at: at(4).getTime(), grossCents: 219, currency: 'chf', movement: 'reversal' },
        { kind: 'movement', id: 'refund', at: at(3).getTime(), grossCents: -219, currency: 'chf', movement: 'refund' },
        { kind: 'audit', event: { id: 'billing-event', at: at(3).getTime(), action: 'billing.resync' } },
        { kind: 'movement', id: 'polar:order:disputed-order', at: at(1).getTime(), grossCents: 2500, movement: 'charge' },
        { kind: 'movement', id: 'charge', at: at(1).getTime(), grossCents: 1599, currency: 'chf', movement: 'charge' },
    ];
    const assertPage = (result: { billingHistory?: unknown; nextCursor: string | null }, index: number) => {
        expect(result.billingHistory).toMatchObject([expected[index]]);
        if (index === expected.length - 1) expect(result.nextCursor).toBeNull();
        else expect(result.nextCursor).toEqual(expect.any(String));
        return result.nextCursor;
    };
    try {
        let cursor: string | null = null;
        for (let index = 0; index < expected.length; index += 1) {
            const response = await list(owner!.id, { ...input, cursor });
            expect(response.statusCode, response.body).toBe(200);
            cursor = assertPage(response.json(), index);
        }
        expect((await list(subject, input)).statusCode, 'an Account cannot read its own amounts through this endpoint').toBe(403);
        expect((await list(other!.id, input)).statusCode).toBe(403);
        const plain = await list(owner!.id, { targetId: subject });
        expect(plain.statusCode, plain.body).toBe(200);
        expect(plain.json().items.map((item: { id: string }) => item.id)).toEqual(['unrelated', 'billing-event']);
        expect(plain.json()).not.toHaveProperty('billingHistory');

        // Exercise the same reader on a pinned connection so the non-UTC setting covers every page.
        const provider = getDbProviderFromEnv(process.env, 'postgres');
        if (provider === 'postgres' || provider === 'mysql') {
            await inReadSnapshot(async tx => {
                let originalTimeZone: string | undefined;
                if (provider === 'postgres') {
                    await tx.$executeRaw`SET LOCAL TIME ZONE 'Asia/Kolkata'`;
                    expect(await tx.$queryRaw`SHOW TimeZone`).toEqual([{ TimeZone: 'Asia/Kolkata' }]);
                } else {
                    const [current] = await tx.$queryRaw<{ timeZone: string }[]>`SELECT @@session.time_zone AS timeZone`;
                    originalTimeZone = current!.timeZone;
                    await tx.$executeRaw`SET time_zone = '+05:30'`;
                }
                try {
                    if (provider === 'mysql') {
                        expect(await tx.$queryRaw`SELECT @@session.time_zone AS timeZone`)
                            .toEqual([{ timeZone: '+05:30' }]);
                    }
                    let cursor: string | null = null;
                    for (let index = 0; index < expected.length; index += 1) {
                        const page = await listHomeBillingHistoryInTx(tx, { targetId: subject, limit: 1, cursor });
                        if (page.status !== 'ok') throw new Error(`History cursor was rejected on page ${index + 1}`);
                        cursor = assertPage(page.result, index);
                    }
                } finally {
                    if (originalTimeZone !== undefined) await tx.$executeRaw`SET time_zone = ${originalTimeZone}`;
                }
            });
        }
    } finally { await app.close(); }
});
