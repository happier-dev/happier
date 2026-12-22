import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderPrismaCompatibleSqliteDatabaseUrl } from '@happier-dev/cli-common/firstPartyRuntime/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createStartServerHarness } from '@/testkit/startServerHarness';

// Keep the runtime migration path real under Vitest's Node worker.
vi.mock('bun:sqlite', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    class Database extends DatabaseSync {
        query(sql: string) {
            return this.prepare(sql);
        }
    }
    return { Database };
});

const publishedSample = 'change-me-to-a-long-random-string';
const harness = createStartServerHarness({
    HAPPIER_DB_PROVIDER: 'sqlite',
    HAPPIER_SERVER_AUTH_KEYRING: undefined,
    HAPPIER_SERVER_STORAGE_KEYRING: undefined,
    HAPPIER_SERVER_AUTH_RETIRE_LEGACY_TOKENS: undefined,
    HAPPIER_SQLITE_AUTO_MIGRATE: '0',
    HAPPIER_FILES_BACKEND: 'local',
    HAPPIER_SOCKET_ADAPTER: 'memory',
    HAPPIER_SERVER_HOST: '127.0.0.1',
    METRICS_ENABLED: 'false',
    PORT: '0',
    SERVER_ROLE: 'api',
});

const refusal = { code: 'server_sample_master_secret', message: expect.stringContaining('openssl rand -hex 32') };

