import { execFile, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { PGlite as LegacyPglite } from 'pglite-pg17';

const execFileAsync = promisify(execFile);
const sessionModule = fileURLToPath(new URL('../pgliteMigrationSession.ts', import.meta.url));
const buildRunner = fileURLToPath(new URL('../../../../packages/cli-common/scripts/buildServerBunBinary.mjs', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const pgModule = createRequire(import.meta.url).resolve('pg');
const bunAvailable = spawnSync('bun', ['--version']).status === 0;
const targetOs = process.platform === 'win32' ? 'windows' : process.platform;

it.skipIf(!bunAvailable)('opens fresh PGlite and publishes a retained PG17 database from a standalone binary', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-compiled-pglite-'));
    try {
        const entrypoint = join(dir, 'probe.ts');
        const binary = join(dir, process.platform === 'win32' ? 'probe.exe' : 'probe');
        await writeFile(entrypoint, `
            import { openPgliteMigrationSession } from ${JSON.stringify(sessionModule)};
            import { Client } from ${JSON.stringify(pgModule)};
            const session = await openPgliteMigrationSession(process.env, { purpose: 'compiled-probe' });
            const client = new Client({ connectionString: session.databaseUrl });
            try {
                await client.connect();
                const result = await client.query('SELECT 1 AS "ready"');
                console.log(result.rows[0].ready);
            } finally {
                try {
                    await client.end();
                } finally {
                    await session.close();
                }
            }
        `);
        await execFileAsync('bun', [
            '--conditions=happier-source',
            buildRunner,
            `--target=bun-${targetOs}-${process.arch}`,
            `--entrypoint=${entrypoint}`,
            `--outfile=${binary}`,
        ], { cwd: repoRoot });
        const run = (dbDir: string) => execFileAsync(binary, [], {
            cwd: dir,
            env: {
                ...process.env,
                HAPPIER_SERVER_LIGHT_DATA_DIR: join(dir, 'server-light'),
                HAPPIER_SERVER_LIGHT_DB_DIR: dbDir,
            },
        });
        const freshDir = join(dir, 'fresh');
        expect((await run(freshDir)).stdout.trim()).toBe('1');
        expect((await readFile(join(freshDir, 'PG_VERSION'), 'utf8')).trim()).toBe('19');

        const retainedDir = join(dir, 'retained');
        const fixture = process.env.HAPPIER_TEST_PGLITE_PG17_FIXTURE;
        if (fixture) await cp(fixture, retainedDir, { recursive: true, errorOnExist: true, force: false });
        else await mkdir(retainedDir);
        const legacy = await LegacyPglite.create(retainedDir);
        async function snapshot(pg: { query(sql: string): Promise<{ rows: unknown[] }> }) {
            return {
                accounts: (await pg.query('SELECT id FROM "Account" ORDER BY id')).rows,
                migrations: (await pg.query('SELECT migration_name, checksum FROM _prisma_migrations ORDER BY migration_name')).rows,
            };
        }
        let expected: Awaited<ReturnType<typeof snapshot>>;
        try {
            if (!fixture) {
                await legacy.exec(`
                    CREATE TABLE "Account" (id text PRIMARY KEY);
                    INSERT INTO "Account" VALUES ('retained-account');
                    CREATE TABLE _prisma_migrations (migration_name text PRIMARY KEY, checksum text NOT NULL);
                    INSERT INTO _prisma_migrations VALUES ('retained-migration', 'retained-checksum');
                `);
            }
            expected = await snapshot(legacy);
            expect(expected.accounts.length).toBeGreaterThan(0);
            expect(expected.migrations.length).toBeGreaterThan(0);
        } finally {
            await legacy.close();
        }

        expect((await run(retainedDir)).stdout.trim()).toBe('1');
        expect((await run(retainedDir)).stdout.trim()).toBe('1');
        expect((await readFile(join(retainedDir, 'PG_VERSION'), 'utf8')).trim()).toBe('19');
        expect((await readFile(join(`${retainedDir}.pg17-backup`, 'PG_VERSION'), 'utf8')).trim()).toBe('17');
        const upgraded = await PGlite.create(retainedDir);
        try {
            expect(await snapshot(upgraded)).toEqual(expected);
        } finally {
            await upgraded.close();
        }
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
