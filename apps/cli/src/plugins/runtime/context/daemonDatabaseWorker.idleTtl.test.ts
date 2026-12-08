import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginDaemonDatabaseContributionV1 } from '@happier-dev/protocol';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createPluginDaemonDatabaseOwner } from './daemonDatabase';

const observedWorkers = vi.hoisted(() => ({
    started: 0,
    live: new Set<import('node:child_process').ChildProcess>(),
}));

vi.mock('@/utils/spawnHappyCLI', async () => {
    const [{ spawn }, { createRequire }, { dirname, join: joinPath }, { pathToFileURL }] = await Promise.all([
        import('node:child_process'),
        import('node:module'),
        import('node:path'),
        import('node:url'),
    ]);
    const require = createRequire(import.meta.url);
    const tsxPackageJson = require.resolve('tsx/package.json');
    const tsxHook = joinPath(dirname(tsxPackageJson), 'dist', 'esm', 'index.mjs');
    const workerEntryUrl = pathToFileURL(
        joinPath(process.cwd(), 'src', 'plugins', 'runtime', 'context', 'daemonDatabaseWorkerEntry.ts'),
    ).href;
    return {
        spawnHappyCLI: vi.fn(() => {
            const child = spawn(process.execPath, [
                '--no-warnings',
                '--no-deprecation',
                '--import',
                tsxHook,
                '--input-type=module',
                '--eval',
                `import(${JSON.stringify(workerEntryUrl)}).then(({ runDaemonDatabaseWorkerChild }) => runDaemonDatabaseWorkerChild())`,
            ], {
                stdio: ['pipe', 'pipe', 'inherit'],
                env: {
                    ...process.env,
                    TSX_TSCONFIG_PATH: joinPath(process.cwd(), 'tsconfig.json'),
                },
            });
            observedWorkers.started += 1;
            observedWorkers.live.add(child);
            child.once('exit', () => observedWorkers.live.delete(child));
            child.once('error', () => {
                if (child.exitCode !== null || child.signalCode !== null) observedWorkers.live.delete(child);
            });
            return child;
        }),
    };
});

const roots: string[] = [];
afterEach(async () => {
    await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const DECLARATION: PluginDaemonDatabaseContributionV1 = {
    id: 'main',
    migrations: [{ version: 1, id: 'init' }],
    incumbentQueryFixtureId: 'check-items',
};

const LIMITS = {
    maximumDatabaseBytes: 1024 * 1024,
    maximumInputBytes: 64 * 1024,
    maximumResultBytes: 64 * 1024,
    maximumResultRows: 100,
    maximumAffectedRows: 100,
    maximumElapsedMs: 10_000,
};

async function waitForLiveWorkers(expected: number, timeoutMs = 5_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (observedWorkers.live.size !== expected && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
    }
}

describe('daemon database worker idle TTL', () => {
    it('reuses a single warm database-worker across back-to-back queries and retires cleanly on idle expiry and close', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-db-worker-idle-ttl-'));
        roots.push(root);
        const paths = resolvePluginStorePaths({ happyHomeDir: root });
        const controller = new AbortController();
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.idle-test',
            paths,
            signal: controller.signal,
            isOccurrenceCurrent: () => true,
            limits: LIMITS,
            declarations: [DECLARATION],
            workerIdleTimeoutMs: 150,
        });
        try {
            const db = await owner.storage.database('main', {
                migrations: [{
                    version: 1,
                    id: 'init',
                    up: async tx => {
                        await tx.execute('CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)');
                    },
                }],
                incumbentQueryFixture: {
                    id: 'check-items',
                    run: async tx => {
                        await tx.query('SELECT id FROM items LIMIT 1');
                    },
                },
            });
            // Startup preparation drains its worker immediately so idle databases consume 0 workers.
            expect(observedWorkers.live.size).toBe(0);
            const spawnsAfterOpen = observedWorkers.started;

            // Burst of 10 sequential operations (5 writes + 5 reads) must reuse ONE warm worker.
            for (let i = 0; i < 5; i += 1) {
                await db.execute('INSERT INTO items (label) VALUES (?)', [`row-${i}`]);
                const rows = await db.query<{ count: number }>('SELECT COUNT(*) AS count FROM items');
                expect(rows[0]?.count).toBe(i + 1);
            }
            expect(observedWorkers.started - spawnsAfterOpen).toBe(1);
            expect(observedWorkers.live.size).toBe(1);

            // After the configured idle TTL expires, the worker terminates cleanly on its own.
            await waitForLiveWorkers(0);
            expect(observedWorkers.live.size).toBe(0);

            // A subsequent query spawns a fresh worker and completes cleanly.
            const rowsAfterIdle = await db.query<{ count: number }>('SELECT COUNT(*) AS count FROM items');
            expect(rowsAfterIdle[0]?.count).toBe(5);
            expect(observedWorkers.started - spawnsAfterOpen).toBe(2);
            expect(observedWorkers.live.size).toBe(1);
        } finally {
            await owner.close();
        }
        expect(observedWorkers.live.size).toBe(0);
    }, 30_000);
});
