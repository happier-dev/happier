import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'sign-darwin-release-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, 'unsigned');
  const out = join(dir, 'signed');
  await mkdir(input);
  const env = {
    PATH: '/fixture/bin',
    APPLE_API_KEY_ID: 'fixture-key-id',
    APPLE_API_ISSUER_ID: 'fixture-issuer-id',
    APPLE_API_PRIVATE_KEY: 'fixture-private-key',
    GH_TOKEN: 'unrelated-secret',
  };
  return { input, out, env };
}

test('CLI signing emits the exact verified archive and diagnostic handoff without giving smoke tests secrets', async (t) => {
  const { releaseSignDarwin } = await import('./sign-darwin-release.mjs');
  const { input, out, env } = await fixture(t);
  const products = ['happier', 'happier-memory-runtime', 'happier-difftastic'];
  for (const product of products) await writeFile(join(input, `${product}-v1.2.3-darwin-arm64.tar.gz`), 'unsigned');
  const notarized = [];
  const smoked = [];
  await releaseSignDarwin([
    '--product', 'cli', '--version', '1.2.3', '--in', input, '--out', out,
    '--target', 'darwin-arm64', '--identity', 'Developer ID Application: Fixture (FIXTURE)',
  ], { env, runNode: async (argv, childEnv) => {
    if (argv[0] === '--input-type=module') {
      const archive = argv.at(-1);
      assert.equal(await readFile(archive, 'utf8'), 'signed');
      assert.deepEqual(childEnv, { PATH: env.PATH });
      smoked.push(basename(archive));
      return;
    }
    const archive = argv[argv.indexOf('--archive') + 1];
    const payload = argv[argv.indexOf('--expected-payload') + 1];
    const evidence = argv[argv.indexOf('--out') + 1];
    assert.equal(basename(archive), `${payload}.tar.gz`);
    assert.equal(childEnv.APPLE_API_PRIVATE_KEY, env.APPLE_API_PRIVATE_KEY);
    assert.equal(childEnv.GH_TOKEN, undefined);
    assert.equal(argv.includes('--refresh-cli-runtime-asset-manifest'), payload.startsWith('happier-v'));
    await mkdir(dirname(evidence), { recursive: true });
    await writeFile(evidence, 'verified');
    await writeFile(`${evidence}.notary-log.json`, 'apple log');
    await writeFile(archive, 'signed');
    notarized.push(basename(archive));
  } });
  assert.equal(notarized.length, 3);
  assert.deepEqual(smoked.sort(), notarized.sort());
  const files = await readdir(join(out, 'darwin-arm64'));
  for (const [index, product] of products.entries()) {
    const evidence = `darwin-arm64.${index === 0 ? 'cli' : product}.json`;
    assert.ok(files.includes(evidence));
    assert.ok(files.includes(`${evidence}.notary-log.json`));
    assert.equal(await readFile(join(out, 'darwin-arm64', `${product}-v1.2.3-darwin-arm64.tar.gz`), 'utf8'), 'signed');
  }
});

test('CLI signing drains concurrent notarizations before reporting the first failure', async (t) => {
  const { releaseSignDarwin } = await import('./sign-darwin-release.mjs');
  const { input, out, env } = await fixture(t);
  const started = [];
  const failed = new Error('notarization refused');
  const firstStarted = Promise.withResolvers();
  const finishOthers = Promise.withResolvers();
  let settled = false;
  const signing = releaseSignDarwin([
    '--product', 'cli', '--version', '1.2.3', '--in', input, '--out', out,
    '--target', 'darwin-arm64', '--identity', 'Fixture',
  ], { env, runNode: async (argv) => {
    if (argv[0] === '--input-type=module') return;
    started.push(argv[argv.indexOf('--expected-payload') + 1]);
    if (started.length === 1) {
      firstStarted.resolve();
      throw failed;
    }
    await finishOthers.promise;
  } }).finally(() => { settled = true; });
  const result = assert.rejects(signing, (error) => error === failed);
  await firstStarted.promise;
  await new Promise((resolve) => setImmediate(resolve));
  try {
    assert.equal(started.length, 3);
    assert.equal(settled, false);
  } finally {
    finishOthers.resolve();
    await result;
  }
  await assert.rejects(readdir(join(out, 'darwin-arm64')), { code: 'ENOENT' });
});

