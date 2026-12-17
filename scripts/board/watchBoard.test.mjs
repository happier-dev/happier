// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createSharedBoardReader } from './sharedReader.mjs';
import { boardWriterLockPath, publishBoardPrepend } from './boardPublication.mjs';
import { acquireLock } from './fileLock.mjs';
import { postBoardEntry } from './postBoardEntry.mjs';

const watcher = fileURLToPath(new URL('./watchBoard.mjs', import.meta.url));
const heading = (name, type = 'ASK', subject = 'act') => `### 2026-11-02 12:00 UTC — Writer → ${name} — ${type} — ${subject}`;
// Fixtures that expect a heartbeat after initial delivery must allow a worker
// to publish the shared routing baseline first.
const initialHeartbeat = 1000;
async function fixture(t) {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'board-watch-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, 'lanes'));
  const board = path.join(root, 'BOARD.md');
  const second = path.join(root, 'SECOND.md');
  const seen = path.join(root, 'seen.jsonl');
  await Promise.all([fs.writeFile(board, '# Board\n'), fs.writeFile(second, '# Second\n')]);
  return { root, board, second, seen };
}
function start(t, fixture, extra = [], heartbeat = 10000, wakeOnBacklog = true, names = ['Programme', 'LANE']) {
  const child = spawn(process.execPath, [...(fixture.preload ? ['--import', fixture.preload] : []), fixture.watcherScript ?? watcher, '--board', fixture.board, '--board', fixture.second,
    ...names.flatMap((name) => ['--name', name]), '--seen', fixture.seen, '--heartbeat-ms', String(heartbeat),
    ...(wakeOnBacklog ? ['--wake-on-backlog'] : []), ...extra],
  { cwd: fixture.root, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  let stdout = '';
  let stderr = '';
  const listeners = new Set();
  child.stdout.on('data', (bytes) => { stdout += bytes; for (const notify of listeners) notify(); });
  child.stderr.on('data', (bytes) => { stderr += bytes; });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve(stdout.trim().split('\n').filter(Boolean)) : reject(new Error(`exit ${code}: ${stderr}`)));
  });
  return { done, stop: () => child.kill(), line: (expected = '\n') => new Promise((resolve, reject) => {
    const notify = () => { if (stdout.includes(expected)) { listeners.delete(notify); resolve(); } };
    listeners.add(notify); notify(); done.catch(reject);
  }) };
}

test('reports self-authored headings once without waking, including explicit aliases and broadcasts', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(f.seen, JSON.stringify({ heading: 'previous heading' }) + '\n');
  const own = [heading('LANE'), heading('Programme', 'RULING'), heading('ALL leads', 'URGENT')]
    .map((line, i) => line.replace('Writer →', `${i === 1 ? 'Programme' : 'LANE'} →`));
  await fs.writeFile(f.board, own.join('\n'));
  const options = ['--self-name', 'Programme', '--self-name', 'LANE', '--wake-regex', 'act'];
  assert.deepEqual(await start(t, f, options, initialHeartbeat).done, [...own, 'HEARTBEAT']);
  assert.deepEqual(await start(t, f, options, 80).done, ['HEARTBEAT']);
  const other = heading('LANE', 'ASK', 'from someone else');
  await fs.appendFile(f.board, '\n' + other + '\n');
  assert.deepEqual(await start(t, f, options).done, [other]);
});

test('the first recipient name defaults to the caller identity without suppressing watched lane senders', async (t) => {
  const f = await fixture(t);
  const own = heading('LANE').replace('Writer →', 'Programme →');
  await fs.writeFile(f.board, own + '\n');
  assert.deepEqual(await start(t, f, [], initialHeartbeat).done, [own, 'HEARTBEAT']);
  const other = heading('Programme').replace('Writer →', 'LANE →');
  await fs.appendFile(f.board, other + '\n');
  assert.deepEqual(await start(t, f).done, [other]);
});

test('delivers both missed Coordination asks inserted deep out of order, exactly once across re-arms', { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  const names = ['Coordination', 'PLAN-58', 'STORE-LIVE', 'HYDRATE-LIVE'];
  const store = '### 2026-11-03 04:32 UTC — STORE-LIVE → Coordination — ASK — reload journey stack for f898901cbe279aa91837c1156580817c6081cc75';
  const hydrate = '### 2026-11-03 04:56 UTC — HYDRATE-LIVE → Coordination — ASK — reload journey stack for 103bb932d33553700e73032ffdcb55957a319e3a';
  await fs.writeFile(f.seen, Array.from({ length: 1150 }, (_, i) => JSON.stringify({ heading: heading('Coordination', 'ASK', `seen ${i}`) })).join('\n') + '\n');
  const ready = heading('Other, Coordination', 'CLAIM', 'watching');
  const lines = [ready, ...Array.from({ length: 600 }, (_, i) => heading('Other', 'ASK', `unrelated ${i}`))];
  await fs.writeFile(f.board, lines.join('\n'));
  const run = start(t, f, ['--wake-regex', 'reload journey stack'], 10000, false, names);
  await run.line();
  lines.splice(430, 0, store);
  lines.splice(281, 0, hydrate);
  const next = f.board + '.tmp';
  await fs.writeFile(next, lines.join('\n'));
  await fs.rename(next, f.board);
  assert.deepEqual(await run.done, [ready, hydrate, store]);
  await fs.writeFile(f.second, [store, hydrate].join('\n'));
  assert.deepEqual(await start(t, f, [], 80, false, names).done, ['HEARTBEAT']);
  const recorded = (await fs.readFile(f.seen, 'utf8')).trim().split('\n').map(JSON.parse);
  for (const missed of [store, hydrate]) assert.equal(recorded.filter((item) => item.heading === missed).length, 1);
  const multipleRecipients = heading('Other, PLAN-58', 'ASK', 'second addressee matches');
  await fs.appendFile(f.second, '\n' + multipleRecipients + '\n');
  assert.deepEqual(await start(t, f, [], 10000, false, names).done, [multipleRecipients]);
});

