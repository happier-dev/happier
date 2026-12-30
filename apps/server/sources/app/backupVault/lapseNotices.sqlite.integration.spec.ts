import { Expo } from 'expo-server-sdk';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import type { AuthEmailDelivery } from '@/app/auth/email/authEmailDelivery';
import type { PolarClient } from '@/app/billing/polarClient';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { deliverDueBackupVaultLapseNotices } from './lapseNotices';
import { backupVaultLapseKey } from './lapseWindow';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'vault-lapse-notices-', initAuth: false, initEncrypt: true, initFiles: false,
    });
});
afterAll(async () => { await harness?.close(); });

it('batches settled no-address notices and reopens them for newly verified mail without polling Polar again', async () => {
    const now = new Date();
    const lapsedAt = now.toISOString();
    const accounts = await Promise.all(['vault-lapse-one', 'vault-lapse-two'].map(id =>
        db.account.create({ data: { id, encryptionMode: 'plain' } })));
    const lapses = accounts.map(({ id: accountId }) => ({ accountId, lapsedAt }));
    await db.simpleCache.createMany({
        data: lapses.map(({ accountId }) => ({ key: backupVaultLapseKey(accountId), value: lapsedAt })),
    });
    const listOrdersForRef = vi.fn<PolarClient['listOrdersForRef']>(async () => []);
    const deliver = vi.fn<AuthEmailDelivery['deliver']>(async () => ({ status: 'sent' }));
    const input = {
        lapses, now, env: process.env, polar: { listOrdersForRef },
        mailDelivery: { isReady: async () => true, deliver },
    };
    await deliverDueBackupVaultLapseNotices(input);
    const requests: string[] = [];
    const stop = observeSqliteRequests({ before: ({ model, action, rawSql }) => {
        if (model === 'SimpleCache' && action === 'findUnique') requests.push('lapse');
        if (model === 'AccountEmail' || rawSql?.includes('"AccountEmail"')) requests.push('mailbox');
    } });
    try {
        await deliverDueBackupVaultLapseNotices(input);
    } finally { stop(); }

    expect(listOrdersForRef).toHaveBeenCalledTimes(2);
    expect(deliver).not.toHaveBeenCalled();
    await db.accountEmail.create({ data: {
        accountId: accounts[0].id, address: 'new@example.test', normalizedEmail: 'new@example.test',
    } });
    await deliverDueBackupVaultLapseNotices(input);
    await deliverDueBackupVaultLapseNotices(input);
    expect(listOrdersForRef).toHaveBeenCalledTimes(2);
    expect(deliver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        phase: 'read_only', to: { address: 'new@example.test', normalizedEmail: 'new@example.test' },
    }));
    expect(requests).toEqual(['mailbox']);
});

it.each(['DeviceNotRegistered', 'MessageRateExceeded'] as const)(
    'only repeats a Vault push after a retryable Expo ticket (%s)',
    async (error) => {
        const accountId = `vault-push-${error}`;
        const now = new Date();
        const lapsedAt = now.toISOString();
        const healthy = `ExponentPushToken[${accountId}-healthy]`;
        const declined = `ExponentPushToken[${accountId}-declined]`;
        await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
        await db.simpleCache.create({ data: { key: backupVaultLapseKey(accountId), value: lapsedAt } });
        await db.accountPushToken.createMany({
            data: [healthy, declined].map(token => ({ accountId, token })),
        });
        const push = vi.spyOn(Expo.prototype, 'sendPushNotificationsAsync')
            .mockImplementation(async messages => messages.map(({ to }) => to === declined
                ? { status: 'error', message: error, details: { error } }
                : { status: 'ok', id: 'ticket' }));
        try {
            const input = {
                lapses: [{ accountId, lapsedAt }], now, env: process.env,
                polar: { listOrdersForRef: async () => [] },
            };
            await deliverDueBackupVaultLapseNotices(input);
            expect(push.mock.calls.flatMap(([messages]) => messages.map(({ to }) => to))).toEqual(
                expect.arrayContaining([healthy, declined]),
            );
            expect(await db.accountPushToken.count({ where: { accountId, token: declined } }))
                .toBe(error === 'DeviceNotRegistered' ? 0 : 1);
            push.mockClear();
            await deliverDueBackupVaultLapseNotices(input);
            expect(push.mock.calls.flatMap(([messages]) => messages.map(({ to }) => to)).sort())
                .toEqual(error === 'DeviceNotRegistered' ? [] : [healthy, declined].sort());
        } finally {
            push.mockRestore();
        }
    },
);
