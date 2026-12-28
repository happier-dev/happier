import { createHash } from 'node:crypto';
import { resolveCanonicalAbsolutePath } from '@happier-dev/cli-common/path';
import { entries, listedEntryStat, mapBounded, STORAGE_FS_WALK_CONCURRENCY } from './categories/filesystem';
import { storagePathComparisonBytes } from './storagePath';

/** One value per folder, so millions of files never meet in memory. A folder without files counts for nothing. */
function hashed(rows: readonly string[]): readonly string[] {
    if (rows.length === 0) return [];
    const hash = createHash('sha256');
    for (const row of rows) hash.update(row).update('\0');
    return [hash.digest('hex')];
}

/**
 * Every file the folder holds, so a file saved after the review is noticed before anything goes.
 * Items listed on their own are left out: their review covers them, and they go before their folder.
 */
export async function readFolderFingerprint(folder: string, listedItems: readonly string[]): Promise<string> {
    const key = (path: string) => process.platform === 'win32'
        ? resolveCanonicalAbsolutePath(path)?.comparisonKey ?? path
        : storagePathComparisonBytes(path).toString('latin1');
    const listed = new Set(listedItems.map(key));
    const unreadable: string[] = [];
    const onDenied = (path: string) => { unreadable.push(path); };
    const files = async (path: string): Promise<readonly string[]> => {
        if (listed.size > 0 && path !== folder && listed.has(key(path))) return [];
        const stat = await listedEntryStat(path, onDenied);
        if (!stat) return [];
        if (!stat.isDirectory()) return [JSON.stringify([path, stat.ino, stat.size, stat.mtimeMs])];
        // Listed as bytes: a name that isn't UTF-8 would otherwise look already gone.
        const listing = process.platform === 'win32' || path.startsWith('bytes:') ? path : `bytes:${Buffer.from(path).toString('base64')}`;
        return hashed((await mapBounded(await entries(listing, onDenied), STORAGE_FS_WALK_CONCURRENCY, files)).flat());
    };
    const contents = await files(folder);
    // An empty folder has a value too: a file saved into it later must differ from it.
    return hashed([...contents, ...unreadable.sort(), folder])[0]!;
}