test('deduplicates exact report line text across history and body-only edits', async (t) => {
  const f = await fixture(t);
  const report = path.join(f.root, 'lanes', 'lane.md');
  const terminal = 'STATUS: DONE — original evidence';
  await fs.writeFile(f.seen, [terminal, 'STATUS: IN_PROGRESS'].map((line) => JSON.stringify({ report, line })).join('\n') + '\n');
  await fs.writeFile(report, terminal + '\nchanged body\n');
  assert.deepEqual(await start(t, f, [], 80, false).done, ['HEARTBEAT']);
  await fs.writeFile(report, terminal + '\nanother body\n');
  assert.deepEqual(await start(t, f, [], 80, false).done, ['HEARTBEAT']);
  const changed = 'STATUS: DONE — new evidence';
  await fs.writeFile(report, changed + '\nbody\n');
  assert.deepEqual(await start(t, f).done, [`${report}: ${changed}`]);
  const otherReport = path.join(f.root, 'lanes', 'other.md');
  await fs.writeFile(otherReport, changed + '\n');
  assert.deepEqual(await start(t, f).done, [`${otherReport}: ${changed}`]);
});

test('wakes on new unheld PARTIAL rows without repeating unchanged report content', async t => {
  const f = await fixture(t);
  const report = path.join(f.root, 'lanes', 'lane.md');
  const line = '**PARTIAL.**';
  const write = async (rows) => await fs.writeFile(report, [
    line, '', '| Row | Status | Holder |', '| --- | --- | --- |', ...rows, '',
  ].join('\n'));
  await write(['| R01 | OPEN | LANE |']);
  assert.deepEqual(await start(t, f, [], 80).done, ['HEARTBEAT']);
  await write(['| R01 | OPEN | LANE |', '| R02 | OPEN | — |']);
  assert.deepEqual(await start(t, f).done, [`${report}: ${line}`]);
  assert.deepEqual(await start(t, f, [], 80).done, ['HEARTBEAT']);
  await write(['| R03 | OPEN | unassigned |']);
  assert.deepEqual(await start(t, f).done, [`${report}: ${line}`]);
  assert.deepEqual(await start(t, f, [], 80).done, ['HEARTBEAT']);
});

test('wakes on a named lane report whose PARTIAL summary leaves rows open', async t => {
  const f = await fixture(t);
  const report = path.join(f.root, 'lanes', 'DBW-LANE.md');
  const held = '**PARTIAL.** R01 and R02 remain open and are assigned to DBW-NEXT.';
  await fs.writeFile(report, `# DBW-LANE\n\n${held}\n`);
  assert.deepEqual(await start(t, f, [], 80).done, ['HEARTBEAT']);
  const open = '**PARTIAL.** R01 and R02 remain open.';
  await fs.writeFile(report, `# DBW-LANE\n\n${open}\n`);
  assert.deepEqual(await start(t, f).done, [`${report}: ${open}`]);
  assert.deepEqual(await start(t, f, [], 80).done, ['HEARTBEAT']);
});

test('empty seen history silently baselines every current item and later delivers new work', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(f.seen, '');
  const backlog = Array.from({ length: 100 }, (_, i) => heading('LANE', 'ASK', `backlog ${i}`));
  const report = path.join(f.root, 'lanes', 'lane.md');
  await fs.writeFile(report, 'STATUS: DONE\n');
  await fs.writeFile(f.board, backlog.join('\n'));
  assert.deepEqual(await start(t, f, [], initialHeartbeat, false).done, ['HEARTBEAT']);
  const recorded = (await fs.readFile(f.seen, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(recorded.filter((item) => item.heading).map((item) => item.heading), backlog);
  assert.deepEqual(recorded.filter((item) => item.report), [{ report, line: 'STATUS: DONE' }]);
  const added = heading('Programme', 'ASK', 'new work');
  await fs.appendFile(f.second, added + '\n');
  assert.deepEqual(await start(t, f).done, [added]);
});

test('wake-on-backlog opts into current board and terminal-report delivery', async (t) => {
  const f = await fixture(t);
  const report = path.join(f.root, 'lanes', 'lane.md');
  await fs.writeFile(report, 'STATUS: DONE\n');
  await fs.writeFile(f.board, heading('LANE') + '\n');
  assert.deepEqual(await start(t, f, ['--wake-on-backlog']).done, [`${report}: STATUS: DONE`, heading('LANE')]);
});

test('an initially empty board baselines once and delivers work on re-arm', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(await start(t, f, [], initialHeartbeat, false).done, ['HEARTBEAT']);
  await fs.writeFile(f.board, heading('LANE') + '\n');
  assert.deepEqual(await start(t, f, [], 10000, false).done, [heading('LANE')]);
});

test('filters before delivery, never truncates addressed headings, and persists only delivered items', { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  const mine = Array.from({ length: 100 }, (_, i) => heading('LANE', 'ASK', `mine ${i}`));
  await fs.writeFile(f.board, [...Array.from({ length: 120 }, (_, i) => heading('Other', 'ASK', `foreign ${i}`)), ...mine, heading('LANE', 'FYI', 'legacy addressed heading'), heading('LANE-OTHER'), heading('ALL leads', 'RESULT'), heading('ALL leads', 'HOLD')].join('\n'));
  const output = await start(t, f).done;
  assert.deepEqual(output, [...mine, heading('LANE', 'FYI', 'legacy addressed heading'), heading('ALL leads', 'HOLD')]);
  assert.equal((await fs.readFile(f.seen, 'utf8')).includes('foreign'), false);
  const before = await fs.readFile(f.seen, 'utf8');
  assert.deepEqual(await start(t, f, [], 50).done, ['HEARTBEAT']);
  assert.equal(await fs.readFile(f.seen, 'utf8'), before);
});

