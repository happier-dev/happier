import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fsHooks = vi.hoisted(() => ({
    statDelayMs: 0,
    readFileDelayMs: 0,
    activeFsOps: 0,
    peakConcurrentFsOps: 0,
    activeStats: 0,
    peakConcurrentStats: 0,
    existsSyncCalls: [] as string[],
}));

const eligibilityHooks = vi.hoisted(() => ({
    activeCalls: 0,
    peakConcurrentCalls: 0,
    delayMs: 0,
    decisions: new Map<string, { ok: true } | { ok: false; statusCode: 403 | 503; error: string }>(),
}));

vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return {
        ...actual,
        existsSync: vi.fn((path: Parameters<typeof actual.existsSync>[0]) => {
            fsHooks.existsSyncCalls.push(String(path));
            return actual.existsSync(path);
        }),
    };
});

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...actual,
        stat: vi.fn(async (...args: Parameters<typeof actual.stat>) => {
            if (fsHooks.statDelayMs > 0) {
                fsHooks.activeFsOps += 1;
                fsHooks.activeStats += 1;
                fsHooks.peakConcurrentFsOps = Math.max(fsHooks.peakConcurrentFsOps, fsHooks.activeFsOps);
                fsHooks.peakConcurrentStats = Math.max(fsHooks.peakConcurrentStats, fsHooks.activeStats);
                try {
                    await new Promise((resolve) => setTimeout(resolve, fsHooks.statDelayMs));
                    return await actual.stat(...args);
                } finally {
                    fsHooks.activeFsOps -= 1;
                    fsHooks.activeStats -= 1;
                }
            }
            return actual.stat(...args);
        }),
        readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
            if (fsHooks.readFileDelayMs > 0) {
                fsHooks.activeFsOps += 1;
                fsHooks.peakConcurrentFsOps = Math.max(fsHooks.peakConcurrentFsOps, fsHooks.activeFsOps);
                try {
                    await new Promise((resolve) => setTimeout(resolve, fsHooks.readFileDelayMs));
                    return await actual.readFile(...args);
                } finally {
                    fsHooks.activeFsOps -= 1;
                }
            }
            return actual.readFile(...args);
        }),
    };
});

vi.mock('@/app/auth/enforceLoginEligibility', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/app/auth/enforceLoginEligibility')>();
    return {
        ...actual,
        enforceLoginEligibility: vi.fn(async (input: { accountId: string }) => {
            eligibilityHooks.activeCalls += 1;
            eligibilityHooks.peakConcurrentCalls = Math.max(
                eligibilityHooks.peakConcurrentCalls,
                eligibilityHooks.activeCalls,
            );
            try {
                if (eligibilityHooks.delayMs > 0) {
                    await new Promise((resolve) => setTimeout(resolve, eligibilityHooks.delayMs));
                }
                return eligibilityHooks.decisions.get(input.accountId) ?? { ok: true };
            } finally {
                eligibilityHooks.activeCalls -= 1;
            }
        }),
    };
});

import { createDbTransactionMock, inTxPostgresControlStatementMock } from '../testkit/dbMocks';
import { homeConfigSnapshotPostgresQueryMock } from '@/app/home/settings/homeConfigSnapshot.testkit';
import { createEnvReset } from '../testkit/env';
import { createRouteTestBuilder } from '../testkit/routeTestBuilder';

const accountFindUnique = vi.hoisted(() => vi.fn());
vi.mock('@/storage/db', () => {
    const tables = {
        ...inTxPostgresControlStatementMock,
        ...homeConfigSnapshotPostgresQueryMock,
        account: { findUnique: accountFindUnique },
        homeSettings: { findUnique: async () => null },
        homeGovernancePolicy: { findUnique: async () => null },
    };
    return { db: createDbTransactionMock(() => tables).wrapDb(tables) };
});

vi.mock('@/storage/prisma', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/storage/prisma')>();
    const tables = {
        ...inTxPostgresControlStatementMock,
        ...homeConfigSnapshotPostgresQueryMock,
        homeSettings: { findUnique: async () => null },
        homeGovernancePolicy: { findUnique: async () => null },
    };
    const database = createDbTransactionMock(() => tables);
    return { ...actual, db: database.wrapDb(tables), withSqliteReadSnapshot: database.readSnapshot };
});

import { enableServeUi } from './enableServeUi';
import { bugReportDiagnosticsRoutes } from '../routes/diagnostics/bugReportDiagnosticsRoutes';
import { evictSignInIneligibleSockets } from '@/app/auth/signInPolicyEviction';

const restoreEnv = createEnvReset();

