// @happier-test-preparation source
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const watcher = fileURLToPath(new URL('./watchBoard.mjs', import.meta.url));
const heading = (name, type = 'ASK', subject = 'act') => `### 2026-11-02 12:00 UTC — Writer → ${name} — ${type} — ${subject}`;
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
  const child = spawn(process.execPath, [...(fixture.preload ? ['--import', fixture.preload] : []), watcher, '--board', fixture.board, '--board', fixture.second,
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
  return { done, line: (expected = '\n') => new Promise((resolve, reject) => {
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
  assert.deepEqual(await start(t, f, options, 80).done, [...own, 'HEARTBEAT']);
  assert.deepEqual(await start(t, f, options, 80).done, ['HEARTBEAT']);
  const other = heading('LANE', 'ASK', 'from someone else');
  await fs.appendFile(f.board, '\n' + other + '\n');
  assert.deepEqual(await start(t, f, options).done, [other]);
});

test('the first recipient name defaults to the caller identity without suppressing watched lane senders', async (t) => {
  const f = await fixture(t);
  const own = heading('LANE').replace('Writer →', 'Programme →');
  await fs.writeFile(f.board, own + '\n');
  assert.deepEqual(await start(t, f, [], 80).done, [own, 'HEARTBEAT']);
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
  assert.deepEqual(await start(t, f, [], 80).done, [`${report}: ${line}`]);
  assert.deepEqual(await start(t, f, [], 80).done, ['HEARTBEAT']);
  await write(['| R03 | OPEN | unassigned |']);
  assert.deepEqual(await start(t, f, [], 80).done, [`${report}: ${line}`]);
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
  assert.deepEqual(await start(t, f, [], 80).done, [`${report}: ${open}`]);
  assert.deepEqual(await start(t, f, [], 80).done, ['HEARTBEAT']);
});

test('empty seen history silently baselines every current item and later delivers new work', async (t) => {
  const f = await fixture(t);
  await fs.writeFile(f.seen, '');
  const backlog = Array.from({ length: 100 }, (_, i) => heading('LANE', 'ASK', `backlog ${i}`));
  const report = path.join(f.root, 'lanes', 'lane.md');
  await fs.writeFile(report, 'STATUS: DONE\n');
  await fs.writeFile(f.board, backlog.join('\n'));
  assert.deepEqual(await start(t, f, [], 80, false).done, ['HEARTBEAT']);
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
  assert.deepEqual(await start(t, f, [], 80, false).done, ['HEARTBEAT']);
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
    assert.deepEqual(await start(t, f, options, 80).done, [cc, 'HEARTBEAT']);
    assert.deepEqual(await start(t, f, options, 80).done, ['HEARTBEAT']);
    const primary = heading('Programme, Other', type, 'primary work');
    await fs.appendFile(f.board, primary + '\n');
    assert.deepEqual(await start(t, f, [], 80).done, [primary]);
  });
}

for (const type of ['URGENT', 'HOLD', 'LIFTED', 'RULING', 'ASK']) {
  test(`cc-only ${type} wakes before heartbeat`, async (t) => {
    const f = await fixture(t);
    const cc = heading('Other, Programme', type);
    await fs.writeFile(f.board, cc + '\n');
    assert.deepEqual(await start(t, f, [], 80).done, [cc]);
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

test('a tagged broadcast wakes only watchers whose --affects matches; untagged broadcasts and named posts still wake', async (t) => {
  const f = await fixture(t);
  const foreign = heading('ALL leads', 'RULING', 'nl1 is slow');
  await fs.writeFile(f.board, `${foreign}\naffects: nl1, controller-disk\n- body\n`);
  // Delivered once, but it cannot end the watch: the heartbeat does.
  assert.deepEqual(await start(t, f, ['--affects', 'nl3'], 80).done, [foreign, 'HEARTBEAT']);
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

test('atomic prepends decode only new posts, skip unchanged sources and preserve the tail fence for appends', { timeout: 15000 }, async (t) => {
  const f = await fixture(t);
  const report = path.join(f.root, 'lanes', 'lane.md');
  const trace = path.join(f.root, 'reads.jsonl');
  f.preload = path.join(f.root, 'trace.mjs');
  await fs.writeFile(report, 'STATUS: IN_PROGRESS\n');
  await fs.writeFile(f.preload, `
    import fs from 'node:fs/promises';
    import { appendFileSync } from 'node:fs';
    const readFile = fs.readFile;
    fs.readFile = function (file, ...args) {
      appendFileSync(${JSON.stringify(trace)}, JSON.stringify(file) + '\\n');
      return readFile.call(this, file, ...args);
    };
    const open = fs.open;
    fs.open = async function (file, ...args) {
      appendFileSync(${JSON.stringify(trace)}, JSON.stringify(file) + '\\n');
      const handle = await open.call(this, file, ...args);
      const read = handle.readFile;
      handle.readFile = async function (...args) {
        const bytes = await read.call(this, ...args);
        bytes.toString = function (encoding, start = 0, end = this.length) {
          appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ file, decoded: end - start }) + '\\n');
          return Buffer.prototype.toString.call(this, encoding, start, end);
        };
        return bytes;
      };
      return handle;
    };
  `);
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
  await fs.appendFile(f.board, heading('Programme', 'ASK', 'inside the existing fence') + '\n~~~\n' + work + '\n');
  assert.deepEqual(await run.done, [ready, ...posts, work]);

  const reads = (await fs.readFile(trace, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(reads.filter((file) => file === report).length, 1, 'unchanged report reads');
  assert.equal(reads.filter((file) => file === f.second).length, 1, 'unchanged board reads');
  assert.equal(reads.filter(row => row.file === f.board).reduce((sum, row) => sum + row.decoded, 0), Buffer.byteLength(board));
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

test('append traffic reads only new board bytes and the changed report', async (t) => {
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
  assert.equal(bytes(f.board), Buffer.byteLength(baseline + appended + next));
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
    assert.deepEqual(await start(t, replay, ['--wake-regex', 'Railway'], 150, true, [name]).done, expected, name);
    assert.deepEqual(await start(t, replay, [], 80, true, [name]).done, ['HEARTBEAT']);
  }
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

test('action-only watch delivers relevant broadcasts and first-addressed untagged HOLDs', async (t) => {
  const f = await fixture(t);
  const relevant = heading('ALL leads', 'HOLD', 'nl3 maintenance');
  const foreign = heading('ALL leads', 'HOLD', 'nl1 maintenance');
  const first = heading('Programme, Other', 'HOLD', 'direct pause');
  const cc = heading('Other, Programme', 'HOLD', 'cc-only pause');
  const info = heading('Programme (info)', 'HOLD', 'informational copy');
  const action = heading('Other (info), Programme (act)', 'HOLD', 'tagged pause');
  await fs.writeFile(f.board, [relevant, 'affects: nl3', foreign, 'affects: nl1', first, cc, info, action, ''].join('\n'));

  assert.deepEqual(await start(t, f, ['--action-only', '--affects', 'nl3'], 120).done, [relevant, first, action]);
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