test('watches all named boards through atomic replacement and wakes immediately on addressed RULING', { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  await fs.writeFile(f.board, heading('Other, Programme', 'CLAIM') + '\n');
  const run = start(t, f);
  await run.line();
  const next = f.second + '.tmp';
  await fs.writeFile(next, heading('Programme', 'RULING') + '\n');
  await fs.rename(next, f.second);
  assert.deepEqual(await run.done, [heading('Other, Programme', 'CLAIM'), heading('Programme', 'RULING')]);
});

for (const status of ['DONE', 'BLOCKED', 'IMPLEMENTED_NOT_VERIFIED']) {
  test(`default lane reports wake on line-1 change to ${status}`, { timeout: 15000 }, async (t) => {
    const f = await fixture(t);
    const report = path.join(f.root, 'lanes', 'lane.md');
    await fs.writeFile(report, 'STATUS: IN_PROGRESS\nbody\n');
    await fs.writeFile(f.board, heading('Other, Programme', 'CLAIM') + '\n');
    const run = start(t, f);
    await run.line();
    await fs.writeFile(report, `STATUS: ${status} — evidence\nbody\n`);
    assert.deepEqual(await run.done, [heading('Other, Programme', 'CLAIM'), `${report}: STATUS: ${status} — evidence`]);
    assert.deepEqual(await start(t, f, [], 50).done, ['HEARTBEAT']);
  });
}

for (const line of ['# DONE: producer committed', 'Status: BLOCKED — prerequisite named']) {
  test(`default lane reports wake on a heading or mixed-case status verdict: ${line}`, { timeout: 15000 }, async (t) => {
    const f = await fixture(t);
    const report = path.join(f.root, 'lanes', 'lane.md');
    await fs.writeFile(report, 'STATUS: IN_PROGRESS\nbody\n');
    await fs.writeFile(f.board, heading('Other, Programme', 'CLAIM') + '\n');
    const run = start(t, f);
    await run.line();
    await fs.writeFile(report, `${line}\nbody\n`);
    assert.deepEqual(await run.done, [heading('Other, Programme', 'CLAIM'), `${report}: ${line}`]);
  });
}

test('optional wake regex wakes on RESULT', { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  const reports = path.join(f.root, 'custom');
  await fs.mkdir(reports);
  await fs.writeFile(f.board, heading('Other, Programme', 'CLAIM') + '\n');
  const run = start(t, f, ['--reports', reports, '--wake-regex', 'producer ready']);
  await run.line();
  await fs.appendFile(f.second, heading('LANE', 'RESULT', 'producer ready') + '\n');
  assert.deepEqual(await run.done, [heading('Other, Programme', 'CLAIM'), heading('LANE', 'RESULT', 'producer ready')]);
});

test('explicit report roots wake on newly created terminal reports', { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  const reports = path.join(f.root, 'custom');
  await fs.mkdir(reports);
  await fs.writeFile(f.board, heading('Other, Programme', 'CLAIM') + '\n');
  const run = start(t, f, ['--reports', reports]);
  await run.line();
  const report = path.join(reports, 'new.md');
  await fs.writeFile(report, 'STATUS: DONE\n');
  assert.deepEqual(await run.done, [heading('Other, Programme', 'CLAIM'), `${report}: STATUS: DONE`]);
});

test('a report root sharing a board directory still observes new report files before heartbeat', { timeout: 2000 }, async (t) => {
  const f = await fixture(t);
  await fs.writeFile(f.board, heading('Other, Programme', 'CLAIM') + '\n');
  const run = start(t, f, ['--reports', f.root], 10000);
  await run.line();
  const report = path.join(f.root, 'new-report.md');
  await fs.writeFile(report, 'STATUS: BLOCKED\n');
  assert.deepEqual(await run.done, [heading('Other, Programme', 'CLAIM'), `${report}: STATUS: BLOCKED`]);
});


for (const type of ['CLAIM', 'RESULT']) {
  test(`cc-only ${type} batches even with a matching wake regex and stays seen`, async (t) => {
    const f = await fixture(t);
    const cc = heading('Other, Programme', type, 'producer ready');
    await fs.writeFile(f.board, cc + '\n');
    const options = ['--wake-regex', 'producer ready'];
    assert.deepEqual(await start(t, f, options, initialHeartbeat).done, [cc, 'HEARTBEAT']);
    assert.deepEqual(await start(t, f, options, 80).done, ['HEARTBEAT']);
    const primary = heading('Programme, Other', type, 'primary work');
    await fs.appendFile(f.board, primary + '\n');
    assert.deepEqual(await start(t, f).done, [primary]);
  });
}

for (const type of ['URGENT', 'HOLD', 'LIFTED', 'RULING', 'ASK']) {
  test(`cc-only ${type} wakes before heartbeat`, async (t) => {
    const f = await fixture(t);
    const cc = heading('Other, Programme', type);
    await fs.writeFile(f.board, cc + '\n');
    assert.deepEqual(await start(t, f).done, [cc]);
  });
}