describe('W79 Server serial-to-parallel & async I/O contracts', () => {
    beforeEach(() => {
        fsHooks.statDelayMs = 0;
        fsHooks.readFileDelayMs = 0;
        fsHooks.activeFsOps = 0;
        fsHooks.peakConcurrentFsOps = 0;
        fsHooks.activeStats = 0;
        fsHooks.peakConcurrentStats = 0;
        fsHooks.existsSyncCalls.length = 0;
        eligibilityHooks.activeCalls = 0;
        eligibilityHooks.peakConcurrentCalls = 0;
        eligibilityHooks.delayMs = 0;
        eligibilityHooks.decisions.clear();
        accountFindUnique.mockResolvedValue({ status: 'active' });
    });

    afterEach(() => {
        restoreEnv();
    });

    it('T1 enableServeUi: overlaps original stat, precompressed sidecar stats, and HTML read in parallel', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'w79-serve-ui-'));
        const app = Fastify();
        try {
            await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>');
            await writeFile(join(dir, 'app.js'), 'console.log("ok");');
            await writeFile(join(dir, 'app.js.gz'), Buffer.from('fake-gzip-bytes'));
            await writeFile(join(dir, 'page.html'), '<!doctype html><html><head></head><body>page</body></html>');
            enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
            await app.ready();

            fsHooks.statDelayMs = 25;
            fsHooks.readFileDelayMs = 25;

            const jsRes = await app.inject({
                method: 'GET',
                url: '/app.js',
                headers: { 'accept-encoding': 'br, gzip' },
            });
            expect(jsRes.statusCode).toBe(200);
            expect(jsRes.headers['content-encoding']).toBe('gzip');
            // Concurrent stat(app.js) + stat(app.js.br) + stat(app.js.gz) => peak === 3
            expect(fsHooks.peakConcurrentStats).toBeGreaterThanOrEqual(3);

            // Reset counters and test HTML overlap (stat original + stat sidecars + readFile html)
            fsHooks.activeFsOps = 0;
            fsHooks.peakConcurrentFsOps = 0;
            fsHooks.activeStats = 0;
            fsHooks.peakConcurrentStats = 0;

            const htmlRes = await app.inject({
                method: 'GET',
                url: '/page.html',
                headers: { 'accept-encoding': 'br, gzip' },
            });
            expect(htmlRes.statusCode).toBe(200);
            expect(htmlRes.body).toContain('<body>page</body>');
            expect(fsHooks.peakConcurrentFsOps).toBeGreaterThanOrEqual(4);
        } finally {
            await app.close().catch(() => {});
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('T2 bugReportDiagnosticsRoutes: reads server log without blocking existsSync on the event loop', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'w79-bug-diag-'));
        const logPath = join(dir, 'server.log');
        try {
            await writeFile(logPath, 'line-1\nline-2\n', 'utf8');
            restoreEnv({
                HAPPIER_DB_PROVIDER: 'postgres',
                HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ENABLED: '1',
                HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ACCESS_MODE: 'authenticated',
                HAPPIER_BUG_REPORTS_SERVER_LOG_PATH: logPath,
            });
            const route = await createRouteTestBuilder({
                method: 'GET',
                path: '/v1/diagnostics/bug-report-snapshot',
                defaultRequest: { query: {}, userId: 'user-1' },
                registerRoutes(app) {
                    bugReportDiagnosticsRoutes(app as any);
                },
            });

            fsHooks.existsSyncCalls.length = 0;
            const { response } = await route.invoke();
            expect((response as any).logs.tail).toContain('line-2');
            expect(fsHooks.existsSyncCalls.filter((p) => p === logPath)).toHaveLength(0);

            // Also verify missing log file returns empty tail without existsSync
            const missingPath = join(dir, 'missing.log');
            restoreEnv({
                HAPPIER_DB_PROVIDER: 'postgres',
                HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ENABLED: '1',
                HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ACCESS_MODE: 'authenticated',
                HAPPIER_BUG_REPORTS_SERVER_LOG_PATH: missingPath,
            });
            fsHooks.existsSyncCalls.length = 0;
            const missingRes = await route.invoke();
            expect((missingRes.response as any).logs.tail).toBe('');
            expect(fsHooks.existsSyncCalls.filter((p) => p === missingPath)).toHaveLength(0);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('T4 signInPolicyEviction: evaluates per-account login eligibility in parallel across connected sockets', async () => {
        eligibilityHooks.delayMs = 25;
        const disconnected: string[] = [];
        const sockets = Array.from({ length: 6 }, (_, index) => {
            const accountId = `acct-${index}`;
            if (index % 3 === 0) {
                eligibilityHooks.decisions.set(accountId, { ok: false, statusCode: 403, error: 'denied' });
            } else if (index % 3 === 1) {
                eligibilityHooks.decisions.set(accountId, { ok: true });
            } else {
                eligibilityHooks.decisions.set(accountId, { ok: false, statusCode: 503, error: 'unavailable' });
            }
            return {
                data: { userId: accountId },
                disconnect: () => { disconnected.push(accountId); },
            };
        });

        await evictSignInIneligibleSockets(sockets);

        expect(eligibilityHooks.peakConcurrentCalls).toBe(6);
        expect(disconnected.sort()).toEqual(['acct-0', 'acct-3']);
    });
});