test('real CLI signing leaves supply the finalizer with archives and evidence while diagnostics stay on the leaf', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { releaseSignDarwin } = await import('./sign-darwin-release.mjs');
  const { smokeTestArchive } = await import('./verify-artifacts.mjs');
  const { stageCliPublicationAssets } = await import('./release-node.mjs');
  const { finalizePreparedBinaryArtifacts } = await import('./publishing/prepare-binary-assets.mjs');
  const { getBinaryPublishProductSpec } = await import('./publishing/product-specs.mjs');
  const { input, out, env } = await fixture(t);
  const spec = getBinaryPublishProductSpec('cli');
  const products = ['happier', ...spec.optionalComponentProducts];
  const entrypoints = ['happier', 'node_modules/@huggingface/transformers/dist/transformers.node.mjs', 'difft'];
  const version = '1.2.3';
  const base = dirname(input);
  const otherTargets = spec.artifactTargets.filter(({ os }) => os !== 'darwin');
  for (const [index, product] of products.entries()) {
    for (const target of ['darwin-arm64', 'darwin-x64']) {
      const payload = `${product}-v${version}-${target}`;
      const entrypoint = join(base, payload, entrypoints[index]);
      await mkdir(dirname(entrypoint), { recursive: true });
      await writeFile(entrypoint, 'fixture');
      const tar = spawnSync('tar', ['-czf', join(input, `${payload}.tar.gz`), '-C', base, payload]);
      assert.equal(tar.status, 0, tar.stderr.toString());
    }
    for (const { os, arch } of otherTargets) {
      const leaf = join(base, `${os}-${arch}`);
      await mkdir(leaf, { recursive: true });
      await writeFile(join(leaf, `${product}-v${version}-${os}-${arch}.tar.gz`), 'fixture');
    }
  }
  await releaseSignDarwin([
    '--product', 'cli', '--version', version, '--in', input, '--out', out, '--identity', 'Developer ID Application: Fixture (FIXTURE)',
  ], { env, runNode: async (argv) => {
    if (argv[0] === '--input-type=module') {
      // Validate the real archive layout on every host. The fixtures contain no executable code.
      await smokeTestArchive({ archivePath: argv.at(-1), execute: false });
      return;
    }
    assert.equal(basename(argv[0]), 'notarize-standalone-binary.mjs');
    const evidence = argv[argv.indexOf('--out') + 1];
    await writeFile(evidence, '{"notarized":true}');
    await writeFile(`${evidence}.notary-log.json`, '{"diagnostic":true}');
  } });
  assert.ok((await readdir(join(out, 'darwin-arm64'))).includes('darwin-arm64.cli.json.notary-log.json'));
  const assets = join(base, 'publication');
  await stageCliPublicationAssets(['cli:sign-darwin', ...otherTargets.map(({ os, arch }) => `${os}-${arch}`)],
    (id) => id === 'cli:sign-darwin' ? out : join(base, id), assets);
  const priorKey = process.env.MINISIGN_SECRET_KEY;
  delete process.env.MINISIGN_SECRET_KEY;
  try {
    // A real key belongs to the release environment. The finalizer must reach signing after hashing the accepted envelope.
    await assert.rejects(finalizePreparedBinaryArtifacts({ artifactsDir: assets, version, channel: 'stable', productSpec: spec }),
      /require a minisign signature/);
  } finally {
    if (priorKey !== undefined) process.env.MINISIGN_SECRET_KEY = priorKey;
  }
  const checksums = await readFile(join(assets, 'checksums-happier-memory-runtime-v1.2.3.txt'), 'utf8');
  assert.match(checksums, /darwin-arm64\.happier-memory-runtime\.json/);
  assert.doesNotMatch(checksums, /notary-log/);
});
