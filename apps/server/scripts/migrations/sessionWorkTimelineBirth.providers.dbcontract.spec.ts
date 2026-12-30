import { expect, it } from 'vitest';

import { createDbMaintenanceClient } from '../../sources/storage/prisma';

const provider = process.env.HAPPIER_DB_PROVIDER;

it.skipIf(provider !== 'postgres' && provider !== 'mysql')('deploys the Work Timeline birth lookup index on the Home database', async () => {
    if (provider !== 'postgres' && provider !== 'mysql') throw new Error('Expected a server database provider');
    const client = await createDbMaintenanceClient(provider, process.env.DATABASE_URL);
    try {
        const indexName = 'Session_originSessionId_idx';
        if (provider === 'mysql') {
            const columns = await client.$queryRaw<{ columnName: string }[]>`
                SELECT COLUMN_NAME AS columnName FROM information_schema.STATISTICS
                WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Session' AND INDEX_NAME = ${indexName}
                ORDER BY SEQ_IN_INDEX`;
            expect(columns).toEqual([{ columnName: 'originSessionId' }]);
        } else {
            const indexes = await client.$queryRaw<{ indexdef: string }[]>`
                SELECT indexdef FROM pg_indexes
                WHERE schemaname = current_schema() AND tablename = 'Session' AND indexname = ${indexName}`;
            expect(indexes).toEqual([{ indexdef: expect.stringMatching(/\("originSessionId"\)$/) }]);
        }
    } finally {
        await client.$disconnect();
    }
});
