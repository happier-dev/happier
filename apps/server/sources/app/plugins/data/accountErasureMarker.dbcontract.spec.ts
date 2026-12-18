import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { finishPendingAccountErasures } from './accountDataErase';
import { startAccountErasureTestProcess } from './accountErasureProcess.testkit';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeEach(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'account-erasure-marker-', initAuth: true });
}, 120_000);

afterEach(async () => {
    vi.restoreAllMocks();
    await harness?.close();
});

it('recovers after the erasing process exits after the purge and before outside cleanup', async () => {
    const accountId = 'erasure-crash-before-outside-cleanup';
    const markerKey = `account-erasure.self.v1:${accountId}`;
    await db.account.create({ data: { id: accountId, encryptionMode: 'plain' } });
    const session = await db.session.create({ data: { accountId, tag: 'crash-fixture', metadata: '{}' } });
    process.env.POLAR_ACCESS_TOKEN = 'polar_oat_erasure_test';
    const child = startAccountErasureTestProcess(`
        globalThis.fetch = async (input) => {
            const url = new URL(input instanceof Request ? input.url : input.toString());
            if (!url.hostname.endsWith('polar.sh') || url.pathname !== '/v1/subscriptions/') {
                throw new Error('Unexpected request in the erasure crash fixture');
            }
            process.send('before-outside-cleanup');
            await new Promise(resolve => process.once('message', resolve));
            return Response.json({ items: [], pagination: { max_page: 1 } });
        };
        await deleteAccountForErasure({ accountId: process.argv[1] });
    `, [accountId]);
    try {
        expect(await child.message).toBe('before-outside-cleanup');
        await expect(db.account.findUnique({ where: { id: accountId } })).resolves.toBeNull();
        await expect(db.session.findUnique({ where: { id: session.id } })).resolves.toBeNull();
        await expect(db.simpleCache.findUnique({ where: { key: markerKey } })).resolves.not.toBeNull();
    } finally {
        await child.terminate();
    }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const address = new URL(input instanceof Request ? input.url : input.toString());
        if (address.pathname !== '/v1/subscriptions/' || init?.method === 'DELETE') {
            throw new Error(`unexpected Polar request: ${address.pathname}`);
        }
        return Response.json({ items: [], pagination: { total_count: 0, max_page: 1 } });
    });
    await finishPendingAccountErasures();
    await expect(db.simpleCache.findUnique({ where: { key: markerKey } })).resolves.toBeNull();
});
