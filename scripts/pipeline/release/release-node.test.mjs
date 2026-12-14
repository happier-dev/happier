import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createReleaseNodeExecutor } from './release-node.mjs';

test('CLI verification refuses a published tag whose downloaded assets lack the signed envelope', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-verify-node-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const controlRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const sourceSha = 'a'.repeat(40);
  const version = '1.2.3-dev.1';
  const tag = `cli-v${version}`;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith(`/releases/tags/${tag}`)) return Response.json({ draft: false });
    if (url.endsWith(`/git/ref/tags/${tag}`)) return Response.json({ object: { type: 'commit', sha: sourceSha } });
    throw new Error(`Unexpected GitHub request ${url}`);
  });
  const snapshot = JSON.stringify({ id: 1, tag_name: tag, draft: false, assets: [{ id: 2, name: 'unsigned.tar.gz' }] });
  await writeFile(join(operationDir, 'gh'), `#!/bin/sh
case "$2" in
  */releases/assets/2) printf '%s' 'payload' ;;
  */releases/tags/${tag}|*/releases/1) printf '%s' '${snapshot}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  const env = { ...process.env, PATH: `${operationDir}:${process.env.PATH}` };
  const { execute: verify } = createReleaseNodeExecutor({
    controlRoot, candidateRoot: () => assert.fail('verification cannot build the candidate'),
    trustedRoot: async () => controlRoot,
    env, secrets: async () => ({ env: { ...env, GH_TOKEN: 'fixture', GITHUB_TOKEN: 'fixture' }, secretValues: [] }),
    artifactDir: () => operationDir,
  });
  await assert.rejects(verify({ id: 'cli:verify' }, { admitted: {
    sourceSha, repository: 'happier-dev/happier', environment: 'dev', cliVersion: version,
  } }), /missing checksums-happier-v1\.2\.3-dev\.1\.txt or its Minisign signature/u);
});

test('one build process produces independently staged Linux-hosted targets without release secrets', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-build-batch-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const candidate = join(operationDir, 'candidate');
  const cli = join(candidate, 'scripts/pipeline/release');
  const control = join(operationDir, 'scripts/pipeline/release');
  const callLog = join(candidate, 'build-calls');
  await mkdir(cli, { recursive: true });
  await mkdir(control, { recursive: true });
  await writeFile(join(control, 'build-cli-binaries.mjs'), "throw new Error('CLI builds must run from admitted candidate source');");
  const win = join(operationDir, 'shared:windows-launcher');
  const pty = join(operationDir, 'cli:linux-arm64-pty');
  await mkdir(win);
  await mkdir(pty);
  await writeFile(join(win, 'happier-service-launcher.exe'), 'fixture-launcher');
  await writeFile(join(pty, 'pty.node'), 'fixture-pty');
  await writeFile(join(cli, 'build-cli-binaries.mjs'), `
    import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { fileURLToPath } from 'node:url';
    import assert from 'node:assert/strict';
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    assert.equal(join(root, '.'), process.cwd());
    assert.equal(process.env.MINISIGN_SECRET_KEY, undefined);
    assert.equal(await readFile(join(root, 'packages/cli-common/native/windows/bin/windows-x64/happier-service-launcher.exe'), 'utf8'), 'fixture-launcher');
    assert.equal(await readFile(join(root, 'dist/native/node-pty/linux-arm64/pty.node'), 'utf8'), 'fixture-pty');
    const targets = process.argv[process.argv.indexOf('--targets') + 1].split(',');
    await appendFile(join(root, 'build-calls'), JSON.stringify(targets) + '\\n');
    const assets = join(root, 'dist/release-assets/cli');
    await mkdir(assets, { recursive: true });
    for (const target of targets) await writeFile(join(assets, 'happier-v1.2.3-' + target + '.tar.gz'), target);
  `);
  const { RELEASE_NODES } = await import('./release-graph.mjs');
  const nodes = RELEASE_NODES.filter((node) => node.target);
  const artifactDir = (id) => join(operationDir, id.replace(/^cli:build-/u, 'build-'));
  const { buildCliTargets } = createReleaseNodeExecutor({
    controlRoot: operationDir, candidateRoot: async () => candidate, artifactDir,
    env: { ...process.env, MINISIGN_SECRET_KEY: 'fixture-secret' },
    trustedRoot: () => assert.fail('CLI builds are untrusted'),
    secrets: () => assert.fail('CLI builds never read Keychain secrets'),
  });
  const sourceSha = 'a'.repeat(40);
  await buildCliTargets(nodes, { admitted: { sourceSha, repository: 'happier-dev/happier', environment: 'production', cliVersion: '1.2.3' } });
  assert.equal(await readFile(callLog, 'utf8'), JSON.stringify(nodes.map(({ target }) => target)) + '\n');
  for (const { id, target } of nodes) {
    assert.equal(await readFile(join(artifactDir(id), `happier-v1.2.3-${target}.tar.gz`), 'utf8'), target);
  }
});

test('concurrent CLI builds stage the first target before starting the second build', async (t) => {
  const operationDir = await mkdtemp(join(tmpdir(), 'happier-serialized-builds-'));
  t.after(() => rm(operationDir, { recursive: true, force: true }));
  const candidate = join(operationDir, 'candidate');
  const scripts = join(candidate, 'scripts/pipeline/release');
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, 'build-cli-binaries.mjs'), `
    import { appendFile, mkdir, writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    const target = process.argv[process.argv.indexOf('--targets') + 1];
    await appendFile('build-events', 'start ' + target + '\\n');
    const assets = 'dist/release-assets/cli';
    await mkdir(assets, { recursive: true });
    await writeFile(join(assets, 'happier-v1.2.3-' + target + '.tar.gz'), target);
    await appendFile('build-events', 'end ' + target + '\\n');
  `);

  const first = { id: 'cli:build-darwin-arm64', target: 'darwin-arm64' };
  const second = { id: 'cli:build-darwin-x64', target: 'darwin-x64' };
  const artifactDir = (id) => join(operationDir, id.replace('cli:', ''));
  const firstArchive = join(artifactDir(first.id), 'happier-v1.2.3-darwin-arm64.tar.gz');
  const secondArchive = join(artifactDir(second.id), 'happier-v1.2.3-darwin-x64.tar.gz');
  const stagedAtCandidateAccess = [];
  const { buildCliTargets } = createReleaseNodeExecutor({
    controlRoot: operationDir, artifactDir, env: process.env,
    candidateRoot: async () => {
      // Observe the handoff before spawning so child scheduling cannot hide early access.
      stagedAtCandidateAccess.push(existsSync(firstArchive));
      return candidate;
    },
  });
  const options = { admitted: { sourceSha: 'a'.repeat(40), environment: 'production', cliVersion: '1.2.3' } };
  await Promise.all([buildCliTargets([first], options), buildCliTargets([second], options)]);

  assert.deepEqual(stagedAtCandidateAccess, [false, true], 'the second build accessed the candidate before the first archive was staged');
  assert.equal(await readFile(join(candidate, 'build-events'), 'utf8'),
    'start darwin-arm64\nend darwin-arm64\nstart darwin-x64\nend darwin-x64\n');
  assert.equal(await readFile(firstArchive, 'utf8'), first.target);
  assert.equal(await readFile(secondArchive, 'utf8'), second.target);
});
