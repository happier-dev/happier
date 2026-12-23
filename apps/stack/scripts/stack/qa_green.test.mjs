// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { checkRevisionOnBed, nameQaCut, readQaGreen, readRetainedNamedQaCuts, resolveQaGreenStateDir, runQaGreenPass, runQaGreenRolling } from './qa_green.mjs';
import { BOARD_PATH, postBoardEntry } from '../../../../scripts/board/postBoardEntry.mjs';
import { selectReloadSourceRevision } from '../runtime/launch/prepareSourceRuntimeReload.mjs';

async function gitRepo(t) {
  const fixture = await createTempFixture(t, { prefix: 'hstack-qa-green-' });
  const repoDir = fixture.path('repo');
  const git = async (...args) => (await promisify(execFile)('git', ['-C', repoDir, ...args])).stdout.trim();
  await mkdir(repoDir);
  await git('init', '--quiet');
  await git('config', 'user.email', 'test@example.invalid');
  await git('config', 'user.name', 'test');
  await writeFile(join(repoDir, 'pnpm-workspace.yaml'), 'packages: []\n');
  const commit = async name => {
    await writeFile(join(repoDir, 'file.txt'), name);
    await git('add', '-A');
    await git('commit', '--quiet', '-m', name);
    return await git('rev-parse', 'HEAD');
  };
  return { repoDir, stateDir: fixture.path('qa-green'), commit, git };
}

// Systemic RULING2026-12-08 15:23: ROLLING-CHECKS' verified ref owns current QA selection.
test('the verified commit behind HEAD overrides legacy green for readers and --show', async t => {
  const { repoDir, commit, git } = await gitRepo(t);
  const verified = await commit('verified');
  const head = await commit('newer unverified');
  const env = { ...process.env, HAPPIER_STACK_STORAGE_DIR: join(repoDir, '..', 'stacks') };
  const stateDir = await resolveQaGreenStateDir({ repoDir, env });
  await mkdir(stateDir, { recursive: true });
  await writeFile(join(stateDir, 'green.json'), JSON.stringify({ revision: head }));
  await git('update-ref', 'refs/happier/verified/v0.3', verified);
  const logs = [];
  assert.equal((await readQaGreen({ repoDir, stateDir, log: message => logs.push(message) })).revision, verified);
  assert.deepEqual(logs, []);
  const cli = join(process.cwd(), 'apps/stack/scripts/stack/qa_green.mjs');
  const result = await promisify(execFile)(process.execPath, [cli, '--show', repoDir], { env });
  assert.equal(JSON.parse(result.stdout).revision, verified);
  // Archival readers without a repository retain the historical diagnostic record.
  assert.equal((await readQaGreen({ stateDir })).revision, head);
});

test('an absent verified ref retains legacy green and emits one fallback line', async t => {
  const { repoDir, stateDir, commit } = await gitRepo(t);
  const revision = await commit('legacy proven');
  await mkdir(stateDir, { recursive: true });
  await writeFile(join(stateDir, 'green.json'), JSON.stringify({ revision }));
  const logs = [];
  assert.equal((await readQaGreen({ repoDir, stateDir, log: message => logs.push(message) })).revision, revision);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /refs\/happier\/verified\/v0\.3/);
});

