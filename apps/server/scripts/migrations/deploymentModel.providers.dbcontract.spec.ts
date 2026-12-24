import { it } from 'vitest';
import { assertDeploymentStorage } from './deploymentStorage.testkit';
import { createDbMaintenanceClient } from '../../sources/storage/prisma';

const provider = process.env.HAPPIER_DB_PROVIDER;
const native = process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID && (provider === 'postgres' || provider === 'mysql') ? provider : null;

(native ? it : it.skip)('keeps targets, receipts, deployers and Domains consistent on the native engine', async () => {
    const client = await createDbMaintenanceClient(native!, process.env.DATABASE_URL);
    try {
        await assertDeploymentStorage(native!, {
            execute: sql => client.$executeRawUnsafe(sql),
            query: sql => client.$queryRawUnsafe<Record<string, unknown>[]>(sql),
        });
    } finally {
        await client.$disconnect();
    }
}, 120_000);
