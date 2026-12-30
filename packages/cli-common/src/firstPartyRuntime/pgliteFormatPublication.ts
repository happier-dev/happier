import { cp, lstat, mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
    removePathDurably,
    renamePersonalHomePathDurably,
    syncPersonalHomeParentDirectory,
    syncPersonalHomeTree,
} from './personalHome/durableFile.js';

type PgliteFormat = '17' | '19';

function formatPaths(databaseDir: string) {
    const stage = `${databaseDir}.pg19-stage`;
    return {
        backup: `${databaseDir}.pg17-backup`,
        stage,
        restored: join(stage, 'restored'),
    };
}

async function existsDirectory(directory: string): Promise<boolean> {
    try {
        if (!(await lstat(directory)).isDirectory()) {
            throw new Error(`The PGlite path is not a directory: ${directory}`);
        }
        return true;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw error;
    }
}

export async function readPgliteFormat(directory: string): Promise<PgliteFormat | null> {
    try {
        const format = (await readFile(join(directory, 'PG_VERSION'), 'utf8')).trim();
        if (format === '17' || format === '19') return format;
        throw new Error(`Unsupported PGlite database format ${format} at ${directory}`);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
    }
}

/**
 * The format as it stands, for a caller that only looks: it finishes and undoes nothing. `null`: there is no database.
 * A format change that stopped part way has no answer here.
 */
export async function inspectPgliteFormat(databaseDir: string): Promise<PgliteFormat | null> {
    const { backup, stage } = formatPaths(databaseDir);
    const hasDatabase = await existsDirectory(databaseDir);
    const format = hasDatabase ? await readPgliteFormat(databaseDir) : null;
    if (await existsDirectory(stage) || format !== '19' && await existsDirectory(backup)) {
        throw new Error(`A PGlite format change stopped part way at ${databaseDir}. Start this version of Happier to finish it.`);
    }
    if (format === null && hasDatabase && (await readdir(databaseDir)).length > 0) {
        throw new Error(`The existing PGlite directory has no PG_VERSION: ${databaseDir}`);
    }
    return format;
}

// All readers and writers use the same adjacent database lock. While held, the stage and
// the PG17 backup distinguish each interrupted rename from a request to create a fresh DB.
export async function recoverPgliteFormatPublication(databaseDir: string): Promise<PgliteFormat | null> {
    const { backup, stage, restored } = formatPaths(databaseDir);
    const hasDatabase = await existsDirectory(databaseDir);
    const format = hasDatabase ? await readPgliteFormat(databaseDir) : null;
    const hasBackup = await existsDirectory(backup);
    const hasStage = await existsDirectory(stage);
    if (format === null && hasDatabase && (await readdir(databaseDir)).length > 0) {
        throw new Error(`The existing PGlite directory has no PG_VERSION: ${databaseDir}`);
    }
    if (!hasBackup && !hasStage) return format;
    if (format === '17' && !hasBackup) {
        await removePathDurably(stage);
        console.warn(`[pglite] Discarded an incomplete PG19 restore. Retrying from ${databaseDir}`);
        return format;
    }
    if (format === '19' && hasBackup) {
        if (hasStage) await removePathDurably(stage);
        return format;
    }
    if (!hasDatabase && hasBackup && hasStage && await readPgliteFormat(backup) === '17') {
        if (await readPgliteFormat(restored) === '19') {
            await renamePersonalHomePathDurably(restored, databaseDir);
            await removePathDurably(stage);
            console.warn(`[pglite] Finished the interrupted PG19 publication. PG17 backup: ${backup}`);
            return '19';
        }
        await renamePersonalHomePathDurably(backup, databaseDir);
        await removePathDurably(stage);
        console.warn(`[pglite] Restored the original PG17 path after an interrupted publication: ${databaseDir}`);
        return '17';
    }
    throw new Error(`Cannot resolve the PGlite format at ${databaseDir}. Preserve both ${stage} and ${backup} for recovery.`);
}

/** `restore` returns an error to refuse the source. The database then stays as it was, and the caller gets that error. */
export async function publishPgliteFormatUpgrade(
    databaseDir: string,
    restore: (sourceCopy: string, restored: string) => Promise<Error | void>,
): Promise<Error | void> {
    if (await recoverPgliteFormatPublication(databaseDir) !== '17') return;

    const { backup, stage, restored } = formatPaths(databaseDir);
    await mkdir(stage);
    try {
        // A PostgreSQL process can write during startup, even when it only serves a dump.
        // Run the old engine against its own copy so failures preserve the original bytes.
        const source = join(stage, 'source');
        await cp(databaseDir, source, { recursive: true, errorOnExist: true, force: false });
        const refusal = await restore(source, restored);
        if (refusal) {
            await removePathDurably(stage);
            return refusal;
        }
        if (await readPgliteFormat(restored) !== '19') throw new Error('The restored database has no PG19 data');
        await syncPersonalHomeTree(restored);
        await syncPersonalHomeParentDirectory(restored);
        await syncPersonalHomeParentDirectory(stage);
        await renamePersonalHomePathDurably(databaseDir, backup);
        await renamePersonalHomePathDurably(restored, databaseDir);
        await removePathDurably(stage);
        console.warn(`[pglite] Upgraded the database to PG19. PG17 backup: ${backup}`);
    } catch (error) {
        throw new Error(
            `PGlite format upgrade failed at ${databaseDir}. Keep the original data and ${backup}, if present. Retry with this version of Happier to recover the interrupted upgrade.`,
            { cause: error },
        );
    }
}