for (const replaces of [null, 'A', 'B']) {
  test(`retention keeps the proven cut and latest two live names (replacement=${replaces})`, async t => {
    const { repoDir, commit } = await gitRepo(t);
    const stacksRoot = join(repoDir, '..', 'stacks');
    const env = { ...process.env, HAPPIER_STACK_STORAGE_DIR: stacksRoot, HAPPIER_STACK_RETAINED_QA_CUTS: '' };
    const stateDir = await resolveQaGreenStateDir({ repoDir, env });
    const a = await commit('A proven baseline');
    await nameQaCut({ repoDir, stateDir, ref: a });
    await runQaGreenPass({ repoDir, stateDir, check: async () => ({ status: 'READY' }) });
    const b = await commit('B broken export');
    await nameQaCut({ repoDir, stateDir, ref: b });
    const c = await commit('C successor');
    const replaced = replaces === 'A' ? a : replaces === 'B' ? b : undefined;
    const retained = () => readRetainedNamedQaCuts({ stacksRoot, env });
    // Exercise the real CLI with repository-local scratch state, never the controller state.
    const cli = join(process.cwd(), 'apps/stack/scripts/stack/qa_green.mjs');
    const args = [cli, '--name', c, ...(replaced ? ['--replaces', replaced] : []), repoDir];
    await promisify(execFile)(process.execPath, args, { env });
    assert.deepEqual(await retained(), new Set(replaces === 'B' ? [a, c] : [a, b, c]));
    const log = await readFile(join(stateDir, 'checks.log'), 'utf8');
    if (replaced) assert.match(log, new RegExp(` REPLACED rev=${replaced} by=${c}\\n`));
    await nameQaCut({ repoDir, stateDir, ref: c, replaces: replaced });
    assert.equal(await readFile(join(stateDir, 'checks.log'), 'utf8'), log);
    await assert.rejects(nameQaCut({ repoDir, stateDir, ref: c, replaces: c }), /cannot replace itself/);
    const d = await commit('D later candidate');
    await assert.rejects(nameQaCut({ repoDir, stateDir, ref: c, replaces: d }), /must already be named/);
    assert.equal(await readFile(join(stateDir, 'checks.log'), 'utf8'), log);
    await nameQaCut({ repoDir, stateDir, ref: d });
    assert.deepEqual(await retained(), new Set([a, c, d]));
    // A remains protected until another cut is actually proven.
    await runQaGreenPass({ repoDir, stateDir, check: async () => ({ status: 'READY' }) });
    assert.deepEqual(await retained(), new Set([c, d]));
  });
}

test('retention protects the verified cut outside the latest two names and preserves admitted remote retention', async t => {
  const { repoDir, commit, git } = await gitRepo(t);
  const stacksRoot = join(repoDir, '..', 'stacks');
  const env = { ...process.env, HAPPIER_STACK_STORAGE_DIR: stacksRoot, HAPPIER_STACK_RETAINED_QA_CUTS: '' };
  const stateDir = await resolveQaGreenStateDir({ repoDir, env });
  const verified = await commit('verified but unnamed');
  const legacy = await commit('conflicting legacy green');
  const first = await commit('first live name');
  await nameQaCut({ repoDir, stateDir, ref: first });
  const second = await commit('second live name');
  await nameQaCut({ repoDir, stateDir, ref: second });
  await writeFile(join(stateDir, 'green.json'), JSON.stringify({ revision: legacy }));
  await git('update-ref', 'refs/happier/verified/v0.3', verified);
  assert.deepEqual(await readRetainedNamedQaCuts({ repoDir, stacksRoot, env }), new Set([first, second, verified]));
  // Mirror-local Git histories are not the controller's revision authority.
  assert.deepEqual(await readRetainedNamedQaCuts({ repoDir, stacksRoot,
    env: { ...env, HAPPIER_STACK_SOURCE_MIRROR: '1' } }), new Set([first, second, legacy]));
  // The controller's admitted projection remains authoritative, even with no local repo or stacks.
  assert.deepEqual(await readRetainedNamedQaCuts({ repoDir: join(repoDir, 'missing-repo'), stacksRoot: join(repoDir, 'missing-stacks'),
    env: { ...env, HAPPIER_STACK_RETAINED_QA_CUTS: JSON.stringify([verified]) } }), new Set([verified]));
  await git('update-ref', '-d', 'refs/happier/verified/v0.3');
  assert.deepEqual(await readRetainedNamedQaCuts({ repoDir, stacksRoot, env }), new Set([first, second, legacy]));
});

test('a READY check of HEAD makes it green; the same HEAD is never checked twice', async t => {
  const { repoDir, stateDir, commit } = await gitRepo(t);
  const head = await commit('one');
  const checked = [];
  const check = async revision => { checked.push(revision); return { status: 'READY', durationMs: 5 }; };
  assert.equal(await readQaGreen({ stateDir }), null);
  await runQaGreenPass({ repoDir, stateDir, check });
  await runQaGreenPass({ repoDir, stateDir, check });
  assert.deepEqual(checked, [head]);
  assert.equal((await readQaGreen({ stateDir })).revision, head);
});

