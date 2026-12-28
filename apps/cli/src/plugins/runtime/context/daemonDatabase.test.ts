import { Session } from 'node:inspector';
import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest/ingest';
import type { DaemonDatabaseMigrationReadTransaction, DaemonDatabaseMigrationTransaction } from '@happier-dev/plugin-sdk/storage';

import { openSqliteDatabaseSync } from '@/daemon/persistence/sqliteSync';
import { resolvePluginStorePaths } from '@/plugins/store/paths';

import {
    createPluginDaemonDatabaseOwner,
    createStablePluginDaemonDatabaseHost,
} from './daemonDatabase';
import { createMachinePluginDaemonDatabaseLimitsPolicy } from './daemonDatabaseLimitsPolicy';
import {
    createDaemonDatabaseWorkerClient,
    type DaemonDatabaseWorkerAllRequestOptions,
} from './daemonDatabaseWorker';
import { createStablePluginStorageService } from './storage';
import { createLogRetentionOwner } from '@/utils/logs/logRetention';

const observedWorkerResponses = vi.hoisted((): unknown[] => []);
const observedWorkers = vi.hoisted(() => ({
    started: 0,
    live: new Set<import('node:child_process').ChildProcess>(),
}));

vi.mock('@/utils/spawnHappyCLI', async () => {
    const [{ spawn }, { createRequire }, { dirname, join }, { pathToFileURL }] = await Promise.all([
        import('node:child_process'),
        import('node:module'),
        import('node:path'),
        import('node:url'),
    ]);
    const require = createRequire(import.meta.url);
    const tsxPackageJson = require.resolve('tsx/package.json');
    const tsxHook = join(dirname(tsxPackageJson), 'dist', 'esm', 'index.mjs');
    const workerEntryUrl = pathToFileURL(
        join(process.cwd(), 'src', 'plugins', 'runtime', 'context', 'daemonDatabaseWorkerEntry.ts'),
    ).href;
    return {
        // The production client uses the binary-safe Happier CLI child. This test
        // substitutes only that external launch boundary with the same real SQLite
        // worker entry under TSX, because the unit harness intentionally lacks the
        // full generated bundled-plugin dist closure needed by CLI index.ts.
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
                    TSX_TSCONFIG_PATH: join(process.cwd(), 'tsconfig.json'),
                },
            });
            observedWorkers.started += 1;
            observedWorkers.live.add(child);
            child.once('exit', () => observedWorkers.live.delete(child));
            child.once('error', () => {
                if (child.pid === undefined) observedWorkers.live.delete(child);
            });
            let buffered = '';
            child.stdout?.on('data', (chunk: Buffer) => {
                buffered += chunk.toString('utf8');
                while (true) {
                    const newline = buffered.indexOf('\n');
                    if (newline < 0) return;
                    const line = buffered.slice(0, newline);
                    buffered = buffered.slice(newline + 1);
                    if (!line.trim()) continue;
                    try {
                        observedWorkerResponses.push(JSON.parse(line) as unknown);
                    } catch {
                        // The production client owns protocol validation; this
                        // boundary probe only records complete JSON frames.
                    }
                }
            });
            return child;
        }),
    };
});

async function makeHappyHome(): Promise<string> {
    return await mkdtemp(join(tmpdir(), 'happier-plugin-daemon-database-'));
}

function observedRowsResponseCount(): number {
    return observedWorkerResponses.filter((value) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
        const response = value as Readonly<{ ok?: unknown; result?: unknown }>;
        if (response.ok !== true || !response.result || typeof response.result !== 'object' || Array.isArray(response.result)) {
            return false;
        }
        return (response.result as Readonly<{ kind?: unknown }>).kind === 'rows';
    }).length;
}

// These scenarios issue a series of separate transactions, each launching
// a real source-mode child. Keep the harness budget separate from SQL limits.
const sequentialWorkerTestTimeoutMs = 120_000;

