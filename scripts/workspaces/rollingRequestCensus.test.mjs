import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, watch, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { withWorkspaceBundleLock } from './workspaceBundleLock.mjs';

const boardPoster = fileURLToPath(new URL('../board/postBoardEntry.mjs', import.meta.url));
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
  const usageExport = (revision, bytes) => ({
    revision, fixture: 'small',
    flows: { usageExport: { status: 'ok', requests: 1, routes: { 'GET /v1/automations/actions/index': 1 },
      bytes: { httpEncoded: bytes, httpDecoded: 17 },
      routeBytes: { 'GET /v1/automations/actions/index': { encoded: bytes, decoded: 17 } } } },
  });
  await writeFile(join(inbox, 'e-registered-usage.json'), JSON.stringify({
    base: usageExport(first, 65), head: usageExport(newest, 66), journeys: ['usageExport'],
  }));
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
  const usage = await readResult('e-registered-usage');
  assert.equal(usage.status, 'RED', usage.lines.join('\n'));
  assert.ok(usage.lines.some(line => line.includes('usageExport bytes:httpEncoded: 66 > 65')));
  assert.equal(run().stdout, '');
  assert.deepEqual((await readdir(results)).sort(), [
    'a-older.json', 'b-newer.json', 'c-wrong-fixture.json', 'd-reversed.json', 'e-registered-usage.json',
  ]);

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

test('a post-commit kick replays every enrolled revision and posts endpoint origins to the board', async t => {
  const repo = await mkdtemp(join(tmpdir(), 'happier-rolling-census-replay-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  git('config', 'user.name', 'Census Test');
  git('config', 'user.email', 'census@example.invalid');
  const commit = subject => {
    git('commit', '--quiet', '--allow-empty', '-m', subject);
    return git('rev-parse', 'HEAD');
  };
  const base = commit('measured baseline');
  const intermediate = commit('superseded before replay');
  const head = commit('candidate');
  const state = join(repo, 'state');
  const fixture = 'retained-small';
  const route = 'GET /v2/changes';
  const registration = join(state, 'census', 'fixtures');
  const results = join(state, 'census', 'results');
  const resultName = `replay-${fixture}-${head}.json`;
  const replay = join(repo, 'replay.mjs');
  const attempts = join(repo, 'attempts');
  const capture = (revision, count, bytes) => ({
    revision, fixture,
    flows: { birth: { status: 'ok', requests: count, routes: { [route]: count },
      bytes: { httpBodyWire: bytes }, routeBytes: { [route]: { bodyWire: bytes } },
      attribution: [
        { endpoint: route, process: 'daemon', owner: 'change-feed',
          purpose: 'hydrate', callSite: 'sync.ts#read', count: 1,
          measurements: { responseBodyWireBytes: { count: 1, total: bytes } } },
        ...(count > 1 ? [{ endpoint: route, process: 'ui', owner: 'change-feed',
          purpose: 'hydrate', callSite: 'client.ts#read', count: 1,
          measurements: { responseBodyWireBytes: { count: 1, total: 0 } } }] : []),
      ] } },
  });
  await mkdir(registration, { recursive: true });
  await mkdir(results, { recursive: true });
  const board = join(repo, '.project', 'plans', '2026-10-26-implementation', 'BOARD.md');
  await mkdir(join(board, '..'), { recursive: true });
  await writeFile(board, '# Coordination board\n');
  await mkdir(join(repo, 'scripts', 'board'), { recursive: true });
  await copyFile(boardPoster, join(repo, 'scripts', 'board', 'postBoardEntry.mjs'));
  await writeFile(replay, `import { appendFile, writeFile } from 'node:fs/promises';
const [revision, fixture, output] = process.argv.slice(2);
await appendFile(${JSON.stringify(attempts)}, revision + '\\n');
if (fixture !== ${JSON.stringify(fixture)}) process.exit(2);
const captures = ${JSON.stringify({ [intermediate]: capture(intermediate, 1, 80), [head]: capture(head, 2, 100) })};
await writeFile(output, JSON.stringify(captures[revision]));
`);
  await writeFile(join(registration, fixture + '.json'), JSON.stringify({
    replay: [process.execPath, replay],
    replayAfter: base,
    base: capture(base, 1, 80),
    budgets: { bed: fixture, flows: { birth: { requests: 1, routes: { [route]: 1 },
      bytes: { httpBodyWire: 80 }, routeBytes: { [route]: { bodyWire: 80 } } } } },
  }));
  const run = mode => spawnSync(process.execPath, [verifier, mode], {
    cwd: repo, env: { ...process.env, HAPPIER_COMMIT_TYPECHECK_DIR: state }, encoding: 'utf8',
  });
  const boardUpdates = watch(join(board, '..'), { signal: AbortSignal.timeout(10_000) });
  const posted = (async () => {
    for await (const event of boardUpdates) {
      if (event.filename !== 'BOARD.md') continue;
      const content = await readFile(board, 'utf8');
      if (content.includes(`RED ${base}..${head}`)) return content;
    }
  })();
  // Handle an early assertion failure before awaiting the board observation.
  posted.catch(() => {});
  t.after(() => boardUpdates.return());
  await withWorkspaceBundleLock(async () => {
    const updates = watch(results, { signal: AbortSignal.timeout(10_000) });
    const published = (async () => {
      for await (const event of updates) {
        if (event.filename === resultName) return JSON.parse(await readFile(join(results, resultName), 'utf8'));
      }
    })();
    assert.equal(run('--kick').status, 0);
    const result = await published;
    assert.equal(result?.status, 'RED');
    assert.ok(result.lines.some(line => line.includes(`RED ${base}..${head} birth routes:${route}: 2 > 1 (+1)`)
      && line.includes('ui / change-feed / hydrate / client.ts#read (+1 request)')), result.lines.join('\n'));
    assert.ok(result.lines.some(line => line.includes(`RED ${base}..${head} birth routeBytes:${route}:bodyWire: 100 > 80 (+20)`)
      && line.endsWith('daemon / change-feed / hydrate / sync.ts#read (+20 B)')), result.lines.join('\n'));
    assert.equal(await readFile(attempts, 'utf8'), intermediate + '\n' + head + '\n');
    const intermediateVerdict = await readFile(join(results, `replay-${fixture}-${intermediate}.json`), 'utf8');
    assert.equal(JSON.parse(intermediateVerdict).status, 'GREEN');
    const pair = JSON.parse(await readFile(join(state, 'census', 'inbox', resultName), 'utf8'));
    assert.equal(pair.head.revision, head);
    const handoff = await posted;
    assert.match(handoff, /FLOW-CENSUS-1206 → P03 ORCH — CLAIM — Request budget RED/u);
    assert.ok(handoff.includes(`RED ${base}..${head} birth routes:${route}: 2 > 1 (+1)`));
    assert.ok(handoff.includes('client.ts#read (+1 request)'));
  }, { lockPath: join(state, 'rolling.lock') });
});