test('a NOT_READY HEAD keeps the previous green and is recorded with the failing check', async t => {
  const { repoDir, stateDir, commit } = await gitRepo(t);
  const good = await commit('good');
  await runQaGreenPass({ repoDir, stateDir, check: async () => ({ status: 'READY', durationMs: 1 }) });
  const bad = await commit('bad');
  await runQaGreenPass({ repoDir, stateDir, check: async () => ({ status: 'NOT_READY', check: 'agent', durationMs: 1 }) });
  assert.equal((await readQaGreen({ stateDir })).revision, good);
  const log = await readFile(join(stateDir, 'checks.log'), 'utf8');
  assert.match(log, new RegExp(`NOT_READY rev=${bad} check=agent`));
  // A failed HEAD is checked once; only a newer HEAD is checked again.
  let calls = 0;
  await runQaGreenPass({ repoDir, stateDir, check: async () => { calls += 1; return { status: 'READY' }; } });
  assert.equal(calls, 0);
});

test('a red exact runtime verdict keeps the prior QA pointer and prevents a build', async t => {
  const { repoDir, stateDir, commit } = await gitRepo(t);
  const good = await commit('known good');
  await runQaGreenPass({ repoDir, stateDir, check: async () => ({ status: 'READY' }) });
  const bad = await commit('bad runtime registration');
  const result = await runQaGreenPass({
    repoDir, stateDir, ready: revision => revision === good,
    check: async () => assert.fail('an unproven revision must not start the QA build'),
  });
  assert.deepEqual(result, { revision: bad, status: 'UNAVAILABLE' });
  assert.equal((await readQaGreen({ stateDir })).revision, good);
});

test('green never moves to a revision that is not a descendant of the current green', async t => {
  const { repoDir, stateDir, commit } = await gitRepo(t);
  const first = await commit('first');
  const second = await commit('second');
  await runQaGreenPass({ repoDir, stateDir, check: async () => ({ status: 'READY' }) });
  assert.equal((await readQaGreen({ stateDir })).revision, second);
  // An older revision (a rewound HEAD) proven READY later does not move green backwards.
  await promisify(execFile)('git', ['-C', repoDir, 'update-ref', 'HEAD', first]);
  await runQaGreenPass({ repoDir, stateDir, check: async () => ({ status: 'READY' }) });
  assert.equal((await readQaGreen({ stateDir })).revision, second);
});

test('a plain QA reload selects the green commit; --rev and overlays keep their meaning', () => {
  const green = { revision: 'a'.repeat(40) };
  assert.equal(selectReloadSourceRevision({ green, overlay: [] }), green.revision);
  assert.equal(selectReloadSourceRevision({ rev: 'HEAD', green, overlay: [] }), 'HEAD');
  // An overlay is a lane's uncommitted edit written against HEAD.
  assert.equal(selectReloadSourceRevision({ green, overlay: ['apps/cli/src/a.ts'] }), 'HEAD');
  assert.equal(selectReloadSourceRevision({ green: null, overlay: [], latestBuilt: 'b'.repeat(40) }), 'b'.repeat(40));
  assert.equal(selectReloadSourceRevision({ green: null, overlay: [] }), 'HEAD');
});

test('a corrupt green record reads as absent, never as a revision', async t => {
  const { stateDir } = await gitRepo(t);
  await mkdir(stateDir, { recursive: true });
  await writeFile(join(stateDir, 'green.json'), '{"revision":"not-a-sha"}');
  assert.equal(await readQaGreen({ stateDir }), null);
});

// 2026-11-18 09:50Z: commits from a session whose env selected another stack (a 0.2 repo-remote-dev
// authority) kicked the check into a second state dir, so two pointers and two concurrent bed reloads existed.
test('the green state belongs to the repository, whatever stack the committer\'s env selects', async t => {
  const { repoDir } = await gitRepo(t);
  const storage = join(repoDir, '..', 'stacks');
  const plain = await resolveQaGreenStateDir({ repoDir, env: { HAPPIER_STACK_STORAGE_DIR: storage } });
  const selected = await resolveQaGreenStateDir({ repoDir, env: { HAPPIER_STACK_STORAGE_DIR: storage,
    HAPPIER_STACK_STACK: 'repo-remote-dev-d72117acdb', HAPPIER_STACK_RUNTIME_BUILD_AUTHORITY_STACK: 'repo-remote-dev-d72117acdb',
    HAPPIER_STACK_REPO_DIR: '/elsewhere/0.2' } });
  assert.equal(selected, plain);
  assert.ok(plain.startsWith(storage));
});