test('wakes on exact addressee names, qualified base names, list members and ALL-leads broadcasts', { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  const lines = [
    heading('Other', 'ASK', 'LANE please look'), heading('LANE-2'), heading('Other (LANE)'),
    heading('Voice lanes (LANE, ADMIT)', 'ASK', 'list member'), heading('Voice lanes (ADMIT, LANE)', 'ASK', 'last member'),
    heading('Other, LANE (fresh)', 'ASK', 'fresh successor'),
    heading('ALL leads', 'RULING', 'one board'),
  ];
  await fs.writeFile(f.board, lines.join('\n'));
  assert.deepEqual(await start(t, f, [], 10000, true, ['LANE']).done, [lines[3], lines[4], lines[5], lines[6]]);
  await fs.rm(f.seen);
  assert.deepEqual(await start(t, f, [], 10000, true, ['LANE (fresh)']).done, [lines[5], lines[6]]);
});

test('role-tagged broadcasts reach ordinary and action-only watchers with the correct resource scope', async t => {
  const f = await fixture(t);
  const urgent = heading('ALL leads (info)', 'URGENT', 'disk floor');
  const hold = heading('Other (info), All Leads (act)', 'HOLD', 'nl3 maintenance');
  const foreign = heading('ALL leads (info)', 'RULING', 'nl1 only');
  const direct = heading('Programme', 'ASK', 'also addressed');
  await fs.writeFile(f.board, [
    urgent, 'affects: all', hold, 'affects: nl3', foreign, 'affects: nl1',
    heading('ALL leads (East, West)', 'URGENT'), heading('ALL leads (info)', 'CLAIM'), direct, '',
  ].join('\n'));
  assert.deepEqual(await start(t, f, ['--affects', 'nl3']).done, [urgent, hold, foreign, direct]);
  const other = { ...f, seen: path.join(f.root, 'actions.jsonl') };
  assert.deepEqual(await start(t, other, ['--action-only', '--affects', 'nl3']).done, [urgent, hold, direct]);
});

test('a tagged broadcast wakes only watchers whose --affects matches; untagged broadcasts and named posts still wake', async (t) => {
  const f = await fixture(t);
  const foreign = heading('ALL leads', 'RULING', 'nl1 is slow');
  await fs.writeFile(f.board, `${foreign}\naffects: nl1, controller-disk\n- body\n`);
  // Delivered once, but it cannot end the watch: the heartbeat does.
  assert.deepEqual(await start(t, f, ['--affects', 'nl3'], initialHeartbeat).done, [foreign, 'HEARTBEAT']);
  const mine = heading('ALL leads', 'HOLD', 'nl3 is full');
  await fs.appendFile(f.board, `\n${mine}\n\naffects: commit-gate, NL3\n`);
  assert.deepEqual(await start(t, f, ['--affects', 'nl3']).done, [mine]);
  const untagged = heading('ALL leads', 'URGENT', 'no tag');
  await fs.appendFile(f.board, `\n${untagged}\n- body\n`);
  assert.deepEqual(await start(t, f, ['--affects', 'nl3']).done, [untagged]);
  const everyone = heading('ALL leads', 'RULING', 'for everyone');
  await fs.appendFile(f.board, `\n${everyone}\naffects: all\n`);
  assert.deepEqual(await start(t, f, ['--affects', 'nl3']).done, [everyone]);
  const named = heading('Programme, ALL leads', 'RULING', 'named too');
  await fs.appendFile(f.board, `\n${named}\naffects: nl1\n`);
  assert.deepEqual(await start(t, f, ['--affects', 'nl3']).done, [named]);
  // Without --affects a watcher keeps today's behaviour.
  const other = heading('ALL leads', 'RULING', 'nl1 again');
  await fs.appendFile(f.board, `\n${other}\naffects: nl1\n`);
  assert.deepEqual(await start(t, f).done, [other]);
});

test('manual atomic prepends and a fenced append still deliver each new heading', { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  const ready = heading('Other, Programme', 'CLAIM', 'watching');
  const baseline = ready + '\n' + 'lasté 🚀\n'.repeat(5000) + '~~~\n';
  await fs.writeFile(f.board, baseline);
  const run = start(t, f);
  await run.line();
  const next = f.board + '.tmp';
  const posts = ['first', 'second'].map(subject => heading('Other, Programme', 'CLAIM', subject));
  let board = baseline;
  for (const post of posts) {
    board = post + '\n' + board;
    await fs.writeFile(next, board);
    await fs.rename(next, f.board);
    await run.line(post);
  }
  const work = heading('Programme', 'ASK', 'new board work');
  const appended = heading('Programme', 'ASK', 'inside the existing fence') + '\n~~~\n' + work + '\n';
  await fs.appendFile(f.board, appended);
  assert.deepEqual(await run.done, [ready, ...posts, work]);

});

for (const opener of ['~~~', '<!--']) {
  test(`an atomic prefix opening ${opener} reparses history when it reveals a previously fenced post`, async t => {
    const f = await fixture(t);
    const ready = heading('Other, Programme', 'CLAIM', 'watching');
    const work = heading('Programme', 'ASK', 'revealed');
    const baseline = ready + '\n~~~\n-->\n' + work + '\n';
    await fs.writeFile(f.board, baseline);
    const run = start(t, f);
    await run.line();
    await fs.writeFile(f.board + '.tmp', opener + '\n' + baseline);
    await fs.rename(f.board + '.tmp', f.board);
    assert.deepEqual(await run.done, [ready, work]);
  });
}

