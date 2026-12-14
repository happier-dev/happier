import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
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
  const job = (await workflow('publish-server-runtime.yml')).jobs.finalize_darwin;
  const signing = job.steps.find((step) => /Sign, notarize/.test(step.name) && /darwin-arm64/.test(step.run) && /darwin-x64/.test(step.run));
  assert.ok(signing, 'both architectures must be finalized concurrently in one signing step');
  const dir = await mkdtemp(join(tmpdir(), 'server-signing-contract-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'bin'));
  await writeFile(join(dir, 'bin/node'), '#!/bin/sh\nexec "$REAL_NODE" "$STUB_SCRIPT" "$@"\n', { mode: 0o755 });
  await writeFile(join(dir, 'stub.mjs'), `
    import { appendFileSync, readFileSync, watch } from 'node:fs';
    const args = process.argv.slice(2);
    const arch = args.join(' ').match(/darwin-(?:arm64|x64)/)?.[0];
    const phase = args.includes('--archive') ? 'notarize' : args.includes('--verify-evidence') ? 'verify' : 'extract';
    appendFileSync(process.env.EVENT_LOG, JSON.stringify({ arch, phase }) + '\\n');
    if (phase === 'notarize') await new Promise(resolve => {
      const watcher = watch(process.env.EVENT_LOG, check);
      function check() {
        const events = readFileSync(process.env.EVENT_LOG, 'utf8').trim().split('\\n').map(JSON.parse);
        if (events.filter(event => event.phase === 'notarize').length === 2) { watcher.close(); resolve(); }
      }
      check();
    });
    if (phase === 'notarize' && arch === process.env.FAIL_ARCH) process.exit(7);
  `);
  for (const failArch of ['', 'darwin-arm64', 'darwin-x64']) {
    const log = join(dir, `events-${failArch || 'success'}`);
    const result = spawnSync('bash', ['-c', signing.run], {
      cwd: dir, encoding: 'utf8', env: { ...process.env,
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`, REAL_NODE: process.execPath,
        STUB_SCRIPT: join(dir, 'stub.mjs'), EVENT_LOG: log, FAIL_ARCH: failArch,
        GITHUB_WORKSPACE: dir, RUNNER_TEMP: dir, VERSION: '1.2.3', RELEASE_VERSION: '1.2.3',
        SIGNING_IDENTITY: 'fixture', APPLE_SIGNING_IDENTITY: 'fixture',
      },
    });
    assert.equal(result.status, failArch ? 7 : 0, result.stderr);
    const events = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(new Set(events.slice(0, 2).map(event => `${event.phase}:${event.arch}`)), new Set(['notarize:darwin-arm64', 'notarize:darwin-x64']));
    for (const arch of ['darwin-arm64', 'darwin-x64']) {
      assert.equal(events.some(event => event.phase === 'verify' && event.arch === arch), arch !== failArch);
    }
  }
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
