// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../apps/stack/scripts/testkit/core/temp_fixture.mjs';

const missingMetadata = 'ERR_PNPM_META_FETCH_FAIL\nERR_PNPM_NO_OFFLINE_META: missing registry metadata';
const outdatedLockfile = 'ERR_PNPM_OUTDATED_LOCKFILE: package.json has changed';

async function checkLockfile(t, responses) {
  const fixture = await createTempFixture(t, { prefix: 'commit-lockfile-' });
  const repo = fixture.path('repo');
  const bin = fixture.path('bin');
  await Promise.all([mkdir(repo), mkdir(bin)]);
  await writeFile(fixture.path('repo/package.json'), '{"name":"fixture","private":true}\n');
  await writeFile(fixture.path('repo/pnpm-lock.yaml'), "lockfileVersion: '9.0'\n");
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('add', 'package.json', 'pnpm-lock.yaml');
  const tree = git('write-tree');

  // Model only pnpm's process contract. The gate still extracts and checks the real Git tree.
  const calls = fixture.path('calls');
  await writeFile(calls, '');
  await writeFile(fixture.path('bin/pnpm'), `#!/usr/bin/env node
    const fs = require('node:fs');
    const path = ${JSON.stringify(calls)};
    const index = fs.readFileSync(path, 'utf8').trim().split('\\n').filter(Boolean).length;
    fs.appendFileSync(path, JSON.stringify(process.argv.slice(2)) + '\\n');
    const responses = ${JSON.stringify(responses)};
    if (index >= responses.length) throw new Error('unexpected pnpm call');
    if (responses[index]) {
      console.error(responses[index]);
      process.exitCode = 1;
    }
  `, { mode: 0o755 });
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    import { commitLockfile } from ${JSON.stringify(new URL('./commitLockfile.mjs', import.meta.url).href)};
    const [repo, tree, scratchRoot] = process.argv.slice(1);
    console.log(JSON.stringify(commitLockfile({ repo, tree, scratchRoot })));
  `, '--', repo, tree, fixture.root], {
    encoding: 'utf8', env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` },
  });
  assert.ifError(result.error);
  const args = (await readFile(calls, 'utf8')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  for (const command of args) assert.deepEqual(command.filter(arg => arg !== '--offline'),
    ['install', '--frozen-lockfile', '--lockfile-only', '--ignore-scripts']);
  return { result, offline: args.map(command => command.includes('--offline')) };
}

const posixPnpm = { skip: process.platform === 'win32' };

test('frozen checks refill missing metadata once and verify offline again', posixPnpm, async t => {
  const { result, offline } = await checkLockfile(t, [missingMetadata, null, null]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).findings, []);
  assert.deepEqual(offline, [true, false, true]);
});

test('frozen checks use cached metadata and refuse a real mismatch without refill', posixPnpm, async t => {
  const warm = await checkLockfile(t, [null]);
  assert.equal(warm.result.status, 0, warm.result.stderr);
  assert.deepEqual(warm.offline, [true]);
  const mismatch = await checkLockfile(t, [outdatedLockfile]);
  assert.equal(mismatch.result.status, 0, mismatch.result.stderr);
  assert.match(JSON.parse(mismatch.result.stdout).findings[0], /ERR_PNPM_OUTDATED_LOCKFILE/u);
  assert.deepEqual(mismatch.offline, [true]);
});

test('frozen checks keep a mismatch found during refill and stop if metadata is still missing', posixPnpm, async t => {
  const mismatch = await checkLockfile(t, [missingMetadata, outdatedLockfile]);
  assert.equal(mismatch.result.status, 0, mismatch.result.stderr);
  assert.match(JSON.parse(mismatch.result.stdout).findings[0], /ERR_PNPM_OUTDATED_LOCKFILE/u);
  assert.deepEqual(mismatch.offline, [true, false]);
  const unavailable = await checkLockfile(t, [missingMetadata, null, missingMetadata]);
  assert.notEqual(unavailable.result.status, 0);
  assert.match(unavailable.result.stderr, /candidate frozen check unavailable:.*ERR_PNPM_NO_OFFLINE_META/u);
  assert.deepEqual(unavailable.offline, [true, false, true]);
});