test('a green check delegates dependency selection to the pinned reload despite a dirty working lockfile', async t => {
  const { repoDir, commit } = await gitRepo(t);
  const lockfile = join(repoDir, 'pnpm-lock.yaml');
  await writeFile(lockfile, "lockfileVersion: '9.0'\n");
  const revision = await commit('selected');
  await writeFile(lockfile, "lockfileVersion: '9.0'\n# another lane\n");
  const storage = join(repoDir, '..', 'stacks');
  await mkdir(join(storage, 'bed', 'qa-bed'), { recursive: true });
  await writeFile(join(storage, 'bed', 'env'), '');
  await writeFile(join(storage, 'bed', 'qa-bed', 'seed.json'), '{}');
  // The pinned reload is the child-process boundary.
  await mkdir(join(repoDir, 'apps/stack/scripts'), { recursive: true });
  await writeFile(join(repoDir, 'apps/stack/scripts/repo_local.mjs'),
    'console.log(JSON.stringify({ status: "READY", revision: process.argv.at(-1).slice(6) }));');
  assert.deepEqual(await checkRevisionOnBed({ repoDir, stackName: 'bed', revision,
    env: { ...process.env, HAPPIER_STACK_STORAGE_DIR: storage } }), { status: 'READY', revision });
});

// 2026-11-18: a green check sat 4 h inside its bed reload (a remote command whose script frame never came) holding
// check.lock, and stopping the checker left that reload running. Cancelling a check must stop its reload and say
// the check proved nothing, so the lock is released and the next kick checks HEAD again.
test('a cancelled green check stops its bed reload and reports the checker unavailable', { timeout: 30_000 }, async t => {
  const { repoDir, commit } = await gitRepo(t);
  const revision = await commit('one');
  const storage = join(repoDir, '..', 'stacks');
  await mkdir(join(storage, 'bed', 'qa-bed'), { recursive: true });
  await writeFile(join(storage, 'bed', 'env'), '');
  await writeFile(join(storage, 'bed', 'qa-bed', 'seed.json'), '{}');
  const pidFile = join(repoDir, '..', 'reload.pid');
  // The bed reload is a child process (the boundary); this one never settles, like the 4 h reload.
  await mkdir(join(repoDir, 'apps/stack/scripts'), { recursive: true });
  await writeFile(join(repoDir, 'apps/stack/scripts/repo_local.mjs'),
    `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1 << 30);`
      .replace("require('node:fs')", "(await import('node:fs'))"));
  const cancellation = new AbortController();
  const verdict = checkRevisionOnBed({ repoDir, stackName: 'bed', revision, env: { ...process.env, HAPPIER_STACK_STORAGE_DIR: storage }, signal: cancellation.signal });
  let pid;
  while (!(pid = await readFile(pidFile, 'utf8').catch(() => ''))) await new Promise(resolveWait => setTimeout(resolveWait, 50));
  cancellation.abort();
  assert.deepEqual(await verdict, { status: 'UNAVAILABLE', code: 'check_cancelled' });
  assert.throws(() => process.kill(Number(pid), 0), { code: 'ESRCH' });
});

// 2026-11-18: the checker bed's create failed at its first start, so it was never seeded or signed in. A check on it
// can only fail at sign-in and would mark a good HEAD NOT_READY; until `stack qa-bed create` finishes it proves nothing.
test('a checker bed that was never seeded is unavailable, not a NOT_READY verdict about HEAD', async t => {
  const { repoDir, commit } = await gitRepo(t);
  const revision = await commit('one');
  const storage = join(repoDir, '..', 'stacks');
  await mkdir(join(storage, 'bed'), { recursive: true });
  await writeFile(join(storage, 'bed', 'env'), '');
  const marker = join(repoDir, '..', 'reload-started');
  await mkdir(join(repoDir, 'apps/stack/scripts'), { recursive: true });
  await writeFile(join(repoDir, 'apps/stack/scripts/repo_local.mjs'), `(await import('node:fs')).writeFileSync(${JSON.stringify(marker)}, '1');`);
  assert.deepEqual(await checkRevisionOnBed({ repoDir, stackName: 'bed', revision, env: { ...process.env, HAPPIER_STACK_STORAGE_DIR: storage } }),
    { status: 'UNAVAILABLE', code: 'checker_bed_not_seeded' });
  assert.equal(await readFile(marker, 'utf8').catch(() => null), null);
});