test('appended headings respect an open fence and only the changed report is reread', async (t) => {
  const f = await fixture(t);
  const trace = path.join(f.root, 'bytes.jsonl');
  f.preload = path.join(f.root, 'trace.mjs');
  await fs.writeFile(f.preload, `
    import fs from 'node:fs/promises';
    import { appendFileSync } from 'node:fs';
    const log = (file, bytes) => appendFileSync(${JSON.stringify(trace)}, JSON.stringify([file, bytes]) + '\\n');
    const readFile = fs.readFile;
    fs.readFile = async function (file, ...args) {
      const result = await readFile.call(this, file, ...args);
      log(file, Buffer.byteLength(result));
      return result;
    };
    const open = fs.open;
    fs.open = async function (file, ...args) {
      const handle = await open.call(this, file, ...args);
      for (const method of ['read', 'readFile']) {
        const original = handle[method];
        handle[method] = async function (...args) {
          const result = await original.call(this, ...args);
          log(file, result.bytesRead ?? Buffer.byteLength(result));
          return result;
        };
      }
      return handle;
    };
  `);
  const changed = path.join(f.root, 'lanes', 'changed.md');
  const unchanged = path.join(f.root, 'lanes', 'unchanged.md');
  await Promise.all([fs.writeFile(changed, 'STATUS: RUNNING\n'), fs.writeFile(unchanged, 'STATUS: RUNNING\n')]);
  const ready = heading('Other, Programme', 'CLAIM', 'watching');
  // Continue a fence from the initial read, even when the appended bytes look like a post.
  const baseline = ready + '\n' + 'lasté 🚀\n'.repeat(5000) + '\x60\x60\x60\n';
  const hidden = heading('Programme', 'ASK', 'inside the existing fence');
  const appended = hidden + '\n\x60\x60\x60\n' + heading('Elsewhere') + '\n';
  await fs.writeFile(f.board, baseline);
  const run = start(t, f);
  await run.line();
  await fs.appendFile(f.board, appended);
  // A normal append still delivers the next real post.
  const next = heading('Other, Programme', 'CLAIM', 'outside the fence') + '\n';
  await fs.appendFile(f.board, next);
  const until = performance.now() + 4000;
  while (!(await fs.readFile(f.seen, 'utf8')).includes('outside the fence')) {
    assert.ok(performance.now() < until, 'appended heading reached the watcher');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  await fs.writeFile(changed, 'STATUS: DONE\n');
  assert.deepEqual(await run.done, [ready, next.trim(), changed + ': STATUS: DONE']);
  const reads = (await fs.readFile(trace, 'utf8')).trim().split('\n').map(JSON.parse);
  const bytes = file => reads.filter(([read]) => read === file).reduce((sum, [, count]) => sum + count, 0);
  assert.equal(bytes(unchanged), Buffer.byteLength('STATUS: RUNNING\n'));
  assert.equal(bytes(changed), Buffer.byteLength('STATUS: RUNNING\nSTATUS: DONE\n'));
});

test('writer and watcher deliver tagged recipients once and wake every action recipient', async (t) => {
  const f = await fixture(t);
  const roster = path.join(f.root, '.project/plans/2026-10-26-implementation');
  await fs.mkdir(roster, { recursive: true });
  await fs.writeFile(path.join(roster, 'ACTIVE-LEADS.md'), '- Programme\n- LANE\n- Other\n');
  const writer = fileURLToPath(new URL('./postBoardEntry.mjs', import.meta.url));
  const postFile = path.join(f.root, 'entry.md');
  const post = async (line) => {
    await fs.writeFile(postFile, line + '\n');
    return execFileSync(process.execPath, [writer, f.board, postFile], { cwd: f.root, stdio: 'pipe' });
  };
  const claim = heading('Programme (info), LANE (act), Other (act)', 'CLAIM', 'Railway');
  const ruling = heading('Programme (info), LANE (act), Other (act)', 'RULING', 'home_descriptor_conflict');
  await post(claim);
  await post(ruling);
  for (const name of ['Programme', 'LANE', 'Other']) {
    const replay = { ...f, seen: path.join(f.root, name + '.jsonl') };
    const expected = name === 'Programme' ? [ruling, claim, 'HEARTBEAT'] : [ruling, claim];
    const heartbeat = name === 'Programme' ? initialHeartbeat : undefined;
    assert.deepEqual(await start(t, replay, ['--wake-regex', 'Railway'], heartbeat, true, [name]).done, expected, name);
    assert.deepEqual(await start(t, replay, [], 80, true, [name]).done, ['HEARTBEAT']);
  }
});

test('active action watchers read only canonical prepends and share streamed catch-up', { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  const roster = path.join(f.root, '.project/plans/2026-10-26-implementation');
  await fs.mkdir(roster, { recursive: true });
  await fs.writeFile(path.join(roster, 'ACTIVE-LEADS.md'), '- Writer\n- Programme\n- LANE\n- Other\n');
  const body = 'Retained background history.\n'.repeat(22000);
  await fs.writeFile(f.board, heading('Other', 'CLAIM', 'old post') + '\n' + body);
  const entry = path.join(f.root, 'entry.md');
  const publish = async (...lines) => {
    await fs.writeFile(entry, lines.join('\n') + '\n');
    await postBoardEntry(f.board, entry, { repo: f.root });
  };
  await publish(heading('Other', 'CLAIM', 'seed the published board'));
  const baselineBytes = (await fs.stat(f.board)).size;
  const reads = path.join(f.root, 'board-reads.jsonl');
  f.preload = path.join(f.root, 'measure.mjs');
  await fs.writeFile(f.preload, `
    import fs from 'node:fs/promises';
    import { appendFileSync } from 'node:fs';
    const open = fs.open;
    fs.open = async function (file, ...args) {
      const handle = await open.call(this, file, ...args);
      if (file !== ${JSON.stringify(f.board)}) return handle;
      for (const method of ['read', 'readFile']) {
        const run = handle[method];
        handle[method] = async function (...args) {
          const value = await run.call(this, ...args);
          appendFileSync(${JSON.stringify(reads)}, JSON.stringify(value.bytesRead ?? value.length) + '\\n');
          return value;
        };
      }
      return handle;
    };
  `);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const changed = fs.watch(f.root, { signal: controller.signal });
  const copiedScripts = path.join(f.root, 'copied-board-scripts');
  await fs.cp(fileURLToPath(new URL('.', import.meta.url)), copiedScripts, { recursive: true });
  const consumers = ['Programme', 'LANE'].map((name, index) => {
    const seen = path.join(f.root, name + '.jsonl');
    const watcherScript = index === 0 ? watcher : path.join(copiedScripts, 'watchBoard.mjs');
    const source = { ...f, seen, watcherScript };
    return { name, source, running: start(t, source, ['--action-only', '--affects', 'nl3'], 10000, false, [name]) };
  });
  const waitRecorded = async (item) => {
    for (;;) {
      await changed.next();
      const records = await Promise.all(consumers.map(({ source }) => fs.readFile(source.seen, 'utf8').catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return '';
      })));
      if (records.every(history => history.includes(JSON.stringify(item) + '\n'))) return;
    }
  };
  // Keep the iterator open across both synchronization points.
  const wait = (item) => Promise.race([
    waitRecorded(item), ...consumers.map(({ running }) => running.done.then(lines => assert.fail(`early exit: ${lines}`))),
  ]);
  await wait({ baseline: true });
  const nonAction = heading('Programme (info), LANE (info)', 'CLAIM', 'quiet progress');
  const foreign = heading('ALL leads', 'HOLD', 'other host maintenance');
  const quiet = wait({ heading: foreign });
  await publish(nonAction, '', foreign, 'affects: nl1');
  await quiet;
  const action = heading('ALL leads', 'HOLD', 'our host maintenance');
  await publish(action, 'affects: nl3');
  assert.deepEqual(await Promise.all(consumers.map(({ running }) => running.done)), [[action], [action]]);
  const readSizes = async () => (await fs.readFile(reads, 'utf8')).trim().split('\n').map(Number);
  const bytes = sizes => sizes.reduce((sum, size) => sum + size, 0);
  const appendedBytes = (await fs.stat(f.board)).size - baselineBytes;
  const activeReads = await readSizes();
  assert.ok(bytes(activeReads) <= baselineBytes + consumers.length * appendedBytes,
    'active watches read only the bytes added by the writer after the shared baseline');

  for (const { name, source } of consumers) {
    assert.deepEqual(await start(t, source, ['--action-only', '--affects', 'nl3'], 150, false, [name]).done, []);
  }
  const catchUpReads = (await readSizes()).slice(activeReads.length);
  assert.ok(bytes(catchUpReads) <= baselineBytes + appendedBytes, 'fresh watchers share one catch-up read');
  assert.ok(Math.max(...activeReads, ...catchUpReads) < Buffer.byteLength(body), 'fallback scans stream the Markdown');

});

