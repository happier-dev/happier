import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { FEATURE_ENV_KEYS } from '@/app/features/catalog/featureEnvSchema';
import { setHomeSettings } from '@/app/home/settings/homeSettings';
import { db, shutdownDbClient } from '@/storage/db';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createStartServerHarness } from '@/testkit/startServerHarness';

const startup = createStartServerHarness();

it('starts the Home with saved 50/50 Collection row limits and a deployment byte limit', async () => {
    const { collectionMaxAccountRows, collectionMaxBatchRows, collectionMaxBatchBytes, collectionMaxAccountBytes } = FEATURE_ENV_KEYS;
    const batchBytes = 1024 * 1024;
    const accountBytes = 2 * batchBytes;
    const unsetLimits = {
        [collectionMaxAccountRows]: undefined,
        [collectionMaxBatchRows]: undefined,
        [collectionMaxBatchBytes]: undefined,
        [collectionMaxAccountBytes]: undefined,
    };
    const sqlite = await createLightSqliteHarness({
        tempDirPrefix: 'home-collection-restart-',
        initEncrypt: true,
        env: unsetLimits,
    });
    try {
        const owner = await db.account.create({ data: { homeRole: 'owner' }, select: { id: true } });
        const saved = await setHomeSettings({
            actorAccountId: owner.id,
            write: { expectedRevision: 0, values: {
                [collectionMaxAccountRows]: 50,
                [collectionMaxBatchRows]: 50,
                [collectionMaxBatchBytes]: batchBytes,
            } },
        });
        expect(saved).toMatchObject({ status: 'applied', projection: { revision: 1 } });
        await shutdownDbClient();

        const receiptPath = join(sqlite.baseDir, 'ready.json');
        const { startServer } = await startup.importStartServerModule({
            ...unsetLimits,
            [collectionMaxAccountBytes]: String(accountBytes),
            HAPPIER_DB_PROVIDER: 'sqlite',
            DATABASE_URL: sqlite.envBase.DATABASE_URL,
            HAPPIER_SERVER_LIGHT_DATA_DIR: sqlite.baseDir,
            HAPPIER_SQLITE_AUTO_MIGRATE: '0',
            HAPPIER_FILES_BACKEND: 'local',
            HAPPIER_SOCKET_ADAPTER: 'memory',
            HAPPIER_SERVER_HOST: '127.0.0.1',
            HAPPIER_SERVER_STARTUP_RECEIPT_PATH: receiptPath,
            HAPPIER_SERVER_STARTUP_RECEIPT_NONCE: 'home-collection-restart',
            HAPPIER_INSTANCE_PING: '0',
            METRICS_ENABLED: 'false',
            PORT: '0',
            SERVER_ROLE: 'api',
        });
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
            expect(await response.json()).toMatchObject({ capabilities: { pluginDataCollections: {
                maxAccountRows: 50, maxBatchRows: 50, maxBatchBytes: batchBytes, maxAccountBytes: accountBytes,
            } } });
        } finally {
            try {
                await initiateShutdown('Home Collection restart test');
                await boot.catch(() => {}); // The readiness race carries the primary failure.
            } finally {
                logs.mockRestore();
            }
        }
    } finally {
        await sqlite.close();
        startup.restore();
    }
});
