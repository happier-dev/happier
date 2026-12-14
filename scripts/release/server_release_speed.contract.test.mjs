import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import YAML from 'yaml';

const root = new URL('../../', import.meta.url);
const workflow = async (name) => YAML.parse(await readFile(new URL(`.github/workflows/${name}`, root), 'utf8'));

test('server build prepares the embedded UI once and passes it into every target', async () => {
  const source = await readFile(new URL('scripts/pipeline/release/build-server-binaries.mjs', root), 'utf8');
  const prepare = source.indexOf('await prepareUiWebDist');
  assert.ok(prepare >= 0 && prepare < source.indexOf('for (const target of targets)'));
  assert.match(source, /buildServerBinaryArtifactPayload\(\{[\s\S]*?\buiWebDistPath\b/);
});

test('server notarization overlaps both architectures and waits for failures before handing off', async (t) => {
  const { releaseSignDarwin } = await import('../pipeline/release/sign-darwin-release.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'server-signing-contract-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, 'unsigned');
  const out = join(dir, 'signed');
  await mkdir(input);
  const entered = [];
  const { promise: otherFinished, resolve: finishOther } = Promise.withResolvers();
  const { promise: bothEntered, resolve: resolveEntered } = Promise.withResolvers();
  const result = releaseSignDarwin([
    '--product', 'server', '--version', '1.2.3', '--in', input, '--out', out,
    '--identity', 'Developer ID Application: Fixture (FIXTURE)',
  ], {
    env: { APPLE_API_KEY_ID: 'fixture', APPLE_API_ISSUER_ID: 'fixture', APPLE_API_PRIVATE_KEY: 'fixture' },
    runNode: async (argv) => {
      const archive = argv[argv.indexOf('--archive') + 1];
      assert.ok(archive, 'server only invokes trusted notarization');
      const evidence = argv[argv.indexOf('--out') + 1];
      entered.push(archive);
      if (entered.length === 2) resolveEntered();
      if (archive.endsWith('darwin-arm64.tar.gz')) throw new Error('fixture Apple failure');
      await otherFinished;
      await mkdir(join(out, 'notary'), { recursive: true });
      await writeFile(evidence, 'verified');
      await writeFile(archive, 'signed');
    },
  });
  let settled = false;
  const beforeHandoff = () => {
    settled = true;
    throw new Error('settled before the second notarization completed');
  };
  await Promise.race([bothEntered, result.then(beforeHandoff, beforeHandoff)]);
  assert.equal(entered.length, 2);
  assert.deepEqual(await readdir(out), ['notary']);
  assert.equal(settled, false);
  finishOther();
  await assert.rejects(result, /fixture Apple failure/);
  assert.deepEqual(await readdir(out), ['notary']);
});

test('server, CLI and HStack publication use the isolated signing dependency owner', async () => {
  for (const name of ['publish-server-runtime.yml', 'publish-cli-binaries.yml', 'publish-hstack-binaries.yml']) {
    const jobs = (await workflow(name)).jobs;
    const job = jobs.finalize_publish;
    assert.ok(job.steps.some(step => step.uses === './.github/actions/install-signing-dependencies'));
    assert.ok(!job.steps.some(step => /install-(?:yarn|pnpm)-dependencies/.test(step.uses ?? '')));
  }
});

test('candidate verification reuses isolated signing dependencies in the trusted control directory', async () => {
  const jobs = (await workflow('release-verify.yml')).jobs;
  const step = Object.values(jobs).flatMap(job => job.steps ?? []).find(step => step.name === 'Install trusted verification dependencies');
  assert.ok(step);
  assert.ok(step.uses?.endsWith('/install-signing-dependencies') || /install-signing-dependencies\.mjs/.test(step.run ?? ''));
  assert.equal(step.with?.['working-directory'] ?? step['working-directory'], '.release-control');
});
