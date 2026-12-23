import type { PGlite } from '@electric-sql/pglite';
import { FramedPgliteSocketServer } from '../sources/storage/pgliteFramedSocketServer.mjs';
import { openPgliteDatabase } from '../sources/storage/openPgliteDatabase';

import { applyLightDefaultEnv } from '../sources/flavors/light/env';
import { acquirePgliteDirLock } from '../sources/storage/locks/pgliteLock';
import { readPgliteFormat } from '@happier-dev/cli-common/firstPartyRuntime/server';

export interface PgliteMigrationSession {
    databaseUrl: string;
    close(): Promise<void>;
}

export async function openPgliteMigrationSession(
    env: NodeJS.ProcessEnv,
    { purpose, refuseFormatChange }: Readonly<{ purpose: string; refuseFormatChange?: Error }>,
): Promise<PgliteMigrationSession> {
    applyLightDefaultEnv(env);
    const dbDir = String(env.HAPPIER_SERVER_LIGHT_DB_DIR ?? env.HAPPY_SERVER_LIGHT_DB_DIR ?? '').trim();
    if (!dbDir) throw new Error('PGlite database directory is required');
    const releaseLock = await acquirePgliteDirLock(dbDir, { purpose });
    let pglite: PGlite | null = null;
    let server: FramedPgliteSocketServer | null = null;
    try {
        // A ledger probe for migration admission may open the current format,
        // but cannot create or publish a database before admission succeeds.
        if (refuseFormatChange && await readPgliteFormat(releaseLock.databaseDir) !== '19') {
            throw refuseFormatChange;
        }
        pglite = await openPgliteDatabase(releaseLock.databaseDir);
        server = new FramedPgliteSocketServer({ db: pglite, host: '127.0.0.1', port: 0 });
        await server.start();

        const rawConnection = server.getServerConn();
        const url = (() => {
            try {
                return new URL(rawConnection);
            } catch {
                return new URL(`postgresql://postgres@${rawConnection}/postgres?sslmode=disable`);
            }
        })();
        url.searchParams.set('connection_limit', '1');

        return {
            databaseUrl: url.toString(),
            async close() {
                await server?.stop().catch(() => undefined);
                await pglite?.close().catch(() => undefined);
                await releaseLock().catch(() => undefined);
            },
        };
    } catch (error) {
        await server?.stop().catch(() => undefined);
        await pglite?.close().catch(() => undefined);
        await releaseLock().catch(() => undefined);
        throw error;
    }
}
