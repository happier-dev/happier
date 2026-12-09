import { PGlite } from '@electric-sql/pglite';
import { publishPgliteFormatUpgrade } from '@happier-dev/cli-common/firstPartyRuntime/server';

/** Callers hold the adjacent PGlite directory lock through the returned engine's lifetime. */
export async function openPgliteDatabase(databaseDir: string): Promise<PGlite> {
    await publishPgliteFormatUpgrade(databaseDir, async (sourceCopy, restored) => {
        const { restorePglitePg17 } = await import('./restorePglitePg17');
        await restorePglitePg17(sourceCopy, restored);
    });
    return await PGlite.create(databaseDir);
}
