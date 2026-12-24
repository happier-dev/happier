import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveServerRunnerTarget } from './target.mjs';

test('the runner starts the server as an updater that can go forward', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-runner-'));
  try {
    const { os, arch, exeName } = resolveServerRunnerTarget({ platform: process.platform, arch: process.arch });
    const stem = `happier-server-v0.3.0-${os}-${arch}`;
    const release = join(root, 'cache', 'happier', 'server', 'server-stable', '0.3.0', `${os}-${arch}`, stem);
    await mkdir(release, { recursive: true });
    await writeFile(join(release, exeName), '#!/bin/sh\nprintf %s "$HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY" > "$RESULT"\n');
    await chmod(join(release, exeName), 0o755);
    const assets = [`${stem}.tar.gz`, 'checksums-happier-server-v0.3.0.txt', 'checksums-happier-server-v0.3.0.txt.minisig']
      .map((name) => ({ name, browser_download_url: `https://example.invalid/${name}` }));
    // GitHub is the boundary; the released server is already in the cache, and a download is an error.
    const network = `data:text/javascript,${encodeURIComponent(`
      export const fetchGitHubReleaseByTag = async () => (${JSON.stringify({ tag_name: 'server-stable', assets })});
      export const downloadVerifiedReleaseAssetBundle = async () => { throw new Error('unexpected download'); };`)}`;
    await writeFile(join(root, 'network.mjs'), `import { registerHooks } from 'node:module';
registerHooks({ resolve: (specifier, context, next) => /release-runtime\\/(?:github|verifiedDownload)$/.test(specifier)
  ? { url: ${JSON.stringify(network)}, shortCircuit: true } : next(specifier, context) });
`);

    const run = spawnSync(process.execPath, ['--import', join(root, 'network.mjs'),
      fileURLToPath(new URL('../bin/happier-server.mjs', import.meta.url)), '--without-ui'],
    { env: { PATH: process.env.PATH, HOME: root, HAPPIER_CACHE_DIR: join(root, 'cache'), RESULT: join(root, 'result') }, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const contract = await readFile(new URL('../../cli-common/src/firstPartyRuntime/serverRuntimeContract.ts', import.meta.url), 'utf8');
    const capability = /PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY = '([^']+)'/.exec(contract)?.[1];
    assert.ok(capability);
    assert.equal(await readFile(join(root, 'result'), 'utf8'), capability);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
