import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { measureExternalActionResultResponseEnvelopeUtf8BytesV1 } from '@happier-dev/protocol/actions/externalActionLimits';
import { WorkflowRunListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { db, getDbProviderFromEnv, initDbMysql, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';

let harness: LightSqliteHarness | undefined;
let connected = false;
beforeAll(async () => {
    const provider = getDbProviderFromEnv(process.env, 'sqlite');
    if (provider === 'sqlite') {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'workflow-repository-history-', initAuth: true, initEncrypt: true });
        return;
    }
    const disposableUrl = provider === 'mysql' ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
    if (!disposableUrl || process.env.DATABASE_URL !== disposableUrl) throw new Error('Use the disposable provider DB-contract harness');
    if (provider === 'mysql') await initDbMysql();
    else initDbPostgres();
    await db.$connect();
    connected = true;
}, 180_000);
afterAll(async () => {
    if (harness) await harness.close();
    if (connected) await shutdownDbClient();
});

it.each(['plain', 'e2ee'] as const)('pages exact repository Run history in the requested Account (%s)', async encryptionMode => {
    const [owner, other] = await Promise.all([0, 1].map(() => db.account.create({
        data: { encryptionMode, ...(encryptionMode === 'e2ee' ? createSignedAccountContentBinding() : {}) },
    })));
    const app = createAuthenticatedTestApp();
    registerWorkflowRunStorageRoutes(app);
    const keys = Array.from({ length: 20 }, (_, i) => i.toString(16).padStart(64, '0'));
    const [firstKey, secondKey, ...extraKeys] = keys as [string, string, ...string[]];
    const now = new Date();
    const older = new Date(now.getTime() - 1_000);
    const run = (accountId: string, key: string, createdAt: Date) => ({
        accountId, linkedAccountId: accountId, id: randomUUID(), originKind: 'direct' as const, causeKind: null,
        repositoryWorkflowLookupKey: key, createdAt, scheduledAt: createdAt, dueAt: createdAt, finishedAt: createdAt,
        state: 'failed' as const, workflowCustodyState: 'settled' as const,
        workflowAcceptedSnapshotEnvelope: encryptionMode === 'plain' ? '{"t":"plain","v":{}}' : '{"t":"encrypted","c":"sealed"}',
    });
    const first = { ...run(owner.id, firstKey, now), id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' };
    const second = { ...run(owner.id, secondKey, now), id: '00000000-0000-4000-8000-000000000000', state: 'succeeded' as const };
    const previous = run(owner.id, firstKey, older);
    const foreign = run(other.id, secondKey, now);
    const running = { ...run(owner.id, firstKey, now), state: 'running' as const,
        workflowCustodyState: 'pending' as const, finishedAt: null };
    const foreignRunning = { ...running, id: randomUUID(), accountId: other.id };
    const foreignOnly = run(other.id, extraKeys[0]!, now);
    const list = (accountId: string, selection: Record<string, unknown>, pageByteLimit = 65536) => app.inject({
        method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, headers: { 'x-test-user-id': accountId },
        payload: { operation: 'list', request: { projection: 'membership', ...selection }, pageByteLimit },
    });
    async function read(accountId: string, selection: Record<string, unknown>, pageByteLimit?: number) {
        const response = await list(accountId, selection, pageByteLimit);
        expect(response.statusCode, response.body).toBe(200);
        const rawPage = response.json<Record<string, unknown>>();
        const { projection, runs, repositoryWorkflowLookupKeyByRunId, nextCursor, acceptedEnvelopesByRunId,
            keyCensusByRunId } = rawPage;
        expect(acceptedEnvelopesByRunId).toEqual({});
        expect(keyCensusByRunId).toEqual({});
        const page = WorkflowRunListResultV1Schema.parse({ projection, runs, metadataByRunId: {}, nextCursor });
        return { ...page, ...(repositoryWorkflowLookupKeyByRunId === undefined ? {} : { repositoryWorkflowLookupKeyByRunId }),
            pageBytes: measureExternalActionResultResponseEnvelopeUtf8BytesV1(rawPage) };
    }
    try {
        await db.automationRun.createMany({ data: [
            first, second, previous, foreign, foreignOnly,
            ...extraKeys.slice(1).map(key => run(owner.id, key, older)),
            { ...run(owner.id, firstKey, now), state: 'cancelled' },
            running, foreignRunning,
        ] });
        const control = await read(owner.id, { runIds: [first.id, second.id] });
        expect(control.runs.map(row => row.id)).toEqual([first.id, second.id]);
        expect(control).not.toHaveProperty('repositoryWorkflowLookupKeyByRunId');

        const going = await read(owner.id, { repositoryWorkflowLookupKeys: [firstKey, secondKey], states: ['running'] });
        expect(going.runs.map(row => row.id)).toEqual([running.id]);
        expect(going).toMatchObject({ repositoryWorkflowLookupKeyByRunId: { [running.id]: firstKey } });

        const selection = { repositoryWorkflowLookupKeys: [firstKey, secondKey], states: ['succeeded', 'failed'], limit: 2 };
        const measure = async (repositoryWorkflowLookupKeys: string[]) => {
            let reads = 0;
            const stop = observePrismaRequests(db, { before: () => { reads++; } });
            try { return { page: await read(owner.id, { ...selection, repositoryWorkflowLookupKeys }), reads }; }
            finally { stop(); }
        };
        const small = await measure([firstKey, secondKey]);
        const large = await measure(keys);
        expect(small.page.runs.map(row => row.id)).toEqual([first.id, second.id]);
        expect(small.page).toMatchObject({ repositoryWorkflowLookupKeyByRunId: { [first.id]: firstKey, [second.id]: secondKey },
            nextCursor: expect.any(String) });
        expect(large.page.runs).toEqual(small.page.runs);
        expect(small.reads).toBeGreaterThan(0);
        expect(large.reads).toBe(small.reads);

        const tightLimit = small.page.pageBytes - 1;
        const shortened = await read(owner.id, selection, tightLimit);
        expect(shortened).toMatchObject({ runs: [expect.objectContaining({ id: first.id })],
            repositoryWorkflowLookupKeyByRunId: { [first.id]: firstKey }, nextCursor: expect.any(String) });
        expect(shortened.pageBytes).toBeLessThanOrEqual(tightLimit);
        const resumed = await read(owner.id, { ...selection, cursor: shortened.nextCursor });
        expect(resumed.runs.map(row => row.id)).toEqual([second.id, previous.id]);

        const prior = await read(owner.id, { ...selection, repositoryWorkflowLookupKeys: [secondKey, firstKey], cursor: small.page.nextCursor });
        expect(prior.runs.map(row => row.id)).toEqual([previous.id]);
        expect(prior).toMatchObject({ repositoryWorkflowLookupKeyByRunId: { [previous.id]: firstKey } });
        expect(prior.nextCursor).toBeUndefined();
        const wrongScope = await list(owner.id, { ...selection, repositoryWorkflowLookupKeys: [firstKey], cursor: small.page.nextCursor });
        expect(wrongScope.statusCode).toBe(422);
        expect(wrongScope.json()).toMatchObject({ error: 'invalid_input' });

        const otherPage = await read(other.id, selection);
        expect(otherPage.runs.map(row => row.id)).toEqual([foreign.id]);
        expect(otherPage).toMatchObject({ repositoryWorkflowLookupKeyByRunId: { [foreign.id]: secondKey } });
        expect(await read(owner.id, { ...selection, repositoryWorkflowLookupKeys: [extraKeys[0]!] }))
            .toMatchObject({ runs: [], repositoryWorkflowLookupKeyByRunId: {} });
        expect(await read(owner.id, { ...selection, repositoryWorkflowLookupKeys: [] }))
            .toMatchObject({ runs: [], repositoryWorkflowLookupKeyByRunId: {} });
    } finally {
        await app.close();
        const accountIds = [owner.id, other.id];
        await db.automationRun.deleteMany({ where: { accountId: { in: accountIds } } });
        await db.account.deleteMany({ where: { id: { in: accountIds } } });
    }
});