test('a watcher crossing a board rename consumes the published prepend without competing for the writer lock', async t => {
  const f = await fixture(t);
  const old = heading('Programme', 'ASK', 'already delivered');
  const next = heading('Programme', 'HOLD', 'after rename');
  await fs.writeFile(f.board, old + '\n');
  const read = createSharedBoardReader(new Set(['Programme']));
  const { signal } = new AbortController();
  const before = await fs.stat(f.board, { bigint: true });
  assert.deepEqual((await read(f.board, signal)).map(row => row.heading), [old]);

  const lock = boardWriterLockPath(f.board);
  const holder = await acquireLock(lock);
  const draft = f.board + '.draft';
  await fs.writeFile(draft, next + '\n' + old + '\n');
  await fs.rename(draft, f.board);
  const after = await fs.stat(f.board, { bigint: true });
  // Hold the real writer between rename and hint publication until the observer
  // has seen the live holder. Count only the reader's filesystem writes.
  const observed = Promise.withResolvers();
  const readFile = fs.readFile.bind(fs);
  t.mock.method(fs, 'readFile', async (file, ...args) => {
    const data = await readFile(file, ...args);
    if (path.dirname(file) === lock) observed.resolve();
    return data;
  });
  const preparations = t.mock.method(fs, 'mkdtemp');
  const reading = read(f.board, signal);
  try {
    await Promise.race([observed.promise, reading.then(() => assert.fail('reader replayed history before publication'))]);
    await publishBoardPrepend(f.board, before, after, Buffer.byteLength(next + '\n'));
  } finally {
    await holder.release();
  }
  assert.deepEqual((await reading).map(row => row.heading), [next]);
  assert.equal(preparations.mock.callCount(), 0, 'a watcher must not create a lock contender for the writer');
});

test('cold and shared recovery select only subscribed headings in board order, once per post', async t => {
  const f = await fixture(t);
  const group = heading('Team (QUÉBEC, LANE), Programme (act)', 'ASK', 'multiple matches');
  const hold = heading('aLL LEADS', 'HOLD', 'maintenance');
  const direct = heading('Programme (info)', 'CLAIM', 'progress');
  const unrelated = heading('Other', 'ASK', 'mentions LANE in the subject');
  await fs.writeFile(f.board, [unrelated, group, hold, 'affects: NL3', direct, ''].join('\n'));
  const read = (...names) => createSharedBoardReader(new Set(names))(f.board, new AbortController().signal);
  const subjects = rows => rows.map(({ heading, affects }) => [heading, affects]);
  assert.deepEqual(subjects(await read('Other')), [[unrelated, undefined], [hold, 'nl3']]);
  assert.deepEqual(subjects(await read('Programme', 'LANE')), [[group, undefined], [hold, 'nl3'], [direct, undefined]]);
  assert.deepEqual(subjects(await read('QUÉBEC')), [[group, undefined], [hold, 'nl3']]);
});