async function cutBoard(t) {
  const { repoDir, commit } = await gitRepo(t);
  const incumbent = await commit('incumbent cut');
  const cut = await commit('candidate cut');
  const head = await commit('later head');
  const board = join(repoDir, BOARD_PATH);
  const env = { ...process.env, HAPPIER_STACK_STORAGE_DIR: join(repoDir, '..', 'stacks') };
  const stateDir = await resolveQaGreenStateDir({ repoDir, env });
  await mkdir(join(board, '..'), { recursive: true });
  await writeFile(board, '# Board B\n');
  const seedIncumbent = async () => {
    await mkdir(stateDir, { recursive: true });
    await writeFile(join(stateDir, 'green.json'), JSON.stringify({ revision: incumbent }));
  };
  const post = async (sender, kind, subject, body = '', postingEnv = env) => {
    const entry = join(repoDir, '..', 'entry.md');
    await writeFile(entry, '### 2026-11-30 08:42 UTC — ' + sender + ' → ALL leads — ' + kind + ' — ' + subject
      + '\n\naffects: nl3, cut 65\n' + body + '\n');
    await postBoardEntry(board, entry, { repo: repoDir, env: postingEnv });
  };
  return { repoDir, env, board, incumbent, cut, head, stateDir, seedIncumbent, post };
}

async function waitForGreen(stateDir, revision) {
  // The canonical Board writer hands the check to a detached command.
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if ((await readQaGreen({ stateDir }))?.revision === revision) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.equal((await readQaGreen({ stateDir }))?.revision, revision);
}

test('rolling consumes the verified ref despite conflicting Board and legacy green without publishing another pointer', async t => {
  const { repoDir, env, board, incumbent, cut, head, stateDir, seedIncumbent } = await cutBoard(t);
  await seedIncumbent();
  await promisify(execFile)('git', ['-C', repoDir, 'update-ref', 'refs/happier/verified/v0.3', cut]);
  const boardText = '# Board B\n### 2026-11-30 08:42 UTC — Systemic → ALL leads — RULING — Later cut PROVEN\n'
    + 'green-pointer: ' + head + '\n';
  await writeFile(board, boardText);
  const legacy = await readFile(join(stateDir, 'green.json'), 'utf8');
  const logs = [];
  assert.equal(await runQaGreenRolling({ repoDir, env, log: message => logs.push(message) }), 0);
  assert.equal((await readQaGreen({ repoDir, stateDir })).revision, cut);
  assert.equal(await readFile(join(stateDir, 'green.json'), 'utf8'), legacy);
  assert.equal((await readQaGreen({ stateDir })).revision, incumbent);
  assert.equal(await readFile(board, 'utf8'), boardText);
  assert.equal((await promisify(execFile)('git', ['-C', repoDir, 'rev-parse', 'refs/happier/verified/v0.3'])).stdout.trim(), cut);
  assert.deepEqual(logs, []);
});

test('rolling with no verified ref uses the existing Board ruling and logs absence once', async t => {
  const { repoDir, env, board, cut, stateDir } = await cutBoard(t);
  await writeFile(board, '# Board B\n### 2026-11-30 08:42 UTC — Systemic → ALL leads — RULING — Cut PROVEN\n'
    + 'green-pointer: ' + cut + '\n');
  const logs = [];
  assert.equal(await runQaGreenRolling({ repoDir, env, log: message => logs.push(message) }), 0);
  assert.equal((await readQaGreen({ stateDir })).revision, cut);
  assert.equal(logs.filter(message => message.includes('refs/happier/verified/v0.3')).length, 1);
});

test('no Systemic proof fails closed for both empty and incumbent pointer state and logs without posting on Board B', async t => {
  const { repoDir, env, board, incumbent, cut, head, stateDir, seedIncumbent } = await cutBoard(t);
  const proof = 'Cut 65 `' + cut.slice(0, 11) + '` PROVEN on nl3';
  await writeFile(board, '# Board B\n'
    + '### 2026-11-30 08:42 UTC — Other lane → ALL leads — RULING — ' + proof + '\ngreen-pointer: ' + cut + '\n'
    + '### 2026-11-30 08:41 UTC — Systemic → Other lane — ASK — ' + proof + '\ngreen-pointer: ' + cut + '\n'
    + '### 2026-11-30 08:40 UTC — Systemic → ALL leads — RULING — Cut 65 `' + cut.slice(0, 11) + '` PROVEN pending\n');
  const run = () => runQaGreenRolling({ repoDir, env });
  const original = await readFile(board, 'utf8');

  assert.equal(await run(), 1);
  assert.equal(await readQaGreen({ stateDir }), null);
  await seedIncumbent();
  assert.equal(await run(), 1);
  assert.equal((await readQaGreen({ stateDir })).revision, incumbent);
  assert.equal(await readFile(board, 'utf8'), original);
  assert.match(await readFile(join(stateDir, 'checks.log'), 'utf8'), new RegExp(head + '.*missing_systemic_ruling'));
});

