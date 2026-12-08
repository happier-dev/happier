import { afterEach, expect, it, vi } from 'vitest';

const boundary = await vi.hoisted(async () => ({ tx: {} as Record<string, unknown> }));
const transactions = await vi.hoisted(async () => {
    const { createDbTransactionMock, inTxPostgresControlStatementMock } = await import('@/app/api/testkit/dbMocks');
    return createDbTransactionMock(() => ({ ...inTxPostgresControlStatementMock, ...boundary.tx }));
});
vi.mock('@/storage/db', async original => ({
    ...await original<typeof import('@/storage/db')>(),
    db: transactions.wrapDb({}),
}));
vi.mock('@/storage/prisma', async original => ({
    ...await original<typeof import('@/storage/prisma')>(),
    withSqliteReadSnapshot: transactions.readSnapshot,
}));

import { heartbeatAutomationRun } from './automationClaimService';

afterEach(() => vi.unstubAllEnvs());

it('extends an active lease without acquiring Workflow publication locks or running audience scans', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    vi.stubEnv('HAPPY_DB_PROVIDER', 'postgres');
    const accountId = 'owner-1';
    const runId = 'run-1';
    const machineId = 'machine-1';
    const counts = {
        audienceReads: 0,
        rawQueries: 0,
        accountReads: 0,
        runUpdates: 0,
    };
    boundary.tx = {
        $queryRawUnsafe: async () => {
            counts.rawQueries++;
            return [{ id: accountId }];
        },
        account: {
            findUnique: async () => {
                counts.accountReads++;
                return {
                    id: accountId,
                    seq: 1,
                    publicKey: 'ab'.repeat(32),
                    encryptionMode: 'plain',
                    contentPublicKey: null,
                    contentPublicKeySig: null,
                };
            },
        },
        automationRun: {
            findMany: async () => { counts.audienceReads++; return []; },
            updateMany: async () => { counts.runUpdates++; return { count: 1 }; },
        },
        automationTrigger: { findMany: async () => { counts.audienceReads++; return []; } },
        sessionFollowEdge: { findMany: async () => { counts.audienceReads++; return []; } },
        managedMachine: { findMany: async () => { counts.audienceReads++; return []; } },
    };

    const result = await heartbeatAutomationRun({
        accountId,
        runId,
        machineId,
        attempt: 1,
        leaseDurationMs: 30_000,
    });
    console.info('W2_01_HEARTBEAT_COUNTS', counts);
    expect(result.ok).toBe(true);
    expect(result.leaseExpiresAt).toBeInstanceOf(Date);
    expect(counts.audienceReads).toBe(0);
    expect(counts.runUpdates).toBe(1);
    expect(counts.rawQueries + counts.accountReads + counts.runUpdates).toBeLessThanOrEqual(3);
});

it('rejects missing attempt before opening a database transaction', async () => {
    vi.stubEnv('HAPPIER_DB_PROVIDER', 'postgres');
    let touchedDb = false;
    boundary.tx = {
        $queryRawUnsafe: async () => { touchedDb = true; return []; },
        account: { findUnique: async () => { touchedDb = true; return null; } },
        automationRun: { updateMany: async () => { touchedDb = true; return { count: 0 }; } },
    };

    const result = await heartbeatAutomationRun({
        accountId: 'owner-1',
        runId: 'run-1',
        machineId: 'machine-1',
        leaseDurationMs: 30_000,
    });
    expect(result).toEqual({ ok: false, leaseExpiresAt: null });
    expect(touchedDb).toBe(false);
});