test('a rearmed watcher ignores a failed replacement and resumes through truncation and rotation', { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  const entry = path.join(f.root, 'entry.md');
  const publish = async (post, options) => {
    await fs.writeFile(entry, post + '\n');
    await postBoardEntry(f.board, entry, { repo: f.root, ...options });
  };
  const watch = (heartbeat = 10000) => start(t, f, ['--action-only'], heartbeat);
  const previous = heading('Programme', 'ASK', 'committed before restart');
  await publish(previous);
  assert.deepEqual(await watch().done, [previous]);

  const failed = heading('Programme', 'ASK', 'did not commit');
  const rename = fs.rename;
  fs.rename = async function (from, to) {
    if (to === f.board) throw Object.assign(new Error('fixture refused the board replacement'), { code: 'EIO' });
    return rename.call(this, from, to);
  };
  try {
    await assert.rejects(publish(failed), /fixture refused the board replacement/);
  } finally { fs.rename = rename; }
  assert.deepEqual(await watch(150).done, []);

  const manual = heading('LANE', 'ASK', 'present after an external truncation');
  await fs.writeFile(f.board, manual + '\n');
  assert.deepEqual(await watch().done, [manual]);
  const rotated = heading('Programme', 'ASK', 'published during rotation');
  await publish(rotated, { rotateBefore: '2026-11-03' });
  // An unavailable derived file cannot strand the post on the committed board.
  const routing = path.join(f.root, '.tmp', 'routing', 'BOARD.md.routing.jsonl');
  await fs.unlink(routing);
  await fs.mkdir(routing);
  assert.deepEqual(await watch().done, [rotated]);
  assert.deepEqual(await watch(150).done, []);
});

test('a same-size edit with restored mtime invalidates the shared reader snapshot', async (t) => {
  const f = await fixture(t);
  const before = heading('Programme', 'ASK', 'original');
  const after = heading('Programme', 'ASK', 'amended!');
  const time = new Date('2026-11-02T12:00:00Z');
  await fs.writeFile(f.board, before + '\n');
  await fs.utimes(f.board, time, time);
  const first = await fs.stat(f.board, { bigint: true });
  assert.deepEqual(await start(t, f, ['--action-only']).done, [before]);
  await fs.writeFile(f.board, after + '\n');
  await fs.utimes(f.board, time, time);
  const edited = await fs.stat(f.board, { bigint: true });
  assert.equal(edited.ino, first.ino);
  assert.equal(edited.size, first.size);
  assert.equal(edited.mtimeNs, first.mtimeNs);
  assert.notEqual(edited.ctimeNs, first.ctimeNs);
  assert.deepEqual(await start(t, f, ['--action-only']).done, [after]);
});

test('a growing in-place rewrite shares the rewritten heading with active and rearmed watchers', async (t) => {
  const f = await fixture(t);
  const previous = heading('Other, Programme', 'CLAIM', 'claimed');
  await fs.writeFile(f.board, previous + '\n');
  const running = start(t, f);
  await running.line(previous);
  const rewrite = heading('Programme', 'ASK', 'new actionable manual edit of the same inode');
  await fs.writeFile(f.board, rewrite + '\n');
  assert.deepEqual(await running.done, [previous, rewrite]);
  assert.deepEqual(await start(t, { ...f, seen: f.seen + '.another' }, ['--action-only']).done, [rewrite]);
});

test('a waiting watcher can expire while the reader is alive and another recovers after its exit', { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  const action = heading('Programme', 'ASK', 'deliver through reader replacement');
  await fs.writeFile(f.board, action + '\n');
  await fs.writeFile(path.join(f.root, 'lanes', 'completed.md'), 'STATUS: DONE — old report\n');
  f.preload = path.join(f.root, 'pause-reader.mjs');
  await fs.writeFile(f.preload, `
    import fs from 'node:fs/promises';
    const open = fs.open;
    fs.open = async function (file, ...args) {
      if (file !== ${JSON.stringify(f.board)}) return open.call(this, file, ...args);
      await fs.writeFile(${JSON.stringify(path.join(f.root, 'reader-pause'))}, '');
      return new Promise(() => {});
    };
  `);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const changes = fs.watch(f.root, { signal: controller.signal });
  const paused = (async () => {
    for await (const { filename } of changes) if (filename === 'reader-pause') return;
  })();
  const leader = start(t, { ...f, seen: path.join(f.root, 'leader.jsonl') }, ['--action-only']);
  await Promise.race([paused, leader.done.then(() => assert.fail('reader exited before pausing'))]);
  const follower = { ...f, preload: undefined };
  assert.deepEqual(await start(t, follower, ['--action-only'], 200, false).done, []);
  await assert.rejects(fs.access(f.seen), { code: 'ENOENT' });
  leader.stop();
  await assert.rejects(leader.done, /exit null/);
  assert.deepEqual(await start(t, follower, ['--action-only'], initialHeartbeat, false).done, []);
  assert.ok((await fs.readFile(f.seen, 'utf8')).includes(JSON.stringify({ heading: action })));
  const next = heading('Programme', 'ASK', 'arrived after recovering');
  await fs.appendFile(f.board, next + '\n');
  assert.deepEqual(await start(t, follower, ['--action-only']).done, [next]);
});