test('the canonical Board writer wakes the owner for the exact Systemic-proven cut behind HEAD', async t => {
  const { repoDir, env, cut, board, stateDir, post, seedIncumbent } = await cutBoard(t);
  await seedIncumbent();
  await post('Systemic', 'RULING', 'Cut 65 `' + cut.slice(0, 11)
    + '` PROVEN on nl3 (Usage reload 266: builder, daemon activated, Muse connected-service turn passed); nl1 still needs its own proof',
  'green-pointer: ' + cut);
  await waitForGreen(stateDir, cut);
  const checks = join(stateDir, 'checks.log');
  const first = await readFile(checks, 'utf8');
  assert.match(first, new RegExp('READY rev=' + cut));
  assert.equal(await runQaGreenRolling({ repoDir, env }), 0);
  assert.equal(await readFile(checks, 'utf8'), first);
  assert.match(await readFile(board, 'utf8'), /Systemic → ALL leads — RULING — Cut 65/);
});

test('a daemon-only Systemic ruling cannot prove a fresh cut or republish an already proven cut', async t => {
  const { repoDir, env, board, incumbent, cut, stateDir, seedIncumbent } = await cutBoard(t);
  const ref = cut.slice(0, 11);
  const daemonOnly = '### 2026-11-30 09:05 UTC — Systemic → ALL leads — RULING — Cut 65 `' + ref
    + '` PROVEN for nl1 daemons (RU2 #171); stacks serving their server on nl1 still need COMPETITOR\'s proof\n';
  const builder = '### 2026-11-30 08:42 UTC — Systemic → ALL leads — RULING — Cut 65 `' + ref
    + '` PROVEN on nl3 (Usage reload 266: builder, daemon activated, Muse connected-service turn passed); nl1 still needs its own proof\n'
    + 'green-pointer: ' + cut + '\n';
  const run = () => runQaGreenRolling({ repoDir, env });
  await seedIncumbent();
  await writeFile(board, daemonOnly);
  assert.equal(await run(), 1);
  assert.equal((await readQaGreen({ stateDir })).revision, incumbent);

  await writeFile(board, builder);
  assert.equal(await run(), 0);
  const pointer = await readFile(join(stateDir, 'green.json'), 'utf8');
  const checks = join(stateDir, 'checks.log');
  const published = await readFile(checks, 'utf8');
  assert.equal((await readQaGreen({ stateDir })).revision, cut);

  await writeFile(board, daemonOnly + builder);
  assert.equal(await run(), 0);
  assert.equal(await readFile(join(stateDir, 'green.json'), 'utf8'), pointer);
  assert.equal(await readFile(checks, 'utf8'), published);
  assert.equal(await readFile(board, 'utf8'), daemonOnly + builder);
});

test('prose, fenced examples, HTML comments and ambiguous markers cannot prove a new cut', async t => {
  const { repoDir, env, board, incumbent, cut, head, stateDir, seedIncumbent } = await cutBoard(t);
  await seedIncumbent();
  const subject = 'Cut 65 `' + cut.slice(0, 11) + '` PROVEN on nl3';
  const ruling = '### 2026-11-30 08:42 UTC — Systemic → ALL leads — RULING — ' + subject + '\n';
  await writeFile(board, '# Board B\n'
    + '```markdown\n' + ruling + 'green-pointer: ' + cut + '\n```\n'
    + '<!--\n' + ruling + 'green-pointer: ' + cut + '\n-->\n'
    + ruling
    + '```\ngreen-pointer: ' + cut + '\n```\n'
    + '<!--\ngreen-pointer: ' + cut + '\n-->\n'
    + 'green-pointer: ' + head.slice(0, 11) + '\n'
    + 'green-pointer: ' + cut + ' extra prose\n'
    + '### 2026-11-30 08:41 UTC — Systemic → ALL leads — RULING — Ambiguous\n'
    + 'green-pointer: ' + cut + '\ngreen-pointer: ' + head + '\n');
  assert.equal(await runQaGreenRolling({ repoDir, env }), 1);
  assert.equal((await readQaGreen({ stateDir })).revision, incumbent);
  assert.doesNotMatch(await readFile(board, 'utf8'), /missing_systemic_ruling/);
  assert.match(await readFile(join(stateDir, 'checks.log'), 'utf8'), /missing_systemic_ruling/);
});

