import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

function getScriptPath(): string {
    return './scripts/dev.light.ts';
}

function getServerDir(): string {
    return resolve(__dirname, '..');
}

async function writeFakePnpm(params: Readonly<{ dir: string; logPath: string }>): Promise<void> {
    const pnpmPath = join(params.dir, 'pnpm');
    const content = `#!/bin/sh
set -e
case "$3" in
    migrate:deploy)
        exec "${process.execPath}" ./scripts/runTsx.mjs --tsconfig ./tsconfig.exec.json ./scripts/migrate.deploy.ts
        ;;
    start:light)
        echo "START $HAPPIER_DB_PROVIDER $3" >> "${params.logPath}"
        ;;
    *)
        echo "MIGRATE $3" >> "${params.logPath}"
        ;;
esac
exit 0
`;
    await writeFile(pnpmPath, content, { mode: 0o755 });
    await chmod(pnpmPath, 0o755);
}

async function readLogLines(path: string): Promise<string[]> {
    const raw = await readFile(path, 'utf8').catch(() => '');
    return raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
}

function runDevLightScript(params: Readonly<{
    binDir: string;
    tmpDir: string;
    lightDataDir: string;
    migrateMode?: 'always' | 'auto' | 'skip';
    providerEnv?: Readonly<{ HAPPIER_DB_PROVIDER: string; HAPPY_DB_PROVIDER?: string }>;
}>) {
    return spawnSync(process.execPath, ['./scripts/runTsx.mjs', '--tsconfig', './tsconfig.exec.json', getScriptPath()], {
        cwd: getServerDir(),
        env: {
            PATH: `${params.binDir}:${process.env.PATH ?? ''}`,
            HOME: params.tmpDir,
            TMPDIR: params.tmpDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: params.lightDataDir,
            HAPPY_SERVER_LIGHT_DATA_DIR: params.lightDataDir,
            HAPPIER_SERVER_LIGHT_FILES_DIR: join(params.lightDataDir, 'files'),
            HAPPY_SERVER_LIGHT_FILES_DIR: join(params.lightDataDir, 'files'),
            HAPPIER_SERVER_LIGHT_DB_DIR: join(params.lightDataDir, 'db'),
            HAPPY_SERVER_LIGHT_DB_DIR: join(params.lightDataDir, 'db'),
            HAPPIER_STACK_MIGRATE_MODE: params.migrateMode,
            ...params.providerEnv,
        },
        stdio: 'pipe',
        encoding: 'utf8',
    });
}

describe('dev.light.ts', () => {
    let tmpDir = '';
    let binDir = '';
    let logPath = '';

    beforeEach(async () => {
        tmpDir = await mkdtemp(join(tmpdir(), 'happier-server-dev-light-'));
        binDir = join(tmpDir, 'bin');
        logPath = join(tmpDir, 'pnpm.log');
        await mkdir(binDir, { recursive: true });
        await writeFile(logPath, '', 'utf8');
        await writeFakePnpm({ dir: binDir, logPath });
    });

    afterEach(async () => {
        await rm(tmpDir, { recursive: true, force: true });
    });

    it.each([
        { variables: 'absent', providerEnv: undefined },
        { variables: 'blank', providerEnv: { HAPPIER_DB_PROVIDER: '', HAPPY_DB_PROVIDER: '' } },
    ])('runs SQLite migration before SQLite startup with provider variables $variables', async ({ providerEnv }) => {
        const lightDataDir = join(tmpDir, 'server-light');
        const result = runDevLightScript({ binDir, tmpDir, lightDataDir, providerEnv });

        expect(result.status).toBe(0);
        expect(result.stdout).toContain('{"happierStackTransition":"migration_started"}');
        expect(result.stdout).toContain('{"happierStackTransition":"migration_completed"}');
        const lines = await readLogLines(logPath);
        expect(lines).toEqual(['MIGRATE migrate:sqlite:deploy', 'START sqlite start:light']);
    }, 60_000);

    it('does not let a previous local run authorize skipping migrations', async () => {
        const lightDataDir = join(tmpDir, 'server-light-repeat');

        const first = runDevLightScript({ binDir, tmpDir, lightDataDir });
        expect(first.status).toBe(0);
        await writeFile(logPath, '', 'utf8');

        const second = runDevLightScript({ binDir, tmpDir, lightDataDir });
        expect(second.status).toBe(0);

        const lines = await readLogLines(logPath);
        expect(lines).toEqual(['MIGRATE migrate:sqlite:deploy', 'START sqlite start:light']);
    }, 60_000);

    it('skips light migrate only when the Stack planner explicitly admits skip', async () => {
        const lightDataDir = join(tmpDir, 'server-light-explicit-skip');
        const result = runDevLightScript({ binDir, tmpDir, lightDataDir, migrateMode: 'skip' });

        expect(result.status).toBe(0);
        const lines = await readLogLines(logPath);
        expect(lines).toEqual(['START sqlite start:light']);
    }, 60_000);

    it('uses provider migrations independently of the light behavior preset', async () => {
        const lightDataDir = join(tmpDir, 'server-light-postgres');
        const result = runDevLightScript({ binDir, tmpDir, lightDataDir, providerEnv: { HAPPIER_DB_PROVIDER: 'postgres' } });

        expect(result.status).toBe(0);
        const lines = await readLogLines(logPath);
        expect(lines).toEqual(['MIGRATE migrate:full:deploy', 'START postgres start:light']);
    }, 60_000);
});
