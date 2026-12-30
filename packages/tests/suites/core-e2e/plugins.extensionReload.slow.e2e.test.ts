import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { repoRootDir } from '../../src/testkit/paths';

const CLI_RELOAD_TIMEOUT_MS = 90_000;

// The daemon development lifecycle suite covers reload, repeat edits and incumbent retention.
describe('core e2e: plugin extension reload', () => {
    it('refuses a reload from a directory without a registered development plugin', async () => {
        const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-plugin-reload-home-'));
        try {
            const root = repoRootDir();
            const cliRoot = join(root, 'apps', 'cli');
            const result = spawnSync(process.execPath, [
                '--conditions=happier-source',
                '--import', join(root, 'packages', 'cli-common', 'registerSourceRuntime.mjs'),
                join(cliRoot, 'src', 'index.ts'),
                'plugins', 'reload', '--json',
            ], {
                cwd: cliRoot,
                env: {
                    ...process.env,
                    CI: '1',
                    HAPPIER_CLI_UPDATE_CHECK: '0',
                    HAPPIER_HOME_DIR: happyHomeDir,
                    TSX_TSCONFIG_PATH: join(cliRoot, 'tsconfig.json'),
                },
                encoding: 'utf8',
                timeout: CLI_RELOAD_TIMEOUT_MS,
            });

            expect(result.status, result.stderr).toBe(1);
            expect(JSON.parse(result.stdout)).toMatchObject({
                v: 1,
                ok: false,
                kind: 'plugins_reload',
                error: { code: 'development_plugin_not_found_in_current_directory' },
            });
        } finally {
            await rm(happyHomeDir, { recursive: true, force: true });
        }
    }, CLI_RELOAD_TIMEOUT_MS);
});
