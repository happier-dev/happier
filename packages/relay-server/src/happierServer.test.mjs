import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createMinisignTestSigner, releaseTestKeyNodeArgs } from '../../../scripts/testing/releaseArtifactFixtures.mjs';

import { resolveServerRunnerTarget } from './target.mjs';

test('the runner starts the server as an updater that can go forward', { skip: process.platform === 'win32' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-runner-'));
  try {
    const { os, arch, exeName } = resolveServerRunnerTarget({ platform: process.platform, arch: process.arch });
    const stem = `happier-server-v0.3.0-${os}-${arch}`;
    const release = join(root, stem);
    await mkdir(release, { recursive: true });
    await writeFile(join(release, exeName), '#!/bin/sh\nprintf %s "$HAPPIER_UPDATER_FORWARD_RECOVERY_CAPABILITY" > "$RESULT"\n');
    await chmod(join(release, exeName), 0o755);
    const archive = spawnSync('tar', ['-czf', '-', '-C', root, stem]);
    assert.equal(archive.status, 0, archive.stderr?.toString());
    const archiveName = `${stem}.tar.gz`;
    const checksumsName = 'checksums-happier-server-v0.3.0.txt';
    const checksums = `${createHash('sha256').update(archive.stdout).digest('hex')} ${archiveName}\n`;
    const signer = createMinisignTestSigner();
    const assets = [
      { name: archiveName, browser_download_url: `data:application/gzip;base64,${archive.stdout.toString('base64')}` },
      { name: checksumsName, browser_download_url: `data:text/plain,${encodeURIComponent(checksums)}` },
      { name: `${checksumsName}.minisig2`, browser_download_url: `data:text/plain,${encodeURIComponent(signer.sign(checksums))}` },
    ];
    // GitHub is the boundary; verify and unpack the signed release through the runner's normal path.
    const network = `data:text/javascript,${encodeURIComponent(`
      export const fetchGitHubReleaseByTag = async () => (${JSON.stringify({ tag_name: 'server-stable', assets })});`)}`;
    await writeFile(join(root, 'network.mjs'), `import { registerHooks } from 'node:module';
registerHooks({ resolve: (specifier, context, next) => specifier === '@happier-dev/release-runtime/github'
  ? { url: ${JSON.stringify(network)}, shortCircuit: true } : next(specifier, context) });
`);

    const run = spawnSync(process.execPath, [...releaseTestKeyNodeArgs(signer), '--import', join(root, 'network.mjs'),
      fileURLToPath(new URL('../bin/happier-server.mjs', import.meta.url)), '--without-ui'],
    { env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, HAPPIER_CACHE_DIR: join(root, 'cache'), RESULT: join(root, 'result') }, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const contract = await readFile(new URL('../../cli-common/src/firstPartyRuntime/serverRuntimeContract.ts', import.meta.url), 'utf8');
    const capability = /PERSONAL_HOME_UPDATER_FORWARD_RECOVERY_CAPABILITY = '([^']+)'/.exec(contract)?.[1];
    assert.ok(capability);
    assert.equal(await readFile(join(root, 'result'), 'utf8'), capability);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('the runner advises switching from retired rolling tags before attempting a download', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-runner-retirement-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const network = join(root, 'network.mjs');
  await writeFile(network, `import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
const fail = (url) => { throw new Error('test release lookup: ' + new URL(url).pathname); };
https.request = fail;
syncBuiltinESMExports();
globalThis.fetch = fail;
`);
  const runner = fileURLToPath(new URL('../bin/happier-server.mjs', import.meta.url));
  const notice = 'The preview channel no longer receives updates.';
  const scenarios = [
    { name: 'explicit server Preview', args: ['--tag', 'server-preview'], serverTag: 'server-preview', warns: true },
    { name: 'channel-derived server Preview', args: ['--channel', 'preview'], serverTag: 'server-preview', warns: true },
    { name: 'external UI Preview', args: ['--ui-tag', 'ui-web-preview'], serverTag: 'server-stable', warns: true },
    { name: 'disabled UI', args: ['--ui-tag', 'ui-web-preview', '--without-ui'], serverTag: 'server-stable' },
    { name: 'supplied UI directory', args: ['--ui-tag', 'ui-web-preview'], serverTag: 'server-stable', uiDir: root },
    { name: 'explicit version pins', args: ['--channel', 'preview', '--tag', 'server-v0.2.0', '--ui-tag', 'ui-web-v0.2.0'], serverTag: 'server-v0.2.0' },
  ];

  for (const { name, args, serverTag, warns = false, uiDir = '' } of scenarios) {
    await t.test(name, () => {
      const run = spawnSync(process.execPath, ['--import', network, runner, ...args], {
        env: { HAPPIER_SERVER_UI_DIR: uiDir },
        encoding: 'utf8',
      });
      assert.equal(run.status, 1, run.stderr);
      const lookup = run.stderr.indexOf(`test release lookup: /repos/happier-dev/happier/releases/tags/${serverTag}`);
      assert.ok(lookup >= 0, run.stderr);
      const warning = run.stderr.indexOf(notice);
      if (warns) assert.ok(warning >= 0 && warning < lookup, run.stderr);
      else assert.equal(warning, -1, run.stderr);
    });
  }
});
