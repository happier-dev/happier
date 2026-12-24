import { expect, it } from 'vitest';
import { createDbMaintenanceClient } from '../../sources/storage/prisma';

const databaseUrl = process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID ? process.env.HAPPIER_TEST_MYSQL_DATABASE_URL : undefined;

// Home and issuer identifiers are exact opaque values. The Home's default MySQL
// collation pads spaces and folds case, and would alias two different identities.
(databaseUrl ? it : it.skip)('stores Home and issuer identities with an exact MySQL collation', async () => {
    const db = await createDbMaintenanceClient('mysql', databaseUrl);
    try {
        const columns = await db.$queryRawUnsafe<Array<{ name: string; collation: string }>>(`
            SELECT CONCAT(TABLE_NAME, '.', COLUMN_NAME) AS name, COLLATION_NAME AS collation
            FROM information_schema.columns
            WHERE TABLE_SCHEMA = DATABASE() AND (
                (TABLE_NAME = 'Account' AND COLUMN_NAME = 'preferredHomeServerIdentityId')
                OR (TABLE_NAME = 'AccountDirectoryLink' AND COLUMN_NAME IN ('issuerServerIdentityId', 'issuerSubjectId'))
                OR (TABLE_NAME = 'AccountHomeDirectoryEntry' AND COLUMN_NAME = 'homeServerIdentityId')
                OR COLUMN_NAME IN ('requesterIssuerServerIdentityId', 'requesterIssuerSubjectId'))`);
        expect(columns).toHaveLength(6);
        for (const column of columns) expect(column.collation, column.name).toBe('utf8mb4_0900_bin');
    } finally {
        await db.$disconnect();
    }
});
