import { mkdtemp, mkdir, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { acquirePgliteDirLock } from './pgliteDirectoryLock.js';
import { publishPgliteFormatUpgrade, recoverPgliteFormatPublication } from './pgliteFormatPublication.js';

async function writeDatabase(directory: string, version: string, data: string): Promise<void> {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, 'PG_VERSION'), version);
    await writeFile(join(directory, 'retained'), data);
}

describe('PGlite format publication on restart', () => {
    it.each([
        ['before the original moves', '17', false, false],
        ['after the original moves', '19', true, false],
        ['after the replacement moves', '19', true, true],
    ] as const)('recovers %s', async (_label, expected, movedOriginal, movedReplacement) => {
        const parent = await mkdtemp(join(tmpdir(), 'happier-pglite-publish-'));
        const database = join(parent, 'database');
        const backup = `${database}.pg17-backup`;
        const stage = `${database}.pg19-stage`;
        const replacement = join(stage, 'restored');
        try {
            await writeDatabase(database, '17', 'original data');
            await writeDatabase(replacement, '19', 'restored data');
            if (movedOriginal) await rename(database, backup);
            if (movedReplacement) await rename(replacement, database);

            expect(await recoverPgliteFormatPublication(database)).toBe(expected);
            expect(await readFile(join(database, 'retained'), 'utf8')).toBe(movedOriginal ? 'restored data' : 'original data');
            if (movedOriginal) {
                expect(await readFile(join(backup, 'retained'), 'utf8')).toBe('original data');
            }
            await expect(stat(stage)).rejects.toMatchObject({ code: 'ENOENT' });
            expect(await recoverPgliteFormatPublication(database)).toBe(expected);
        } finally {
            await rm(parent, { recursive: true, force: true });
        }
    });

    it('leaves a refused database as it was, with nothing beside it', async () => {
        const parent = await mkdtemp(join(tmpdir(), 'happier-pglite-publish-'));
        const database = join(parent, 'database');
        try {
            await writeDatabase(database, '17', 'original data');
            const refusal = new Error('refused');
            expect(await publishPgliteFormatUpgrade(database, async (source) => {
                await writeFile(join(source, 'retained'), 'modified by the old engine');
                return refusal;
            })).toBe(refusal);
            expect(await readFile(join(database, 'retained'), 'utf8')).toBe('original data');
            expect(await recoverPgliteFormatPublication(database)).toBe('17');
            expect(await readdir(parent)).toEqual(['database']);
        } finally {
            await rm(parent, { recursive: true, force: true });
        }
    });

    it('retries a failed restore without mutating the old database and preserves it after publication', async () => {
        const parent = await mkdtemp(join(tmpdir(), 'happier-pglite-publish-'));
        const database = join(parent, 'database');
        try {
            await writeDatabase(database, '17', 'original data');
            await expect(publishPgliteFormatUpgrade(database, async (source, restored) => {
                await writeFile(join(source, 'retained'), 'modified by the old engine');
                await writeDatabase(restored, '19', 'partial restore');
                throw new Error('restore failed');
            })).rejects.toThrow('PGlite format upgrade failed');
            expect(await readFile(join(database, 'retained'), 'utf8')).toBe('original data');

            await publishPgliteFormatUpgrade(database, async (source, restored) => {
                const retained = await readFile(join(source, 'retained'), 'utf8');
                await writeDatabase(restored, '19', retained);
            });
            expect(await recoverPgliteFormatPublication(database)).toBe('19');
            expect(await readFile(join(database, 'retained'), 'utf8')).toBe('original data');
            expect(await readFile(join(`${database}.pg17-backup`, 'retained'), 'utf8')).toBe('original data');
        } finally {
            await rm(parent, { recursive: true, force: true });
        }
    });

    it('recovers the physical database through its configured symlink after the original moves', async () => {
        const parent = await mkdtemp(join(tmpdir(), 'happier-pglite-publish-'));
        const database = join(parent, 'database');
        const configured = join(parent, 'configured');
        try {
            await writeDatabase(database, '17', 'original data');
            await writeDatabase(join(`${database}.pg19-stage`, 'restored'), '19', 'restored data');
            await symlink(database, configured, 'junction');
            await rename(database, `${database}.pg17-backup`);
            const release = await acquirePgliteDirLock(configured);
            try {
                await expect(acquirePgliteDirLock(database).then(async (otherRelease) => {
                    await otherRelease();
                })).rejects.toThrow(/already in use/i);
                expect(await recoverPgliteFormatPublication(release.databaseDir)).toBe('19');
                expect(await readFile(join(configured, 'retained'), 'utf8')).toBe('restored data');
                expect(await realpath(configured)).toBe(await realpath(database));
            } finally {
                await release();
            }
        } finally {
            await rm(parent, { recursive: true, force: true });
        }
    });
});
