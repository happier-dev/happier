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
  assert.deepEqual(smoked, notarized);
  const files = await readdir(join(out, 'darwin-arm64'));
  for (const [index, product] of products.entries()) {
    const evidence = `darwin-arm64.${index === 0 ? 'cli' : product}.json`;
    assert.ok(files.includes(evidence));
    assert.ok(files.includes(`${evidence}.notary-log.json`));
    assert.equal(await readFile(join(out, 'darwin-arm64', `${product}-v1.2.3-darwin-arm64.tar.gz`), 'utf8'), 'signed');
  }
});
