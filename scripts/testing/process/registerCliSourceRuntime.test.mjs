import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const preload = new URL('./registerCliSourceRuntime.mjs', import.meta.url).href;

test('loads the real CLI feature client from a repository harness outside the CLI', (context) => {
    const fixtureDir = mkdtempSync(join(tmpdir(), 'happier-cli-source-runtime-'));
    context.after(() => rmSync(fixtureDir, { recursive: true, force: true }));
    const nonCliConfig = join(fixtureDir, 'tsconfig.json');
    writeFileSync(nonCliConfig, '{"compilerOptions":{}}');

    const child = spawnSync(process.execPath, [
        '--conditions=happier-source', '--import', preload, '--input-type=module', '-e', `
        import assert from 'node:assert/strict';
        import {
            observeServerFeaturesSnapshot,
            readAuthenticatedServerIdentityIdFromFeaturesSnapshot,
        } from './apps/cli/src/features/serverFeaturesClient.ts';

        const snapshot = await observeServerFeaturesSnapshot({
            serverUrl: 'http://home.example',
            projection: 'authenticated',
            resolveAuthorizationHeaders: () => ({ Authorization: 'Bearer fixture' }),
            fetchImpl: async (url) => {
                assert.equal(String(url), 'http://home.example/v1/features/authenticated');
                return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_fixture' } } });
            },
        });
        assert.equal(readAuthenticatedServerIdentityIdFromFeaturesSnapshot(snapshot), 'srv_fixture');
    `], {
        cwd: repoRoot,
        env: { ...process.env, NODE_OPTIONS: '', TSX_TSCONFIG_PATH: nonCliConfig },
        encoding: 'utf8',
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
});
