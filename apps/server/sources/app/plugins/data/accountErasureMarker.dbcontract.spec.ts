import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { eraseRetainedAccountContentInTx } from '@/app/account/erasure/eraseRetainedAccountContent';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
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

it('clears retained setup and rewrites distinct admissions as JSON on the active database', async () => {
    const accountId = 'erasure-retained-admissions';
    await db.account.create({ data: {
        id: accountId, encryptionMode: 'plain', status: 'disabled', plainBrokerSigningPublicKey: Uint8Array.of(1, 2, 3),
    } });
    const admittedInputs = [
        { v: 1, homeCreation: { errorCode: 'first', agentStart: { prompt: 'private first' } } },
        { v: 1, homeCreation: { errorCode: 'second', agentStart: { prompt: 'private second' } } },
        { v: 1 },
    ];
    const fixtures = admittedInputs.map((admittedInput, index) => ({
        id: `retained-admission-${index}`, custodianAccountId: accountId, homeId: 'hosted-erasure-test',
        admittedActionRequestId: `retained-admission-request-${index}`, admittedInput,
        launch: {}, machineSetup: { setup: 'private setup' },
        ...(index < 2 ? { reviewedFacts: { setup: { scripts: [{ body: 'echo retained setup' }] },
            ...(index === 0 ? { name: 'Retained machine' } : {}) } } : {}),
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: true, allocation: 'bound' as const,
    }));
    await db.managedMachine.createMany({ data: fixtures });
    await inTx(async tx => {
        const retained = await tx.managedMachine.findMany({ where: { custodianAccountId: accountId } });
        await eraseRetainedAccountContentInTx(tx, accountId, retained);
    });
    await expect(db.account.findUniqueOrThrow({ where: { id: accountId }, select: { plainBrokerSigningPublicKey: true } }))
        .resolves.toEqual({ plainBrokerSigningPublicKey: null });
    const rows = await db.managedMachine.findMany({
        where: { custodianAccountId: accountId },
        orderBy: { id: 'asc' },
        select: { admittedInput: true, machineSetup: true, reviewedFacts: true },
    });
    expect(rows).toEqual([
        { admittedInput: { v: 1, homeCreation: { errorCode: 'first' } }, machineSetup: null, reviewedFacts: { name: 'Retained machine' } },
        { admittedInput: { v: 1, homeCreation: { errorCode: 'second' } }, machineSetup: null, reviewedFacts: null },
        { admittedInput: { v: 1 }, machineSetup: null, reviewedFacts: null },
    ]);
});
