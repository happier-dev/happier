import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { db, shutdownDbClient } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createStartServerHarness } from '@/testkit/startServerHarness';

const startup = createStartServerHarness();

it('keeps the existing Reach address as the sign-in address at startup and only writes it once', async () => {
    const sqlite = await createLightSqliteHarness({ tempDirPrefix: 'home-sign-in-address-startup-' });
    const address = 'https://saved.example.test/home';
    try {
        await db.homeSettings.create({ data: {
            id: 'home', revision: 1, values: { HAPPIER_PUBLIC_SERVER_URL: address },
        } });
        await shutdownDbClient();

        for (const bootNumber of [1, 2]) {
            const receiptPath = join(sqlite.baseDir, `ready-${bootNumber}.json`);
            const { startServer } = await startup.importStartServerModule({
                HAPPIER_CANONICAL_SERVER_URL: undefined,
                HAPPIER_PUBLIC_SERVER_URL: undefined,
                HAPPIER_DB_PROVIDER: 'sqlite',
                DATABASE_URL: sqlite.envBase.DATABASE_URL,
                HAPPIER_SERVER_LIGHT_DATA_DIR: sqlite.baseDir,
                HAPPIER_SQLITE_AUTO_MIGRATE: '0',
                HAPPIER_FILES_BACKEND: 'local',
                HAPPIER_SOCKET_ADAPTER: 'memory',
                HAPPIER_SERVER_HOST: '127.0.0.1',
                HAPPIER_SERVER_STARTUP_RECEIPT_PATH: receiptPath,
                HAPPIER_SERVER_STARTUP_RECEIPT_NONCE: 'home-sign-in-address-startup',
                HAPPIER_INSTANCE_PING: '0',
                METRICS_ENABLED: 'false',
                PORT: '0',
                SERVER_ROLE: 'api',
            });
            const { db: runtimeDb } = await import('@/storage/db');
            const { initiateShutdown } = await import('@/utils/process/shutdown');
            const logging = await import('@/utils/logging/log');
            const ready = Promise.withResolvers<void>();
            const log = logging.log;
            const logs = vi.spyOn(logging, 'log').mockImplementation((entry, ...args) => {
                log(entry, ...args);
                if (entry === 'Ready') ready.resolve();
            });
            const boot = startServer('light');
            try {
                await Promise.race([
                    ready.promise,
                    boot.then(() => { throw new Error('Home stopped before readiness'); }),
                ]);
                const { host, port }: { host: string; port: number } = JSON.parse(await readFile(receiptPath, 'utf8'));
                const response = await fetch(`http://${host}:${port}/v1/features`);
                expect(response.status).toBe(200);
                expect(await response.json()).toMatchObject({
                    capabilities: { server: { canonicalServerUrl: address } },
                });
                await expect(runtimeDb.homeSettings.findUniqueOrThrow({ where: { id: 'home' } })).resolves.toMatchObject({ revision: 2 });
            } finally {
                try {
                    await initiateShutdown('Home sign-in address restart test');
                    await boot.catch(() => {});
                } finally {
                    logs.mockRestore();
                }
            }
        }
    } finally {
        await sqlite.close();
        startup.restore();
    }
});