test('action-only watch records an informational post silently, then delivers a new action', { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  const backlog = heading('Programme (act)', 'ASK', 'already on the board');
  const info = heading('Programme (info), Other (act)', 'CLAIM', 'informational progress');
  const moreInfo = heading('Programme (info)', 'CLAIM', 'informational progress in the action batch');
  const action = heading('Programme (act)', 'ASK', 'next action');
  await fs.writeFile(f.board, backlog + '\n');

  const controller = new AbortController();
  t.after(() => controller.abort());
  const changes = fs.watch(f.root, { signal: controller.signal });
  const waitForRecord = async (item) => {
    for (;;) {
      const { value: { filename } } = await changes.next();
      if (filename === path.basename(f.seen) && (await fs.readFile(f.seen, 'utf8')).includes(JSON.stringify(item) + '\n')) return;
    }
  };
  const initialized = waitForRecord({ baseline: true });
  const running = start(t, f, ['--action-only'], 10000, false);
  const earlyExit = running.done.then(() => assert.fail('watch exited before an actionable post arrived'));
  await Promise.race([initialized, earlyExit]);
  const recordedInfo = waitForRecord({ heading: info });
  await fs.appendFile(f.board, info + '\n');
  await Promise.race([recordedInfo, earlyExit]);
  await fs.appendFile(f.board, `${moreInfo}\n${action}\n`);
  assert.deepEqual(await running.done, [action]);
  const seen = (await fs.readFile(f.seen, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(seen.flatMap(item => item.heading ? [item.heading] : []), [backlog, info, moreInfo, action]);
  // Re-arm the same cursor. An entirely quiet expiry emits zero lines.
  assert.deepEqual(await start(t, f, ['--action-only'], 120).done, []);
});

test('action-only watch distinguishes legacy asks, addressed urgent and ruling posts, and relevant broadcasts', async (t) => {
  const f = await fixture(t);
  const foreignBroadcast = heading('ALL leads', 'URGENT', 'nl1 outage');
  const urgentBroadcast = heading('ALL leads', 'URGENT', 'nl3 outage');
  const rulingBroadcast = heading('ALL leads', 'RULING', 'nl3 decision');
  const urgent = heading('Programme (info)', 'URGENT', 'addressed emergency');
  const ruling = heading('Other, Programme', 'RULING', 'authoritative decision');
  const infoRuling = heading('Other (act), Programme (info)', 'RULING', 'decision for someone else');
  const unrelated = heading('Other (info)', 'RULING', 'unrelated decision');
  const self = heading('Programme (act)', 'ASK', 'own post').replace('— Writer →', '— Programme →');
  const ask = heading('Programme, Other', 'ASK', 'legacy first recipient');
  const cc = heading('Other, Programme', 'ASK', 'legacy cc recipient');
  const claim = heading('Programme', 'CLAIM', 'ordinary claim');
  await fs.writeFile(f.board, [
    foreignBroadcast, 'affects: nl1', urgentBroadcast, 'affects: nl3', rulingBroadcast, 'affects: nl3',
    urgent, ruling, infoRuling, unrelated, self, ask, cc, claim, '',
  ].join('\n'));

  assert.deepEqual(await start(t, f, ['--action-only', '--affects', 'nl3', '--wake-regex', 'ordinary claim']).done,
    [urgentBroadcast, rulingBroadcast, urgent, ruling, ask]);
});

test('action-only watch exposes a terminal lane report and a watcher failure', async (t) => {
  const f = await fixture(t);
  const report = path.join(f.root, 'lanes', 'LANE.md');
  await fs.writeFile(report, 'STATUS: DONE — completed\n');
  assert.deepEqual(await start(t, f, ['--action-only']).done, [`${report}: STATUS: DONE — completed`]);
  await fs.writeFile(report, 'STATUS: BLOCKED — prerequisite missing\n');
  assert.deepEqual(await start(t, f, ['--action-only']).done, [`${report}: STATUS: BLOCKED — prerequisite missing`]);

  const missingBoard = path.join(f.root, 'missing', 'BOARD.md');
  await assert.rejects(start(t, { ...f, board: missingBoard }, ['--action-only']).done, /exit 1: .*ENOENT/);
});

test('action-only watch delivers relevant broadcasts and a first-addressed HOLD and LIFTED pair', async (t) => {
  const f = await fixture(t);
  const relevant = heading('ALL leads', 'HOLD', 'nl3 maintenance');
  const foreign = heading('ALL leads', 'HOLD', 'nl1 maintenance');
  const first = heading('Programme, Other', 'HOLD', 'direct pause');
  const cc = heading('Other, Programme', 'HOLD', 'cc-only pause');
  const info = heading('Programme (info)', 'HOLD', 'informational copy');
  const action = heading('Other (info), Programme (act)', 'HOLD', 'tagged pause');
  const release = heading('Programme, Other', 'LIFTED', 'direct pause ended');
  const ccRelease = heading('Other, Programme', 'LIFTED', 'cc-only pause ended');
  const infoRelease = heading('Programme (info)', 'LIFTED', 'informational release');
  await fs.writeFile(f.board, [relevant, 'affects: nl3', foreign, 'affects: nl1', first, cc, info, action, ''].join('\n'));

  assert.deepEqual(await start(t, f, ['--action-only', '--affects', 'nl3']).done, [relevant, first, action]);
  // Release the hold through the same writer used by the orchestrators.
  const entry = path.join(f.root, 'release.md');
  await fs.writeFile(entry, [release, ccRelease, infoRelease, ''].join('\n'));
  await postBoardEntry(f.board, entry, { repo: f.root });
  assert.deepEqual(await start(t, f, ['--action-only', '--affects', 'nl3']).done, [release]);
});

test('writer refuses a semicolon between role-tagged recipients', async (t) => {
  const f = await fixture(t);
  const writer = fileURLToPath(new URL('./postBoardEntry.mjs', import.meta.url));
  const postFile = path.join(f.root, 'entry.md');
  await fs.writeFile(postFile, heading('LANE (act); Programme (info)', 'ASK', 'macOS Folder') + '\n');
  const before = await fs.readFile(f.board, 'utf8');
  assert.throws(() => execFileSync(process.execPath, [writer, f.board, postFile], { cwd: f.root, stdio: 'pipe' }), { status: 1 });
  assert.equal(await fs.readFile(f.board, 'utf8'), before);
});
