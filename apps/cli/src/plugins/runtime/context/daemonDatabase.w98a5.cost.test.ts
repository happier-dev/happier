import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import type {
    DaemonDatabaseMigrationReadTransaction,
    DaemonDatabaseMigrationTransaction,
} from '@happier-dev/plugin-sdk/storage';

import { openSqliteDatabaseSync } from '@/daemon/persistence/sqliteSync';
import { resolvePluginStorePaths } from '@/plugins/store/paths';

import {
    createPluginDaemonDatabaseOwner,
    createStablePluginDaemonDatabaseHost,
    type PluginDaemonDatabaseLimitsPolicy,
} from './daemonDatabase';

const observedWorkerRequests = vi.hoisted((): unknown[] => []);
const observedWorkerResponses = vi.hoisted((): unknown[] => []);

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
        // Real SQLite worker child under TSX, matching daemonDatabase.test.ts.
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
                        // Ignore incomplete or non-JSON diagnostic lines.
                    }
                }
            });
            if (child.stdin) {
                const originalWrite = child.stdin.write.bind(child.stdin);
                let stdinBuffered = '';
                child.stdin.write = ((chunk: unknown, ...rest: unknown[]) => {
                    if (typeof chunk === 'string' || Buffer.isBuffer(chunk)) {
                        stdinBuffered += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
                        while (true) {
                            const newline = stdinBuffered.indexOf('\n');
                            if (newline < 0) break;
                            const line = stdinBuffered.slice(0, newline);
                            stdinBuffered = stdinBuffered.slice(newline + 1);
                            if (!line.trim()) continue;
                            try {
                                observedWorkerRequests.push(JSON.parse(line) as unknown);
                            } catch {
                                // Ignore incomplete or non-JSON diagnostic lines.
                            }
                        }
                    }
                    return (originalWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
                }) as typeof child.stdin.write;
            }
            return child;
        }),
    };
});

async function makeHappyHome(): Promise<string> {
    return await mkdtemp(join(tmpdir(), 'happier-plugin-db-w98a5-'));
}

async function fileSizeOrZero(path: string): Promise<number> {
    try {
        return (await stat(path)).size;
    } catch {
        return 0;
    }
}

async function measureSqliteFootprint(dbPath: string): Promise<Readonly<{
    autoVacuum: number;
    pageSize: number;
    pageCount: number;
    freelistCount: number;
    pageBytes: number;
    mainBytes: number;
    walBytes: number;
    diskBytes: number;
}>> {
    const raw = openSqliteDatabaseSync(dbPath);
    try {
        const autoVacuum = (raw.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum: number }).auto_vacuum;
        const pageSize = (raw.prepare('PRAGMA page_size').get() as { page_size: number }).page_size;
        const pageCount = (raw.prepare('PRAGMA page_count').get() as { page_count: number }).page_count;
        const freelistCount = (raw.prepare('PRAGMA freelist_count').get() as { freelist_count: number }).freelist_count;
        const mainBytes = await fileSizeOrZero(dbPath);
        const walBytes = await fileSizeOrZero(`${dbPath}-wal`);
        return {
            autoVacuum,
            pageSize,
            pageCount,
            freelistCount,
            pageBytes: pageSize * pageCount,
            mainBytes,
            walBytes,
            diskBytes: mainBytes + walBytes,
        };
    } finally {
        raw.close();
    }
}

function createEventsDatabaseDefinition() {
    return {
        migrations: [{
            version: 1,
            id: 'create-events',
            up: async (tx: DaemonDatabaseMigrationTransaction) => {
                await tx.execute(
                    'CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, payload TEXT NOT NULL)',
                );
                await tx.execute('CREATE INDEX events_by_at ON events(at)');
            },
        }],
        incumbentQueryFixture: {
            id: 'events-v1',
            run: async (tx: DaemonDatabaseMigrationReadTransaction) => {
                await tx.query('SELECT COUNT(*) AS count FROM events');
            },
        },
    };
}

function createMultiTableEventsDatabaseDefinition() {
    return {
        migrations: [{
            version: 1,
            id: 'create-multi-events',
            up: async (tx: DaemonDatabaseMigrationTransaction) => {
                await tx.execute(
                    'CREATE TABLE events_primary (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, payload TEXT NOT NULL)',
                );
                await tx.execute('CREATE INDEX events_primary_by_at ON events_primary(at)');
                await tx.execute(
                    'CREATE TABLE events_secondary (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, payload TEXT NOT NULL)',
                );
                await tx.execute('CREATE INDEX events_secondary_by_at ON events_secondary(at)');
            },
        }],
        incumbentQueryFixture: {
            id: 'multi-events-v1',
            run: async (tx: DaemonDatabaseMigrationReadTransaction) => {
                await tx.query('SELECT COUNT(*) AS count FROM events_primary');
            },
        },
    };
}

function execSqlSince(startIndex: number): readonly string[] {
    return observedWorkerRequests
        .slice(startIndex)
        .filter((frame): frame is Readonly<{ kind: string; sql: string }> => (
            Boolean(frame)
            && typeof frame === 'object'
            && (frame as { kind?: unknown }).kind === 'exec'
            && typeof (frame as { sql?: unknown }).sql === 'string'
        ))
        .map(frame => frame.sql);
}

function getSqlSince(startIndex: number): readonly string[] {
    return observedWorkerRequests
        .slice(startIndex)
        .filter((frame): frame is Readonly<{ kind: string; sql: string }> => (
            Boolean(frame)
            && typeof frame === 'object'
            && (frame as { kind?: unknown }).kind === 'get'
            && typeof (frame as { sql?: unknown }).sql === 'string'
        ))
        .map(frame => frame.sql);
}

const workerTestTimeoutMs = 120_000;