describe('plugin daemon database owner', () => {
    it('registers cold databases without workers and preserves the first-use storage error', async () => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const limits = { maximumDatabaseBytes: 1_048_576, maximumInputBytes: 16_384,
            maximumResultBytes: 16_384, maximumResultRows: 100,
            maximumAffectedRows: 1_000, maximumElapsedMs: 5_000 } as const;
        const openHost = () => createStablePluginDaemonDatabaseHost({ paths, daemonDatabaseLimits: {
            protocolMaximumDatabaseBytes: limits.maximumDatabaseBytes, resolvePluginLimits: () => limits,
        } });
        let host = openHost();
        const definition = { migrations: [{ version: 1, id: 'events', up: async (tx: DaemonDatabaseMigrationTransaction) => {
            await tx.execute('CREATE TABLE events (value INTEGER)');
        } }], incumbentQueryFixture: { id: 'events', run: async (tx: DaemonDatabaseMigrationReadTransaction) => {
            await tx.query('SELECT value FROM events');
        } } };
        const input = { pluginId: 'acme.capture', occurrenceId: 'cold', signal: new AbortController().signal,
            isOccurrenceCurrent: () => true, deferStorageOpen: true,
            declarations: ['healthy', 'damaged'].map(id => ({ id, migrations: [{ version: 1, id: 'events' }], incumbentQueryFixtureId: 'events' })),
            runtime: { healthy: definition, damaged: definition } };
        try {
            const before = observedWorkers.started;
            await host.prepare(input);
            expect(observedWorkers.started - before).toBe(0);
            expect(host.readCapability(input.pluginId)).toMatchObject({ status: 'available' });
            const directory = join(paths.storageDir, input.pluginId, 'databases');
            await mkdir(directory, { recursive: true });
            await writeFile(join(directory, 'damaged.sqlite'), 'invalid sqlite bytes');
            const service = host.bind(input);
            await expect(service.database('damaged', definition)).rejects.toMatchObject({
                code: 'daemon_database_unavailable',
                data: { failureCause: { phase: 'plugin.daemon_database_open', errorCode: 'ERR_SQLITE_ERROR' } },
            });
            const database = await service.database('healthy', definition);
            expect(await database.query('SELECT value FROM events')).toEqual([]);
            expect(observedWorkers.started - before).toBeGreaterThan(0);
            await host.close();
            host = openHost();
            const beforeReplacement = observedWorkers.started;
            await host.prepare(input);
            await host.quiesce([input.pluginId]);
            expect(host.readPreparedContracts(input.pluginId)).toContainEqual({
                id: 'healthy', incumbentQueryFixtureId: 'events', incumbentQueryFixture: definition.incumbentQueryFixture,
            });
            expect(observedWorkers.started - beforeReplacement).toBe(0);
        } finally {
            await host.close();
            await rm(home, { recursive: true, force: true });
        }
    }, sequentialWorkerTestTimeoutMs);

    it('allows growth with free bytes and refuses growth on a full disk', async () => {
        const { createMachinePluginDaemonDatabaseLimitsPolicy } = await import('./daemonDatabaseLimitsPolicy');
        const home = await makeHappyHome();
        let reads = 0;
        let freeBytes = 16 * 1024 * 1024;
        const expectedBudget = freeBytes;
        const policy = createMachinePluginDaemonDatabaseLimitsPolicy({
            readCapacity: async path => { reads++; return { status: 'known', path, freeBytes, observedAt: 0 }; },
        });
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const definition = { migrations: [{ version: 1, id: 'create', up: async (tx: DaemonDatabaseMigrationTransaction) => {
            await tx.execute('CREATE TABLE events (at INTEGER, body BLOB)');
            await tx.execute('CREATE TABLE samples (value INTEGER)');
            await tx.execute('INSERT INTO samples SELECT 1 FROM json_each(?)', [JSON.stringify(Array(100).fill(1))]);
        } }], incumbentQueryFixture: { id: 'events', run: async (tx: DaemonDatabaseMigrationReadTransaction) => { await tx.query('SELECT at FROM events LIMIT 1'); } } };
        const input = { pluginId: 'acme.capture', occurrenceId: 'allocation', signal: new AbortController().signal, isOccurrenceCurrent: () => true,
            declarations: [{ id: 'main', migrations: [{ version: 1, id: 'create' }], incumbentQueryFixtureId: 'events', retention: [{ table: 'events', timeColumn: 'at' }] }], runtime: { main: definition } };
        let host = createStablePluginDaemonDatabaseHost({ paths, daemonDatabaseLimits: policy });
        try {
            const directory = join(paths.storageDir, input.pluginId, 'databases');
            await mkdir(directory, { recursive: true });
            await writeFile(join(directory, 'main.sqlite'), '');
            await host.prepare(input);
            expect(host.readCapability(input.pluginId)).toMatchObject({ status: 'available', protocolMaximumDatabaseBytes: expectedBudget, limits: { maximumDatabaseBytes: expectedBudget } });
            const database = await host.bind(input).database('main', definition);
            const readsBeforeWrites = reads;
            await database.execute('INSERT INTO events VALUES (0, zeroblob(1048576))');
            freeBytes = 0;
            await expect(database.execute('INSERT INTO events VALUES (1, zeroblob(16777216))')).rejects.toMatchObject({ code: 'daemon_database_quota_exceeded', message: expect.stringContaining('database volume') });
            expect(await database.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 1 }]);
            expect(reads - readsBeforeWrites).toBe(2);
            const readsBeforeNonGrowingWrites = reads;
            const repliesBeforeNonGrowingWrites = observedWorkerResponses.length;
            for (let batch = 0; batch < 10; batch++) {
                await database.transaction(tx => tx.execute('UPDATE samples SET value = value + 1'));
            }
            const controlReplies = observedWorkerResponses.slice(repliesBeforeNonGrowingWrites)
                .filter(response => (response as { result?: { kind: string } }).result?.kind === 'void');
            expect(await database.query('SELECT COUNT(*) AS count FROM samples WHERE value = 11')).toEqual([{ count: 100 }]);
            expect.soft(reads - readsBeforeNonGrowingWrites).toBe(0);
            expect.soft(controlReplies).toHaveLength(20); // BEGIN and COMMIT only.
            const readsBeforeReopen = reads;
            await host.close();
            host = createStablePluginDaemonDatabaseHost({ paths, daemonDatabaseLimits: policy });
            await host.prepare(input);
            const reopened = await host.bind(input).database('main', definition);
            await expect(reopened.execute('INSERT INTO events VALUES (1, zeroblob(1048576))')).rejects.toMatchObject({ code: 'daemon_database_quota_exceeded', message: expect.stringContaining('database volume') });
            await reopened.execute('DELETE FROM events');
            expect(await reopened.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 0 }]);
            expect(reads - readsBeforeReopen).toBe(2);
        } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
    });

    it('projects storage policy unavailable for an opted-in store with unknown capacity', async () => {
        const { createMachinePluginDaemonDatabaseLimitsPolicy } = await import('./daemonDatabaseLimitsPolicy');
        const home = await makeHappyHome();
        const host = createStablePluginDaemonDatabaseHost({ paths: resolvePluginStorePaths({ happyHomeDir: home }), daemonDatabaseLimits: createMachinePluginDaemonDatabaseLimitsPolicy({
            readCapacity: async path => ({ status: 'unknown', path, reason: 'ENOTSUP' }),
        }) });
        try {
            await host.prepare({ pluginId: 'acme.capture', occurrenceId: 'unknown', signal: new AbortController().signal, isOccurrenceCurrent: () => true,
                declarations: [{ id: 'main', migrations: [], incumbentQueryFixtureId: 'events', retention: [{ table: 'events', timeColumn: 'at' }] }], runtime: {} });
            expect(host.readCapability('acme.capture')).toEqual({ status: 'unavailable', code: 'daemon_database_policy_unavailable' });
        } finally { await host.close(); await rm(home, { recursive: true, force: true }); }
    });

    it('publishes committed retention changes only to affected active capture subscribers', async () => {
        const { localCaptureBackground: publisher } = await import('@happier-dev/plugins-telemetry');
        const { DATABASE_CAPTURE_PLUGIN } = await import('@happier-dev/plugins-telemetry/manifest');
        const definition = DATABASE_CAPTURE_PLUGIN.daemonDatabases.capture;
        const parsedManifest = ingestPluginManifestV2(DATABASE_CAPTURE_PLUGIN.manifest);
        if (!parsedManifest.ok) throw new Error('Invalid telemetry retention fixture manifest');
        const home = await makeHappyHome();
        const limits = { maximumDatabaseBytes: 1_048_576, maximumInputBytes: 16_384,
            maximumResultBytes: 16_384, maximumResultRows: 100,
            maximumAffectedRows: 1_000, maximumElapsedMs: 5_000 } as const;
        const host = createStablePluginDaemonDatabaseHost({ paths: resolvePluginStorePaths({ happyHomeDir: home }),
            daemonDatabaseLimits: { protocolMaximumDatabaseBytes: limits.maximumDatabaseBytes, resolvePluginLimits: () => limits } });
        const controller = new AbortController();
        let changed = 0;
        let lastPageChanged = 0;
        let unchanged = 0;
        const publishedReads: Promise<readonly import('@happier-dev/plugin-sdk/storage').DaemonDatabaseRow[]>[] = [];
        let database!: import('@happier-dev/plugin-sdk/storage').DaemonDatabase;
        const unsubscribeChanged = publisher.subscribe(['expired-1'], () => {
            changed += 1;
            publishedReads.push(database.query('SELECT COUNT(*) AS count FROM captureSummaries WHERE worktree = ?', ['expired-1']));
        });
        const unsubscribeLastPage = publisher.subscribe(['expired-999'], () => { lastPageChanged += 1; });
        const unsubscribeUnchanged = publisher.subscribe(['recent'], () => { unchanged += 1; });
        const errors: unknown[] = [];
        try {
            await host.prepare({ pluginId: DATABASE_CAPTURE_PLUGIN.manifest.id, occurrenceId: 'retention',
                signal: controller.signal, isOccurrenceCurrent: () => true, runtime: DATABASE_CAPTURE_PLUGIN.daemonDatabases,
                declarations: parsedManifest.manifest.contributes.daemonDatabases });
            database = await host.bind({ pluginId: DATABASE_CAPTURE_PLUGIN.manifest.id, occurrenceId: 'retention',
                signal: controller.signal, isOccurrenceCurrent: () => true }).database('capture', definition);
            await database.execute("WITH RECURSIVE batch(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM batch WHERE n<1000) INSERT INTO captureSummaries(id,worktree,kind,source,at) SELECT 'event', CASE WHEN n BETWEEN 2 AND 220 THEN 'expired-' || n || '-' || printf('%0200d',n) ELSE 'expired-' || n END, 'span', 'otlp', 0 FROM batch");
            await database.execute("INSERT INTO captureSummaries(id,worktree,kind,source,at) VALUES ('event','expired-1001','span','otlp',0),('event','recent','span','otlp',86400000)");
            const retention = createLogRetentionOwner({ happyHomeDir: home, currentLogPaths: () => [],
                daemonDatabases: host, onError: error => errors.push(error) });
            expect(await retention.run(1, 86399999)).toMatchObject({ pruned: 0 });
            expect(changed).toBe(0);
            expect(unchanged).toBe(0);
            expect(await retention.run(1, 86400000)).toMatchObject({ pruned: 1001, nextDueAtMs: 172800000 });
            expect(errors).toEqual([]);
            expect(changed).toBe(1);
            expect(await Promise.all(publishedReads)).toEqual([[{ count: 0 }]]);
            expect(lastPageChanged).toBe(1);
            expect(unchanged).toBe(0);
            expect(await database.query('SELECT worktree FROM captureSummaries')).toEqual([{ worktree: 'recent' }]);
            expect(await retention.run(1, 86400000)).toMatchObject({ pruned: 0 });
            expect(changed).toBe(1);
            expect(unchanged).toBe(0);
            const analytics = await host.bind({ pluginId: DATABASE_CAPTURE_PLUGIN.manifest.id, occurrenceId: 'retention',
                signal: controller.signal, isOccurrenceCurrent: () => true })
                .database('analytics', DATABASE_CAPTURE_PLUGIN.daemonDatabases.analytics);
            const day = 86_400_000;
            const now = 400 * day;
            await database.execute("INSERT INTO captureSummaries(id,worktree,kind,source,at) VALUES ('event','old','span','otlp',?)", [now - 30 * day]);
            await analytics.execute("INSERT INTO analyticsEvents(partition,id,at,name) VALUES ('environment:p','keep',?,'buy'),('environment:p','expire',?,'buy')",
                [now - 30 * day, now - 366 * day]);
            expect.soft(await host.runRetention(7, now)).toMatchObject({ pruned: 3 });
            expect(await database.query('SELECT id FROM captureSummaries')).toEqual([]);
            expect(await analytics.query('SELECT id FROM analyticsEvents')).toEqual([{ id: 'keep' }]);
        } finally {
            unsubscribeChanged(); unsubscribeLastPage(); unsubscribeUnchanged();
            await host.close(); await rm(home, { recursive: true, force: true });
        }
    }, sequentialWorkerTestTimeoutMs);

    it('stops recording, shortens Machine retention, and reopens the retained Capture store', async () => {
        const { createCaptureBackgroundOwner } = await import('@happier-dev/plugins-telemetry');
        const { DATABASE_CAPTURE_PLUGIN } = await import('@happier-dev/plugins-telemetry/manifest');
        const capture = createCaptureBackgroundOwner();
        const manifest = ingestPluginManifestV2(DATABASE_CAPTURE_PLUGIN.manifest);
        if (!manifest.ok) throw new Error('Invalid telemetry retention fixture manifest');
        const home = await makeHappyHome();
        const limits = { maximumDatabaseBytes: 1_048_576, maximumInputBytes: 16_384, maximumResultBytes: 16_384,
            maximumResultRows: 100, maximumAffectedRows: 1_000, maximumElapsedMs: 5_000 } as const;
        const host = createStablePluginDaemonDatabaseHost({ paths: resolvePluginStorePaths({ happyHomeDir: home }),
            daemonDatabaseLimits: { protocolMaximumDatabaseBytes: limits.maximumDatabaseBytes, resolvePluginLimits: () => limits } });
        const lifetime = new AbortController();
        const binding = { pluginId: DATABASE_CAPTURE_PLUGIN.manifest.id, occurrenceId: 'stop-and-reopen',
            signal: lifetime.signal, isOccurrenceCurrent: () => !lifetime.signal.aborted };
        const day = 86_400_000;
        const now = Date.now();
        const afterShortening = now + 2 * day;
        const ready = Promise.withResolvers<void>();
        const errors: unknown[] = [];
        let running: Promise<void> | undefined;
        try {
            await host.prepare({ ...binding, runtime: { ...DATABASE_CAPTURE_PLUGIN.daemonDatabases, capture: capture.databaseDefinition },
                declarations: manifest.manifest.contributes.daemonDatabases });
            const daemon = host.bind(binding);
            const context = { signal: lifetime.signal, services: { storage: { daemon },
                events: { host: { subscribe() { ready.resolve(); return { dispose() {} }; } } } } };
            running = capture.run(context);
            await Promise.race([ready.promise, running]);

            const selection = { serverId: 'home', machineId: 'computer', projectId: 'shop' };
            const stopped = await capture.acquireLocalCapture({ enabled: true, projectScope: selection, ownerAccountId: 'owner',
                physicalRootIdentity: '/checkout', partition: 'selected', urls: [], signal: lifetime.signal, otlpPort: 0 });
            try {
                const { ingest } = capture.readRuntime()!;
                ingest.recordLoss('selected', 'invalid_telemetry');
                const log = (id: string, worktree: string, at: number, body: string) =>
                    ({ id, worktree, at, kind: 'log' as const, source: 'otlp' as const, detail: { log: { body } } });
                expect(await ingest.exclusive(() => ingest.write([
                    log('old', 'selected', now, 'expired body'),
                    log('fresh', 'selected', afterShortening, 'fresh body'),
                    log('old', 'sibling', afterShortening, 'sibling body'),
                ]))).toMatchObject({ accepted: true });
                expect(await ingest.readCoverage('selected')).toMatchObject({ lostObservations: 1 });
            } finally { await stopped.release(); }

            const retention = createLogRetentionOwner({ happyHomeDir: home, currentLogPaths: () => [],
                daemonDatabases: host, onError: error => errors.push(error) });
            expect(await retention.run(7, afterShortening)).toMatchObject({ pruned: 0 });
            await retention.run(1, afterShortening);
            expect(errors).toEqual([]);

            const reopened = await capture.acquireRuntime(context);
            try {
                const { store, ingest } = reopened.runtime;
                expect(await store.list({ worktree: 'selected', kind: 'log', limit: 10 })).toMatchObject([{ id: 'fresh' }]);
                expect(await store.detail('selected', 'old', { kind: 'log' })).toBeNull();
                expect(await store.detail('selected', 'fresh', { kind: 'log' })).toMatchObject({ log: { body: 'fresh body' } });
                expect(await store.list({ worktree: 'sibling', kind: 'log', limit: 10 })).toMatchObject([{ id: 'old' }]);
                expect(await store.detail('sibling', 'old', { kind: 'log' })).toMatchObject({ log: { body: 'sibling body' } });
                expect(await (await reopened.openStorage()).query(
                    "SELECT worktree, id FROM captureDetails ORDER BY worktree, id")).toEqual([
                    { worktree: 'selected', id: 'fresh' }, { worktree: 'sibling', id: 'old' },
                ]);
                expect(await ingest.readCoverage('selected')).toEqual({ lostObservations: 0, reason: null });
                ingest.recordLoss('selected', 'invalid_telemetry');
                expect(await ingest.exclusive(() => ingest.write([]))).toMatchObject({ accepted: true });
                expect(await store.readCoverage('selected')).toMatchObject({ coverage: { lostObservations: 1 } });
            } finally { await reopened.release(); }
        } finally {
            lifetime.abort();
            try { await running; }
            finally { try { await host.close(); } finally { await rm(home, { recursive: true, force: true }); } }
        }
    }, sequentialWorkerTestTimeoutMs);

    it('expires declared telemetry in bounded chunks only on the existing log-retention pass', async () => {
        const happyHomeDir = await makeHappyHome();
        const limits = {
            maximumDatabaseBytes: 1_048_576, maximumInputBytes: 16_384,
            maximumResultBytes: 16_384, maximumResultRows: 100,
            maximumAffectedRows: 1_000, maximumElapsedMs: 5_000,
        } as const;
        const openHost = () => createStablePluginDaemonDatabaseHost({
            paths: resolvePluginStorePaths({ happyHomeDir }),
            daemonDatabaseLimits: { protocolMaximumDatabaseBytes: limits.maximumDatabaseBytes, resolvePluginLimits: () => limits },
        });
        let host = openHost();
        const runtime = {
            main: {
                migrations: [{ version: 1, id: 'create-observations', up: async (tx: import('@happier-dev/plugin-sdk/storage').DaemonDatabaseMigrationTransaction) => {
                    await tx.execute('CREATE TABLE observations (at INTEGER NOT NULL, value TEXT NOT NULL)');
                    await tx.execute('CREATE TABLE unrelated (value TEXT NOT NULL)');
                    await tx.execute("INSERT INTO unrelated VALUES ('keep')");
                } }],
                incumbentQueryFixture: { id: 'read-observations', run: async () => undefined },
            },
        };
        const controller = new AbortController();
        const errors: unknown[] = [];
        try {
            const input = { pluginId: 'acme.capture', occurrenceId: '1', signal: controller.signal,
                isOccurrenceCurrent: () => true, runtime,
                declarations: [{ id: 'main', migrations: [{ version: 1, id: 'create-observations' }],
                    incumbentQueryFixtureId: 'read-observations', retention: [{ table: 'observations', timeColumn: 'at' }] }],
            };
            await host.prepare(input);
            let database = await host.bind(input).database('main', runtime.main);
            // Cross the owner's 1000 affected-row boundary: one unbounded DELETE rolls back.
            await database.execute("WITH RECURSIVE batch(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM batch WHERE n < 1000) INSERT INTO observations SELECT 0, 'old' FROM batch");
            await database.execute("INSERT INTO observations VALUES (0, 'old'), (86400000, 'recent')");
            const count = async () => (await database.query('SELECT COUNT(*) AS count FROM observations'))[0]?.count;
            expect(await count()).toBe(1002);
            await host.close();
            host = openHost();
            const before = observedWorkers.started;
            await host.prepare({ ...input, deferStorageOpen: true });
            expect(observedWorkers.started - before).toBe(0);
            const retention = createLogRetentionOwner({ happyHomeDir, currentLogPaths: () => [],
                daemonDatabases: host, onError: error => errors.push(error) });
            expect(await retention.run(null, 86400000)).toMatchObject({ pruned: 0, nextDueAtMs: null });
            expect(observedWorkers.started - before).toBe(0);
            expect(await retention.run(1, 86400000)).toMatchObject({ pruned: 1001, nextDueAtMs: 172800000 });
            database = await host.bind(input).database('main', runtime.main);
            expect(await count()).toBe(1);
            expect(await database.query('SELECT value FROM unrelated')).toEqual([{ value: 'keep' }]);
            // Recording has stopped; the host's retained database remains eligible.
            expect(await retention.run(1, 172800000)).toMatchObject({ pruned: 1, nextDueAtMs: null });
            expect(await count()).toBe(0);
            expect(errors).toEqual([]);
        } finally {
            await host.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }, sequentialWorkerTestTimeoutMs);

    it('preserves exact SQLite integers in rows and insert results', async () => {
        const happyHomeDir = await makeHappyHome();
        const worker = createDaemonDatabaseWorkerClient(join(happyHomeDir, 'exact-integers.sqlite'));
        try {
            const lease = await worker.acquire();
            await lease.exec('CREATE TABLE records (id INTEGER PRIMARY KEY, score REAL NOT NULL)');
            expect(await lease.run('INSERT INTO records VALUES (?, ?)', [1, 1.5]))
                .toEqual({ changes: 1, lastInsertRowId: 1 });
            const largeId = 9_007_199_254_740_993n;
            await expect.soft(lease.run('INSERT INTO records VALUES (?, ?)', [largeId, 2.5]))
                .resolves.toEqual({ changes: 1, lastInsertRowId: largeId });
            await expect.soft(lease.get('SELECT id, score FROM records WHERE id = ?', [largeId]))
                .resolves.toEqual({ id: largeId, score: 2.5 });
            await expect(lease.all('SELECT id, score FROM records ORDER BY id', [],
                { resultLimits: { maximumResultRows: 100, maximumResultBytes: 1024 } }))
                .resolves.toEqual([{ id: 1, score: 1.5 }, { id: largeId, score: 2.5 }]);
        } finally {
            await worker.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('stops at row and encoded-byte result overages before evaluating later SQLite rows', async () => {
        const happyHomeDir = await makeHappyHome();
        const worker = createDaemonDatabaseWorkerClient(join(happyHomeDir, 'bounded-results.sqlite'));
        // Keep this at the real child-process boundary so a parent-only
        // post-IPC check cannot satisfy the regression.
        const workerResultLimits = (maximumResultRows: number, maximumResultBytes: number): DaemonDatabaseWorkerAllRequestOptions => Object.freeze({
            resultLimits: Object.freeze({ maximumResultRows, maximumResultBytes }),
        });
        observedWorkerResponses.length = 0;
        try {
            const lease = await worker.acquire();
            await lease.exec(`
                CREATE TABLE records (value TEXT NOT NULL);
                INSERT INTO records (value) VALUES ('first');
                INSERT INTO records (value) VALUES ('second');
            `);

            const rowsBeforeRowLimit = observedRowsResponseCount();
            await expect(lease.all(
                'SELECT value FROM records ORDER BY value',
                [],
                workerResultLimits(1, 1024),
            )).rejects.toMatchObject({
                code: 'daemon_database_result_too_large',
            });
            expect(observedRowsResponseCount()).toBe(rowsBeforeRowLimit);

            const rowsBeforeByteLimit = observedRowsResponseCount();
            await expect(lease.all(
                "SELECT 'result-that-cannot-fit' AS value",
                [],
                workerResultLimits(100, 1),
            )).rejects.toMatchObject({
                code: 'daemon_database_result_too_large',
            });
            expect(observedRowsResponseCount()).toBe(rowsBeforeByteLimit);

            // The later expression becomes a SQLite error if the worker reads it.
            // A post-hoc `.all()` cap would evaluate it before rejecting the result;
            // iterator-based collection must reject on the preceding row instead.
            await lease.exec(`
                CREATE TABLE row_limit_tripwire (value TEXT NOT NULL);
                INSERT INTO row_limit_tripwire (value) VALUES ('first');
                INSERT INTO row_limit_tripwire (value) VALUES ('second');
                INSERT INTO row_limit_tripwire (value) VALUES ('tripwire');

                CREATE TABLE byte_limit_tripwire (value TEXT NOT NULL);
                INSERT INTO byte_limit_tripwire (value) VALUES ('result-that-cannot-fit');
                INSERT INTO byte_limit_tripwire (value) VALUES ('tripwire');
            `);
            await expect(lease.all(
                `
                    SELECT CASE
                        WHEN rowid = 3 THEN abs(-9223372036854775808)
                        ELSE value
                    END AS value
                    FROM row_limit_tripwire
                `,
                [],
                workerResultLimits(1, 1024),
            )).rejects.toMatchObject({
                code: 'daemon_database_result_too_large',
            });
            await expect(lease.all(
                `
                    SELECT CASE
                        WHEN rowid = 2 THEN abs(-9223372036854775808)
                        ELSE value
                    END AS value
                    FROM byte_limit_tripwire
                `,
                [],
                workerResultLimits(100, 1),
            )).rejects.toMatchObject({
                code: 'daemon_database_result_too_large',
            });
            await expect(lease.all(
                'SELECT value FROM records ORDER BY value LIMIT 1',
                [],
                workerResultLimits(1, 1024),
            )).resolves.toEqual([{ value: 'first' }]);
        } finally {
            await worker.close();
            observedWorkerResponses.length = 0;
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('reopens the host migration ledger without applying public result caps to it', async () => {
        const happyHomeDir = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const limits = {
            maximumDatabaseBytes: 1_048_576,
            maximumInputBytes: 16_384,
            maximumResultBytes: 16_384,
            maximumResultRows: 1,
            maximumAffectedRows: 1_000,
            maximumElapsedMs: 5_000,
        } as const;
        const createOwner = () => createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits,
            declarations: [{
                id: 'main',
                migrations: [
                    { version: 1, id: 'create-records' },
                    { version: 2, id: 'add-label' },
                ],
                incumbentQueryFixtureId: 'records-v2',
            }],
        });
        const open = async (owner: ReturnType<typeof createPluginDaemonDatabaseOwner>) => await owner.storage.database('main', {
            migrations: [
                {
                    version: 1,
                    id: 'create-records',
                    up: async (transaction) => {
                        await transaction.execute('CREATE TABLE records (value TEXT NOT NULL)');
                    },
                },
                {
                    version: 2,
                    id: 'add-label',
                    up: async (transaction) => {
                        await transaction.execute('ALTER TABLE records ADD COLUMN label TEXT');
                    },
                },
            ],
            incumbentQueryFixture: {
                id: 'records-v2',
                run: async (transaction) => {
                    await transaction.query('SELECT value FROM records');
                },
            },
        });
        const first = createOwner();
        let second: ReturnType<typeof createPluginDaemonDatabaseOwner> | null = null;
        try {
            await open(first);
            await first.close();

            second = createOwner();
            await expect(open(second)).resolves.toMatchObject({
                query: expect.any(Function),
            });
        } finally {
            await second?.close();
            await first.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('keeps declared databases unavailable without an injected measured limits policy', async () => {
        const happyHomeDir = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const controller = new AbortController();
        let migrationRuns = 0;
        const runtime = Object.freeze({
            index: Object.freeze({
                migrations: Object.freeze([Object.freeze({
                    version: 1,
                    id: 'create-index',
                    up: async () => { migrationRuns += 1; },
                })]),
                incumbentQueryFixture: Object.freeze({
                    id: 'index-v1',
                    run: async () => undefined,
                }),
            }),
        });
        const host = createStablePluginDaemonDatabaseHost({ paths });
        try {
            await host.prepare({
                pluginId: 'acme.indexer',
                occurrenceId: '7',
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
                declarations: [{
                    id: 'index',
                    migrations: [{ version: 1, id: 'create-index' }],
                    incumbentQueryFixtureId: 'index-v1',
                }],
                runtime,
            });

            expect(migrationRuns).toBe(0);
            expect(host.readCapability('acme.indexer')).toEqual({
                status: 'unavailable',
                code: 'daemon_database_policy_unavailable',
            });
            await expect(host.bind({
                pluginId: 'acme.indexer',
                occurrenceId: '7',
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
            }).database('index', runtime.index)).rejects.toMatchObject({
                code: 'daemon_database_policy_unavailable',
            });
        } finally {
            await host.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('permanently retires one prepared plugin owner without closing a healthy peer', async () => {
        const happyHomeDir = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const limits = {
            maximumDatabaseBytes: 1_048_576,
            maximumInputBytes: 16_384,
            maximumResultBytes: 16_384,
            maximumResultRows: 100,
            maximumAffectedRows: 1_000,
            maximumElapsedMs: 5_000,
        } as const;
        const host = createStablePluginDaemonDatabaseHost({
            paths,
            daemonDatabaseLimits: {
                protocolMaximumDatabaseBytes: limits.maximumDatabaseBytes,
                resolvePluginLimits: () => limits,
            },
        });
        const declaration = [{
            id: 'state',
            migrations: [{ version: 1, id: 'create-state' }],
            incumbentQueryFixtureId: 'state-readable',
        }];
        const runtime = {
            state: {
                migrations: [{
                    version: 1,
                    id: 'create-state',
                    up: async (transaction: { execute(sql: string): Promise<unknown> }) => {
                        await transaction.execute('CREATE TABLE records (value TEXT NOT NULL)');
                    },
                }],
                incumbentQueryFixture: { id: 'state-readable', run: async () => undefined },
            },
        } as const;
        const failedController = new AbortController();
        const healthyController = new AbortController();
        try {
            for (const [pluginId, controller] of [
                ['acme.failed-agent', failedController],
                ['acme.healthy', healthyController],
            ] as const) {
                await host.prepare({
                    pluginId,
                    occurrenceId: '1',
                    signal: controller.signal,
                    isOccurrenceCurrent: () => true,
                    declarations: declaration,
                    runtime,
                });
            }
            const failedDatabase = await host.bind({
                pluginId: 'acme.failed-agent',
                occurrenceId: '1',
                signal: failedController.signal,
                isOccurrenceCurrent: () => true,
            }).database('state', runtime.state);
            const healthyDatabase = await host.bind({
                pluginId: 'acme.healthy',
                occurrenceId: '1',
                signal: healthyController.signal,
                isOccurrenceCurrent: () => true,
            }).database('state', runtime.state);

            await host.retire(['acme.failed-agent']);

            expect(host.readPreparedContracts('acme.failed-agent')).toEqual([]);
            expect(host.readPreparedContracts('acme.healthy')).toEqual([
                expect.objectContaining({ id: 'state', incumbentQueryFixtureId: 'state-readable' }),
            ]);
            await expect(failedDatabase.query('SELECT value FROM records')).rejects.toMatchObject({
                code: 'daemon_database_closed',
            });
            await healthyDatabase.execute('INSERT INTO records (value) VALUES (?)', ['healthy']);
            await expect(healthyDatabase.query('SELECT value FROM records')).resolves.toEqual([
                { value: 'healthy' },
            ]);
        } finally {
            await host.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }, 120_000);

    it('probes declared storage without opening SQLite and promptly releases a closeable acquisition', async () => {
        const paths = resolvePluginStorePaths({ happyHomeDir: await makeHappyHome() });
        const controller = new AbortController();
        const definition = { migrations: [{ version: 1, id: 'plain-v1', async up(tx: DaemonDatabaseMigrationTransaction) {
            await tx.execute('CREATE TABLE entries (value TEXT NOT NULL)');
        } }], incumbentQueryFixture: { id: 'plain-v1', run: async () => {} } };
        const host = createStablePluginDaemonDatabaseHost({ paths, daemonDatabaseLimits: {
            protocolMaximumDatabaseBytes: 16_777_216,
            resolvePluginLimits: () => ({ maximumDatabaseBytes: 16_777_216, maximumInputBytes: 16_384,
                maximumResultBytes: 16_384, maximumResultRows: 100, maximumAffectedRows: 100, maximumElapsedMs: 5_000 }),
        } });
        const input = { pluginId: 'example.cold', occurrenceId: 'current', signal: controller.signal,
            isOccurrenceCurrent: () => true };
        try {
            await host.prepare({ ...input, declarations: [{ id: 'main', migrations: [{ version: 1, id: 'plain-v1' }], incumbentQueryFixtureId: 'plain-v1' }],
                runtime: { main: definition }, deferStorageOpen: true });
            const service = host.bind(input);
            const before = observedWorkers.started;
            const exists = (name: string) => service.databaseExists(name);
            await expect(exists('main')).resolves.toBe(false);
            await expect(exists('undeclared')).rejects.toMatchObject({ code: 'daemon_database_declaration_mismatch' });
            expect(observedWorkers.started - before).toBe(0);

            const lease = await service.acquireDatabase('main', definition);
            await lease.database.execute("INSERT INTO entries VALUES ('retained')");
            await expect(exists('main')).resolves.toBe(true);
            expect(observedWorkers.live.size).toBe(1);
            await lease.close();
            expect(observedWorkers.live.size).toBe(0);
            await expect(lease.database.query('SELECT value FROM entries')).rejects.toMatchObject({ code: 'daemon_database_closed' });
            const reopened = await service.database('main', definition);
            await expect(reopened.query('SELECT value FROM entries')).resolves.toEqual([{ value: 'retained' }]);
        } finally {
            await host.close();
        }
    });

    it('drains preparation workers, binds without a worker, and reopens durable data on demand', async () => {
        const happyHomeDir = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const controller = new AbortController();
        const migrationOrder: string[] = [];
        const limits = {
            maximumDatabaseBytes: 1_048_576,
            maximumInputBytes: 16_384,
            maximumResultBytes: 16_384,
            maximumResultRows: 100,
            maximumAffectedRows: 1_000,
            maximumElapsedMs: 5_000,
        } as const;
        // The test intentionally uses ordinary runtime callbacks rather than a
        // host-private fixture: this is the consumed storage.daemon path.
        const runtime = Object.freeze({
            alpha: Object.freeze({
                migrations: Object.freeze([Object.freeze({
                    version: 1,
                    id: 'create-alpha',
                    up: async (transaction: { execute(sql: string): Promise<unknown> }) => {
                        migrationOrder.push('alpha');
                        await transaction.execute('CREATE TABLE entries (value TEXT NOT NULL)');
                    },
                })]),
                incumbentQueryFixture: Object.freeze({
                    id: 'alpha-v1',
                    run: async () => undefined,
                }),
            }),
            beta: Object.freeze({
                migrations: Object.freeze([Object.freeze({
                    version: 1,
                    id: 'create-beta',
                    up: async (transaction: { execute(sql: string): Promise<unknown> }) => {
                        migrationOrder.push('beta');
                        await transaction.execute('CREATE TABLE entries (value TEXT NOT NULL)');
                    },
                })]),
                incumbentQueryFixture: Object.freeze({
                    id: 'beta-v1',
                    run: async () => undefined,
                }),
            }),
        });
        const host = createStablePluginDaemonDatabaseHost({
            paths,
            daemonDatabaseLimits: Object.freeze({
                protocolMaximumDatabaseBytes: limits.maximumDatabaseBytes,
                resolvePluginLimits: (pluginId: string) => (
                    pluginId === 'acme.indexer' ? limits : null
                ),
            }),
        });
        try {
            await host.prepare({
                pluginId: 'acme.indexer',
                occurrenceId: '7',
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
                declarations: [
                    { id: 'beta', migrations: [{ version: 1, id: 'create-beta' }], incumbentQueryFixtureId: 'beta-v1' },
                    { id: 'alpha', migrations: [{ version: 1, id: 'create-alpha' }], incumbentQueryFixtureId: 'alpha-v1' },
                ],
                runtime,
            });
            expect(migrationOrder).toEqual(['alpha', 'beta']);
            expect(observedWorkers.live.size).toBe(0);
            expect(host.readCapability('acme.indexer')).toEqual({
                status: 'available',
                protocolMaximumDatabaseBytes: limits.maximumDatabaseBytes,
                limits,
            });

            const storage = createStablePluginStorageService({
                pluginId: 'acme.indexer',
                paths,
                occurrenceId: '7',
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
                daemonDatabase: host,
            });
            await storage.daemon.set('retained-key', 'retained-value');
            await expect(storage.daemon.get('retained-key')).resolves.toBe('retained-value');

            const preparedStarts = observedWorkers.started;
            const database = await storage.daemon.database('alpha', runtime.alpha);
            expect(observedWorkers.started).toBe(preparedStarts);
            expect(observedWorkers.live.size).toBe(0);

            await database.transaction(async (transaction) => {
                expect(observedWorkers.started - preparedStarts).toBe(1);
                expect(observedWorkers.live.size).toBe(1);
                await transaction.execute('INSERT INTO entries (value) VALUES (?)', ['retained']);
                await expect(transaction.query('SELECT value FROM entries')).resolves.toEqual([
                    { value: 'retained' },
                ]);
            });
            // Warm worker stays alive across back-to-back queries within the idle TTL.
            expect(observedWorkers.live.size).toBe(1);

            // Match Capture's two SQLite writes per ingested event and ten committed batches.
            const repliesBeforeIngest = observedWorkerResponses.length;
            for (let batch = 0; batch < 10; batch += 1) {
                await database.transaction(async (transaction) => {
                    for (let event = 0; event < 100; event += 1) {
                        await transaction.execute('INSERT INTO entries (value) VALUES (?)', ['summary']);
                        await transaction.execute('INSERT INTO entries (value) VALUES (?)', ['detail']);
                    }
                });
            }
            const ingestReplies = observedWorkerResponses.slice(repliesBeforeIngest) as readonly Readonly<{
                ok: boolean;
                result?: { kind: string; row?: { page_count?: unknown; page_size?: unknown } };
            }>[];
            const writeStatements = ingestReplies.filter((response) => response.result?.kind === 'run').length;
            const controlStatements = ingestReplies.filter((response) => response.result?.kind === 'void').length;
            const quotaPragmas = 2 * ingestReplies.filter((response) => (
                response.result?.row?.page_count !== undefined && response.result.row.page_size !== undefined
            )).length;
            expect.soft(ingestReplies.every((response) => response.ok)).toBe(true);
            expect.soft({ writeStatements, controlStatements, quotaPragmas }).toEqual({
                writeStatements: 2_000, controlStatements: 20, quotaPragmas: 20,
            });

            const externalWriter = openSqliteDatabaseSync(join(
                paths.storageDir, 'acme.indexer', 'databases', 'alpha.sqlite',
            ));
            try {
                externalWriter.exec('BEGIN IMMEDIATE');
                externalWriter.prepare('UPDATE entries SET value = ? WHERE value = ?').run('pending', 'retained');
                const repliesBeforeRead = observedWorkerResponses.length;
                await expect(database.query('SELECT value FROM entries WHERE value = ?', ['retained']))
                    .resolves.toEqual([{ value: 'retained' }]);
                expect(observedWorkerResponses.length - repliesBeforeRead).toBe(1);
                expect(observedWorkerResponses.at(-1)).toMatchObject({
                    ok: true, result: { kind: 'rows', changes: null },
                });
                await expect(database.query(
                    'WITH retained AS (SELECT value FROM entries WHERE value = ?) SELECT value FROM retained',
                    ['retained'],
                )).resolves.toEqual([{ value: 'retained' }]);
                externalWriter.exec('ROLLBACK');
            } finally {
                externalWriter.close();
            }
            expect(observedWorkers.started - preparedStarts).toBe(1);
            expect(observedWorkers.live.size).toBe(1);

            await host.close();
            expect(observedWorkers.live.size).toBe(0);
            await expect(database.query('SELECT value FROM entries')).rejects.toMatchObject({
                code: 'daemon_database_closed',
            });
        } finally {
            await host.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }, sequentialWorkerTestTimeoutMs);

    it.each(['undeclared files', 'previously opened peer'] as const)('counts retained growth from %s after resume', async (retained) => {
        const happyHomeDir = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const databasesDir = join(paths.storageDir, 'acme.indexer', 'databases');
        const limits = {
            maximumDatabaseBytes: 64 * 1024,
            maximumInputBytes: 64 * 1024,
            maximumResultBytes: 16 * 1024,
            maximumResultRows: 100,
            maximumAffectedRows: 1_000,
            maximumElapsedMs: 5_000,
        } as const;
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits,
            declarations: (retained === 'previously opened peer' ? ['alpha', 'beta'] : ['alpha']).map(id => ({
                id, migrations: [{ version: 1, id: 'create-alpha' }], incumbentQueryFixtureId: 'alpha-v1',
            })),
        });
        const runtime = Object.freeze({
            alpha: Object.freeze({
                migrations: Object.freeze([Object.freeze({
                    version: 1,
                    id: 'create-alpha',
                    up: async (transaction: { execute(sql: string): Promise<unknown> }) => {
                        await transaction.execute('CREATE TABLE entries (value BLOB NOT NULL)');
                    },
                })]),
                incumbentQueryFixture: Object.freeze({ id: 'alpha-v1', run: async () => undefined }),
            }),
        });
        try {
            const database = await owner.storage.database('alpha', runtime.alpha);
            // The only retained file is the declared one, so an in-budget write
            // must still be admitted.
            await database.execute('INSERT INTO entries (value) VALUES (zeroblob(?))', [8 * 1024]);

            if (retained === 'previously opened peer') await owner.storage.database('beta', runtime.alpha);
            const quiescence = await owner.quiesce();
            const alphaPath = join(databasesDir, 'alpha.sqlite');
            const alphaBytes = (await stat(alphaPath)).size;
            if (retained === 'previously opened peer') {
                // A candidate can commit to one database before another rejects it.
                const betaPath = join(databasesDir, 'beta.sqlite');
                const priorBetaBytes = (await stat(betaPath)).size;
                const beta = openSqliteDatabaseSync(betaPath);
                try {
                    beta.exec('INSERT INTO entries (value) VALUES (zeroblob(32768))');
                } finally {
                    beta.close();
                }
                expect(alphaBytes + priorBetaBytes + 8 * 1024).toBeLessThanOrEqual(limits.maximumDatabaseBytes);
                expect(alphaBytes + (await stat(betaPath)).size).toBeGreaterThan(limits.maximumDatabaseBytes);
            } else {
                // A candidate can leave files that have no incumbent declaration.
                await copyFile(alphaPath, join(databasesDir, 'gamma.sqlite'));
                await copyFile(alphaPath, join(databasesDir, 'delta.sqlite'));
                expect(alphaBytes * 3).toBeGreaterThan(limits.maximumDatabaseBytes);
            }
            await quiescence.resume();

            await expect(database.query('SELECT COUNT(*) AS count FROM entries'))
                .resolves.toEqual([{ count: 1 }]);
            await expect(database.execute('INSERT INTO entries (value) VALUES (zeroblob(?))', [8 * 1024]))
                .rejects.toMatchObject({ code: 'daemon_database_quota_exceeded' });
            // An over-budget plugin still reads and reduces; only growth is refused.
            await expect(database.execute('DELETE FROM entries')).resolves.toBeDefined();
            await expect(database.query('SELECT COUNT(*) AS count FROM entries'))
                .resolves.toEqual([{ count: 0 }]);
        } finally {
            await owner.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }, 120_000);

    it.each(['pending peer', 'committed peer'] as const)('enforces the aggregate byte budget with a %s', async (peerState) => {
        const happyHomeDir = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir });
        let growthAllowance = 40 * 1024;
        const limits = {
            // Two empty incremental-auto_vacuum DBs hold 2 x 16 KiB (including 4 KiB ptrmap page each) + 40 KiB growth.
            maximumDatabaseBytes: 72 * 1024,
            maximumInputBytes: 64 * 1024,
            maximumResultBytes: 16 * 1024,
            maximumResultRows: 100,
            maximumAffectedRows: 1_000,
            maximumElapsedMs: 5_000,
        } as const;
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits,
            ...(peerState === 'committed peer' ? {
                readGrowthAllowance: async () => ({ availableBytes: growthAllowance, limitedBy: 'pluginQuota' }),
            } : {}),
            declarations: [
                { id: 'alpha', migrations: [{ version: 1, id: 'create-alpha' }], incumbentQueryFixtureId: 'alpha-v1' },
                { id: 'beta', migrations: [{ version: 1, id: 'create-beta' }], incumbentQueryFixtureId: 'beta-v1' },
            ],
        });
        const runtime = Object.freeze({
            alpha: Object.freeze({
                migrations: Object.freeze([Object.freeze({
                    version: 1,
                    id: 'create-alpha',
                    up: async (transaction: { execute(sql: string): Promise<unknown> }) => {
                        await transaction.execute('CREATE TABLE entries (value BLOB NOT NULL)');
                    },
                })]),
                incumbentQueryFixture: Object.freeze({ id: 'alpha-v1', run: async () => undefined }),
            }),
            beta: Object.freeze({
                migrations: Object.freeze([Object.freeze({
                    version: 1,
                    id: 'create-beta',
                    up: async (transaction: { execute(sql: string): Promise<unknown> }) => {
                        await transaction.execute('CREATE TABLE entries (value BLOB NOT NULL)');
                    },
                })]),
                incumbentQueryFixture: Object.freeze({ id: 'beta-v1', run: async () => undefined }),
            }),
        });
        let closed = false;
        try {
            const alpha = await owner.storage.database('alpha', runtime.alpha);
            const beta = await owner.storage.database('beta', runtime.beta);

            const insert = 'INSERT INTO entries (value) VALUES (zeroblob(?))';
            const held = Promise.withResolvers<void>();
            const release = Promise.withResolvers<void>();
            if (peerState === 'pending peer') {
                const alphaWrite = alpha.transaction(async transaction => {
                    await transaction.execute(insert, [32 * 1024]);
                    held.resolve();
                    await release.promise;
                });
                await held.promise;
                try {
                    await expect(beta.execute(insert, [32 * 1024]))
                        .rejects.toMatchObject({ code: 'daemon_database_quota_exceeded' });
                } finally { release.resolve(); await alphaWrite; }
            } else {
                const betaWrite = beta.transaction(async transaction => {
                    held.resolve();
                    await release.promise;
                    await transaction.execute(insert, [32 * 1024]);
                });
                const outcome = expect(betaWrite).rejects.toMatchObject({ code: 'daemon_database_quota_exceeded' });
                await held.promise;
                try {
                    await alpha.execute(insert, [32 * 1024]);
                    // The Machine's next capacity sample reflects alpha's commit.
                    growthAllowance -= 32 * 1024;
                }
                finally { release.resolve(); await outcome; }
            }

            await expect(alpha.query('SELECT COUNT(*) AS count FROM entries')).resolves.toEqual([{ count: 1 }]);
            await expect(beta.query('SELECT COUNT(*) AS count FROM entries')).resolves.toEqual([{ count: 0 }]);

            await owner.close();
            closed = true;
            let aggregatePageBytes = 0;
            for (const localId of ['alpha', 'beta']) {
                const database = openSqliteDatabaseSync(join(
                    paths.storageDir,
                    'acme.indexer',
                    'databases',
                    `${localId}.sqlite`,
                ));
                try {
                    const pageSize = database.prepare('PRAGMA page_size').get() as { page_size: number };
                    const pageCount = database.prepare('PRAGMA page_count').get() as { page_count: number };
                    aggregatePageBytes += pageSize.page_size * pageCount.page_count;
                } finally {
                    database.close();
                }
            }
            expect(aggregatePageBytes).toBeLessThanOrEqual(limits.maximumDatabaseBytes);
        } finally {
            if (!closed) await owner.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    // This lifecycle test deliberately creates, quiesces, and replaces several
    // real isolated SQLite workers through the source-run worker entry.
    it('quiesces an incumbent, rejects an invalid candidate fixture, then admits its read-only CTE fixture', async () => {
        const happyHomeDir = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const controller = new AbortController();
        const limits = {
            maximumDatabaseBytes: 1_048_576,
            maximumInputBytes: 16_384,
            maximumResultBytes: 16_384,
            maximumResultRows: 100,
            maximumAffectedRows: 1_000,
            maximumElapsedMs: 5_000,
        } as const;
        const policy = Object.freeze({
            protocolMaximumDatabaseBytes: limits.maximumDatabaseBytes,
            resolvePluginLimits: (pluginId: string) => (
                pluginId === 'acme.indexer' ? limits : null
            ),
        });
        let rejectIncumbentFixture = false;
        const incumbentRuntime = Object.freeze({
            index: Object.freeze({
                migrations: Object.freeze([Object.freeze({
                    version: 1,
                    id: 'create-records',
                    up: async (transaction: { execute(sql: string): Promise<unknown> }) => {
                        await transaction.execute('CREATE TABLE records (value TEXT NOT NULL)');
                    },
                })]),
                incumbentQueryFixture: Object.freeze({
                    id: 'records-v1',
                    run: async (transaction: { query(sql: string): Promise<unknown> }) => {
                        await transaction.query(`
                            WITH retained_records AS (
                                SELECT value FROM records
                            )
                            SELECT value FROM retained_records ORDER BY value
                        `);
                        if (rejectIncumbentFixture) throw new Error('incumbent query contract rejected candidate');
                    },
                }),
            }),
        });
        const candidateRuntime = Object.freeze({
            index: Object.freeze({
                migrations: Object.freeze([
                    incumbentRuntime.index.migrations[0]!,
                    Object.freeze({
                        version: 2,
                        id: 'add-label',
                        up: async (transaction: { execute(sql: string): Promise<unknown> }) => {
                            await transaction.execute('ALTER TABLE records ADD COLUMN label TEXT');
                        },
                    }),
                ]),
                incumbentQueryFixture: Object.freeze({
                    id: 'records-v2',
                    run: async (transaction: { query(sql: string): Promise<unknown> }) => {
                        await transaction.query('SELECT value, label FROM records ORDER BY value');
                    },
                }),
            }),
        });
        const declarations = Object.freeze([{
            id: 'index',
            migrations: [{ version: 1, id: 'create-records' }],
            incumbentQueryFixtureId: 'records-v1',
        }]);
        const incumbent = createStablePluginDaemonDatabaseHost({ paths, daemonDatabaseLimits: policy });
        const candidate = createStablePluginDaemonDatabaseHost({ paths, daemonDatabaseLimits: policy });
        try {
            await incumbent.prepare({
                pluginId: 'acme.indexer',
                occurrenceId: '1',
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
                declarations,
                runtime: incumbentRuntime,
            });
            const incumbentStorage = createStablePluginStorageService({
                pluginId: 'acme.indexer',
                paths,
                occurrenceId: '1',
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
                daemonDatabase: incumbent,
            });
            const { database: incumbentDatabase } = await incumbentStorage.daemon.acquireDatabase!('index', incumbentRuntime.index);
            const writeStarted = Promise.withResolvers<void>();
            const releaseWrite = Promise.withResolvers<void>();
            const pendingWrite = incumbentDatabase.transaction(async transaction => {
                await transaction.execute('INSERT INTO records (value) VALUES (?)', ['retained']);
                writeStarted.resolve();
                await releaseWrite.promise;
            });
            await Promise.race([writeStarted.promise, pendingWrite]);

            let quiesced = false;
            const quiescing = incumbent.quiesce(['acme.indexer']).then(quiescence => {
                quiesced = true;
                return quiescence;
            });
            try {
                await expect(incumbentDatabase.query('SELECT value FROM records')).rejects.toMatchObject({
                    code: 'daemon_database_quiesced',
                });
                expect(quiesced).toBe(false);
            } finally {
                releaseWrite.resolve();
                await pendingWrite;
            }
            const quiescence = await quiescing;
            expect(observedWorkers.live.size).toBe(0);
            rejectIncumbentFixture = true;
            await expect(candidate.prepare({
                pluginId: 'acme.indexer',
                occurrenceId: '2',
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
                declarations: [{
                    id: 'index',
                    migrations: [
                        { version: 1, id: 'create-records' },
                        { version: 2, id: 'add-label' },
                    ],
                    incumbentQueryFixtureId: 'records-v2',
                }],
                runtime: candidateRuntime,
                incumbentContracts: incumbent.readPreparedContracts('acme.indexer'),
            })).rejects.toMatchObject({ code: 'daemon_database_migration_requires_future_contract' });
            await quiescence.resume();

            await expect(incumbentDatabase.query('SELECT value FROM records ORDER BY value')).resolves.toEqual([
                { value: 'retained' },
            ]);
            await expect(incumbentDatabase.query('SELECT label FROM records')).rejects.toBeDefined();

            rejectIncumbentFixture = false;
            await incumbent.quiesce(['acme.indexer']);
            await expect(candidate.prepare({
                pluginId: 'acme.indexer',
                occurrenceId: '2',
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
                declarations: [{
                    id: 'index',
                    migrations: [
                        { version: 1, id: 'create-records' },
                        { version: 2, id: 'add-label' },
                    ],
                    incumbentQueryFixtureId: 'records-v2',
                }],
                runtime: candidateRuntime,
                incumbentContracts: incumbent.readPreparedContracts('acme.indexer'),
            })).resolves.toBeUndefined();
            await incumbent.retire(['acme.indexer']);
            await expect(incumbentDatabase.query('SELECT value FROM records')).rejects.toMatchObject({
                code: 'daemon_database_closed',
            });
            const candidateStorage = createStablePluginStorageService({
                pluginId: 'acme.indexer',
                paths,
                occurrenceId: '2',
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
                daemonDatabase: candidate,
            });
            const candidateDatabase = await candidateStorage.daemon.database('index', candidateRuntime.index);
            await expect(candidateDatabase.query('SELECT value, label FROM records ORDER BY value')).resolves.toEqual([
                { value: 'retained', label: null },
            ]);
        } finally {
            await candidate.close();
            await incumbent.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }, 60_000);

    it('round-trips SEO history through the daemon database SQL policy', async () => {
        const { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } = await import('@happier-dev/plugin-sdk/storage');
        const { seoDatabase, SEO_HISTORY_ORDER } = await import('../../../../../../packages/plugins/seo/src/database');
        const { exportSiteHistoryPage, importGrowthHistoryPage } = await import('../../../../../../packages/plugins/seo/src/growthHistoryTransfer');
        const happyHomeDir = await makeHappyHome();
        const signal = new AbortController().signal;
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'happier.seo',
            limits: PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1,
            paths: resolvePluginStorePaths({ happyHomeDir }),
            signal,
            isOccurrenceCurrent: () => true,
            declarations: [{
                id: 'seo',
                migrations: seoDatabase.migrations.map(({ version, id }) => ({ version, id })),
                incumbentQueryFixtureId: seoDatabase.incumbentQueryFixture.id,
            }],
        });
        try {
            const db = await owner.storage.database('seo', seoDatabase);
            for (const table of SEO_HISTORY_ORDER) {
                await expect(exportSiteHistoryPage(db, 'fixture', table, null, signal))
                    .resolves.toEqual({ rows: [], nextCursor: null });
            }
            await db.execute("INSERT INTO search_daily VALUES ('fixture','gsc','example','2026-12-01',3,20,0.15,2,12)");
            const retained = await exportSiteHistoryPage(db, 'fixture', 'search_daily', null, signal);
            expect(retained.rows).toHaveLength(1);
            await db.execute("DELETE FROM search_daily WHERE site_id='fixture'");
            await importGrowthHistoryPage(db, 'fixture', retained.rows, signal);
            await expect(db.query("SELECT clicks FROM search_daily WHERE site_id='fixture'")).resolves.toEqual([{ clicks: 3 }]);
        } finally {
            await owner.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }, sequentialWorkerTestTimeoutMs);

    it('opens a host-derived database only after the exact declared runtime contract is supplied', async () => {
        const happyHomeDir = await makeHappyHome();
        const controller = new AbortController();
        let current = true;
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths: resolvePluginStorePaths({ happyHomeDir }),
            signal: controller.signal,
            isOccurrenceCurrent: () => current,
            limits: {
                maximumDatabaseBytes: 1_048_576,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1,
                maximumElapsedMs: 5_000,
            },
            declarations: [{
                id: 'main',
                migrations: [{ version: 1, id: 'create-records' }],
                incumbentQueryFixtureId: 'records-v1',
            }],
        });
        try {
            const database = await owner.storage.database('main', {
                migrations: [{
                    version: 1,
                    id: 'create-records',
                    up: async (transaction) => {
                        await transaction.execute('CREATE TABLE records (value TEXT NOT NULL)');
                    },
                }],
                incumbentQueryFixture: {
                    id: 'records-v1',
                    run: async (transaction) => {
                        await transaction.query('SELECT value FROM records ORDER BY value');
                    },
                },
            });

            await database.execute('INSERT INTO records (value) VALUES (?)', ['persisted']);
            await database.execute('INSERT INTO records (value) VALUES (?)', ['second']);

            const inspector = new Session();
            const post = <T>(method: string, params = {}) => new Promise<T>((resolve, reject) => {
                inspector.post(method, params, (error, value) => error ? reject(error) : resolve(value as T));
            });
            inspector.connect();
            try {
                await post('Profiler.enable');
                await post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
                await post('Profiler.takePreciseCoverage');
                const read = await database.query("SELECT value, x'01AB' AS blob FROM records ORDER BY value");
                const changed = await database.query("UPDATE records SET value = value WHERE value = 'second' RETURNING value");
                expect(read).toEqual([
                    { value: 'persisted', blob: new Uint8Array([1, 171]) },
                    { value: 'second', blob: new Uint8Array([1, 171]) },
                ]);
                expect(Object.isFrozen(read)).toBe(true);
                expect(Object.getPrototypeOf(read[0])).toBeNull();
                expect(read[0]?.blob).not.toBe(read[1]?.blob);
                expect(changed).toEqual([{ value: 'second' }]);
                const coverage = await post<{ result: Array<{ url: string; functions: Array<{
                    functionName: string; ranges: Array<{ count: number }>;
                }> }> }>('Profiler.takePreciseCoverage');
                const ownerFunctions = coverage.result.filter(script => script.url.endsWith('/daemonDatabase.ts'))
                    .flatMap(script => script.functions);
                const calls = (name: string) => ownerFunctions.filter(fn => fn.functionName === name)
                    .reduce((count, fn) => count + (fn.ranges[0]?.count ?? 0), 0);
                expect({ classifications: calls('assertClassifiedPluginStatement'), secondPasses: calls('cloneResultRows') })
                    .toEqual({ classifications: 2, secondPasses: 0 });
            } finally {
                await post('Profiler.stopPreciseCoverage');
                inspector.disconnect();
            }
            await expect(database.query('SELECT * FROM _happier_plugin_schema')).rejects.toMatchObject({
                code: 'daemon_database_reserved_schema',
            });
            await expect(database.query("SELECT * FROM '_happier_plugin_schema'")).rejects.toMatchObject({
                code: 'daemon_database_reserved_schema',
            });
            await expect(database.query("SELECT * FROM ('_happier_plugin_schema')"))
                .rejects.toMatchObject({ code: 'daemon_database_reserved_schema' });
            await expect(database.query("SELECT * FROM (main.'_happier_plugin_schema')"))
                .rejects.toMatchObject({ code: 'daemon_database_reserved_schema' });
            await expect(database.query("SELECT h.version FROM records AS r, '_happier_plugin_schema' AS h"))
                .rejects.toMatchObject({ code: 'daemon_database_reserved_schema' });
            await expect(database.query("SELECT * FROM (SELECT * FROM ('_happier_plugin_schema'))"))
                .rejects.toMatchObject({ code: 'daemon_database_reserved_schema' });
            await expect(database.execute('BEGIN')).rejects.toMatchObject({
                code: 'daemon_database_statement_forbidden',
            });
            await database.execute('CREATE VIRTUAL TABLE records_search USING fts5(value)');
            await database.execute("INSERT INTO records_search VALUES ('searchable')");
            await expect(database.query("SELECT value FROM records_search WHERE records_search MATCH 'searchable'"))
                .resolves.toEqual([{ value: 'searchable' }]);
            await expect(database.query("SELECT name FROM ('sqlite_master') WHERE name = 'records_search'"))
                .resolves.toEqual([{ name: 'records_search' }]);
            await expect(database.query("DELETE FROM '_happier_plugin_schema'")).rejects.toMatchObject({
                code: 'daemon_database_reserved_schema',
            });
            await expect(database.query("UPDATE OR IGNORE '_happier_plugin_schema' SET version = version"))
                .rejects.toMatchObject({ code: 'daemon_database_reserved_schema' });
            await expect(database.query("ANALYZE '_happier_plugin_schema'"))
                .rejects.toMatchObject({ code: 'daemon_database_reserved_schema' });
            await expect(database.execute("CREATE INDEX ordinary_idx ON '_happier_plugin_schema' (version)"))
                .rejects.toMatchObject({ code: 'daemon_database_reserved_schema' });
            await expect(database.query("SELECT * FROM pragma_table_info('_happier_plugin_schema')"))
                .rejects.toMatchObject({ code: 'daemon_database_reserved_schema' });
            await expect(database.query('SELECT name FROM pragma_table_list'))
                .rejects.toMatchObject({ code: 'daemon_database_reserved_schema' });
            await expect(database.query("SELECT 'pragma_table_list' AS value")).resolves.toEqual([
                { value: 'pragma_table_list' },
            ]);
            await expect(database.query("SELECT '_happier_plugin_schema' AS value")).resolves.toEqual([
                { value: '_happier_plugin_schema' },
            ]);
            await expect(database.query("SELECT 1 AS ordinary, '_happier_plugin_schema' AS value"))
                .resolves.toEqual([{ ordinary: 1, value: '_happier_plugin_schema' }]);
            await expect(database.query(`
                SELECT r.value
                FROM records AS r
                JOIN records AS s ON '_happier_plugin_schema' = '_happier_plugin_schema'
                WHERE r.value = s.value
                ORDER BY r.value
            `)).resolves.toEqual([
                { value: 'persisted' },
                { value: 'second' },
            ]);
            await expect(database.query('DELETE FROM records RETURNING value')).rejects.toMatchObject({
                code: 'daemon_database_affected_rows_exceeded',
            });
            await expect(database.transaction(async (transaction) => {
                try {
                    await transaction.query('DELETE FROM records RETURNING value');
                } catch (error) {
                    expect(error).toMatchObject({
                        code: 'daemon_database_affected_rows_exceeded',
                    });
                }
                return 'caught';
            })).rejects.toMatchObject({
                code: 'daemon_database_affected_rows_exceeded',
            });
            await expect(database.transaction(async (transaction) => {
                try {
                    await transaction.execute('DELETE FROM records');
                } catch (error) {
                    expect(error).toMatchObject({
                        code: 'daemon_database_affected_rows_exceeded',
                    });
                }
                return 'caught';
            })).rejects.toMatchObject({
                code: 'daemon_database_affected_rows_exceeded',
            });
            const explainedDelete = await database.query('EXPLAIN DELETE FROM records');
            expect(explainedDelete.length).toBeGreaterThan(0);
            await expect(database.query('SELECT value FROM records ORDER BY value')).resolves.toEqual([
                { value: 'persisted' },
                { value: 'second' },
            ]);
            await expect(database.execute("INSERT INTO records (value) VALUES ('ignored'); DELETE FROM records"))
                .rejects.toMatchObject({ code: 'daemon_database_statement_tail' });
            await database.execute('CREATE TABLE "temp".scratch (value TEXT NOT NULL)');
            await database.execute("INSERT INTO temp.scratch VALUES ('temporary')");
            await expect(database.query('SELECT value FROM temp.scratch')).resolves.toEqual([{ value: 'temporary' }]);
            await database.execute("ATTACH DATABASE ':memory:' AS scratch");
            await database.execute('CREATE TABLE scratch.test (value TEXT)');
            await expect(database.query("SELECT name FROM scratch.sqlite_schema WHERE name = 'test'"))
                .resolves.toEqual([{ name: 'test' }]);

            current = false;
            await expect(database.query('SELECT value FROM records')).rejects.toMatchObject({
                code: 'plugin_generation_stale',
            });
        } finally {
            await owner.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }, sequentialWorkerTestTimeoutMs);

    it('rejects a later open that tries to reinterpret an already prepared static declaration', async () => {
        const happyHomeDir = await makeHappyHome();
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths: resolvePluginStorePaths({ happyHomeDir }),
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes: 1_048_576,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 5_000,
            },
            declarations: [{
                id: 'main',
                migrations: [{ version: 1, id: 'create-records' }],
                incumbentQueryFixtureId: 'records-v1',
            }],
        });
        try {
            await owner.storage.database('main', {
                migrations: [{
                    version: 1,
                    id: 'create-records',
                    up: async (transaction) => {
                        await transaction.execute('CREATE TABLE records (value TEXT NOT NULL)');
                    },
                }],
                incumbentQueryFixture: {
                    id: 'records-v1',
                    run: async (transaction) => {
                        await transaction.query('SELECT value FROM records');
                    },
                },
            });

            await expect(owner.storage.database('main', {
                migrations: [{
                    version: 1,
                    id: 'reinterpret-records',
                    up: async () => undefined,
                }],
                incumbentQueryFixture: {
                    id: 'records-v1',
                    run: async (transaction) => {
                        await transaction.query('SELECT value FROM records');
                    },
                },
            })).rejects.toMatchObject({
                code: 'daemon_database_declaration_mismatch',
            });
        } finally {
            await owner.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('opens an exactly declared database with no migrations when the author omits the empty array', async () => {
        const happyHomeDir = await makeHappyHome();
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths: resolvePluginStorePaths({ happyHomeDir }),
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes: 1_048_576,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 5_000,
            },
            declarations: [{
                id: 'scratch',
                migrations: [],
                incumbentQueryFixtureId: 'scratch-v1',
            }],
        });
        try {
            const database = await owner.storage.database('scratch', {
                incumbentQueryFixture: {
                    id: 'scratch-v1',
                    run: async (transaction) => {
                        await transaction.query('SELECT 1');
                    },
                },
            });

            await database.execute('CREATE TABLE records (value TEXT NOT NULL)');
            await expect(database.query('SELECT value FROM records')).resolves.toEqual([]);
        } finally {
            await owner.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('releases a cancelled queued operation so retirement can close the database', async () => {
        const happyHomeDir = await makeHappyHome();
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths: resolvePluginStorePaths({ happyHomeDir }),
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes: 1_048_576,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 5_000,
            },
            declarations: [{
                id: 'main',
                migrations: [{ version: 1, id: 'create-records' }],
                incumbentQueryFixtureId: 'records-v1',
            }],
        });
        try {
            const database = await owner.storage.database('main', {
                migrations: [{
                    version: 1,
                    id: 'create-records',
                    up: async (transaction) => {
                        await transaction.execute('CREATE TABLE records (value TEXT NOT NULL)');
                    },
                }],
                incumbentQueryFixture: {
                    id: 'records-v1',
                    run: async (transaction) => {
                        await transaction.query('SELECT value FROM records');
                    },
                },
            });
            let releaseFirstOperation!: () => void;
            const firstOperationGate = new Promise<void>((resolveGate) => {
                releaseFirstOperation = resolveGate;
            });
            const firstOperation = database.transaction(async (transaction) => {
                await firstOperationGate;
                return await transaction.query('SELECT value FROM records');
            });
            const queuedOperationController = new AbortController();
            const queuedOperation = database.query(
                'SELECT value FROM records',
                [],
                { signal: queuedOperationController.signal },
            );

            queuedOperationController.abort();
            releaseFirstOperation();

            await expect(firstOperation).resolves.toEqual([]);
            await expect(queuedOperation).rejects.toMatchObject({
                code: 'daemon_database_cancelled',
                retryable: true,
            });
            await expect(Promise.race([
                owner.close().then(() => 'closed'),
                new Promise<'timed_out'>((resolveTimeout) => {
                    setTimeout(() => resolveTimeout('timed_out'), 250);
                }),
            ])).resolves.toBe('closed');
        } finally {
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('interrupts an in-flight long query when its signal aborts without blocking the daemon event loop', async () => {
        const happyHomeDir = await makeHappyHome();
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths: resolvePluginStorePaths({ happyHomeDir }),
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes: 1_048_576,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 5_000,
            },
            declarations: [{
                id: 'main',
                migrations: [],
                incumbentQueryFixtureId: 'main-v1',
            }],
        });
        try {
            const database = await owner.storage.database('main', {
                incumbentQueryFixture: {
                    id: 'main-v1',
                    run: async () => undefined,
                },
            });
            const controller = new AbortController();
            let releaseAbortTimer!: () => void;
            const abortTimer = new Promise<void>((resolveTimer) => {
                releaseAbortTimer = resolveTimer;
            });
            setTimeout(() => {
                controller.abort();
                releaseAbortTimer();
            }, 0);

            // This uses the real SQLite adapter below its one mocked-module
            // boundary. A boundary mock cannot establish whether a synchronous
            // driver leaves the daemon event loop able to deliver cancellation.
            const operation = database.query(
                `WITH RECURSIVE counter(value) AS (
                    VALUES(0)
                    UNION ALL
                    SELECT value + 1 FROM counter WHERE value < ?
                )
                SELECT sum(value) AS total FROM counter`,
                [50_000],
                { signal: controller.signal },
            );
            const firstSettlement = await Promise.race([
                abortTimer.then(() => 'aborted' as const),
                operation.then(
                    () => 'operation-settled' as const,
                    () => 'operation-settled' as const,
                ),
            ]);
            await abortTimer;

            expect(firstSettlement).toBe('aborted');
            await expect(operation).rejects.toMatchObject({
                code: 'daemon_database_cancelled',
            });
        } finally {
            await owner.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('rolls back an interrupted transaction before reopening that database entry', async () => {
        const happyHomeDir = await makeHappyHome();
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths: resolvePluginStorePaths({ happyHomeDir }),
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes: 1_048_576,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                // The recovery assertion starts a fresh source-run worker after
                // cancellation; keep that harness startup outside this test's
                // cancellation contract rather than racing the provisional
                // production default.
                maximumElapsedMs: 60_000,
            },
            declarations: [{
                id: 'main',
                migrations: [],
                incumbentQueryFixtureId: 'main-v1',
            }],
        });
        try {
            const database = await owner.storage.database('main', {
                incumbentQueryFixture: {
                    id: 'main-v1',
                    run: async () => undefined,
                },
            });
            await database.execute('CREATE TABLE records (value TEXT NOT NULL)');

            const controller = new AbortController();
            let releaseAbortTimer!: () => void;
            const abortTimer = new Promise<void>((resolveTimer) => {
                releaseAbortTimer = resolveTimer;
            });
            const operation = database.transaction(async (transaction) => {
                await transaction.execute('INSERT INTO records (value) VALUES (?)', ['interrupted']);
                setTimeout(() => {
                    controller.abort();
                    releaseAbortTimer();
                }, 0);
                return await transaction.query(
                    `WITH RECURSIVE counter(value) AS (
                        VALUES(0)
                        UNION ALL
                        SELECT value + 1 FROM counter WHERE value < ?
                    )
                    SELECT sum(value) AS total FROM counter`,
                    [50_000],
                    { signal: controller.signal },
                );
            }, { signal: controller.signal });

            const firstSettlement = await Promise.race([
                abortTimer.then(() => 'aborted' as const),
                operation.then(
                    () => 'operation-settled' as const,
                    () => 'operation-settled' as const,
                ),
            ]);
            await abortTimer;

            expect(firstSettlement).toBe('aborted');
            await expect(operation).rejects.toMatchObject({
                code: 'daemon_database_cancelled',
            });
            await expect(database.query('SELECT value FROM records')).resolves.toEqual([]);
            await database.execute('INSERT INTO records (value) VALUES (?)', ['survived']);
            await expect(database.query('SELECT value FROM records')).resolves.toEqual([
                { value: 'survived' },
            ]);
        } finally {
            await owner.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('reapplies connection-local SQLite policy after a cancelled worker is reopened', async () => {
        const happyHomeDir = await makeHappyHome();
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths: resolvePluginStorePaths({ happyHomeDir }),
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes: 1_048_576,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 60_000,
            },
            declarations: [{
                id: 'main',
                migrations: [],
                incumbentQueryFixtureId: 'main-v1',
            }],
        });
        try {
            const database = await owner.storage.database('main', {
                incumbentQueryFixture: {
                    id: 'main-v1',
                    run: async () => undefined,
                },
            });
            const assertSynchronousNormal = async (): Promise<void> => {
                await expect(database.query('SELECT * FROM pragma_synchronous')).resolves.toEqual([
                    { synchronous: 1 },
                ]);
            };

            await assertSynchronousNormal();
            const controller = new AbortController();
            let releaseAbortTimer!: () => void;
            const abortTimer = new Promise<void>((resolveTimer) => {
                releaseAbortTimer = resolveTimer;
            });
            const operation = database.query(
                `WITH RECURSIVE counter(value) AS (
                    VALUES(0)
                    UNION ALL
                    SELECT value + 1 FROM counter WHERE value < ?
                )
                SELECT sum(value) AS total FROM counter`,
                [50_000],
                { signal: controller.signal },
            );
            setTimeout(() => {
                controller.abort();
                releaseAbortTimer();
            }, 0);

            await abortTimer;
            await expect(operation).rejects.toMatchObject({
                code: 'daemon_database_cancelled',
            });
            await assertSynchronousNormal();
        } finally {
            await owner.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('enforces maximumElapsedMs without waiting for an in-flight SQLite query to return', async () => {
        const happyHomeDir = await makeHappyHome();
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths: resolvePluginStorePaths({ happyHomeDir }),
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes: 1_048_576,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 100,
            },
            declarations: [{
                id: 'main',
                migrations: [],
                incumbentQueryFixtureId: 'main-v1',
            }],
        });
        try {
            const database = await owner.storage.database('main', {
                incumbentQueryFixture: {
                    id: 'main-v1',
                    run: async () => undefined,
                },
            });
            let releaseTimer!: () => void;
            const eventLoopTimer = new Promise<void>((resolveTimer) => {
                releaseTimer = resolveTimer;
            });
            setTimeout(releaseTimer, 0);
            const operation = database.query(
                `WITH RECURSIVE counter(value) AS (
                    VALUES(0)
                    UNION ALL
                    SELECT value + 1 FROM counter WHERE value < ?
                )
                SELECT sum(value) AS total FROM counter`,
                [2_000_000],
            );
            const firstSettlement = await Promise.race([
                eventLoopTimer.then(() => 'timer' as const),
                operation.then(
                    () => 'operation-settled' as const,
                    () => 'operation-settled' as const,
                ),
            ]);
            await eventLoopTimer;

            expect(firstSettlement).toBe('timer');
            await expect(operation).rejects.toMatchObject({
                code: 'daemon_database_timeout',
                retryable: true,
            });
        } finally {
            await owner.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('serializes concurrent opens of one database through one initialized owner entry', async () => {
        const happyHomeDir = await makeHappyHome();
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths: resolvePluginStorePaths({ happyHomeDir }),
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes: 1_048_576,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 5_000,
            },
            declarations: [{
                id: 'main',
                migrations: [{ version: 1, id: 'create-records' }],
                incumbentQueryFixtureId: 'records-v1',
            }],
        });
        let migrationRuns = 0;
        const open = async (signal?: AbortSignal) => await owner.storage.database('main', {
            ...(signal ? { signal } : {}),
            migrations: [{
                version: 1,
                id: 'create-records',
                up: async (transaction) => {
                    migrationRuns += 1;
                    await transaction.execute('CREATE TABLE records (value TEXT NOT NULL)');
                },
            }],
            incumbentQueryFixture: {
                id: 'records-v1',
                run: async (transaction) => {
                    await transaction.query('SELECT value FROM records');
                },
            },
        });
        try {
            const initialStarts = observedWorkers.started;
            const controller = new AbortController();
            const cancelledOpen = open(controller.signal);
            controller.abort();
            await expect(cancelledOpen).rejects.toMatchObject({ code: 'daemon_database_cancelled' });
            expect(observedWorkers.started).toBe(initialStarts);

            const databases = await Promise.all([
                open(),
                open(),
                open(),
                open(),
            ]);

            expect(migrationRuns).toBe(1);
            expect(observedWorkers.started - initialStarts).toBe(1);
            expect(observedWorkers.live.size).toBe(0);
            let releaseFirstTransaction!: () => void;
            const firstTransactionGate = new Promise<void>((resolveGate) => {
                releaseFirstTransaction = resolveGate;
            });
            let markFirstTransactionEntered!: () => void;
            const firstTransactionEntered = new Promise<void>((resolveEntered) => {
                markFirstTransactionEntered = resolveEntered;
            });
            const firstTransaction = databases[0]!.transaction(async (transaction) => {
                markFirstTransactionEntered();
                await firstTransactionGate;
                await transaction.execute('INSERT INTO records (value) VALUES (?)', ['first']);
            });
            await firstTransactionEntered;

            let secondTransactionEntered = false;
            const secondTransaction = databases[3]!.transaction(async (transaction) => {
                secondTransactionEntered = true;
                await transaction.execute('INSERT INTO records (value) VALUES (?)', ['second']);
            });
            await Promise.resolve();
            expect(secondTransactionEntered).toBe(false);

            releaseFirstTransaction();
            await expect(firstTransaction).resolves.toBeUndefined();
            await expect(secondTransaction).resolves.toBeUndefined();
            expect(observedWorkers.started - initialStarts).toBe(2);
            expect(observedWorkers.live.size).toBe(1);
            await expect(databases[3]!.query('SELECT value FROM records ORDER BY value')).resolves.toEqual([
                { value: 'first' },
                { value: 'second' },
            ]);
            expect(observedWorkers.started - initialStarts).toBe(2);
        } finally {
            await owner.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it.each(['retained only', 'new declaration'] as const)('opens WAL-backed data on a full filesystem and recovers growth with %s', async (upgrade) => {
        const happyHomeDir = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const binding = {
            pluginId: 'acme.capture',
            occurrenceId: 'seed',
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        };
        const definition = {
            migrations: [{
                version: 1,
                id: 'create-events',
                async up(transaction: DaemonDatabaseMigrationTransaction) {
                    await transaction.execute('CREATE TABLE events (at INTEGER NOT NULL, payload BLOB NOT NULL)');
                },
            }],
            incumbentQueryFixture: {
                id: 'events-v1',
                async run(transaction: DaemonDatabaseMigrationReadTransaction) {
                    await transaction.query('SELECT at FROM events');
                },
            },
        };
        const declarations = [{
            id: 'capture',
            migrations: [{ version: 1, id: 'create-events' }],
            incumbentQueryFixtureId: 'events-v1',
            retention: [{ table: 'events', timeColumn: 'at' }],
        }];
        const databasePath = join(paths.storageDir, binding.pluginId, 'databases', 'capture.sqlite');
        let freeBytes = 512 * 1024 * 1024;
        const daemonDatabaseLimits = createMachinePluginDaemonDatabaseLimitsPolicy({
            readCapacity: async path => ({ status: 'known', path, observedAt: 1, freeBytes }),
        });
        const seed = createStablePluginDaemonDatabaseHost({ paths, daemonDatabaseLimits });
        const cold = createStablePluginDaemonDatabaseHost({ paths, daemonDatabaseLimits });
        const prepare = { ...binding, declarations, runtime: { capture: definition } };
        try {
            await seed.prepare(prepare);
            await seed.close();
            const writer = openSqliteDatabaseSync(databasePath);
            try {
                writer.exec('PRAGMA wal_autocheckpoint=0');
                const mainBytes = (await stat(databasePath)).size;
                writer.exec('INSERT INTO events VALUES (1, randomblob(65536))');
                expect((await stat(`${databasePath}-wal`)).size).toBeGreaterThan(0);
                expect((await stat(`${databasePath}-shm`)).size).toBeGreaterThan(0);
                expect((await stat(databasePath)).size).toBe(mainBytes);

                freeBytes = 0;
                const coldBinding = { ...binding, occurrenceId: 'cold' };
                const upgradedPrepare = upgrade === 'new declaration' ? {
                    declarations: [...declarations, { ...declarations[0]!, id: 'analytics', retention: [] }],
                    runtime: { ...prepare.runtime, analytics: definition },
                } : prepare;
                await cold.prepare({ ...upgradedPrepare, ...coldBinding });
                const database = await cold.bind(coldBinding).database('capture', definition);
                await expect(database.query('SELECT at FROM events')).resolves.toEqual([{ at: 1 }]);
                await expect(database.execute('INSERT INTO events VALUES (2, randomblob(4096))'))
                    .rejects.toMatchObject({ code: 'daemon_database_quota_exceeded' });
                await expect(database.query('SELECT at FROM events')).resolves.toEqual([{ at: 1 }]);
                if (upgrade === 'new declaration') {
                    await expect(cold.bind(coldBinding).database('analytics', definition))
                        .rejects.toMatchObject({ code: 'daemon_database_quota_exceeded' });
                }
                freeBytes = 512 * 1024 * 1024;
                await expect(database.execute('INSERT INTO events VALUES (2, randomblob(65536))'))
                    .resolves.toMatchObject({ changes: 1 });
                await expect(database.query('SELECT at FROM events ORDER BY at')).resolves.toEqual([{ at: 1 }, { at: 2 }]);
                if (upgrade === 'new declaration') {
                    const analytics = await cold.bind(coldBinding).database('analytics', definition);
                    await expect(analytics.query('SELECT at FROM events')).resolves.toEqual([]);
                }
                freeBytes = 45 * 1024 * 1024;
                await expect(database.execute('DELETE FROM events WHERE at = 1')).resolves.toMatchObject({ changes: 1 });
            } finally {
                writer.close();
            }
        } finally {
            await cold.close();
            await seed.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it.each(['matching', 'mismatched', 'missing'] as const)(
        'prepares a retained database on a cold host with a %s migration history',
        async (history) => {
            const happyHomeDir = await makeHappyHome();
            const paths = resolvePluginStorePaths({ happyHomeDir });
            const firstOwner = {
                pluginId: 'acme.indexer',
                paths,
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                limits: {
                    maximumDatabaseBytes: 1_048_576,
                    maximumInputBytes: 16_384,
                    maximumResultBytes: 16_384,
                    maximumResultRows: 100,
                    maximumAffectedRows: 1_000,
                    maximumElapsedMs: 5_000,
                },
            } as const;
            const initialMigration = {
                version: 1,
                id: 'create-records',
                up: async (transaction: import('@happier-dev/plugin-sdk/storage').DaemonDatabaseMigrationTransaction) => {
                    await transaction.execute('CREATE TABLE records (value TEXT NOT NULL)');
                },
            };
            const first = createPluginDaemonDatabaseOwner({
                ...firstOwner,
                declarations: [{
                    id: 'main',
                    migrations: [{ version: 1, id: initialMigration.id }],
                    incumbentQueryFixtureId: 'records-v1',
                }],
            });
            const databasePath = join(paths.storageDir, firstOwner.pluginId, 'databases', 'main.sqlite');
            const migrations = [
                { ...initialMigration, id: history === 'mismatched' ? 'different-history' : initialMigration.id },
                {
                    version: 2,
                    id: 'add-label',
                    up: async (transaction: import('@happier-dev/plugin-sdk/storage').DaemonDatabaseMigrationTransaction) => {
                        await transaction.execute('ALTER TABLE records ADD COLUMN label TEXT');
                    },
                },
            ];
            const successorDefinition = {
                migrations,
                incumbentQueryFixture: {
                    id: 'records-v2',
                    run: async (transaction: import('@happier-dev/plugin-sdk/storage').DaemonDatabaseMigrationReadTransaction) => {
                        await transaction.query('SELECT value, label FROM records');
                    },
                },
            };
            const host = createStablePluginDaemonDatabaseHost({
                paths,
                daemonDatabaseLimits: {
                    protocolMaximumDatabaseBytes: firstOwner.limits.maximumDatabaseBytes,
                    resolvePluginLimits: () => firstOwner.limits,
                },
            });
            try {
                const database = await first.storage.database('main', {
                    migrations: [initialMigration],
                    incumbentQueryFixture: {
                        id: 'records-v1',
                        run: async (transaction) => { await transaction.query('SELECT value FROM records'); },
                    },
                });
                await database.execute('INSERT INTO records VALUES (?)', ['retained']);
                await first.close();
                if (history === 'missing') {
                    const raw = openSqliteDatabaseSync(databasePath);
                    try {
                        raw.exec('DROP TABLE _happier_plugin_schema');
                    } finally {
                        raw.close();
                    }
                }

                const successor = {
                    pluginId: firstOwner.pluginId,
                    occurrenceId: 'cold',
                    signal: new AbortController().signal,
                    isOccurrenceCurrent: () => true,
                };
                const prepared = host.prepare({
                    ...successor,
                    declarations: [{
                        id: 'main',
                        migrations: migrations.map(({ version, id }) => ({ version, id })),
                        incumbentQueryFixtureId: successorDefinition.incumbentQueryFixture.id,
                    }],
                    runtime: { main: successorDefinition },
                });
                if (history === 'matching') {
                    await prepared;
                    const upgraded = await host.bind(successor).database('main', successorDefinition);
                    await expect(upgraded.query('SELECT value, label FROM records')).resolves.toEqual([
                        { value: 'retained', label: null },
                    ]);
                } else {
                    await expect(prepared).rejects.toMatchObject({
                        code: history === 'missing' ? 'daemon_database_ledger_invalid' : 'daemon_database_declaration_mismatch',
                    });
                    const raw = openSqliteDatabaseSync(databasePath);
                    try {
                        expect(raw.prepare('SELECT * FROM records').all()).toEqual([{ value: 'retained' }]);
                    } finally {
                        raw.close();
                    }
                }
            } finally {
                await host.close();
                await first.close();
                await rm(happyHomeDir, { recursive: true, force: true });
            }
        },
    );

    it('refuses a retained migration when the carried prior fixture identity was altered', async () => {
        const happyHomeDir = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const limits = {
            maximumDatabaseBytes: 1_048_576,
            maximumInputBytes: 16_384,
            maximumResultBytes: 16_384,
            maximumResultRows: 100,
            maximumAffectedRows: 1_000,
            maximumElapsedMs: 5_000,
        } as const;
        const first = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits,
            declarations: [{
                id: 'main',
                migrations: [{ version: 1, id: 'create-records' }],
                incumbentQueryFixtureId: 'records-v1',
            }],
        });
        try {
            await first.storage.database('main', {
                migrations: [{
                    version: 1,
                    id: 'create-records',
                    up: async (transaction) => {
                        await transaction.execute('CREATE TABLE records (value TEXT NOT NULL)');
                    },
                }],
                incumbentQueryFixture: {
                    id: 'records-v1',
                    run: async (transaction) => {
                        await transaction.query('SELECT value FROM records');
                    },
                },
            });
            const incumbentContracts = new Map(
                first.readPreparedContracts().map((contract) => [
                    contract.id,
                    {
                        ...contract,
                        incumbentQueryFixture: {
                            ...contract.incumbentQueryFixture,
                            id: 'altered-records-v1',
                        },
                    },
                ]),
            );
            await first.close();

            const candidate = createPluginDaemonDatabaseOwner({
                pluginId: 'acme.indexer',
                paths,
                signal: new AbortController().signal,
                isOccurrenceCurrent: () => true,
                limits,
                incumbentContracts,
                declarations: [{
                    id: 'main',
                    migrations: [
                        { version: 1, id: 'create-records' },
                        { version: 2, id: 'add-label' },
                    ],
                    incumbentQueryFixtureId: 'records-v2',
                }],
            });
            try {
                await expect(candidate.storage.database('main', {
                    migrations: [
                        { version: 1, id: 'create-records', up: async () => undefined },
                        {
                            version: 2,
                            id: 'add-label',
                            up: async (transaction) => {
                                await transaction.execute('ALTER TABLE records ADD COLUMN label TEXT');
                            },
                        },
                    ],
                    incumbentQueryFixture: {
                        id: 'records-v2',
                        run: async (transaction) => {
                            await transaction.query('SELECT value FROM records');
                        },
                    },
                })).rejects.toMatchObject({
                    code: 'daemon_database_migration_requires_future_contract',
                });
            } finally {
                await candidate.close();
            }

            const raw = openSqliteDatabaseSync(join(paths.storageDir, 'acme.indexer', 'databases', 'main.sqlite'));
            try {
                expect(raw.prepare('PRAGMA table_info(records)').all()).not.toEqual(
                    expect.arrayContaining([expect.objectContaining({ name: 'label' })]),
                );
                expect(raw.prepare(`SELECT version, id FROM _happier_plugin_schema ORDER BY version`).all()).toEqual([
                    { version: 1, id: 'create-records' },
                ]);
            } finally {
                raw.close();
            }
        } finally {
            await first.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

    it('rolls back a candidate migration and reports a future-contract refusal when its exact incumbent fixture is invalid', async () => {
        const happyHomeDir = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir });
        const controller = new AbortController();
        const limits = {
            maximumDatabaseBytes: 1_048_576,
            maximumInputBytes: 16_384,
            maximumResultBytes: 16_384,
            maximumResultRows: 100,
            maximumAffectedRows: 1_000,
            maximumElapsedMs: 5_000,
        } as const;
        const first = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.indexer',
            paths,
            signal: controller.signal,
            isOccurrenceCurrent: () => true,
            limits,
            declarations: [{
                id: 'main',
                migrations: [{ version: 1, id: 'create-records' }],
                incumbentQueryFixtureId: 'records-v1',
            }],
        });
        const databaseFilePath = join(paths.storageDir, 'acme.indexer', 'databases', 'main.sqlite');
        try {
            const initial = await first.storage.database('main', {
                migrations: [{
                    version: 1,
                    id: 'create-records',
                    up: async (transaction) => {
                        await transaction.execute('CREATE TABLE records (value TEXT NOT NULL)');
                    },
                }],
                // A candidate cannot make a CTE-backed mutation look like an
                // incumbent query fixture.
                incumbentQueryFixture: {
                    id: 'records-v1',
                    run: async (transaction) => {
                        await transaction.query(`
                            WITH retained_records AS (
                                SELECT value FROM records
                            )
                            DELETE FROM records
                            WHERE value IN (SELECT value FROM retained_records)
                        `);
                    },
                },
            });
            await initial.execute('INSERT INTO records (value) VALUES (?)', ['retained']);
            const incumbentContracts = new Map(
                first.readPreparedContracts().map((contract) => [
                    contract.id,
                    contract,
                ]),
            );
            await first.close();

            const candidate = createPluginDaemonDatabaseOwner({
                pluginId: 'acme.indexer',
                paths,
                signal: controller.signal,
                isOccurrenceCurrent: () => true,
                limits,
                incumbentContracts,
                declarations: [{
                    id: 'main',
                    migrations: [
                        { version: 1, id: 'create-records' },
                        { version: 2, id: 'add-label' },
                    ],
                    incumbentQueryFixtureId: 'records-v2',
                }],
            });
            try {
                await expect(candidate.storage.database('main', {
                    migrations: [
                        {
                            version: 1,
                            id: 'create-records',
                            up: async () => undefined,
                        },
                        {
                            version: 2,
                            id: 'add-label',
                            up: async (transaction) => {
                                await transaction.execute('ALTER TABLE records ADD COLUMN label TEXT');
                            },
                        },
                    ],
                    incumbentQueryFixture: {
                        id: 'records-v2',
                        run: async (transaction) => {
                            await transaction.query('SELECT value FROM records');
                        },
                    },
                })).rejects.toMatchObject({
                    code: 'daemon_database_migration_requires_future_contract',
                    message: expect.stringContaining('read-only'),
                });
            } finally {
                await candidate.close();
            }

            const raw = openSqliteDatabaseSync(databaseFilePath);
            try {
                expect(raw.prepare('SELECT value FROM records').all()).toEqual([{ value: 'retained' }]);
                expect(raw.prepare(`SELECT version, id FROM _happier_plugin_schema ORDER BY version`).all()).toEqual([
                    { version: 1, id: 'create-records' },
                ]);
                expect(raw.prepare('PRAGMA table_info(records)').all()).not.toEqual(
                    expect.arrayContaining([expect.objectContaining({ name: 'label' })]),
                );
            } finally {
                raw.close();
            }
        } finally {
            await first.close();
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    });

});