test('the Board writer records a failed green pointer wake through its own publication path', async t => {
  const { board, cut, env, repoDir, post } = await cutBoard(t);
  const inaccessibleStorage = join(repoDir, '..', 'unusable-stacks');
  await writeFile(inaccessibleStorage, 'not a directory');
  await post('Systemic', 'RULING', 'Cut 65 PROVEN', 'green-pointer: ' + cut,
    { ...env, HAPPIER_STACK_STORAGE_DIR: inaccessibleStorage });
  const boardText = await readFile(board, 'utf8');
  assert.equal(boardText.match(/qa_cut_wake_failed/g)?.length, 1);
  assert.match(boardText, new RegExp(cut + ' qa_cut_wake_failed'));
});

test('a seeded legacy bed that prints READY cannot supply shared cut proof', async t => {
  const { repoDir, env, head, stateDir } = await cutBoard(t);
  const compilerState = join(repoDir, '..', 'typecheck');
  env.HAPPIER_COMMIT_TYPECHECK_DIR = compilerState;
  env.HAPPIER_STACK_QA_GREEN_STACK = 'bed';
  await mkdir(compilerState);
  await writeFile(join(compilerState, 'rolling-runtime-entry-loads.json'), JSON.stringify({ revision: head, status: 'GREEN' }));
  const bed = join(env.HAPPIER_STACK_STORAGE_DIR, 'bed');
  await mkdir(join(bed, 'qa-bed'), { recursive: true });
  await writeFile(join(bed, 'env'), '');
  await writeFile(join(bed, 'qa-bed', 'seed.json'), '{}');
  const marker = join(repoDir, '..', 'legacy-ran');
  const scripts = join(repoDir, 'apps/stack/scripts');
  await mkdir(scripts, { recursive: true });
  await writeFile(join(scripts, 'repo_local.mjs'),
    `(await import('node:fs')).writeFileSync(${JSON.stringify(marker)}, '1'); console.log('{"status":"READY"}');`);

  assert.equal(await runQaGreenRolling({ repoDir, env }), 1);
  assert.equal(await readQaGreen({ stateDir }), null);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
});

test('invalid or backwards Systemic rulings keep the same pointer and report their phase', async t => {
  const { repoDir, env, board, incumbent, cut, stateDir } = await cutBoard(t);
  await mkdir(stateDir, { recursive: true });
  await writeFile(join(stateDir, 'green.json'), JSON.stringify({ revision: cut }));
  const ruling = ref => '# Board B\n### 2026-11-30 08:42 UTC — Systemic → ALL leads — RULING — Cut 64c PROVEN\n'
    + 'green-pointer: ' + ref + '\n';

  await writeFile(board, ruling('f'.repeat(40)));
  assert.equal(await runQaGreenRolling({ repoDir, env }), 1);
  assert.match(await readFile(board, 'utf8'), /unresolved_cut_revision/);
  assert.equal((await readQaGreen({ stateDir })).revision, cut);

  await writeFile(board, ruling(incumbent));
  assert.equal(await runQaGreenRolling({ repoDir, env }), 1);
  assert.match(await readFile(board, 'utf8'), /cut_would_rewind_green/);
  assert.equal((await readQaGreen({ stateDir })).revision, cut);
});


test('export admission refuses an unnamed revision before preparation', async t => {
  const { repoDir, commit } = await gitRepo(t);
  const revision = await commit('candidate');
  const stackBaseDir = join(repoDir, 'stacks/qa');
  const env = { ...process.env, HAPPIER_STACK_STORAGE_DIR: join(repoDir, 'stacks'), HAPPIER_STACK_SOURCE_TREES: '0' };
  const { prepareSourceRuntimeReload } = await import('../runtime/launch/prepareSourceRuntimeReload.mjs');
  await assert.rejects(prepareSourceRuntimeReload({ repoDir, stackBaseDir, stackName: 'qa',
    args: ['--no-dev-targets', '--no-daemon', '--ui=export', `--rev=${revision}`], env }),
  error => error.code === 'source_ui_export_not_named_cut' && /--ui=borrowed/.test(error.nextAction)
    && /happier_hmr=0/.test(error.nextAction));
});
