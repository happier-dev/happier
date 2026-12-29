import { PGlite } from '@electric-sql/pglite';
import { publishPgliteFormatUpgrade } from '@happier-dev/cli-common/firstPartyRuntime/server';
import { UnsupportedServerMigrationPredecessorError } from '../migrations/unsupportedServerMigrationPredecessorError';
import type { AdmitPglitePg17 } from './restorePglitePg17';

/**
 * Callers hold the adjacent PGlite directory lock through the returned engine's lifetime.
 * `admitPg17` reads a PG17 database before it is converted. When it refuses, the database stays as it was.
 */
export async function openPgliteDatabase(databaseDir: string, admitPg17?: AdmitPglitePg17): Promise<PGlite> {
    const refusal = await publishPgliteFormatUpgrade(databaseDir, async (sourceCopy, restored) => {
        const { restorePglitePg17 } = await import('./restorePglitePg17');
        try {
            await restorePglitePg17(sourceCopy, restored, admitPg17);
        } catch (error) {
            if (error instanceof UnsupportedServerMigrationPredecessorError) return error;
            throw error;
        }
    });
    if (refusal) throw refusal;
    return await PGlite.create(databaseDir);
}