describe('W98A-5 plugin daemon SQLite incremental vacuum and retention reclamation', () => {
    it('reclaims SQLite pages and WAL bytes after retention pruning and clears plugin-wide quota lockout', async () => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const definition = createEventsDatabaseDefinition();
        const maximumDatabaseBytes = 262_144; // 256 KiB (64 x 4 KiB pages)
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.telemetry',
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 10_000,
            },
            declarations: [
                {
                    id: 'capture',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                    retention: [{ table: 'events', timeColumn: 'at' }],
                },
                {
                    id: 'analytics',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                },
            ],
        });
        const capturePath = join(paths.storageDir, 'acme.telemetry', 'databases', 'capture.sqlite');
        try {
            const capture = await owner.storage.database('capture', definition);
            const analytics = await owner.storage.database('analytics', definition);

            // Fill capture to ~75-85% of the 256 KiB plugin quota (95 expired + 5 recent rows).
            const payload = 'a'.repeat(1_800);
            await capture.transaction(async (tx) => {
                for (let index = 0; index < 95; index += 1) {
                    await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [0, payload]);
                }
                for (let index = 0; index < 5; index += 1) {
                    await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                }
            });

            const beforePrune = await measureSqliteFootprint(capturePath);
            expect(beforePrune.pageBytes).toBeGreaterThanOrEqual(Math.floor(maximumDatabaseBytes * 0.7));
            expect(beforePrune.pageBytes).toBeLessThanOrEqual(maximumDatabaseBytes);

            const pass = await owner.runRetention(1, 86_400_000);
            expect(pass.pruned).toBe(95);

            const afterPrune = await measureSqliteFootprint(capturePath);

            // Attempt a fresh batch (~115 KiB, ~44% of the 256 KiB quota) in the sibling DB
            // sharing the same plugin quota. Without page reclamation, capture stays pinned
            // at ~200 KiB and this insert permanently fails with daemon_database_quota_exceeded.
            let postRetentionInsertOutcome = 'ok';
            try {
                await analytics.transaction(async (tx) => {
                    for (let index = 0; index < 55; index += 1) {
                        await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                    }
                });
            } catch (error) {
                postRetentionInsertOutcome = (error as { code?: string })?.code ?? String(error);
            }

            console.log(JSON.stringify({
                metric: 'w98a5_retention_reclaim',
                maximumDatabaseBytes,
                autoVacuum: afterPrune.autoVacuum,
                beforePrunePageCount: beforePrune.pageCount,
                afterPrunePageCount: afterPrune.pageCount,
                beforePrunePageBytes: beforePrune.pageBytes,
                afterPrunePageBytes: afterPrune.pageBytes,
                beforePruneMainBytes: beforePrune.mainBytes,
                beforePruneWalBytes: beforePrune.walBytes,
                beforePruneDiskBytes: beforePrune.diskBytes,
                afterPruneMainBytes: afterPrune.mainBytes,
                afterPruneWalBytes: afterPrune.walBytes,
                afterPruneDiskBytes: afterPrune.diskBytes,
                postRetentionInsertOutcome,
            }));

            expect(afterPrune.autoVacuum).toBe(2);
            expect(afterPrune.pageCount).toBeLessThan(Math.floor(beforePrune.pageCount * 0.35));
            expect(afterPrune.diskBytes).toBeLessThan(Math.floor(beforePrune.diskBytes * 0.35));
            expect(afterPrune.walBytes).toBe(0);
            expect(postRetentionInsertOutcome).toBe('ok');

            // Follow-up inserts into capture itself also succeed cleanly within quota.
            await capture.transaction(async (tx) => {
                for (let index = 0; index < 15; index += 1) {
                    await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                }
            });
            expect(await capture.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 20 }]);
            expect(await analytics.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 55 }]);
        } finally {
            await owner.close();
            await rm(home, { recursive: true, force: true });
        }
    }, workerTestTimeoutMs);

    it('releases Machine allocation committedBytes and cold-opened WAL overhead after retention pruning', async () => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const definition = createEventsDatabaseDefinition();
        const pluginId = 'acme.telemetry';
        const maximumDatabaseBytes = 262_144;
        const declarations = [
            {
                id: 'capture',
                migrations: [{ version: 1, id: 'create-events' }],
                incumbentQueryFixtureId: 'events-v1',
                retention: [{ table: 'events', timeColumn: 'at' }],
            },
            {
                id: 'analytics',
                migrations: [{ version: 1, id: 'create-events' }],
                incumbentQueryFixtureId: 'events-v1',
            },
        ];
        const binding = {
            pluginId,
            occurrenceId: 'seed',
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
        };
        const capturePath = join(paths.storageDir, pluginId, 'databases', 'capture.sqlite');
        const observedCommittedBytes: number[] = [];
        const limitsPolicy: PluginDaemonDatabaseLimitsPolicy = {
            protocolMaximumDatabaseBytes: maximumDatabaseBytes,
            resolvePluginLimits: () => ({
                maximumDatabaseBytes,
                protocolMaximumDatabaseBytes: maximumDatabaseBytes,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 10_000,
                readGrowthAllowance: async (committedBytes = 0) => {
                    observedCommittedBytes.push(committedBytes);
                    return {
                        availableBytes: Math.max(0, maximumDatabaseBytes - committedBytes),
                        limitedBy: 'pluginQuota' as const,
                    };
                },
            }),
        };
        const seedHost = createStablePluginDaemonDatabaseHost({ paths, daemonDatabaseLimits: limitsPolicy });
        const coldHost = createStablePluginDaemonDatabaseHost({ paths, daemonDatabaseLimits: limitsPolicy });
        try {
            await seedHost.prepare({
                ...binding,
                declarations,
                runtime: { capture: definition, analytics: definition },
            });
            const seedCapture = await seedHost.bind(binding).database('capture', definition);
            const payload = 'b'.repeat(1_800);
            await seedCapture.transaction(async (tx) => {
                for (let index = 0; index < 90; index += 1) {
                    await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [0, payload]);
                }
                for (let index = 0; index < 5; index += 1) {
                    await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                }
            });
            await seedHost.close();

            // Leave uncheckpointed WAL frames on disk so cold open carries non-zero retainedOverheadBytes.
            const externalWriter = openSqliteDatabaseSync(capturePath);
            try {
                externalWriter.exec('PRAGMA wal_autocheckpoint=0');
                for (let index = 0; index < 5; index += 1) {
                    externalWriter.prepare('INSERT INTO events (at, payload) VALUES (?, ?)').run(0, payload);
                }
            } finally {
                externalWriter.close();
            }

            const coldBinding = { ...binding, occurrenceId: 'cold' };
            await coldHost.prepare({
                ...coldBinding,
                declarations,
                runtime: { capture: definition, analytics: definition },
            });
            const beforePrune = await measureSqliteFootprint(capturePath);

            const pass = await coldHost.runRetention(1, 86_400_000);
            expect(pass.pruned).toBe(95);
            const afterPrune = await measureSqliteFootprint(capturePath);

            observedCommittedBytes.length = 0;
            const coldAnalytics = await coldHost.bind(coldBinding).database('analytics', definition);
            let growthOutcome = 'ok';
            try {
                await coldAnalytics.transaction(async (tx) => {
                    for (let index = 0; index < 50; index += 1) {
                        await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                    }
                });
            } catch (error) {
                growthOutcome = (error as { code?: string })?.code ?? String(error);
            }

            const postPruneCommittedBytes = observedCommittedBytes[0] ?? -1;
            console.log(JSON.stringify({
                metric: 'w98a5_machine_allocation_reclaim',
                beforePruneDiskBytes: beforePrune.diskBytes,
                afterPruneDiskBytes: afterPrune.diskBytes,
                postPruneCommittedBytes,
                growthOutcome,
            }));

            expect(afterPrune.walBytes).toBe(0);
            expect(postPruneCommittedBytes).toBeGreaterThan(0);
            expect(postPruneCommittedBytes).toBeLessThan(Math.floor(beforePrune.pageBytes * 0.5));
            expect(growthOutcome).toBe('ok');
        } finally {
            await coldHost.close();
            await seedHost.close();
            await rm(home, { recursive: true, force: true });
        }
    }, workerTestTimeoutMs);

    it('keeps the plugin SQL firewall intact against plugin-issued PRAGMA and VACUUM statements', async () => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const definition = createEventsDatabaseDefinition();
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.firewall',
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes: 262_144,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 10_000,
            },
            declarations: [{
                id: 'capture',
                migrations: [{ version: 1, id: 'create-events' }],
                incumbentQueryFixtureId: 'events-v1',
                retention: [{ table: 'events', timeColumn: 'at' }],
            }],
        });
        try {
            const database = await owner.storage.database('capture', definition);
            for (const sql of [
                'PRAGMA auto_vacuum = INCREMENTAL',
                'PRAGMA incremental_vacuum',
                'PRAGMA wal_checkpoint(TRUNCATE)',
                'VACUUM',
            ]) {
                await expect(database.execute(sql)).rejects.toMatchObject({
                    code: 'daemon_database_statement_forbidden',
                });
                await expect(database.query(sql)).rejects.toMatchObject({
                    code: 'daemon_database_statement_forbidden',
                });
            }
        } finally {
            await owner.close();
            await rm(home, { recursive: true, force: true });
        }
    }, workerTestTimeoutMs);

    it('avoids unnecessary vacuum and checkpoint churn when runRetention prunes zero rows', async () => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const definition = createEventsDatabaseDefinition();
        const owner = createPluginDaemonDatabaseOwner({
            pluginId: 'acme.nochurn',
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes: 262_144,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 10_000,
            },
            declarations: [{
                id: 'capture',
                migrations: [{ version: 1, id: 'create-events' }],
                incumbentQueryFixtureId: 'events-v1',
                retention: [{ table: 'events', timeColumn: 'at' }],
            }],
        });
        try {
            const database = await owner.storage.database('capture', definition);
            await database.transaction(async (tx) => {
                for (let index = 0; index < 10; index += 1) {
                    await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, 'recent']);
                }
            });

            const startZeroPrune = observedWorkerResponses.length;
            const zeroPass = await owner.runRetention(1, 86_399_999);
            const zeroPruneReplies = observedWorkerResponses.slice(startZeroPrune) as readonly Readonly<{
                ok?: boolean;
                result?: { kind?: string; row?: { page_count?: unknown; page_size?: unknown } };
            }>[];
            const zeroPruneControlStatements = zeroPruneReplies.filter(reply => reply.result?.kind === 'void').length;
            const zeroPrunePageReads = zeroPruneReplies.filter(reply => (
                reply.result?.row?.page_count !== undefined && reply.result?.row?.page_size !== undefined
            )).length;

            expect(zeroPass.pruned).toBe(0);
            // Only BEGIN IMMEDIATE + COMMIT and the transaction's single page accounting check.
            expect(zeroPruneControlStatements).toBe(2);
            expect(zeroPrunePageReads).toBe(1);

            const startActivePrune = observedWorkerResponses.length;
            const activePass = await owner.runRetention(1, 172_800_000);
            const activePruneReplies = observedWorkerResponses.slice(startActivePrune) as readonly Readonly<{
                ok?: boolean;
                result?: { kind?: string; row?: { page_count?: unknown; page_size?: unknown } };
            }>[];
            const activePruneControlStatements = activePruneReplies.filter(reply => reply.result?.kind === 'void').length;
            const activePrunePageReads = activePruneReplies.filter(reply => (
                reply.result?.row?.page_count !== undefined && reply.result?.row?.page_size !== undefined
            )).length;

            console.log(JSON.stringify({
                metric: 'w98a5_zero_prune_churn',
                zeroPruneControlStatements,
                zeroPrunePageReads,
                activePruneControlStatements,
                activePrunePageReads,
            }));

            expect(activePass.pruned).toBe(10);
            // BEGIN + COMMIT + PRAGMA incremental_vacuum + PRAGMA wal_checkpoint(TRUNCATE).
            expect(activePruneControlStatements).toBe(4);
            // Transaction commit page accounting + post-reclaim page accounting refresh.
            expect(activePrunePageReads).toBe(2);
        } finally {
            await owner.close();
            await rm(home, { recursive: true, force: true });
        }
    }, workerTestTimeoutMs);

    it('upgrades a populated legacy auto_vacuum=NONE predecessor database on first retention pass, clears sibling quota lockout, and uses incremental_vacuum on subsequent passes', async () => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const definition = createEventsDatabaseDefinition();
        const pluginId = 'acme.legacy';
        const maximumDatabaseBytes = 262_144; // 256 KiB (64 x 4 KiB pages)
        const capturePath = join(paths.storageDir, pluginId, 'databases', 'capture.sqlite');
        const payload = 'L'.repeat(1_800);

        // Create a real pre-W98A-5 predecessor SQLite database on disk BEFORE opening
        // through createPluginDaemonDatabaseOwner (auto_vacuum=NONE, WAL, ~80% of quota).
        await mkdir(dirname(capturePath), { recursive: true });
        const legacyRaw = openSqliteDatabaseSync(capturePath);
        try {
            legacyRaw.exec('PRAGMA auto_vacuum = NONE');
            legacyRaw.exec('PRAGMA journal_mode = WAL');
            legacyRaw.exec('PRAGMA synchronous = NORMAL');
            legacyRaw.exec('PRAGMA foreign_keys = ON');
            legacyRaw.exec(
                'CREATE TABLE _happier_plugin_schema ('
                + 'version INTEGER PRIMARY KEY CHECK (version > 0), '
                + 'id TEXT NOT NULL UNIQUE'
                + ')',
            );
            legacyRaw.prepare('INSERT INTO _happier_plugin_schema (version, id) VALUES (?, ?)').run(1, 'create-events');
            legacyRaw.exec(
                'CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, payload TEXT NOT NULL)',
            );
            legacyRaw.exec('CREATE INDEX events_by_at ON events(at)');
            const insert = legacyRaw.prepare('INSERT INTO events (at, payload) VALUES (?, ?)');
            legacyRaw.exec('BEGIN IMMEDIATE');
            for (let index = 0; index < 95; index += 1) {
                insert.run(0, payload);
            }
            for (let index = 0; index < 5; index += 1) {
                insert.run(86_400_000, payload);
            }
            legacyRaw.exec('COMMIT');
        } finally {
            legacyRaw.close();
        }

        const predecessorInitial = await measureSqliteFootprint(capturePath);
        expect(predecessorInitial.autoVacuum).toBe(0);
        expect(predecessorInitial.pageCount).toBeGreaterThanOrEqual(50);
        expect(predecessorInitial.pageBytes).toBeGreaterThanOrEqual(Math.floor(maximumDatabaseBytes * 0.7));
        expect(predecessorInitial.pageBytes).toBeLessThanOrEqual(maximumDatabaseBytes);

        const owner = createPluginDaemonDatabaseOwner({
            pluginId,
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 10_000,
            },
            declarations: [
                {
                    id: 'capture',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                    retention: [{ table: 'events', timeColumn: 'at' }],
                },
                {
                    id: 'analytics',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                },
            ],
        });

        try {
            const capture = await owner.storage.database('capture', definition);
            const analytics = await owner.storage.database('analytics', definition);

            // Opening a legacy DB must not silently run a blocking VACUUM before retention.
            const beforePass1 = await measureSqliteFootprint(capturePath);
            expect(beforePass1.autoVacuum).toBe(0);

            const pass1ReqStart = observedWorkerRequests.length;
            const pass1 = await owner.runRetention(1, 86_400_000);
            expect(pass1.pruned).toBe(95);
            const pass1ExecSql = execSqlSince(pass1ReqStart);
            const afterPass1 = await measureSqliteFootprint(capturePath);

            // Attempt a sibling write (~115 KiB) that fits in the reclaimed quota.
            // Without legacy auto_vacuum upgrade, capture stays pinned at ~54 pages and
            // this sibling write fails with daemon_database_quota_exceeded.
            let siblingWriteOutcome = 'ok';
            try {
                await analytics.transaction(async (tx) => {
                    for (let index = 0; index < 55; index += 1) {
                        await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                    }
                });
            } catch (error) {
                siblingWriteOutcome = (error as { code?: string })?.code ?? String(error);
            }

            // SQL firewall parity on the legacy-opened DB: plugin PRAGMA/VACUUM stays forbidden.
            for (const sql of [
                'PRAGMA auto_vacuum = INCREMENTAL',
                'PRAGMA incremental_vacuum',
                'PRAGMA wal_checkpoint(TRUNCATE)',
                'VACUUM',
            ]) {
                await expect(capture.execute(sql)).rejects.toMatchObject({
                    code: 'daemon_database_statement_forbidden',
                });
                await expect(capture.query(sql)).rejects.toMatchObject({
                    code: 'daemon_database_statement_forbidden',
                });
            }

            console.log(JSON.stringify({
                metric: 'w98a5_legacy_predecessor_upgrade',
                maximumDatabaseBytes,
                beforePass1AutoVacuum: beforePass1.autoVacuum,
                afterPass1AutoVacuum: afterPass1.autoVacuum,
                beforePass1PageCount: beforePass1.pageCount,
                afterPass1PageCount: afterPass1.pageCount,
                beforePass1DiskBytes: beforePass1.diskBytes,
                afterPass1MainBytes: afterPass1.mainBytes,
                afterPass1WalBytes: afterPass1.walBytes,
                afterPass1DiskBytes: afterPass1.diskBytes,
                siblingWriteOutcome,
                pass1RanVacuum: pass1ExecSql.includes('VACUUM'),
                pass1RanIncrementalVacuum: pass1ExecSql.includes('PRAGMA incremental_vacuum'),
            }));

            expect(afterPass1.autoVacuum).toBe(2);
            expect(afterPass1.pageCount).toBeLessThanOrEqual(12);
            expect(afterPass1.pageCount).toBeLessThan(Math.floor(beforePass1.pageCount * 0.35));
            expect(afterPass1.diskBytes).toBeLessThan(Math.floor(beforePass1.diskBytes * 0.35));
            expect(afterPass1.walBytes).toBe(0);
            expect(siblingWriteOutcome).toBe('ok');
            expect(pass1ExecSql).toContain('PRAGMA auto_vacuum=INCREMENTAL');
            expect(pass1ExecSql).toContain('VACUUM');
            expect(pass1ExecSql).toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(pass1ExecSql).not.toContain('PRAGMA incremental_vacuum');

            // Populate capture again and verify a SECOND retention pass uses cheap
            // PRAGMA incremental_vacuum without repeating full VACUUM.
            await capture.transaction(async (tx) => {
                for (let index = 0; index < 30; index += 1) {
                    await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                }
                for (let index = 0; index < 5; index += 1) {
                    await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [172_800_000, payload]);
                }
            });
            const beforePass2 = await measureSqliteFootprint(capturePath);
            expect(beforePass2.autoVacuum).toBe(2);
            expect(beforePass2.pageCount).toBeGreaterThan(afterPass1.pageCount + 10);

            const pass2ReqStart = observedWorkerRequests.length;
            const pass2 = await owner.runRetention(1, 172_800_000);
            const pass2ExecSql = execSqlSince(pass2ReqStart);
            const afterPass2 = await measureSqliteFootprint(capturePath);

            console.log(JSON.stringify({
                metric: 'w98a5_legacy_predecessor_second_pass',
                beforePass2PageCount: beforePass2.pageCount,
                afterPass2PageCount: afterPass2.pageCount,
                afterPass2AutoVacuum: afterPass2.autoVacuum,
                afterPass2WalBytes: afterPass2.walBytes,
                pass2RanVacuum: pass2ExecSql.includes('VACUUM'),
                pass2RanIncrementalVacuum: pass2ExecSql.includes('PRAGMA incremental_vacuum'),
            }));

            expect(pass2.pruned).toBe(35);
            expect(afterPass2.autoVacuum).toBe(2);
            expect(afterPass2.pageCount).toBeLessThanOrEqual(12);
            expect(afterPass2.pageCount).toBeLessThan(Math.floor(beforePass2.pageCount * 0.6));
            expect(afterPass2.walBytes).toBe(0);
            expect(pass2ExecSql).toContain('PRAGMA incremental_vacuum');
            expect(pass2ExecSql).toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(pass2ExecSql).not.toContain('VACUUM');
            expect(pass2ExecSql).not.toContain('PRAGMA auto_vacuum=INCREMENTAL');

            expect(await capture.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 5 }]);
            expect(await analytics.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 55 }]);
        } finally {
            await owner.close();
            await rm(home, { recursive: true, force: true });
        }
    }, workerTestTimeoutMs);

    it('recovers an already-pruned legacy auto_vacuum=NONE predecessor database when runRetention prunes zero rows, clears sibling quota lockout, avoids repeat churn, and measures the one-time rewrite tail', async () => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const definition = createEventsDatabaseDefinition();
        const pluginId = 'acme.prepruned';
        const maximumDatabaseBytes = 262_144; // 256 KiB (64 x 4 KiB pages)
        const capturePath = join(paths.storageDir, pluginId, 'databases', 'capture.sqlite');
        const payload = 'P'.repeat(1_800);

        // Create a real pre-upgrade predecessor SQLite database on disk (auto_vacuum=NONE, WAL),
        // fill it to ~87% of quota (95 expired + 5 recent rows), and DELETE the 95 expired rows
        // BEFORE upgrading — reproducing a user upgrading after legacy retention already pruned rows.
        await mkdir(dirname(capturePath), { recursive: true });
        const legacyRaw = openSqliteDatabaseSync(capturePath);
        try {
            legacyRaw.exec('PRAGMA auto_vacuum = NONE');
            legacyRaw.exec('PRAGMA journal_mode = WAL');
            legacyRaw.exec('PRAGMA synchronous = NORMAL');
            legacyRaw.exec('PRAGMA foreign_keys = ON');
            legacyRaw.exec(
                'CREATE TABLE _happier_plugin_schema ('
                + 'version INTEGER PRIMARY KEY CHECK (version > 0), '
                + 'id TEXT NOT NULL UNIQUE'
                + ')',
            );
            legacyRaw.prepare('INSERT INTO _happier_plugin_schema (version, id) VALUES (?, ?)').run(1, 'create-events');
            legacyRaw.exec(
                'CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, payload TEXT NOT NULL)',
            );
            legacyRaw.exec('CREATE INDEX events_by_at ON events(at)');
            const insert = legacyRaw.prepare('INSERT INTO events (at, payload) VALUES (?, ?)');
            legacyRaw.exec('BEGIN IMMEDIATE');
            for (let index = 0; index < 95; index += 1) {
                insert.run(0, payload);
            }
            for (let index = 0; index < 5; index += 1) {
                insert.run(86_400_000, payload);
            }
            legacyRaw.exec('COMMIT');

            // Pre-upgrade retention already deleted the 95 expired rows while auto_vacuum=NONE.
            legacyRaw.exec('BEGIN IMMEDIATE');
            const deleted = legacyRaw.prepare('DELETE FROM events WHERE at < ?').run(86_400_000) as { changes?: number | bigint };
            expect(deleted.changes).toBe(95);
            legacyRaw.exec('COMMIT');
        } finally {
            legacyRaw.close();
        }

        const predecessorInitial = await measureSqliteFootprint(capturePath);
        expect(predecessorInitial.autoVacuum).toBe(0);
        expect(predecessorInitial.pageCount).toBeGreaterThanOrEqual(50);
        expect(predecessorInitial.freelistCount).toBeGreaterThan(30);
        expect(predecessorInitial.pageBytes).toBeGreaterThanOrEqual(Math.floor(maximumDatabaseBytes * 0.7));
        expect(predecessorInitial.pageBytes).toBeLessThanOrEqual(maximumDatabaseBytes);

        const owner = createPluginDaemonDatabaseOwner({
            pluginId,
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 10_000,
            },
            declarations: [
                {
                    id: 'capture',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                    retention: [{ table: 'events', timeColumn: 'at' }],
                },
                {
                    id: 'analytics',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                },
            ],
        });

        try {
            const capture = await owner.storage.database('capture', definition);
            const analytics = await owner.storage.database('analytics', definition);

            // Opening and querying a pre-pruned legacy DB must not run a blocking VACUUM.
            // Running one read also warms the worker so pass1/pass2 timing excludes TSX startup.
            await capture.query('SELECT 1 AS ready');
            const beforePass1 = await measureSqliteFootprint(capturePath);
            expect(beforePass1.autoVacuum).toBe(0);
            expect(beforePass1.freelistCount).toBeGreaterThan(30);

            const pass1ReqStart = observedWorkerRequests.length;
            const pass1StartMs = performance.now();
            const pass1 = await owner.runRetention(1, 86_400_000);
            const pass1DurationMs = Number((performance.now() - pass1StartMs).toFixed(2));
            const pass1ExecSql = execSqlSince(pass1ReqStart);
            const afterPass1 = await measureSqliteFootprint(capturePath);

            expect(pass1.pruned).toBe(0);

            // Sibling 55-row (~115 KiB) write must succeed once the already-pruned legacy DB is recovered.
            let siblingWriteOutcome = 'ok';
            try {
                await analytics.transaction(async (tx) => {
                    for (let index = 0; index < 55; index += 1) {
                        await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                    }
                });
            } catch (error) {
                siblingWriteOutcome = (error as { code?: string })?.code ?? String(error);
            }

            // SQL firewall parity on the recovered pre-pruned legacy DB.
            for (const sql of [
                'PRAGMA auto_vacuum = INCREMENTAL',
                'PRAGMA incremental_vacuum',
                'PRAGMA wal_checkpoint(TRUNCATE)',
                'VACUUM',
            ]) {
                await expect(capture.execute(sql)).rejects.toMatchObject({
                    code: 'daemon_database_statement_forbidden',
                });
                await expect(capture.query(sql)).rejects.toMatchObject({
                    code: 'daemon_database_statement_forbidden',
                });
            }

            // Second zero-prune retention pass must incur ZERO vacuum, checkpoint, or maintenance queries.
            const pass2ReqStart = observedWorkerRequests.length;
            const pass2RespStart = observedWorkerResponses.length;
            const pass2StartMs = performance.now();
            const pass2 = await owner.runRetention(1, 86_400_000);
            const pass2DurationMs = Number((performance.now() - pass2StartMs).toFixed(2));
            const pass2ExecSql = execSqlSince(pass2ReqStart);
            const pass2Replies = observedWorkerResponses.slice(pass2RespStart) as readonly Readonly<{
                ok?: boolean;
                result?: { kind?: string; row?: { page_count?: unknown; page_size?: unknown } };
            }>[];
            const pass2ControlStatements = pass2Replies.filter(reply => reply.result?.kind === 'void').length;
            const pass2PageReads = pass2Replies.filter(reply => (
                reply.result?.row?.page_count !== undefined && reply.result?.row?.page_size !== undefined
            )).length;

            console.log(JSON.stringify({
                metric: 'w98a5_prepruned_legacy_recovery',
                maximumDatabaseBytes,
                beforePass1AutoVacuum: beforePass1.autoVacuum,
                afterPass1AutoVacuum: afterPass1.autoVacuum,
                beforePass1PageCount: beforePass1.pageCount,
                afterPass1PageCount: afterPass1.pageCount,
                beforePass1FreelistCount: beforePass1.freelistCount,
                afterPass1FreelistCount: afterPass1.freelistCount,
                beforePass1DiskBytes: beforePass1.diskBytes,
                afterPass1MainBytes: afterPass1.mainBytes,
                afterPass1WalBytes: afterPass1.walBytes,
                afterPass1DiskBytes: afterPass1.diskBytes,
                pass1Pruned: pass1.pruned,
                pass1RanVacuum: pass1ExecSql.includes('VACUUM'),
                pass1RanIncrementalVacuum: pass1ExecSql.includes('PRAGMA incremental_vacuum'),
                pass1DurationMs,
                siblingWriteOutcome,
                pass2Pruned: pass2.pruned,
                pass2ControlStatements,
                pass2PageReads,
                pass2RanVacuum: pass2ExecSql.includes('VACUUM'),
                pass2RanIncrementalVacuum: pass2ExecSql.includes('PRAGMA incremental_vacuum'),
                pass2RanCheckpoint: pass2ExecSql.includes('PRAGMA wal_checkpoint(TRUNCATE)'),
                pass2DurationMs,
            }));

            expect(afterPass1.autoVacuum).toBe(2);
            expect(afterPass1.pageCount).toBeLessThanOrEqual(12);
            expect(afterPass1.pageCount).toBeLessThan(Math.floor(beforePass1.pageCount * 0.35));
            expect(afterPass1.freelistCount).toBe(0);
            expect(afterPass1.diskBytes).toBeLessThan(Math.floor(beforePass1.diskBytes * 0.35));
            expect(afterPass1.walBytes).toBe(0);
            expect(siblingWriteOutcome).toBe('ok');
            expect(pass1ExecSql).toContain('PRAGMA auto_vacuum=INCREMENTAL');
            expect(pass1ExecSql).toContain('VACUUM');
            expect(pass1ExecSql).toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(pass1ExecSql).not.toContain('PRAGMA incremental_vacuum');

            expect(pass2.pruned).toBe(0);
            expect(pass2ControlStatements).toBe(2);
            expect(pass2PageReads).toBe(1);
            expect(pass2ExecSql).not.toContain('VACUUM');
            expect(pass2ExecSql).not.toContain('PRAGMA incremental_vacuum');
            expect(pass2ExecSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(pass2ExecSql).not.toContain('PRAGMA auto_vacuum=INCREMENTAL');

            expect(await capture.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 5 }]);
            expect(await analytics.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 55 }]);
        } finally {
            await owner.close();
            await rm(home, { recursive: true, force: true });
        }
    }, workerTestTimeoutMs);

    it('measures the one-time legacy rewrite tail vs subsequent incremental_vacuum on a multi-megabyte pre-pruned database', async () => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const definition = createEventsDatabaseDefinition();
        const pluginId = 'acme.rewritetail';
        const maximumDatabaseBytes = 4 * 1024 * 1024; // 4 MiB
        const capturePath = join(paths.storageDir, pluginId, 'databases', 'capture.sqlite');
        const payload = 'T'.repeat(1_800);

        // Populate ~2 MiB legacy auto_vacuum=NONE DB (1,000 rows), then pre-delete 500 expired
        // rows before upgrade so ~1 MiB of live rows must be rewritten by the one-time VACUUM.
        await mkdir(dirname(capturePath), { recursive: true });
        const legacyRaw = openSqliteDatabaseSync(capturePath);
        try {
            legacyRaw.exec('PRAGMA auto_vacuum = NONE');
            legacyRaw.exec('PRAGMA journal_mode = WAL');
            legacyRaw.exec('PRAGMA synchronous = NORMAL');
            legacyRaw.exec('PRAGMA foreign_keys = ON');
            legacyRaw.exec(
                'CREATE TABLE _happier_plugin_schema ('
                + 'version INTEGER PRIMARY KEY CHECK (version > 0), '
                + 'id TEXT NOT NULL UNIQUE'
                + ')',
            );
            legacyRaw.prepare('INSERT INTO _happier_plugin_schema (version, id) VALUES (?, ?)').run(1, 'create-events');
            legacyRaw.exec(
                'CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, payload TEXT NOT NULL)',
            );
            legacyRaw.exec('CREATE INDEX events_by_at ON events(at)');
            const insert = legacyRaw.prepare('INSERT INTO events (at, payload) VALUES (?, ?)');
            legacyRaw.exec('BEGIN IMMEDIATE');
            for (let index = 0; index < 500; index += 1) {
                insert.run(0, payload);
            }
            for (let index = 0; index < 450; index += 1) {
                insert.run(86_400_000, payload);
            }
            for (let index = 0; index < 50; index += 1) {
                insert.run(172_800_000, payload);
            }
            legacyRaw.exec('COMMIT');

            // Pre-upgrade deletion removes 500 rows, leaving ~1 MiB of live surviving rows and ~1 MiB freelist.
            legacyRaw.exec('BEGIN IMMEDIATE');
            const deleted = legacyRaw.prepare('DELETE FROM events WHERE at < ?').run(86_400_000) as { changes?: number | bigint };
            expect(deleted.changes).toBe(500);
            legacyRaw.exec('COMMIT');
        } finally {
            legacyRaw.close();
        }

        const beforeUpgrade = await measureSqliteFootprint(capturePath);
        expect(beforeUpgrade.autoVacuum).toBe(0);
        expect(beforeUpgrade.pageBytes).toBeGreaterThanOrEqual(1_800_000);
        expect(beforeUpgrade.freelistCount).toBeGreaterThan(200);

        const owner = createPluginDaemonDatabaseOwner({
            pluginId,
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 10_000,
            },
            declarations: [{
                id: 'capture',
                migrations: [{ version: 1, id: 'create-events' }],
                incumbentQueryFixtureId: 'events-v1',
                retention: [{ table: 'events', timeColumn: 'at' }],
            }],
        });

        try {
            const capture = await owner.storage.database('capture', definition);
            // Warm the worker so oneTimeVacuumRewriteMs excludes TSX startup overhead.
            await capture.query('SELECT 1 AS ready');

            // Pass 1: zero rows pruned by retention, but one-time VACUUM recovers the ~1 MiB freelist
            // while rewriting ~1 MiB of surviving live rows.
            const pass1ReqStart = observedWorkerRequests.length;
            const pass1StartMs = performance.now();
            const pass1 = await owner.runRetention(1, 86_400_000);
            const oneTimeVacuumRewriteMs = Number((performance.now() - pass1StartMs).toFixed(2));
            const pass1ExecSql = execSqlSince(pass1ReqStart);
            const afterUpgrade = await measureSqliteFootprint(capturePath);

            // Pass 2: zero-prune retention pass after upgrade must incur zero vacuum/checkpoint churn.
            const pass2ReqStart = observedWorkerRequests.length;
            const pass2StartMs = performance.now();
            const pass2 = await owner.runRetention(1, 86_400_000);
            const postUpgradeZeroPruneMs = Number((performance.now() - pass2StartMs).toFixed(2));
            const pass2ExecSql = execSqlSince(pass2ReqStart);

            // Pass 3: active retention prunes 450 of 500 surviving rows via fast PRAGMA incremental_vacuum.
            const pass3ReqStart = observedWorkerRequests.length;
            const pass3StartMs = performance.now();
            const pass3 = await owner.runRetention(1, 172_800_000);
            const subsequentIncrementalVacuumMs = Number((performance.now() - pass3StartMs).toFixed(2));
            const pass3ExecSql = execSqlSince(pass3ReqStart);
            const afterIncremental = await measureSqliteFootprint(capturePath);

            console.log(JSON.stringify({
                metric: 'w98a5_rewrite_tail_measurement',
                beforeUpgradePageCount: beforeUpgrade.pageCount,
                beforeUpgradeFreelistCount: beforeUpgrade.freelistCount,
                beforeUpgradeDiskBytes: beforeUpgrade.diskBytes,
                afterUpgradeAutoVacuum: afterUpgrade.autoVacuum,
                afterUpgradePageCount: afterUpgrade.pageCount,
                afterUpgradeFreelistCount: afterUpgrade.freelistCount,
                afterUpgradeDiskBytes: afterUpgrade.diskBytes,
                afterUpgradeWalBytes: afterUpgrade.walBytes,
                liveSurvivingRowsRewritten: 500,
                oneTimeVacuumRewriteMs,
                postUpgradeZeroPruneMs,
                subsequentIncrementalPruned: pass3.pruned,
                subsequentIncrementalVacuumMs,
                afterIncrementalPageCount: afterIncremental.pageCount,
                afterIncrementalDiskBytes: afterIncremental.diskBytes,
                afterIncrementalWalBytes: afterIncremental.walBytes,
                pass1RanVacuum: pass1ExecSql.includes('VACUUM'),
                pass2RanVacuum: pass2ExecSql.includes('VACUUM'),
                pass2RanCheckpoint: pass2ExecSql.includes('PRAGMA wal_checkpoint(TRUNCATE)'),
                pass3RanVacuum: pass3ExecSql.includes('VACUUM'),
                pass3RanIncrementalVacuum: pass3ExecSql.includes('PRAGMA incremental_vacuum'),
            }));

            expect(pass1.pruned).toBe(0);
            expect(afterUpgrade.autoVacuum).toBe(2);
            expect(afterUpgrade.freelistCount).toBe(0);
            expect(afterUpgrade.pageCount).toBeLessThan(Math.floor(beforeUpgrade.pageCount * 0.6));
            expect(afterUpgrade.walBytes).toBe(0);
            expect(pass1ExecSql).toContain('VACUUM');

            expect(pass2.pruned).toBe(0);
            expect(pass2ExecSql).not.toContain('VACUUM');
            expect(pass2ExecSql).not.toContain('PRAGMA incremental_vacuum');
            expect(pass2ExecSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');

            expect(pass3.pruned).toBe(450);
            expect(afterIncremental.autoVacuum).toBe(2);
            expect(afterIncremental.pageCount).toBeLessThan(Math.floor(afterUpgrade.pageCount * 0.25));
            expect(afterIncremental.walBytes).toBe(0);
            expect(pass3ExecSql).toContain('PRAGMA incremental_vacuum');
            expect(pass3ExecSql).toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(pass3ExecSql).not.toContain('VACUUM');

            expect(await capture.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 50 }]);
        } finally {
            await owner.close();
            await rm(home, { recursive: true, force: true });
        }
    }, workerTestTimeoutMs);

    it('honors beforeEffect withdrawal at the queued reclaim boundary before mutating SQL and completes recovery on a later permitted retry', async () => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const definition = createEventsDatabaseDefinition();
        const pluginId = 'acme.authority';
        const maximumDatabaseBytes = 262_144; // 256 KiB (64 x 4 KiB pages)
        const capturePath = join(paths.storageDir, pluginId, 'databases', 'capture.sqlite');
        const payload = 'A'.repeat(1_800);

        // Pre-pruned 56-page legacy auto_vacuum=NONE predecessor DB (95/100 rows deleted pre-upgrade).
        await mkdir(dirname(capturePath), { recursive: true });
        const legacyRaw = openSqliteDatabaseSync(capturePath);
        try {
            legacyRaw.exec('PRAGMA auto_vacuum = NONE');
            legacyRaw.exec('PRAGMA journal_mode = WAL');
            legacyRaw.exec('PRAGMA synchronous = NORMAL');
            legacyRaw.exec('PRAGMA foreign_keys = ON');
            legacyRaw.exec(
                'CREATE TABLE _happier_plugin_schema ('
                + 'version INTEGER PRIMARY KEY CHECK (version > 0), '
                + 'id TEXT NOT NULL UNIQUE'
                + ')',
            );
            legacyRaw.prepare('INSERT INTO _happier_plugin_schema (version, id) VALUES (?, ?)').run(1, 'create-events');
            legacyRaw.exec(
                'CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, payload TEXT NOT NULL)',
            );
            legacyRaw.exec('CREATE INDEX events_by_at ON events(at)');
            const insert = legacyRaw.prepare('INSERT INTO events (at, payload) VALUES (?, ?)');
            legacyRaw.exec('BEGIN IMMEDIATE');
            for (let index = 0; index < 95; index += 1) {
                insert.run(0, payload);
            }
            for (let index = 0; index < 5; index += 1) {
                insert.run(86_400_000, payload);
            }
            legacyRaw.exec('COMMIT');

            legacyRaw.exec('BEGIN IMMEDIATE');
            const deleted = legacyRaw.prepare('DELETE FROM events WHERE at < ?').run(86_400_000) as { changes?: number | bigint };
            expect(deleted.changes).toBe(95);
            legacyRaw.exec('COMMIT');
        } finally {
            legacyRaw.close();
        }

        const initialFootprint = await measureSqliteFootprint(capturePath);
        expect(initialFootprint.autoVacuum).toBe(0);
        expect(initialFootprint.pageCount).toBe(56);
        expect(initialFootprint.freelistCount).toBe(47);

        const owner = createPluginDaemonDatabaseOwner({
            pluginId,
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 10_000,
            },
            declarations: [
                {
                    id: 'capture',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                    retention: [{ table: 'events', timeColumn: 'at' }],
                },
                {
                    id: 'analytics',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                },
            ],
        });

        try {
            const capture = await owner.storage.database('capture', definition);
            const analytics = await owner.storage.database('analytics', definition);
            await capture.query('SELECT 1 AS ready');

            const maintenanceWithdrawn = Object.assign(
                new Error('Storage maintenance authority withdrawn'),
                { name: 'AbortError', code: 'storage_maintenance_withdrawn' },
            );

            // Phase 1: Permit the initial zero-row DELETE check, then withdraw storage
            // maintenance authority right after DELETE is dispatched.
            let phase1BeforeEffectCalls = 0;
            const phase1ReqStart = observedWorkerRequests.length;
            let phase1Error: unknown = null;
            try {
                await owner.runRetention(1, 86_400_000, {
                    beforeEffect: async () => {
                        phase1BeforeEffectCalls += 1;
                        if (phase1BeforeEffectCalls >= 2) {
                            throw maintenanceWithdrawn;
                        }
                    },
                });
            } catch (error) {
                phase1Error = error;
            }
            const phase1ExecSql = execSqlSince(phase1ReqStart);
            const afterWithdrawn = await measureSqliteFootprint(capturePath);

            // Phase 2: Restore authority and run a permitted retry; legacy upgrade & reclaim must complete.
            let phase2BeforeEffectCalls = 0;
            const phase2ReqStart = observedWorkerRequests.length;
            const retryPass = await owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    phase2BeforeEffectCalls += 1;
                },
            });
            const phase2ExecSql = execSqlSince(phase2ReqStart);
            const afterRetry = await measureSqliteFootprint(capturePath);

            // Verify sibling 55-row write succeeds after permitted retry reclaims quota.
            let siblingWriteOutcome = 'ok';
            try {
                await analytics.transaction(async (tx) => {
                    for (let index = 0; index < 55; index += 1) {
                        await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                    }
                });
            } catch (error) {
                siblingWriteOutcome = (error as { code?: string })?.code ?? String(error);
            }

            // Phase 3: Subsequent zero-prune pass invokes beforeEffect only for DELETE and runs zero reclaim SQL.
            let phase3BeforeEffectCalls = 0;
            const phase3ReqStart = observedWorkerRequests.length;
            const steadyPass = await owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    phase3BeforeEffectCalls += 1;
                },
            });
            const phase3ExecSql = execSqlSince(phase3ReqStart);

            // Phase 4: Already-incremental DB active prune with authority withdrawn right after DELETE,
            // followed by a permitted zero-prune retry that completes PRAGMA incremental_vacuum.
            await capture.transaction(async (tx) => {
                for (let index = 0; index < 30; index += 1) {
                    await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [0, payload]);
                }
            });
            const beforeIncrementalWithdrawn = await measureSqliteFootprint(capturePath);
            let phase4BeforeEffectCalls = 0;
            const phase4ReqStart = observedWorkerRequests.length;
            let phase4Error: unknown = null;
            try {
                await owner.runRetention(1, 86_400_000, {
                    beforeEffect: async () => {
                        phase4BeforeEffectCalls += 1;
                        if (phase4BeforeEffectCalls >= 2) {
                            throw maintenanceWithdrawn;
                        }
                    },
                });
            } catch (error) {
                phase4Error = error;
            }
            const phase4ExecSql = execSqlSince(phase4ReqStart);
            const afterIncrementalWithdrawn = await measureSqliteFootprint(capturePath);

            let phase5BeforeEffectCalls = 0;
            const phase5ReqStart = observedWorkerRequests.length;
            const incrementalRetryPass = await owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    phase5BeforeEffectCalls += 1;
                },
            });
            const phase5ExecSql = execSqlSince(phase5ReqStart);
            const afterIncrementalRetry = await measureSqliteFootprint(capturePath);

            console.log(JSON.stringify({
                metric: 'w98a5_reclaim_before_effect_authority',
                initialAutoVacuum: initialFootprint.autoVacuum,
                initialPageCount: initialFootprint.pageCount,
                initialFreelistCount: initialFootprint.freelistCount,
                initialDiskBytes: initialFootprint.diskBytes,
                phase1BeforeEffectCalls,
                phase1Refused: phase1Error === maintenanceWithdrawn,
                phase1RanVacuum: phase1ExecSql.includes('VACUUM'),
                phase1RanAutoVacuumPragma: phase1ExecSql.includes('PRAGMA auto_vacuum=INCREMENTAL'),
                phase1RanCheckpoint: phase1ExecSql.includes('PRAGMA wal_checkpoint(TRUNCATE)'),
                afterWithdrawnAutoVacuum: afterWithdrawn.autoVacuum,
                afterWithdrawnPageCount: afterWithdrawn.pageCount,
                afterWithdrawnFreelistCount: afterWithdrawn.freelistCount,
                afterWithdrawnDiskBytes: afterWithdrawn.diskBytes,
                phase2BeforeEffectCalls,
                phase2Pruned: retryPass.pruned,
                phase2RanVacuum: phase2ExecSql.includes('VACUUM'),
                phase2RanCheckpoint: phase2ExecSql.includes('PRAGMA wal_checkpoint(TRUNCATE)'),
                afterRetryAutoVacuum: afterRetry.autoVacuum,
                afterRetryPageCount: afterRetry.pageCount,
                afterRetryFreelistCount: afterRetry.freelistCount,
                afterRetryWalBytes: afterRetry.walBytes,
                afterRetryDiskBytes: afterRetry.diskBytes,
                siblingWriteOutcome,
                phase3BeforeEffectCalls,
                phase3Pruned: steadyPass.pruned,
                phase3RanVacuum: phase3ExecSql.includes('VACUUM'),
                phase3RanCheckpoint: phase3ExecSql.includes('PRAGMA wal_checkpoint(TRUNCATE)'),
                beforeIncrementalWithdrawnPageCount: beforeIncrementalWithdrawn.pageCount,
                phase4BeforeEffectCalls,
                phase4Refused: phase4Error === maintenanceWithdrawn,
                phase4RanIncrementalVacuum: phase4ExecSql.includes('PRAGMA incremental_vacuum'),
                phase4RanCheckpoint: phase4ExecSql.includes('PRAGMA wal_checkpoint(TRUNCATE)'),
                afterIncrementalWithdrawnPageCount: afterIncrementalWithdrawn.pageCount,
                afterIncrementalWithdrawnFreelistCount: afterIncrementalWithdrawn.freelistCount,
                phase5BeforeEffectCalls,
                phase5Pruned: incrementalRetryPass.pruned,
                phase5RanIncrementalVacuum: phase5ExecSql.includes('PRAGMA incremental_vacuum'),
                phase5RanCheckpoint: phase5ExecSql.includes('PRAGMA wal_checkpoint(TRUNCATE)'),
                phase5RanVacuum: phase5ExecSql.includes('VACUUM'),
                afterIncrementalRetryPageCount: afterIncrementalRetry.pageCount,
                afterIncrementalRetryFreelistCount: afterIncrementalRetry.freelistCount,
                afterIncrementalRetryWalBytes: afterIncrementalRetry.walBytes,
            }));

            // Assertions for Phase 1 (withdrawn before legacy reclaim):
            expect(phase1Error).toBe(maintenanceWithdrawn);
            expect(phase1BeforeEffectCalls).toBe(2);
            expect(phase1ExecSql).not.toContain('PRAGMA auto_vacuum=INCREMENTAL');
            expect(phase1ExecSql).not.toContain('VACUUM');
            expect(phase1ExecSql).not.toContain('PRAGMA incremental_vacuum');
            expect(phase1ExecSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(afterWithdrawn.autoVacuum).toBe(0);
            expect(afterWithdrawn.pageCount).toBe(56);
            expect(afterWithdrawn.freelistCount).toBe(47);
            expect(afterWithdrawn.diskBytes).toBe(initialFootprint.diskBytes);

            // Assertions for Phase 2 (permitted retry completes legacy recovery & unblocks sibling):
            expect(retryPass.pruned).toBe(0);
            expect(phase2BeforeEffectCalls).toBe(2);
            expect(phase2ExecSql).toContain('PRAGMA auto_vacuum=INCREMENTAL');
            expect(phase2ExecSql).toContain('VACUUM');
            expect(phase2ExecSql).toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(phase2ExecSql).not.toContain('PRAGMA incremental_vacuum');
            expect(afterRetry.autoVacuum).toBe(2);
            expect(afterRetry.pageCount).toBe(10);
            expect(afterRetry.freelistCount).toBe(0);
            expect(afterRetry.walBytes).toBe(0);
            expect(afterRetry.diskBytes).toBe(40_960);
            expect(siblingWriteOutcome).toBe('ok');

            // Assertions for Phase 3 (steady-state zero-prune invokes beforeEffect only for DELETE):
            expect(steadyPass.pruned).toBe(0);
            expect(phase3BeforeEffectCalls).toBe(1);
            expect(phase3ExecSql).not.toContain('VACUUM');
            expect(phase3ExecSql).not.toContain('PRAGMA incremental_vacuum');
            expect(phase3ExecSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');

            // Assertions for Phase 4 & 5 (already-incremental DB active-prune withdrawal & permitted retry):
            expect(phase4Error).toBe(maintenanceWithdrawn);
            expect(phase4BeforeEffectCalls).toBe(2);
            expect(phase4ExecSql).not.toContain('PRAGMA incremental_vacuum');
            expect(phase4ExecSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(phase4ExecSql).not.toContain('VACUUM');
            expect(afterIncrementalWithdrawn.freelistCount).toBeGreaterThan(0);

            expect(incrementalRetryPass.pruned).toBe(0);
            expect(phase5BeforeEffectCalls).toBe(2);
            expect(phase5ExecSql).toContain('PRAGMA incremental_vacuum');
            expect(phase5ExecSql).toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(phase5ExecSql).not.toContain('VACUUM');
            expect(afterIncrementalRetry.pageCount).toBeLessThanOrEqual(12);
            expect(afterIncrementalRetry.freelistCount).toBe(0);
            expect(afterIncrementalRetry.walBytes).toBe(0);

            expect(await capture.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 5 }]);
            expect(await analytics.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 55 }]);
        } finally {
            await owner.close();
            await rm(home, { recursive: true, force: true });
        }
    }, workerTestTimeoutMs);

    it.each([
        { maximumAffectedRows: 31, boundary: 'withdrawal before reclaim' },
        { maximumAffectedRows: 30, boundary: 'withdrawal before the next bounded DELETE' },
    ])('reclaims committed pages on permitted retry after $boundary', async ({ maximumAffectedRows, boundary }) => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const definition = createEventsDatabaseDefinition();
        const pluginId = 'acme.boundary';
        const maximumDatabaseBytes = 262_144; // 256 KiB (64 x 4 KiB pages)
        const capturePath = join(paths.storageDir, pluginId, 'databases', 'capture.sqlite');
        const payload = 'B'.repeat(1_800);
        const owner = createPluginDaemonDatabaseOwner({
            pluginId,
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows,
                maximumElapsedMs: 10_000,
            },
            declarations: [
                {
                    id: 'capture',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                    retention: [{ table: 'events', timeColumn: 'at' }],
                },
                {
                    id: 'analytics',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                },
            ],
        });

        try {
            const capture = await owner.storage.database('capture', definition);
            const analytics = await owner.storage.database('analytics', definition);
            await capture.transaction(async (tx) => {
                for (let index = 0; index < 35; index += 1) {
                    await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [
                        index < 30 ? 0 : 86_400_000,
                        payload,
                    ]);
                }
            });
            await analytics.query('SELECT 1 AS ready');
            const before = await measureSqliteFootprint(capturePath);
            expect(before.autoVacuum).toBe(2);

            const withdrawn = Object.assign(
                new Error('Storage maintenance authority withdrawn'),
                { name: 'AbortError', code: 'storage_maintenance_withdrawn' },
            );
            let authorityChecks = 0;
            const cancelledRequests = observedWorkerRequests.length;
            await expect(owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    authorityChecks += 1;
                    if (authorityChecks === 2) throw withdrawn;
                },
            })).rejects.toBe(withdrawn);

            const cancelledSql = execSqlSince(cancelledRequests);
            const afterCancel = await measureSqliteFootprint(capturePath);
            expect(authorityChecks).toBe(2);
            expect(cancelledSql).not.toContain('PRAGMA incremental_vacuum');
            expect(cancelledSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(cancelledSql).not.toContain('VACUUM');
            expect(afterCancel.freelistCount).toBeGreaterThan(0);
            expect(await capture.query('SELECT COUNT(*) AS remaining FROM events')).toEqual([{ remaining: 5 }]);

            let retryAuthorityChecks = 0;
            const retryRequests = observedWorkerRequests.length;
            const retryStartMs = performance.now();
            const retry = await owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    retryAuthorityChecks += 1;
                },
            });
            const retryMs = Number((performance.now() - retryStartMs).toFixed(2));
            const retrySql = execSqlSince(retryRequests);
            const afterRetry = await measureSqliteFootprint(capturePath);

            let siblingWrite = 'ok';
            try {
                await analytics.transaction(async (tx) => {
                    for (let index = 0; index < 75; index += 1) {
                        await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                    }
                });
            } catch (error) {
                siblingWrite = (error as { code?: string })?.code ?? String(error);
            }

            let steadyAuthorityChecks = 0;
            const steadyRequests = observedWorkerRequests.length;
            const steady = await owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    steadyAuthorityChecks += 1;
                },
            });
            const steadySql = execSqlSince(steadyRequests);

            console.log(JSON.stringify({
                metric: 'w98a5_bounded_delete_reclaim',
                boundary,
                maximumAffectedRows,
                authorityChecks,
                beforePageCount: before.pageCount,
                afterCancelPageCount: afterCancel.pageCount,
                afterCancelFreelistCount: afterCancel.freelistCount,
                retryAuthorityChecks,
                retryPruned: retry.pruned,
                retryMs,
                retryRanIncrementalVacuum: retrySql.includes('PRAGMA incremental_vacuum'),
                retryRanCheckpoint: retrySql.includes('PRAGMA wal_checkpoint(TRUNCATE)'),
                afterRetryPageCount: afterRetry.pageCount,
                afterRetryFreelistCount: afterRetry.freelistCount,
                afterRetryWalBytes: afterRetry.walBytes,
                siblingWrite,
                steadyAuthorityChecks,
                steadyRanIncrementalVacuum: steadySql.includes('PRAGMA incremental_vacuum'),
            }));

            expect(retry.pruned).toBe(0);
            expect(retryAuthorityChecks).toBe(2);
            expect(retrySql).toContain('PRAGMA incremental_vacuum');
            expect(retrySql).toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(retrySql).not.toContain('VACUUM');
            expect(afterRetry.freelistCount).toBe(0);
            expect(afterRetry.walBytes).toBe(0);
            expect(afterRetry.pageCount).toBeLessThan(afterCancel.pageCount);
            expect(siblingWrite).toBe('ok');
            expect(await analytics.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 75 }]);

            expect(steady.pruned).toBe(0);
            expect(steadyAuthorityChecks).toBe(1);
            expect(steadySql).not.toContain('PRAGMA incremental_vacuum');
            expect(steadySql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(steadySql).not.toContain('VACUUM');
        } finally {
            await owner.close();
            await rm(home, { recursive: true, force: true });
        }
    }, workerTestTimeoutMs);

    it('reclaims table 1 committed pages on permitted retry after table 2 beforeEffect withdraws authority', async () => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const multiTableDefinition = createMultiTableEventsDatabaseDefinition();
        const analyticsDefinition = createEventsDatabaseDefinition();
        const pluginId = 'acme.multitable';
        const maximumDatabaseBytes = 262_144; // 256 KiB (64 x 4 KiB pages)
        const capturePath = join(paths.storageDir, pluginId, 'databases', 'capture.sqlite');
        const payload = 'M'.repeat(1_800);
        const owner = createPluginDaemonDatabaseOwner({
            pluginId,
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 1_000,
                maximumElapsedMs: 10_000,
            },
            declarations: [
                {
                    id: 'capture',
                    migrations: [{ version: 1, id: 'create-multi-events' }],
                    incumbentQueryFixtureId: 'multi-events-v1',
                    retention: [
                        { table: 'events_primary', timeColumn: 'at' },
                        { table: 'events_secondary', timeColumn: 'at' },
                    ],
                },
                {
                    id: 'analytics',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                },
            ],
        });

        try {
            const capture = await owner.storage.database('capture', multiTableDefinition);
            const analytics = await owner.storage.database('analytics', analyticsDefinition);
            await capture.transaction(async (tx) => {
                for (let index = 0; index < 35; index += 1) {
                    await tx.execute('INSERT INTO events_primary (at, payload) VALUES (?, ?)', [
                        index < 30 ? 0 : 86_400_000,
                        payload,
                    ]);
                }
                for (let index = 0; index < 2; index += 1) {
                    await tx.execute('INSERT INTO events_secondary (at, payload) VALUES (?, ?)', [
                        86_400_000,
                        'recent',
                    ]);
                }
            });
            await analytics.query('SELECT 1 AS ready');
            const before = await measureSqliteFootprint(capturePath);
            expect(before.autoVacuum).toBe(2);

            const withdrawn = Object.assign(
                new Error('Storage maintenance authority withdrawn before table 2'),
                { name: 'AbortError', code: 'storage_maintenance_withdrawn' },
            );
            let authorityChecks = 0;
            const cancelledRequests = observedWorkerRequests.length;
            await expect(owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    authorityChecks += 1;
                    if (authorityChecks === 2) throw withdrawn;
                },
            })).rejects.toBe(withdrawn);

            const cancelledSql = execSqlSince(cancelledRequests);
            const afterCancel = await measureSqliteFootprint(capturePath);
            expect(authorityChecks).toBe(2);
            expect(cancelledSql).not.toContain('PRAGMA incremental_vacuum');
            expect(cancelledSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(cancelledSql).not.toContain('VACUUM');
            expect(afterCancel.freelistCount).toBeGreaterThan(0);
            expect(await capture.query('SELECT COUNT(*) AS remaining FROM events_primary')).toEqual([{ remaining: 5 }]);
            expect(await capture.query('SELECT COUNT(*) AS remaining FROM events_secondary')).toEqual([{ remaining: 2 }]);

            let retryAuthorityChecks = 0;
            const retryRequests = observedWorkerRequests.length;
            const retry = await owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    retryAuthorityChecks += 1;
                },
            });
            const retrySql = execSqlSince(retryRequests);
            const afterRetry = await measureSqliteFootprint(capturePath);

            let siblingWrite = 'ok';
            try {
                await analytics.transaction(async (tx) => {
                    for (let index = 0; index < 70; index += 1) {
                        await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                    }
                });
            } catch (error) {
                siblingWrite = (error as { code?: string })?.code ?? String(error);
            }

            let steadyAuthorityChecks = 0;
            const steadyRequests = observedWorkerRequests.length;
            const steady = await owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    steadyAuthorityChecks += 1;
                },
            });
            const steadySql = execSqlSince(steadyRequests);

            console.log(JSON.stringify({
                metric: 'w98a5_multitable_partial_prune_reclaim',
                authorityChecks,
                beforePageCount: before.pageCount,
                afterCancelPageCount: afterCancel.pageCount,
                afterCancelFreelistCount: afterCancel.freelistCount,
                retryAuthorityChecks,
                retryPruned: retry.pruned,
                retryRanIncrementalVacuum: retrySql.includes('PRAGMA incremental_vacuum'),
                retryRanCheckpoint: retrySql.includes('PRAGMA wal_checkpoint(TRUNCATE)'),
                afterRetryPageCount: afterRetry.pageCount,
                afterRetryFreelistCount: afterRetry.freelistCount,
                afterRetryWalBytes: afterRetry.walBytes,
                siblingWrite,
                steadyAuthorityChecks,
                steadyRanIncrementalVacuum: steadySql.includes('PRAGMA incremental_vacuum'),
            }));

            expect(retry.pruned).toBe(0);
            expect(retryAuthorityChecks).toBe(3);
            expect(retrySql).toContain('PRAGMA incremental_vacuum');
            expect(retrySql).toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(retrySql).not.toContain('VACUUM');
            expect(afterRetry.freelistCount).toBe(0);
            expect(afterRetry.walBytes).toBe(0);
            expect(afterRetry.pageCount).toBeLessThan(afterCancel.pageCount);
            expect(siblingWrite).toBe('ok');
            expect(await analytics.query('SELECT COUNT(*) AS count FROM events')).toEqual([{ count: 70 }]);

            expect(steady.pruned).toBe(0);
            expect(steadyAuthorityChecks).toBe(2);
            expect(steadySql).not.toContain('PRAGMA incremental_vacuum');
            expect(steadySql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(steadySql).not.toContain('VACUUM');
        } finally {
            await owner.close();
            await rm(home, { recursive: true, force: true });
        }
    }, workerTestTimeoutMs);

    it('reclaims committed pages on cold-reopened owner after bounded-DELETE withdrawal and avoids PRAGMA churn on established clean sweeps', async () => {
        const home = await makeHappyHome();
        const paths = resolvePluginStorePaths({ happyHomeDir: home });
        const definition = createEventsDatabaseDefinition();
        const pluginId = 'acme.restart';
        const maximumDatabaseBytes = 262_144; // 256 KiB (64 x 4 KiB pages)
        const capturePath = join(paths.storageDir, pluginId, 'databases', 'capture.sqlite');
        const payload = 'B'.repeat(1_800);
        const createOwner = () => createPluginDaemonDatabaseOwner({
            pluginId,
            paths,
            signal: new AbortController().signal,
            isOccurrenceCurrent: () => true,
            limits: {
                maximumDatabaseBytes,
                maximumInputBytes: 16_384,
                maximumResultBytes: 16_384,
                maximumResultRows: 100,
                maximumAffectedRows: 30,
                maximumElapsedMs: 10_000,
            },
            declarations: [
                {
                    id: 'capture',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                    retention: [{ table: 'events', timeColumn: 'at' }],
                },
                {
                    id: 'analytics',
                    migrations: [{ version: 1, id: 'create-events' }],
                    incumbentQueryFixtureId: 'events-v1',
                },
            ],
        });

        let owner = createOwner();
        try {
            const capture = await owner.storage.database('capture', definition);
            const analytics = await owner.storage.database('analytics', definition);
            await capture.transaction(async (tx) => {
                for (let index = 0; index < 35; index += 1) {
                    await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [
                        index < 30 ? 0 : 86_400_000,
                        payload,
                    ]);
                }
            });
            await analytics.query('SELECT 1 AS ready');
            const before = await measureSqliteFootprint(capturePath);
            expect(before.autoVacuum).toBe(2);

            const withdrawn = Object.assign(
                new Error('Storage maintenance authority withdrawn'),
                { name: 'AbortError', code: 'storage_maintenance_withdrawn' },
            );
            let authorityChecks = 0;
            const cancelledRequests = observedWorkerRequests.length;
            await expect(owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    authorityChecks += 1;
                    if (authorityChecks === 2) throw withdrawn;
                },
            })).rejects.toBe(withdrawn);

            const cancelledSql = execSqlSince(cancelledRequests);
            const afterCancel = await measureSqliteFootprint(capturePath);
            expect(authorityChecks).toBe(2);
            expect(cancelledSql).not.toContain('PRAGMA incremental_vacuum');
            expect(cancelledSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(cancelledSql).not.toContain('VACUUM');
            expect(afterCancel.freelistCount).toBeGreaterThan(0);
            expect(await capture.query('SELECT COUNT(*) AS remaining FROM events')).toEqual([{ remaining: 5 }]);

            // Close and reopen a fresh storage owner — old in-memory pendingPageReclaim bit is gone.
            await owner.close();
            owner = createOwner();
            const reopenedCapture = await owner.storage.database('capture', definition);
            const reopenedAnalytics = await owner.storage.database('analytics', definition);
            expect(await reopenedCapture.query('SELECT COUNT(*) AS remaining FROM events')).toEqual([{ remaining: 5 }]);

            // Cold retry 1: withdraw authority at the cold reclaim boundary — must NOT mutate SQL or clear cold check.
            let coldDeniedChecks = 0;
            const coldDeniedRequests = observedWorkerRequests.length;
            await expect(owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    coldDeniedChecks += 1;
                    if (coldDeniedChecks === 2) throw withdrawn;
                },
            })).rejects.toBe(withdrawn);
            const coldDeniedExecSql = execSqlSince(coldDeniedRequests);
            const coldDeniedGetSql = getSqlSince(coldDeniedRequests);
            const afterColdDenied = await measureSqliteFootprint(capturePath);
            expect(coldDeniedChecks).toBe(2);
            expect(coldDeniedGetSql).toContain('PRAGMA freelist_count');
            expect(coldDeniedExecSql).not.toContain('PRAGMA incremental_vacuum');
            expect(coldDeniedExecSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(coldDeniedExecSql).not.toContain('VACUUM');
            expect(afterColdDenied.freelistCount).toBe(afterCancel.freelistCount);
            expect(afterColdDenied.pageCount).toBe(afterCancel.pageCount);

            // Cold retry 2 (permitted): zero-prune sweep discovers freelistCount > 0 and completes reclaim.
            let retryAuthorityChecks = 0;
            const retryRequests = observedWorkerRequests.length;
            const retryStartMs = performance.now();
            const retry = await owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    retryAuthorityChecks += 1;
                },
            });
            const retryMs = Number((performance.now() - retryStartMs).toFixed(2));
            const retryExecSql = execSqlSince(retryRequests);
            const retryGetSql = getSqlSince(retryRequests);
            const afterRetry = await measureSqliteFootprint(capturePath);

            // Sibling 90-row write (exact PERF-VERIFY-B probe threshold) must succeed under 256 KiB quota.
            let siblingWrite = 'ok';
            try {
                await reopenedAnalytics.transaction(async (tx) => {
                    for (let index = 0; index < 90; index += 1) {
                        await tx.execute('INSERT INTO events (at, payload) VALUES (?, ?)', [86_400_000, payload]);
                    }
                });
            } catch (error) {
                siblingWrite = (error as { code?: string })?.code ?? String(error);
            }
            const analyticsRowsAfterRetry = await reopenedAnalytics.query('SELECT COUNT(*) AS count FROM events');

            // Established steady-state zero-prune sweep after recovery: ZERO PRAGMA freelist_count, ZERO reclaim SQL.
            let steadyAuthorityChecks = 0;
            const steadyRequests = observedWorkerRequests.length;
            const steady = await owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    steadyAuthorityChecks += 1;
                },
            });
            const steadyExecSql = execSqlSince(steadyRequests);
            const steadyGetSql = getSqlSince(steadyRequests);

            // Clean cold reopen (freelistCount === 0): sweep 1 reads PRAGMA freelist_count once (0 reclaim SQL,
            // 1 beforeEffect for DELETE only); sweep 2 issues ZERO PRAGMA freelist_count and ZERO reclaim SQL.
            await owner.close();
            owner = createOwner();
            const cleanReopenedCapture = await owner.storage.database('capture', definition);
            expect(await cleanReopenedCapture.query('SELECT COUNT(*) AS remaining FROM events')).toEqual([{ remaining: 5 }]);

            let cleanCold1Checks = 0;
            const cleanCold1Requests = observedWorkerRequests.length;
            const cleanCold1 = await owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    cleanCold1Checks += 1;
                },
            });
            const cleanCold1ExecSql = execSqlSince(cleanCold1Requests);
            const cleanCold1GetSql = getSqlSince(cleanCold1Requests);

            let cleanCold2Checks = 0;
            const cleanCold2Requests = observedWorkerRequests.length;
            const cleanCold2 = await owner.runRetention(1, 86_400_000, {
                beforeEffect: async () => {
                    cleanCold2Checks += 1;
                },
            });
            const cleanCold2ExecSql = execSqlSince(cleanCold2Requests);
            const cleanCold2GetSql = getSqlSince(cleanCold2Requests);

            console.log(JSON.stringify({
                metric: 'w98a5_cold_owner_restart_reclaim',
                beforePageCount: before.pageCount,
                afterCancelPageCount: afterCancel.pageCount,
                afterCancelFreelistCount: afterCancel.freelistCount,
                coldDeniedChecks,
                afterColdDeniedPageCount: afterColdDenied.pageCount,
                afterColdDeniedFreelistCount: afterColdDenied.freelistCount,
                retryAuthorityChecks,
                retryPruned: retry.pruned,
                retryMs,
                retryCheckedFreelist: retryGetSql.includes('PRAGMA freelist_count'),
                retryRanIncrementalVacuum: retryExecSql.includes('PRAGMA incremental_vacuum'),
                retryRanCheckpoint: retryExecSql.includes('PRAGMA wal_checkpoint(TRUNCATE)'),
                afterRetryPageCount: afterRetry.pageCount,
                afterRetryFreelistCount: afterRetry.freelistCount,
                afterRetryWalBytes: afterRetry.walBytes,
                siblingWrite,
                steadyAuthorityChecks,
                steadyCheckedFreelist: steadyGetSql.includes('PRAGMA freelist_count'),
                steadyRanIncrementalVacuum: steadyExecSql.includes('PRAGMA incremental_vacuum'),
                cleanCold1Checks,
                cleanCold1CheckedFreelist: cleanCold1GetSql.includes('PRAGMA freelist_count'),
                cleanCold1RanIncrementalVacuum: cleanCold1ExecSql.includes('PRAGMA incremental_vacuum'),
                cleanCold2Checks,
                cleanCold2CheckedFreelist: cleanCold2GetSql.includes('PRAGMA freelist_count'),
                cleanCold2RanIncrementalVacuum: cleanCold2ExecSql.includes('PRAGMA incremental_vacuum'),
            }));

            expect(retry.pruned).toBe(0);
            expect(retryAuthorityChecks).toBe(2);
            expect(retryGetSql).toContain('PRAGMA freelist_count');
            expect(retryExecSql).toContain('PRAGMA incremental_vacuum');
            expect(retryExecSql).toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(retryExecSql).not.toContain('VACUUM');
            expect(afterRetry.freelistCount).toBe(0);
            expect(afterRetry.walBytes).toBe(0);
            expect(afterRetry.pageCount).toBeLessThan(afterCancel.pageCount);
            expect(siblingWrite).toBe('ok');
            expect(analyticsRowsAfterRetry).toEqual([{ count: 90 }]);

            expect(steady.pruned).toBe(0);
            expect(steadyAuthorityChecks).toBe(1);
            expect(steadyGetSql).not.toContain('PRAGMA freelist_count');
            expect(steadyExecSql).not.toContain('PRAGMA incremental_vacuum');
            expect(steadyExecSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(steadyExecSql).not.toContain('VACUUM');

            expect(cleanCold1.pruned).toBe(0);
            expect(cleanCold1Checks).toBe(1);
            expect(cleanCold1GetSql).toContain('PRAGMA freelist_count');
            expect(cleanCold1ExecSql).not.toContain('PRAGMA incremental_vacuum');
            expect(cleanCold1ExecSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(cleanCold1ExecSql).not.toContain('VACUUM');

            expect(cleanCold2.pruned).toBe(0);
            expect(cleanCold2Checks).toBe(1);
            expect(cleanCold2GetSql).not.toContain('PRAGMA freelist_count');
            expect(cleanCold2ExecSql).not.toContain('PRAGMA incremental_vacuum');
            expect(cleanCold2ExecSql).not.toContain('PRAGMA wal_checkpoint(TRUNCATE)');
            expect(cleanCold2ExecSql).not.toContain('VACUUM');
        } finally {
            await owner.close();
            await rm(home, { recursive: true, force: true });
        }
    }, workerTestTimeoutMs);
});