describe('server startup with a master secret', () => {
    let empty: LightSqliteHarness;
    let retained: LightSqliteHarness;
    let retainedAccount: { id: string };

    beforeAll(async () => {
        const fixture = () => createLightSqliteHarness({
            tempDirPrefix: 'server-master-secret-',
            env: { HANDY_MASTER_SECRET: randomBytes(32).toString('hex') },
        });
        const { db, shutdownDbClient } = await import('@/storage/db');
        empty = await fixture();
        await shutdownDbClient();
        empty.restoreEnv();
        retained = await fixture();
        try {
            retainedAccount = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        } finally {
            await shutdownDbClient();
            harness.restore();
        }
    }, 120_000);

    afterAll(async () => {
        try {
            await retained?.close();
            await empty?.close();
        } finally {
            harness.restore();
        }
    });

    afterEach(() => {
        harness.restore();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    async function bootHome(
        sqlite: LightSqliteHarness,
        masterSecret: string,
        verify?: (url: string, warnings: unknown[][]) => Promise<void>,
        env: NodeJS.ProcessEnv = {},
    ) {
        const receiptPath = join(sqlite.baseDir, 'ready.json');
        const { startServer } = await harness.importStartServerModule({
            DATABASE_URL: renderPrismaCompatibleSqliteDatabaseUrl({ dbPath: sqlite.dbPath, platform: process.platform }),
            HAPPIER_SERVER_LIGHT_DATA_DIR: sqlite.baseDir,
            HAPPIER_SERVER_STARTUP_RECEIPT_PATH: receiptPath,
            HAPPIER_SERVER_STARTUP_RECEIPT_NONCE: 'master-secret-test',
            HANDY_MASTER_SECRET: masterSecret,
            ...env,
        });
        const { initiateShutdown } = await import('@/utils/process/shutdown');
        const statements = env.HAPPIER_SQL_TELEMETRY === '1'
            ? vi.spyOn(await import('@/utils/sqlTelemetry'), 'recordSqlPhysicalStatement')
            : undefined;
        const logging = await import('@/utils/logging/log');
        const ready = Promise.withResolvers<void>();
        const originalLog = logging.log;
        const logs = vi.spyOn(logging, 'log').mockImplementation((entry, ...args) => {
            originalLog(entry, ...args);
            if (entry === 'Ready') ready.resolve();
        });
        const boot = startServer('light');
        const started = Promise.race([
            ready.promise,
            boot.then(() => { throw new Error('Server stopped before readiness'); }),
        ]);
        try {
            if (!verify) {
                await expect(started).rejects.toMatchObject(refusal);
                return;
            }
            await started;
            const { host, port }: { host: string; port: number } = JSON.parse(await readFile(receiptPath, 'utf8'));
            if (statements) {
                const hasAccountPresence = (sql: string | undefined) => typeof sql === 'string'
                    && /^\s*SELECT\b/i.test(sql)
                    && /\bFROM\s+(?:(?:["`]?main["`]?)\.)?["`]?Account["`]?(?=\s|$)/i.test(sql)
                    && (!/\bWHERE\b/i.test(sql) || /\bWHERE\s+1\s*=\s*1\s+LIMIT\b/i.test(sql));
                expect.soft(statements.mock.calls.filter(([sql]) => hasAccountPresence(sql))).toHaveLength(1);
            }
            await verify(`http://${host}:${port}`, logs.mock.calls.filter(([entry]) => entry?.code === 'server_sample_master_secret'));
        } finally {
            await initiateShutdown('server master-secret test');
            await boot.catch(() => {}); // The readiness race carries the primary failure.
        }
    }

    async function expectReady(url: string) {
        const response = await fetch(`${url}/ready`);
        await response.arrayBuffer();
        expect(response.status).toBe(200);
    }

    it('starts retained Accounts with a value-free warning and clears it after a generated restart', async () => {
        async function expectRetainedHome(url: string) {
            await expectReady(url);
            const { db } = await import('@/storage/db');
            await expect(db.account.findUnique({ where: { id: retainedAccount.id }, select: { id: true } })).resolves.toEqual(retainedAccount);
        }
        await bootHome(retained, publishedSample, async (url, warnings) => {
            await expectRetainedHome(url);
            expect.soft(warnings).toHaveLength(1);
            expect(JSON.stringify(warnings).includes(publishedSample)).toBe(false);
        });
        await bootHome(retained, randomBytes(32).toString('hex'), async (url, warnings) => {
            await expectRetainedHome(url);
            expect(warnings).toHaveLength(0);
        });
    }, 180_000);

    it('admits a retained SQLite Home only once during automatic migration and startup', async () => {
        vi.stubGlobal('Bun', {});
        await bootHome(retained, publishedSample, async (url, warnings) => {
            await expectReady(url);
            expect(warnings).toHaveLength(1);
            const { db } = await import('@/storage/db');
            await expect(db.account.findUnique({ where: { id: retainedAccount.id }, select: { id: true } })).resolves.toEqual(retainedAccount);
        }, {
            HAPPIER_SQLITE_AUTO_MIGRATE: '1',
            HAPPIER_SQLITE_MIGRATIONS_DIR: join(process.cwd(), 'prisma/sqlite/migrations'),
            HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY: 'personal-home-update-record-v1',
            HAPPIER_SQL_TELEMETRY: '1',
        });
    }, 180_000);

    it('starts an empty migrated Home with a generated secret', async () => {
        await bootHome(empty, randomBytes(32).toString('hex'), async (url, warnings) => {
            await expectReady(url);
            expect(warnings).toHaveLength(0);
        });
    }, 180_000);

    it('refuses the published sample on an empty migrated Home', async () => {
        await bootHome(empty, publishedSample);
    });

    it('refuses the published sample before serving a database without a schema', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'server-master-secret-no-schema-'));
        try {
            await expect(harness.start('light', {
                DATABASE_URL: renderPrismaCompatibleSqliteDatabaseUrl({ dbPath: join(dir, 'empty.sqlite'), platform: process.platform }),
                HAPPIER_SERVER_LIGHT_DATA_DIR: dir,
                HANDY_MASTER_SECRET: publishedSample,
            })).rejects.toMatchObject(refusal);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('refuses the published sample before migration writes', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'server-master-secret-pre-migrate-'));
        try {
            const { deployServerMigrations } = await import('@/migrations/deployServerMigrations');
            const deploy = vi.fn(async () => {});
            await expect(deployServerMigrations({
                env: { HANDY_MASTER_SECRET: publishedSample },
                provider: 'sqlite',
                databaseUrl: renderPrismaCompatibleSqliteDatabaseUrl({ dbPath: join(dir, 'empty.sqlite'), platform: process.platform }),
                migrationsDir: join(process.cwd(), 'prisma/sqlite/migrations'),
                deploy,
            })).rejects.toMatchObject(refusal);
            expect(deploy).not.toHaveBeenCalled();
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });
});
