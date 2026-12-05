import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, watch, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { withWorkspaceBundleLock } from './workspaceBundleLock.mjs';

const verifier = fileURLToPath(new URL('./commitPackageTypecheck.mjs', import.meta.url));

test('rolling census judges landed ranges newest first independently of the type verdict lock', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'happier-rolling-census-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'user.name', 'Census Test');
  git('config', 'user.email', 'census@example.invalid');
  const commit = subject => {
    git('commit', '--quiet', '--allow-empty', '-m', subject);
    return git('rev-parse', 'HEAD');
  };
  const base = commit('base');
  const first = commit('first');
  const newest = commit('newest');
  const state = join(repo, 'state');
  const inbox = join(state, 'census', 'inbox');
  const results = join(state, 'census', 'results');
  await mkdir(inbox, { recursive: true });

  const fixture = 'disposable-fixture';
  const route = 'GET /v2/changes';
  const capture = (revision, bytes, fixtureId = fixture) => ({
    revision, fixture: fixtureId,
    flows: { birth: { status: 'ok', requests: 1, routes: { [route]: 1 },
      bytes: { httpBodyWire: bytes }, routeBytes: { [route]: { bodyWire: bytes } } } },
  });
  const budgets = { bed: fixture, flows: { birth: { requests: 1, routes: { [route]: 1 },
    bytes: { httpBodyWire: 80 }, routeBytes: { [route]: { bodyWire: 80 } } } } };
  const put = (job, pair) => writeFile(join(inbox, job + '.json'), JSON.stringify({ ...pair, budgets }));
  await put('a-older', { base: capture(base, 80), head: capture(first, 80) });
  await put('b-newer', { base: capture(first, 80), head: capture(newest, 100) });
  await put('c-wrong-fixture', { base: capture(first, 80), head: capture(newest, 100, 'other') });
  await put('d-reversed', { base: capture(newest, 80), head: capture(first, 100) });
  const run = (mode = '--rolling-census') => spawnSync(process.execPath, [verifier, mode], {
    cwd: repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, encoding: 'utf8',
  });

  await withWorkspaceBundleLock(() => {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(`RED ${first}..${newest} birth routeBytes:GET /v2/changes:bodyWire: 100 > 80 (+20)`), result.stdout);
    assert.ok(result.stdout.indexOf('b-newer') < result.stdout.indexOf('a-older'), result.stdout);
  }, { lockPath: join(state, 'rolling.lock') });
  const readResult = async job => JSON.parse(await readFile(join(results, job + '.json'), 'utf8'));
  assert.equal((await readResult('a-older')).status, 'GREEN');
  assert.equal((await readResult('b-newer')).status, 'RED');
  assert.equal((await readResult('c-wrong-fixture')).status, 'INCOMPLETE');
  assert.equal((await readResult('d-reversed')).status, 'INCOMPLETE');
  assert.equal(run().stdout, '');
  assert.deepEqual((await readdir(results)).sort(), ['a-older.json', 'b-newer.json', 'c-wrong-fixture.json', 'd-reversed.json']);

  const updates = watch(results, { signal: AbortSignal.timeout(10_000) });
  const published = (async () => {
    for await (const event of updates) {
      if (event.filename === 'post-commit.json') return await readResult('post-commit');
    }
  })();
  await put('post-commit', { base: capture(base, 80), head: capture(newest, 80) });
  const kicked = run('--kick');
  assert.equal(kicked.status, 0, kicked.stderr);
  assert.equal((await published).status, 'GREEN');
});
