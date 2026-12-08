import { execFile, spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const sessionModule = fileURLToPath(new URL('../pgliteMigrationSession.ts', import.meta.url));
const buildRunner = fileURLToPath(new URL('../../../../packages/cli-common/scripts/buildServerBunBinary.mjs', import.meta.url));
const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));
const bunAvailable = spawnSync('bun', ['--version']).status === 0;
const targetOs = process.platform === 'win32' ? 'windows' : process.platform;

it.skipIf(!bunAvailable)('opens PGlite from a standalone binary outside the source checkout', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'happier-compiled-pglite-'));
    try {
        const entrypoint = join(dir, 'probe.ts');
        const binary = join(dir, process.platform === 'win32' ? 'probe.exe' : 'probe');
        await writeFile(entrypoint, `
            import { openPgliteMigrationSession } from ${JSON.stringify(sessionModule)};
            const session = await openPgliteMigrationSession(process.env, { purpose: 'compiled-probe' });
            await session.close();
            console.log(new URL(session.databaseUrl).protocol);
        `);
        await execFileAsync('bun', [
            '--conditions=happier-source',
            buildRunner,
            `--target=bun-${targetOs}-${process.arch}`,
            `--entrypoint=${entrypoint}`,
            `--outfile=${binary}`,
        ], { cwd: repoRoot });
        const { stdout } = await execFileAsync(binary, [], {
            cwd: dir,
            env: {
                ...process.env,
                HAPPIER_SERVER_LIGHT_DATA_DIR: join(dir, 'server-light'),
                HAPPIER_SERVER_LIGHT_DB_DIR: join(dir, 'server-light', 'pglite'),
            },
        });
        expect(stdout.trim()).toBe('postgresql:');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
