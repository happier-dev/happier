// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { watch } from 'node:fs';
import fs from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { DEV_TARGET_MUTAGEN_IGNORE_PATHS } from '../../apps/stack/scripts/utils/dev_targets/mutagen_ignore_paths.mjs';
import { liveBoardArchives, postBoardEntry } from './postBoardEntry.mjs';
import { watchBoard } from './watchBoard.mjs';

const writer = fileURLToPath(new URL('./postBoardEntry.mjs', import.meta.url));
const run = promisify(execFile);

test('a running compiler with only the board entry module can read the commit lane', async t => {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'rolling-board-reader-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const entry = path.join(directory, 'postBoardEntry.mjs');
  await fs.copyFile(writer, entry);
  const { commitMessageLane } = await import(pathToFileURL(entry).href);
  const git = (args, options) => execFileSync('git', args, { ...options, cwd: directory, encoding: 'utf8' });
  assert.equal(commitMessageLane(git, 'fix: example\n\nLane: FIXTURE\n'), 'FIXTURE');
});

const header = '# Coordination board\r\n\r\n';
const oldPost = '### 2026-10-30 12:00 UTC — Lane A → Lane B — RESULT — old\r\nOlder café.\r\n';
const newPost = '### 2026-10-31 12:00 UTC — recent\r\nRecent body.\r\n';

test('rejects forbidden NEW heading types and broadcasts without changing historical entries', async (t) => {
  const { board, entryFile } = await fixture(t);
  const before = await fs.readFile(board);
  for (const [addressee, type] of [['Coordination', 'FYI'], ['Coordination', 'INFO'], ['Coordination', 'ACK'], ['LANE-A', 'RESULT'], ['ALL leads', 'RESULT'], ['Coordination, ALL leads', 'ASK']]) {
    await fs.writeFile(entryFile, `### 2026-11-02 12:00 UTC — Writer → ${addressee} — ${type} — subject\nBody\n`);
    await assert.rejects(run(process.execPath, [writer, board, entryFile]), (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stderr.trim().split('\n').length, 1);
      return true;
    });
    assert.deepEqual(await fs.readFile(board), before);
  }
});

test('accepts every allowed type, unrestricted body length, and duplicate posts', async (t) => {
  const { board, entryFile } = await fixture(t);
  for (const type of ['CLAIM', 'ASK', 'URGENT', 'RULING', 'HOLD']) {
    const addressee = ['URGENT', 'RULING', 'HOLD'].includes(type) ? 'ALL leads' : 'LANE-A';
    const entry = `### 2026-11-02 12:00 UTC — Writer → ${addressee} — ${type} — ${'long subject '.repeat(20)}\n${addressee === 'ALL leads' ? 'affects: all\n' : ''}${'body '.repeat(10000)}\n`;
    await fs.writeFile(entryFile, entry);
    await postBoardEntry(board, entryFile);
    await postBoardEntry(board, entryFile);
    assert.equal((await fs.readFile(board, 'utf8')).split(entry).length - 1, 2);
  }
});

test('accepts a directed informational rolling verdict without an action addressee', async t => {
  const { board, entryFile } = await fixture(t);
  const entry = '### 2026-11-02 12:00 UTC — P03-COMMIT-CHECKS → P03 ORCH, Systemic — INFO — Rolling app checks at abcdef12345\n'
    + '\n- Exact app round completed.\n';
  await fs.writeFile(entryFile, entry);
  await postBoardEntry(board, entryFile);
  assert.ok((await fs.readFile(board, 'utf8')).includes(entry));
});

test('a rolling verdict key is published only once, including after rotation', async t => {
  const { directory, board, entryFile } = await fixture(t);
  const entry = (time, kind, digest, sender = 'P03-COMMIT-CHECKS') => `### 2026-11-02 ${time} UTC — ${sender} → ROLLING-CHECKS-1207 — ${kind} — Worker verdict\n\n- One row.\n\n<!-- rolling-verdict:${digest} -->\n`;
  const repeated = path.join(directory, 'repeated.md');
  const same = 'a'.repeat(64);
  await fs.writeFile(entryFile, entry('12:00', 'HOLD', same));
  await fs.writeFile(repeated, entry('13:00', 'ASK', same, 'ROLLING-VERIFIER-1208'));
  await Promise.all([postBoardEntry(board, entryFile), postBoardEntry(board, repeated)]);
  assert.equal((await fs.readFile(board, 'utf8')).split('— Worker verdict').length - 1, 1);
  await fs.writeFile(entryFile, entry('14:00', 'INFO', 'b'.repeat(64)));
  await postBoardEntry(board, entryFile, { rotateBefore: '2026-11-02T13:30:00Z' });
  await postBoardEntry(board, repeated);
  assert.equal((await fs.readFile(board, 'utf8')).split('— Worker verdict').length - 1, 1);
});

async function fixture(t, contents = header + newPost + oldPost) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), 'board-writer-'));
  const previousCwd = process.cwd();
  process.chdir(directory);
  t.after(() => process.chdir(previousCwd));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const board = path.join(directory, 'HANDOFF.md');
  const entryFile = path.join(directory, 'entry.md');
  await fs.writeFile(board, contents);
  await fs.writeFile(entryFile, '### 2026-10-31 13:00 UTC — Writer → LANE-A — ASK — added\nNew body.\n\n');
  return { directory, board, entryFile };
}

test('the board keeps a bounded hour of complete pre-replace versions', async t => {
  const { directory, board, entryFile } = await fixture(t, header + newPost + oldPost + 'x'.repeat(237_000) + '\n');
  const backupDirectory = path.join(directory, '.board-backups', 'HANDOFF.md');
  const first = await fs.readFile(board);
  let before;
  const started = performance.now();
  for (let post = 0; post < 122; post += 1) {
    before = await fs.readFile(board);
    await postBoardEntry(board, entryFile);
  }
  t.diagnostic(`122 guarded posts to a 237 KB board: ${Math.round(performance.now() - started)} ms`);
  const backups = await fs.readdir(backupDirectory);
  assert.equal(backups.length, 120);
  const versions = await Promise.all(backups.map(file => fs.readFile(path.join(backupDirectory, file))));
  assert.ok(versions.some(version => version.equals(before)), 'keeps the byte-exact previous board');
  assert.ok(!versions.some(version => version.equals(first)), 'prunes the oldest board');
});

for (const rotateBefore of [undefined, '2026-10-31']) {
  test(`outside loss after ${rotateBefore ? 'rotation' : 'posting'} retains the last intact backup`, async t => {
    const intact = header + newPost + 'x'.repeat(1000) + '\n' + oldPost;
    const { directory, board, entryFile } = await fixture(t, intact);
    const backups = path.join(directory, '.board-backups', 'HANDOFF.md');
    await postBoardEntry(board, entryFile, { rotateBefore });
    await fs.writeFile(board, header + newPost);
    await fs.writeFile(entryFile, '### 2026-10-31 13:00 UTC — Writer → Writer — ASK — added\nNew body.\n\n');
    for (let post = 0; post < 122; post++) await postBoardEntry(board, entryFile);
    await postBoardEntry(board, entryFile, { rotateBefore: '2026-11-01' });
    await postBoardEntry(board, entryFile);
    const files = await fs.readdir(backups);
    assert.equal(files.length, 120);
    const versions = await Promise.all(files.map(file => fs.readFile(path.join(backups, file), 'utf8')));
    assert.ok(versions.includes(intact), 'retains the last pre-loss bytes even after new traffic exceeds their size');
    assert.ok(!(await fs.readFile(board, 'utf8')).includes(oldPost), 'never restores history automatically');
  });
}

test('a short backup write leaves the live board intact', async t => {
  const { board, entryFile } = await fixture(t);
  const current = await fs.readFile(board);
  const writeFile = fs.writeFile.bind(fs);
  t.mock.method(fs, 'writeFile', (target, bytes, options) => writeFile(
    target, String(target).endsWith('.draft') ? bytes.subarray(0, 10) : bytes, options,
  ));
  await assert.rejects(postBoardEntry(board, entryFile), /backup byte verification/u);
  assert.deepEqual(await fs.readFile(board), current);
});

test('the slots CLI uses atomic posting for concurrent claims', async t => {
  const { directory, entryFile } = await fixture(t);
  const slots = path.join(directory, 'SLOTS.md');
  const next = path.join(directory, 'next.md');
  await fs.writeFile(slots, header + oldPost);
  const second = '### 2026-10-31 13:01 UTC — Writer → LANE-A — CLAIM — release slot\nOwn slot released.\n';
  await fs.writeFile(next, second);
  await Promise.all([entryFile, next].map(entry =>
    run(process.execPath, [writer, '--slots', slots, entry])));
  const posted = await fs.readFile(slots, 'utf8');
  assert.ok(posted.includes(oldPost));
  assert.ok(posted.includes(await fs.readFile(entryFile, 'utf8')));
  assert.ok(posted.includes(second));
});

test('refuses a short temporary write and preserves the current board', async (t) => {
  const { board, entryFile } = await fixture(t);
  const before = await fs.readFile(board);
  const writeFile = fs.writeFile.bind(fs);
  // The filesystem is the boundary: simulate a capped write, keeping all domain logic real.
  t.mock.method(fs, 'writeFile', (target, bytes, options) => writeFile(
    target, String(target).endsWith('.tmp') ? bytes.subarray(0, 10) : bytes, options,
  ));
  await assert.rejects(postBoardEntry(board, entryFile), /shrink/i);
  assert.deepEqual(await fs.readFile(board), before);
  assert.deepEqual(await fs.readdir(path.join(path.dirname(board), '.tmp')), []);
});

function startWriter(board, entryFile, nodeArgs = []) {
  const child = spawn(process.execPath, [...nodeArgs, writer, board, entryFile], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  let notifyWait;
  let rejectWait;
  const waiting = new Promise((resolve, reject) => { notifyWait = resolve; rejectWait = reject; });
  waiting.catch(() => {});
  child.stderr.on('data', (bytes) => {
    output += bytes.toString();
    if (output.includes('Waiting for board lock')) notifyWait();
  });
  child.stdout.resume();
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      rejectWait(new Error('Writer exited without waiting for the held lock'));
      if (code === 0) resolve();
      else reject(new Error(`Writer exit ${code}: ${output}`));
    });
  });
  return { waiting, done, child };
}

async function heldLockPath(board) {
  const directory = path.join(path.dirname(board), '.tmp');
  await fs.mkdir(directory, { recursive: true });
  return path.join(directory, `${path.basename(board)}.lock`);
}

test('a post creates its short-lived files only inside the folder that source sync ignores', async (t) => {
  const { directory, board, entryFile } = await fixture(t);
  assert.ok(DEV_TARGET_MUTAGEN_IGNORE_PATHS.includes('.tmp'));
  const seen = new Set();
  const watcher = watch(directory, (_event, name) => seen.add(name));
  t.after(() => watcher.close());
  await run(process.execPath, [writer, board, entryFile]);
  // The board rename is the last event in this folder; wait until it was delivered.
  while (!seen.has(path.basename(board))) await once(watcher, 'change');
  assert.deepEqual([...seen].filter(name => !['.tmp', '.board-backups', path.basename(board)].includes(name)), []);
});

test('a free board lock needs no file watcher', async t => {
  const { directory, board, entryFile } = await fixture(t);
  const preload = path.join(directory, 'no-watch.mjs');
  await fs.writeFile(preload, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    fs.watch = () => { throw new Error('unexpected watch on free lock'); };
    syncBuiltinESMExports();
  `);
  await run(process.execPath, ['--import', preload, writer, board, entryFile]);
  assert.ok((await fs.readFile(board, 'utf8')).includes(await fs.readFile(entryFile, 'utf8')));
});

test('concurrent writers preserve both entries when one hits the file watcher limit', async (t) => {
  const { directory, board, entryFile } = await fixture(t);
  const before = await fs.readFile(board);
  const secondEntry = path.join(directory, 'second.md');
  await fs.writeFile(secondEntry, '### 2026-10-31 13:01 UTC — Writer → LANE-A — ASK — second\nSecond body.\n\n');
  const lock = await heldLockPath(board);
  await fs.mkdir(lock);
  const holder = path.join(lock, 'test-holder.json');
  await fs.writeFile(holder, JSON.stringify({ pid: process.pid, hostname: hostname() }));
  const preload = path.join(directory, 'watch-limit.mjs');
  await fs.writeFile(preload, `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    fs.watch = () => { throw Object.assign(new Error('watch limit'), { code: 'EMFILE' }); };
    syncBuiltinESMExports();
  `);
  const first = startWriter(board, entryFile, ['--import', preload]);
  const second = startWriter(board, secondEntry);
  const holderPost = Buffer.from('### 2026-10-29 12:00 UTC — lock holder\nLatest locked write.\n');
  try {
    await Promise.all([first.waiting, second.waiting]);
    assert.deepEqual(await fs.readFile(board), before);
    await fs.appendFile(board, holderPost);
  } finally {
    await fs.rename(lock, `${lock}.released`);
    await Promise.all([first.done, second.done]);
  }
  const entries = [await fs.readFile(entryFile), await fs.readFile(secondEntry)];
  const actual = await fs.readFile(board);
  const originalPosts = before.subarray(Buffer.byteLength(header));
  const possibilities = [entries, entries.toReversed()].map(([a, b]) => Buffer.concat([
    Buffer.from(header), a, b, originalPosts, holderPost,
  ]));
  assert.ok(possibilities.some((expected) => actual.equals(expected)));
  assert.equal((await fs.readdir(path.dirname(lock))).includes(path.basename(lock)), false);
});

for (const format of ['directory', 'legacy PID file']) {
  test(`two writers racing from the same base recover a dead ${format} holder and preserve both posts`, { timeout: 10000 }, async (t) => {
    const { directory, board, entryFile } = await fixture(t);
    const before = await fs.readFile(board);
    // Use the PID of an actually exited process rather than guessing an unused PID.
    const { stdout } = await run(process.execPath, ['-e', 'console.log(process.pid)']);
    const lock = await heldLockPath(board);
    if (format === 'directory') {
      await fs.mkdir(lock);
      await fs.writeFile(path.join(lock, 'dead-holder.json'), JSON.stringify({ pid: Number(stdout.trim()), hostname: hostname() }));
    } else {
      await fs.writeFile(lock, stdout);
    }
    const secondEntry = path.join(directory, 'second.md');
    await fs.writeFile(secondEntry, '### 2026-10-31 13:01 UTC — Writer → LANE-A — ASK — second\nSecond body.\n\n');
    const writers = [startWriter(board, entryFile), startWriter(board, secondEntry)];
    t.after(() => { for (const { child } of writers) child.kill(); });
    await Promise.all(writers.map(({ done }) => done));
    const entries = [await fs.readFile(entryFile), await fs.readFile(secondEntry)];
    const actual = await fs.readFile(board);
    assert.ok([entries, entries.toReversed()].some(([a, b]) => actual.equals(Buffer.concat([
      Buffer.from(header), a, b, before.subarray(Buffer.byteLength(header)),
    ]))));
    assert.equal((await fs.readdir(path.dirname(lock))).includes(path.basename(lock)), false);
  });
}

test('an unidentified legacy lock refuses publication without deleting the lock or board', async (t) => {
  const { board, entryFile } = await fixture(t);
  const before = await fs.readFile(board);
  const lock = await heldLockPath(board);
  await fs.writeFile(lock, '');
  await assert.rejects(postBoardEntry(board, entryFile), /no verifiable local holder/i);
  assert.deepEqual(await fs.readFile(board), before);
  assert.equal(await fs.readFile(lock, 'utf8'), '');
});

test('a waiting writer recovers when the live holder exits without releasing', { timeout: 10000 }, async (t) => {
  const { board, entryFile } = await fixture(t);
  const holder = spawn(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs/promises';
    import { hostname } from 'node:os';
    const lock = process.argv[1];
    await fs.mkdir(lock);
    await fs.writeFile(lock + '/exiting-holder.json', JSON.stringify({pid: process.pid, hostname: hostname()}));
    process.stdin.resume();
    process.stdout.write('ready');
  `, await heldLockPath(board)], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => holder.kill());
  await once(holder.stdout, 'data');
  const writer = startWriter(board, entryFile);
  t.after(() => writer.child.kill());
  await writer.waiting;
  const exited = once(holder, 'exit');
  holder.kill();
  await exited;
  await writer.done;
  assert.ok((await fs.readFile(board)).includes(await fs.readFile(entryFile)));
});

test('same-size temporary heading corruption cannot drop an existing post', async (t) => {
  const { board, entryFile } = await fixture(t);
  const before = await fs.readFile(board);
  const writeFile = fs.writeFile.bind(fs);
  t.mock.method(fs, 'writeFile', (target, bytes, options) => {
    if (!String(target).endsWith('.tmp')) return writeFile(target, bytes, options);
    const output = Buffer.from(bytes);
    output[output.indexOf(Buffer.from('### 2026-10-30'))] = 88;
    return writeFile(target, output, options);
  });
  await assert.rejects(postBoardEntry(board, entryFile), /heading|byte verification/i);
  assert.deepEqual(await fs.readFile(board), before);
});

test('a post arriving outside the lock before publication is preserved by refusing the stale write', async (t) => {
  const { board, entryFile } = await fixture(t);
  const arrival = Buffer.from('### 2026-11-01 07:25 UTC — outside writer\nKeep this post.\n');
  const before = await fs.readFile(board);
  const writeFile = fs.writeFile.bind(fs);
  t.mock.method(fs, 'writeFile', async (target, bytes, options) => {
    await writeFile(target, bytes, options);
    if (String(target).endsWith('.tmp')) await fs.appendFile(board, arrival);
  });
  await assert.rejects(postBoardEntry(board, entryFile), /heading|changed/i);
  assert.deepEqual(await fs.readFile(board), Buffer.concat([before, arrival]));
});

test('rotation archives the exact tail before trimming, preserving every byte', async (t) => {
  const { directory, board, entryFile } = await fixture(t);
  const entry = await fs.readFile(entryFile);
  await run(process.execPath, [writer, board, entryFile, '--rotate-before=2026-10-31']);
  const archive = path.join(directory, 'board-archive', 'HANDOFF-before-2026-10-31.md');
  assert.ok((await fs.readdir(directory)).includes('board-archive'), 'rotation must create the archive');
  const archived = await fs.readFile(archive);
  assert.deepEqual(archived, Buffer.from(oldPost));
  const retained = await fs.readFile(board);
  assert.deepEqual(retained, Buffer.concat([Buffer.from(header), entry, Buffer.from(newPost)]));
  assert.deepEqual(Buffer.concat([retained, archived]), Buffer.concat([
    Buffer.from(header), entry, Buffer.from(newPost + oldPost),
  ]));
});

test('an incomplete archive never trims the board and cannot be overwritten on retry', async (t) => {
  const { directory, board, entryFile } = await fixture(t);
  const before = await fs.readFile(board);
  const writeFile = fs.writeFile.bind(fs);
  // Simulate incomplete archive output at the real filesystem boundary.
  t.mock.method(fs, 'writeFile', (target, bytes, options) => writeFile(
    target, String(target).includes('board-archive') ? bytes.subarray(0, 5) : bytes, options,
  ));
  await assert.rejects(postBoardEntry(board, entryFile, { rotateBefore: '2026-10-31' }), /Archive size/);
  assert.deepEqual(await fs.readFile(board), before);
  const archive = path.join(directory, 'board-archive', 'HANDOFF-before-2026-10-31.md');
  const incomplete = await fs.readFile(archive);
  t.mock.restoreAll();
  await assert.rejects(postBoardEntry(board, entryFile, { rotateBefore: '2026-10-31' }), { code: 'EEXIST' });
  assert.deepEqual(await fs.readFile(archive), incomplete);
  assert.deepEqual(await fs.readFile(board), before);
});

test('UTC timestamp rotation selects individual old posts even when newer posts follow them', async (t) => {
  const boundary = '### 2026-10-31 12:30 UTC — boundary\nKeep exactly at cutoff.\n';
  const oldSameDay = '### 2026-10-31 12:29 UTC — old today\nArchive café.\n';
  const { directory, board, entryFile } = await fixture(t, header + oldSameDay + boundary + oldPost + newPost);
  await run(process.execPath, [writer, board, entryFile, '--rotate-before=2026-10-31T12:30:00Z']);
  const archives = await fs.readdir(path.join(directory, 'board-archive'));
  assert.equal(archives.length, 1);
  assert.deepEqual(await fs.readFile(path.join(directory, 'board-archive', archives[0])), Buffer.from(oldSameDay + oldPost + newPost));
  assert.deepEqual(await fs.readFile(board), Buffer.concat([
    Buffer.from(header), await fs.readFile(entryFile), Buffer.from(boundary),
  ]));
});

for (const corruption of ['heading', 'body']) {
  test(`same-size archive ${corruption} corruption refuses rotation without changing the board`, async (t) => {
    const { board, entryFile } = await fixture(t);
    const before = await fs.readFile(board);
    const writeFile = fs.writeFile.bind(fs);
    t.mock.method(fs, 'writeFile', (target, bytes, options) => {
      const output = Buffer.from(bytes);
      if (String(target).includes('board-archive')) output[corruption === 'heading' ? 0 : output.length - 3] = 88;
      return writeFile(target, output, options);
    });
    await assert.rejects(postBoardEntry(board, entryFile, { rotateBefore: '2026-10-31' }), /Archive .*verification/);
    assert.deepEqual(await fs.readFile(board), before);
  });
}


async function seed(directory, files) {
  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(directory, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents);
  }
}

async function post(f, heading) {
  const entry = `### 2026-11-18 08:00 UTC — ${heading}\n${/ALL leads/.test(heading) ? 'affects: repo-dev\n' : ''}Body\n`;
  await fs.writeFile(f.entryFile, entry);
  return { entry, ...await run(process.execPath, [writer, f.board, f.entryFile], { cwd: f.directory }) };
}

async function refused(f, heading, message) {
  const before = await fs.readFile(f.board);
  await assert.rejects(post(f, heading), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stderr, message, heading);
    return true;
  });
  assert.deepEqual(await fs.readFile(f.board), before, 'a refused post never lands');
}

test('the Lane 12 handoff board is a read-only archive', async (t) => {
  const f = await fixture(t);
  const archive = path.join(f.directory, '.project/reviews/2026-10-02-lane12-replan/HANDOFF-OTHER-PROGRAMS.md');
  await seed(f.directory, { '.project/reviews/2026-10-02-lane12-replan/HANDOFF-OTHER-PROGRAMS.md': header + oldPost });
  const before = await fs.readFile(archive);
  await assert.rejects(run(process.execPath, [writer, archive, f.entryFile], { cwd: f.directory }), (error) => {
    assert.match(error.stderr, /read-only archive since 2026-11-18; post to \.project\/plans\/2026-10-26-implementation\/BOARD\.md/);
    return true;
  });
  assert.deepEqual(await fs.readFile(archive), before);
});

test('refuses posts to ended lanes, naming a fresh successor, and drops ended names from mixed lists', async (t) => {
  const f = await fixture(t, header
    + '### 2026-11-18 07:00 UTC — VOICE-QA (fresh) → Voice ORCH — CLAIM — Voice QA matrix\nBody\n'
    + '### 2026-11-18 06:00 UTC — VOICE-QA → Voice ORCH — CLAIM — Voice QA matrix\nBody\n' + oldPost);
  await seed(f.directory, {
    '.project/plans/program/o-voice/lanes/VOICE-QA.md': 'DONE — committed\n',
    '.project/tmp/p03-perf-areas/STOPPED.md': 'BLOCKED-ended — no active run\n',
    '.project/tmp/scratch/deep/reports/DEEP.md': 'DONE — scratch, not a report surface\n',
    '.project/plans/program/lanes/ACTIVE.md': 'IN_PROGRESS\n',
    '.project/tmp/WAITING.md': 'BLOCKED — waiting for input\n',
    '.project/plans/program/briefs/NOT-A-REPORT.md': 'DONE\n',
    '.project/tmp/program/node_modules/vendored/ACTIVE.md': 'DONE\n',
    '.project/plans/program/briefs/DEEP-LANE-BRIEF.md': 'brief\n',
  });
  await refused(f, 'ACTIVE → VOICE-QA — ASK — matrix row', /VOICE-QA.*ended.*VOICE-QA \(fresh\)/);
  await refused(f, 'ACTIVE → STOPPED, VOICE-QA — ASK — two ended', /ended.*route to a live owner/s);
  const deep = await post(f, 'ACTIVE → DEEP — ASK — scratch reports are not report surfaces');
  assert.doesNotMatch(deep.stderr, /ended/);
  const { entry, stderr } = await post(f, 'ACTIVE → VOICE-QA, WAITING, STOPPED, NOT-A-REPORT, VOICE-QA (fresh) — ASK — route');
  assert.match(stderr, /dropped ended addressee VOICE-QA.*VOICE-QA \(fresh\)/);
  assert.match(stderr, /dropped ended addressee STOPPED/);
  const board = await fs.readFile(f.board, 'utf8');
  assert.ok(!board.includes(entry), 'the ended names do not land');
  assert.ok(board.includes('### 2026-11-18 08:00 UTC — ACTIVE → NOT-A-REPORT, VOICE-QA (fresh) — ASK — route\nBody\n'));
});

test('keeps advisory warnings for reload HOLDs and accepts shared DB HOLDs', async (t) => {
  const f = await fixture(t);
  await seed(f.directory, {
    '.project/tmp/p03-perf-areas/P03-LANE.md': 'IN_PROGRESS\n',
    '.project/tmp/Lane 12 Main.md': 'IN_PROGRESS\n',
    '.project/plans/l12/lanes/Lane 12 lanes.md': 'IN_PROGRESS\n',
    '.project/tmp/Systemic/notes.txt': 'lane folder\n',
    '.project/plans/orch/briefs/P03 ORCH.md': 'brief\n',
  });
  for (const [heading, warning] of [
    ['Lane 12 Main → Lane 12 lanes — HOLD — reload 144 swap: c87aa975c7e7 prepared, short drop starting', /final READY/],
    ['Lane 12 Main → Lane 12 lanes — HOLD — LIFTED: agent-qa-l12-main on reload 144', /final READY/],
  ]) {
    const { entry, stderr } = await post(f, heading);
    assert.match(stderr, warning, heading);
    assert.ok((await fs.readFile(f.board, 'utf8')).includes(entry), 'the post still lands');
  }
  for (const heading of [
    'Systemic → ALL leads — HOLD — repo-dev restart for migration 20261116',
  ]) assert.equal((await post(f, heading)).stderr.trim(), '', heading);
});

test('warns with the closest known names when a sender or addressee matches no lane or orchestrator', async (t) => {
  const f = await fixture(t, header
    + '### 2026-11-18 07:00 UTC — REVIEWS-1117-04S-WIRING → P03 ORCH — ASK — wiring\nBody\n'
    + '### 2026-11-18 06:00 UTC — P03 ORCH → ALL leads — RULING — one board\nBody\n' + oldPost);
  await seed(f.directory, {
    '.project/tmp/p03-perf-areas/P03-BOARD-HYGIENE.md': 'IN_PROGRESS\n',
    '.project/plans/2026-10-26-implementation/CHARTER.md': '| Lead | Session |\n|---|---|\n| **O-MACH** | s1 |\n',
  });
  const known = await post(f, 'P03-BOARD-HYGIENE → O-MACH, REVIEWS-1117-04S-WIRING, P03 ORCH — ASK — known names');
  assert.equal(known.stderr.trim(), '');
  const { entry, stderr } = await post(f, 'P03-BORD-HYGIENE → O-MACHH, 04S-WIRING, Voice lanes (O-MACH, ADMITX) — ASK — typos');
  assert.match(stderr, /sender P03-BORD-HYGIENE.*P03-BOARD-HYGIENE/);
  assert.match(stderr, /addressee O-MACHH.*O-MACH/);
  assert.match(stderr, /addressee 04S-WIRING.*REVIEWS-1117-04S-WIRING/);
  assert.match(stderr, /addressee ADMITX/);
  assert.match(stderr, /addressee Voice lanes/);
  assert.doesNotMatch(stderr, /addressee O-MACH\b[^H]/);
  assert.ok((await fs.readFile(f.board, 'utf8')).includes(entry), 'name warnings never block');
});

test('name and ended-lane discovery reads only the report surfaces, never deep scratch trees', { timeout: 60000 }, async (t) => {
  const f = await fixture(t);
  await seed(f.directory, {
    '.project/tmp/p03-perf-areas/LANE-A.md': 'IN_PROGRESS\n',
    '.project/plans/program/lanes/LANE-B.md': 'DONE\n',
    '.project/plans/program/o-sub/lanes/LANE-C.md': 'IN_PROGRESS\n',
  });
  // A deep scratch store (pnpm store, isolated home, checkout copy) under a lane folder and a plan.
  for (const root of ['.project/tmp/LANE-A/store', '.project/plans/program/evidence/checkout']) {
    for (let i = 0; i < 300; i += 1) {
      const directory = path.join(f.directory, root, `a${i}`, 'b', 'c');
      await fs.mkdir(directory, { recursive: true });
      await Promise.all(Array.from({ length: 10 }, (_, j) => fs.writeFile(path.join(directory, `f${j}.md`), 'DONE\n')));
    }
  }
  const readdir = fs.readdir.bind(fs);
  const read = [];
  t.mock.method(fs, 'readdir', (directory, options) => { read.push(String(directory)); return readdir(directory, options); });
  await fs.writeFile(f.entryFile, '### 2026-11-18 13:00 UTC — LANE-A → LANE-B, LANE-C — ASK — walk\nBody\n');
  const started = performance.now();
  await postBoardEntry(f.board, f.entryFile);
  const elapsed = performance.now() - started;
  assert.deepEqual(read.filter((directory) => /store|checkout|[\\/]a\d+/.test(directory)), [], 'scratch trees are never listed');
  assert.ok(read.length <= 12, `bounded report-surface listings, got ${read.length}: ${read.join(', ')}`);
  assert.ok(elapsed < 1000, `post took ${Math.round(elapsed)} ms`);
});

test('role-tagged broadcasts require a scope and are not individual action lanes', async t => {
  const { board, entryFile } = await fixture(t);
  const publish = async (target, kind, body) => {
    await fs.writeFile(entryFile, `### 2026-11-02 12:00 UTC — Writer → ${target} — ${kind} — subject\n${body}\n`);
    await run(process.execPath, [writer, board, entryFile]);
  };
  await assert.rejects(publish('Other, ALL leads (info)', 'URGENT', 'missing scope'), /affects:/);
  await publish('ALL leads (act)', 'HOLD', 'affects: nl3');
  await publish('Other, ALL leads (info)', 'CLAIM', 'ordinary copy');
  await assert.rejects(publish('ALL leads (act)', 'ASK', 'affects: all'), /Address ALL leads/);
});

test('an ALL leads post must say what it affects', async (t) => {
  const { board, entryFile } = await fixture(t);
  const before = await fs.readFile(board);
  await fs.writeFile(entryFile, '### 2026-11-02 12:00 UTC — Writer → ALL leads — RULING — subject\n- body without a tag\n');
  await assert.rejects(run(process.execPath, [writer, board, entryFile]), (error) => {
    assert.match(error.stderr, /affects:/);
    return true;
  });
  assert.deepEqual(await fs.readFile(board), before);
  for (const body of ['affects: nl3, commit-gate\n- body\n', '\nAffects: all\n- body\n']) {
    const entry = `### 2026-11-02 12:00 UTC — Writer → ALL leads, Other — URGENT — subject\n${body}`;
    await fs.writeFile(entryFile, entry);
    await run(process.execPath, [writer, board, entryFile]);
  }
  await fs.writeFile(entryFile, '### 2026-11-02 12:00 UTC — Writer → Other — ASK — subject\n- no tag needed\n');
  await run(process.execPath, [writer, board, entryFile]);
});

test('routes queued legacy commit reports to the exact Lane trailer when published', async (t) => {
  const { directory, board, entryFile } = await fixture(t);
  const git = async (...args) => (await run('git', ['-C', directory, ...args])).stdout.trim();
  await git('init', '-q');
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--allow-empty', '-qm', 'fix: update triage', '-m', 'Lane: TRIAGE-ACCEPT-FIX-UI-254');
  const routed = await git('rev-parse', 'HEAD');
  await git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    'commit', '--allow-empty', '-qm', 'fix: update without a lane');
  const fallback = await git('rev-parse', 'HEAD');
  for (const [commit, lane] of [[routed, 'TRIAGE-ACCEPT-FIX-UI-254'], [fallback, 'P03 ORCH']]) {
    const subject = `Broad post-commit checks failed for ${commit.slice(0, 11)}`;
    const entry = `### 2026-11-23 14:12 UTC — P03-COMMIT-CHECKS → P03 ORCH — URGENT — ${subject}\n`
      + `- P03 ORCH: route to author Fixture for a fix forward. The exact commit ${commit} adds an entry, bundle or export failure over its parent ${routed}.\n`;
    await fs.writeFile(entryFile, entry);
    await postBoardEntry(board, entryFile, { repo: directory });
    const published = await fs.readFile(board, 'utf8');
    assert.match(published, new RegExp(`→ ${lane} — URGENT — ${subject}`));
    assert.ok(published.includes(lane === 'P03 ORCH' ? entry : `- ${lane}: fix forward. The exact commit ${commit}`));
  }
});

test('daily informational post uses the board lock to suppress a same-day duplicate', async (t) => {
  const { board, entryFile } = await fixture(t);
  const post = (time) => `### 2026-12-03 ${time} UTC — Systemic → P03 ORCH — CLAIM — FYI — Unclaimed old work\n`;
  await fs.writeFile(entryFile, post('09:00'));
  const options = { oncePerUtcDay: true };
  await postBoardEntry(board, entryFile, options);
  await fs.writeFile(entryFile, post('10:00'));
  await postBoardEntry(board, entryFile, options);
  const content = await fs.readFile(board, 'utf8');
  assert.ok(content.includes(post('09:00')));
  assert.ok(!content.includes(post('10:00')));
});

test('action addressees need a recent post or a roster entry and receive live suggestions', async t => {
  const utc = time => new Date(time).toISOString().slice(0, 16).replace('T', ' ');
  const now = Date.now();
  const heading = (time, sender) => `### ${utc(time)} UTC — ${sender} → P03 ORCH — CLAIM — handoff\n\n`;
  // A rotation within the last day left only recent posts on the board, so the archive is read.
  const f = await fixture(t, header + heading(now - 60_000, 'GATE-LIVE'));
  const cutoffDay = new Date(now).toISOString().slice(0, 10);
  await seed(f.directory, {
    '.project/plans/2026-10-26-implementation/ACTIVE-LEADS.md': '# Active leads\n- ROSTER\n',
    '.project/tmp/WAITING.md': 'BLOCKED — awaiting approval\n',
    '.project/tmp/VERIFY.md': 'IMPLEMENTED_NOT_VERIFIED — check pending\n',
    '.project/tmp/WORK.md': 'IN PROGRESS — working\nDONE — old copied note\n',
    [`board-archive/HANDOFF-before-${cutoffDay}.md`]: heading(now - 60 * 60_000, 'ARCHIVED-LIVE')
      + heading(now - 25 * 60 * 60_000, 'GATE-OLD'),
  });
  const action = async to => {
    await fs.writeFile(f.entryFile, `### ${utc(now)} UTC — GATE-LIVE → ${to} — ASK — refresh\nBody\n`);
    return await run(process.execPath, [writer, f.board, f.entryFile], { cwd: f.directory });
  };
  await assert.rejects(action('GATE-LIV (act), ROSTER (act)'), /GATE-LIV.*24 hours.*GATE-LIVE/s);
  await assert.rejects(action('GATE-OLD (act)'), /GATE-OLD.*24 hours/s);
  await assert.rejects(action('WAITING (act)'), /WAITING.*ended/s);
  await assert.rejects(action('VERIFY (act)'), /VERIFY.*ended/s);
  await action('GATE-LIVE (act), ARCHIVED-LIVE (act), ROSTER (act), WORK (info), GATE-OLD (info)');
});

const utcHeading = time => new Date(time).toISOString().slice(0, 16).replace('T', ' ');
const DAY = 24 * 60 * 60_000;

test('action addressees with ended status are refused with their orchestrator', async t => {
  const now = Date.now();
  const heading = (minutesAgo, sender, subject) =>
    `### ${utcHeading(now - minutesAgo * 60_000)} UTC — ${sender} → Voice ORCH (info) — CLAIM — ${subject}\n\n`;
  const f = await fixture(t, header
    + heading(1, 'VOICE-DONE', 'DONE: verified')
    + heading(2, 'VOICE-RESUMED', 'Back in progress')
    + heading(10, 'VOICE-DONE', 'Working on it')
    + heading(5, 'VOICE-RESUMED', 'PARKED: waiting')
    + heading(3, 'VOICE-PARKED', 'PARKED: handed back')
    + heading(4, 'Voice ORCH', 'Ready to route'));
  await seed(f.directory, {
    '.project/plans/2026-10-26-implementation/ACTIVE-LEADS.md':
      '# Active lanes\n\n## Voice ORCH\n\n- VOICE-DONE\n- VOICE-RESUMED\n- VOICE-REPORT\n',
    '.project/plans/program/lanes/VOICE-REPORT.md': 'STATUS: PARKED — see Voice ORCH\n',
  });
  await refused(f, 'Writer → VOICE-DONE (act) — ASK — refresh', /VOICE-DONE.*DONE.*Voice ORCH \(act\)/u);
  await refused(f, 'Writer → VOICE-PARKED (act), VOICE-RESUMED (act) — ASK — refresh',
    /VOICE-PARKED.*PARKED.*Voice ORCH \(act\)/u);
  await refused(f, 'Writer → VOICE-REPORT (act) — ASK — refresh', /VOICE-REPORT.*PARKED.*Voice ORCH \(act\)/u);
  await post(f, 'Writer → VOICE-RESUMED (act), VOICE-DONE (info), Voice ORCH (act) — ASK — refresh');
});

test('rolling generated attribution sends one actionable verdict to a live lane or its fallback', async t => {
  const stamp = utcHeading(Date.now() - 60_000);
  const f = await fixture(t, header + ['P03 ORCH', 'SDK-AUTHOR', 'SDK-OLD', 'SDK-OLD (fresh)'].map(sender =>
    `### ${stamp} UTC — ${sender} → P03 ORCH — CLAIM — ${sender === 'SDK-OLD' ? 'PARKED: handed back' : 'active'}\n\n`).join(''));
  const subject = 'Rolling generated outputs RED at 751a7174b22';
  const detail = 'missing export: packages/plugin-sdk/src/actions/dtos/sessionPresetsActionDtos.generated.ts imports { ActionDtoShape_834c0096a5e93cd8 } from ./pluginActionDtoShapes.generated.js';
  for (const [lane, expected, key] of [
    ['SDK-AUTHOR', 'SDK-AUTHOR', 'a'],
    ['SDK-OLD', 'SDK-OLD (fresh)', 'b'],
    ['ROLLING-CHECKS-1207', 'P03 ORCH', 'c'],
    ['P03 ORCH', 'P03 ORCH', 'd'],
  ]) {
    const heading = `### ${stamp} UTC — P03-COMMIT-CHECKS → ${lane} — URGENT — ${subject}`;
    await fs.writeFile(f.entryFile, `${heading}\n\n${detail}\n\n<!-- rolling-verdict:${key.repeat(64)} -->\n`);
    await postBoardEntry(f.board, f.entryFile);
    await postBoardEntry(f.board, f.entryFile);
    const board = await fs.readFile(f.board, 'utf8');
    assert.equal(board.split(key.repeat(64)).length, 2);
    assert.ok(board.includes(heading.replace(`→ ${lane} —`, `→ ${expected} (act) —`) + '\n\n' + detail), board);
  }
  await fs.writeFile(f.entryFile, `### ${stamp} UTC — P03-COMMIT-CHECKS → SDK-AUTHOR — URGENT — Unrelated warning\n\n<!-- rolling-verdict:${'e'.repeat(64)} -->\n`);
  await postBoardEntry(f.board, f.entryFile);
  assert.match(await fs.readFile(f.board, 'utf8'), /→ SDK-AUTHOR — URGENT — Unrelated warning/u);
});

test('rolling generated attribution is delivered when nobody has written on the board lately', async t => {
  const f = await fixture(t);
  for (const [lane, key] of [['P03 ORCH', 'a'], ['MONEY-GROWTH-FINISH-1223', 'b']]) {
    const heading = `### ${utcHeading(Date.now())} UTC — P03-COMMIT-CHECKS → ${lane} — URGENT — Rolling generated outputs RED at 751a7174b22`;
    await fs.writeFile(f.entryFile, `${heading}\n\nCould not resolve "../../../worker/alphaOAuth"\n\n<!-- rolling-verdict:${key.repeat(64)} -->\n`);
    await postBoardEntry(f.board, f.entryFile);
    assert.ok((await fs.readFile(f.board, 'utf8')).includes(heading.replace(`→ ${lane} —`, `→ ${lane} (act) —`)));
  }
});

test('rolling type attribution reaches its origin lane or live successor or orchestrator', { timeout: 10_000 }, async t => {
  const now = Date.now();
  const boardOwnerPost = `### ${utcHeading(now - 60_000)} UTC — PACKAGES-ORCH → P03 ORCH — CLAIM — coordinating packages\n\n`;
  const parked = `### ${utcHeading(now - 120_000)} UTC — PACKAGES-PARKED → PACKAGES-ORCH — CLAIM — PARKED: handing back\n\n`;
  const successor = `### ${utcHeading(now - 180_000)} UTC — PACKAGES-PARKED (fresh) → PACKAGES-ORCH — CLAIM — taking over\n\n`;
  const f = await fixture(t, header + boardOwnerPost + parked + successor);
  await seed(f.directory, {
    '.project/plans/2026-10-26-implementation/ACTIVE-LEADS.md':
      '# Active lanes\n\n## PACKAGES-ORCH\n\n- PACKAGES-DONE\n- PACKAGES-ACTIVE\n- PACKAGES-PARKED\n',
    '.project/plans/program/lanes/PACKAGES-DONE.md': 'STATUS: DONE — handed back\n',
  });
  const routes = [
    ['PACKAGES-ACTIVE', 'PACKAGES-ACTIVE', 'a'],
    ['PACKAGES-DONE', 'PACKAGES-ORCH', 'b'],
    ['PACKAGES-PARKED', 'PACKAGES-PARKED (fresh)', 'c'],
  ];
  const expectedDeliveries = [];
  for (const [lane, expected, key] of routes) {
    const heading = `### ${utcHeading(now)} UTC — ROLLING-VERIFIER-1208 → ${lane} — ASK — Please fix forward abcdef12345`;
    const row = 'packages/leaf/src/index.ts(1,14): TS2322 wrong assignment';
    await fs.writeFile(f.entryFile, `${heading}\n\n- ${lane}: fix forward: the rolling HEAD typecheck attributes an error.\n- ${row}\n\n<!-- rolling-verdict:${key.repeat(64)} -->\n`);
    await run(process.execPath, [writer, f.board, f.entryFile], { cwd: f.directory });
    const latest = (await fs.readFile(f.board, 'utf8')).split('\n### ')[1];
    expectedDeliveries.unshift(heading.replace(`→ ${lane} —`, `→ ${expected} (act) —`));
    assert.ok(latest.includes(row));
    assert.ok(latest.includes(lane), 'the originating lane is kept in the notice');
  }
  const delivered = [];
  const watcher = new AbortController();
  const names = [...new Set(routes.flatMap(([origin, expected]) => [origin, expected]))];
  await watchBoard(['--board', f.board, '--seen', path.join(f.directory, 'attribution-seen.jsonl'),
    '--wake-on-backlog', '--action-only', ...names.flatMap(name => ['--name', name])], {
    signal: AbortSignal.any([watcher.signal, t.signal]),
    onActions: headings => { delivered.push(...headings); watcher.abort(); },
  });
  assert.deepEqual(delivered, expectedDeliveries);
  await refused(f, 'Writer → PACKAGES-DONE — ASK — ordinary manual request', /PACKAGES-DONE.*ended/s);

  // The other type-check notices take the same route. A lane that never named its orchestrator is
  // routed by the lanes that report in the same folder.
  await seed(f.directory, {
    '.project/plans/program/lanes/PACKAGES-SILENT.md': 'STATUS: DONE — handed back\n',
    '.project/plans/program/lanes/PACKAGES-ACTIVE.md': 'IN PROGRESS\n',
  });
  for (const [sender, kind, subject, key] of [
    ['P03-COMMIT-CHECKS', 'URGENT', '2 new type error(s) at abcdef12345', 'd'],
    ['P03-COMMIT-CHECKS', 'URGENT', 'Your commit calls code that is not on v0.3: spare', 'e'],
    ['ROLLING-VERIFIER-1208', 'CLAIM', 'Rolling new diagnostics for apps/cli at abcdef12345', 'f'],
  ]) {
    await fs.writeFile(f.entryFile, `### ${utcHeading(now)} UTC — ${sender} → PACKAGES-SILENT — ${kind} — ${subject}\n\n- PACKAGES-SILENT: fix forward.\n\n<!-- rolling-verdict:${key.repeat(64)} -->\n`);
    await run(process.execPath, [writer, f.board, f.entryFile], { cwd: f.directory });
    const latest = (await fs.readFile(f.board, 'utf8')).split('\n### ')[1];
    assert.match(latest, / → PACKAGES-ORCH \(act\) — /u);
    assert.ok(latest.includes('PACKAGES-SILENT'));
  }
});

test('the first post after a UTC day boundary archives posts before the previous UTC day, once', async t => {
  const now = Date.now();
  const today = Math.floor(now / DAY) * DAY;
  const yesterday = new Date(today - DAY).toISOString().slice(0, 10);
  const post = (time, sender) => `### ${utcHeading(time)} UTC — ${sender} → LANE-A — CLAIM — status\nBody of ${sender}.\n`;
  const kept = post(now - 60_000, 'NOW') + post(today - DAY + 60_000, 'YESTERDAY');
  const stale = post(today - DAY - 60_000, 'BEFORE-YESTERDAY');
  // A post appended below the oldest ones is still selected by its own timestamp.
  const appended = post(now - 120_000, 'APPENDED');
  const { directory, board, entryFile } = await fixture(t, header + kept + stale + appended);
  await fs.writeFile(entryFile, post(now, 'Writer'));
  const entry = await fs.readFile(entryFile);
  await postBoardEntry(board, entryFile, { dailyRotation: true });
  const archive = path.join(directory, 'board-archive', `HANDOFF-before-${yesterday}.md`);
  assert.equal(await fs.readFile(archive, 'utf8'), stale);
  assert.deepEqual(await fs.readFile(board), Buffer.concat([Buffer.from(header), entry, Buffer.from(kept + appended)]));
  await postBoardEntry(board, entryFile, { dailyRotation: true });
  assert.deepEqual(await fs.readdir(path.join(directory, 'board-archive')), [path.basename(archive)]);
  assert.equal(await fs.readFile(archive, 'utf8'), stale);
  assert.deepEqual(await fs.readFile(board), Buffer.concat([Buffer.from(header), entry, entry, Buffer.from(kept + appended)]));
});

test('daily rotation is the default only for the canonical board of the posting checkout', async t => {
  const now = Date.now();
  const old = `### ${utcHeading(now - 3 * DAY)} UTC — OLD → LANE-A — CLAIM — status\nOld.\n`;
  const { directory, board, entryFile } = await fixture(t, header + old);
  await postBoardEntry(board, entryFile);
  assert.ok((await fs.readFile(board, 'utf8')).includes(old));
  const canonical = path.join(directory, '.project/plans/2026-10-26-implementation/BOARD.md');
  await seed(directory, { '.project/plans/2026-10-26-implementation/BOARD.md': header + old });
  await postBoardEntry(canonical, entryFile, { repo: directory });
  assert.ok(!(await fs.readFile(canonical, 'utf8')).includes(old));
});

test('screening stops at proven senders but follows unresolved actions into the rotation archive', async t => {
  const stamp = utcHeading(Date.now() - 60_000);
  const heading = sender => `### ${stamp} UTC — ${sender} → P03 ORCH — CLAIM — handoff\n\n`;
  const f = await fixture(t, header + heading('WRITER') + heading('LIVE') + '<!--\n' + heading('ARCHIVED') + '-->\n');
  const archive = path.join(f.directory, 'board-archive', `HANDOFF-before-${stamp.slice(0, 10)}.md`);
  await seed(f.directory, { [path.relative(f.directory, archive)]: heading('ARCHIVED') });
  const open = fs.open.bind(fs);
  let archiveReads = 0;
  t.mock.method(fs, 'open', (target, ...args) => {
    if (path.resolve(String(target)) === archive) archiveReads++;
    return open(target, ...args);
  });
  for (const recipient of ['LIVE', 'ARCHIVED']) {
    const entry = `### ${stamp} UTC — WRITER → ${recipient} (act) — ASK — refresh\nBody\n`;
    await fs.writeFile(f.entryFile, entry);
    await postBoardEntry(f.board, f.entryFile);
    assert.ok((await fs.readFile(f.board, 'utf8')).includes(entry));
    assert.equal(archiveReads, recipient === 'LIVE' ? 0 : 1);
  }
});

test('recovered senders fill a gap even when an older live heading precedes the lookback', async t => {
  const now = Date.now();
  const heading = (time, sender) => `### ${utcHeading(time)} UTC — ${sender} → P03 ORCH — CLAIM — handoff\n\n`;
  const old = now - 25 * 60 * 60_000;
  const f = await fixture(t, header + heading(now - 60_000, 'WRITER') + heading(old, 'OLD'));
  const recovered = 'board-archive/HANDOFF-recovered-2026-12-16T10-to-17T0754-p03.md';
  await seed(f.directory, { [recovered]: heading(now - 120_000, 'RECENT') + heading(old, 'EXPIRED') });
  assert.deepEqual(await liveBoardArchives(f.board, now - 72 * 60 * 60_000), [path.join(f.directory, recovered)]);
  assert.deepEqual(await liveBoardArchives(f.board, 0), [], 'partial recoveries cannot suppress rolling verdicts');
  const post = async name => {
    await fs.writeFile(f.entryFile, `### ${utcHeading(now)} UTC — WRITER → ${name} (act) — ASK — refresh\nBody\n`);
    await postBoardEntry(f.board, f.entryFile);
  };
  await post('RECENT');
  await assert.rejects(post('EXPIRED'), /EXPIRED.*24 hours/s);
});

test('a board that covers the live window screens (act) addressees without reading rotation archives', async t => {
  const now = Date.now();
  const heading = (time, sender) => `### ${utcHeading(time)} UTC — ${sender} → P03 ORCH — CLAIM — handoff\n\n`;
  const f = await fixture(t, header + heading(now - 60_000, 'GATE-LIVE') + heading(now - 25 * 60 * 60_000, 'GATE-OLD'));
  const archive = path.join(f.directory, 'board-archive', `HANDOFF-before-${new Date(now).toISOString().slice(0, 10)}.md`);
  await seed(f.directory, { [path.relative(f.directory, archive)]: heading(now - 26 * 60 * 60_000, 'ARCHIVED-OLD') });
  // An unreadable archive fails screening if it is read at all.
  await fs.chmod(archive, 0);
  await fs.writeFile(f.entryFile, `### ${utcHeading(now)} UTC — GATE-LIVE → GATE-LIVE (act) — ASK — refresh\nBody\n`);
  await run(process.execPath, [writer, f.board, f.entryFile], { cwd: f.directory });
  assert.ok((await fs.readFile(f.board, 'utf8')).includes('— ASK — refresh'));
});

test('screening reads only a prefix once the sender and action recipient are proven', async t => {
  const stamp = utcHeading(Date.now() - 60_000);
  const post = sender => `### ${stamp} UTC — ${sender} → P03 ORCH — CLAIM — handoff\n\n`;
  const history = post('PREFIX-WRITER') + post('PREFIX-READER') + post('PREFIX-OLDER') + 'historic body\n'.repeat(900_000);
  const { board, entryFile } = await fixture(t, history);
  const resolved = await fs.realpath(board);
  const entry = `### ${stamp} UTC — PREFIX-WRITER → PREFIX-READER (act) — ASK — refresh\nBody\n`;
  await fs.writeFile(entryFile, entry);
  const readFile = fs.readFile.bind(fs);
  const open = fs.open.bind(fs);
  let screened = 0;
  let locked = 0;
  const isBoard = target => path.resolve(String(target)) === resolved;
  t.mock.method(fs, 'readFile', async (target, ...args) => {
    const data = await readFile(target, ...args);
    if (isBoard(target)) screened += Buffer.byteLength(data);
    return data;
  });
  t.mock.method(fs, 'open', async (target, ...args) => {
    const file = await open(target, ...args);
    if (isBoard(target)) {
      const read = file.readFile.bind(file);
      const stream = file.createReadStream.bind(file);
      file.readFile = async (...options) => {
        const bytes = await read(...options);
        locked += bytes.length;
        return bytes;
      };
      file.createReadStream = options => {
        const reading = stream(options);
        reading.once('close', () => { screened += reading.bytesRead; });
        return reading;
      };
    }
    return file;
  });
  await postBoardEntry(board, entryFile);
  assert.equal(locked, Buffer.byteLength(history));
  assert.ok(screened > 0 && screened < locked, `Screening read ${screened} of ${locked} bytes`);
  assert.equal(await readFile(board, 'utf8'), entry + history);
});

test('a same-size rewrite outside the lock refuses the stale replacement', async t => {
  const { board, entryFile } = await fixture(t);
  const before = await fs.readFile(board);
  const outside = Buffer.from(before);
  outside[outside.indexOf(Buffer.from('Older'))] = 0x6f;
  const writeFile = fs.writeFile.bind(fs);
  t.mock.method(fs, 'writeFile', async (target, bytes, options) => {
    await writeFile(target, bytes, options);
    if (String(target).endsWith('.tmp')) await writeFile(board, outside);
  });
  await assert.rejects(postBoardEntry(board, entryFile), /changed outside the lock/);
  assert.deepEqual(await fs.readFile(board), outside);
});

test('rotation archives only existing posts: a new post with an old timestamp is still published on the board', async t => {
  const now = Date.now();
  const old = `### ${utcHeading(now - 3 * DAY)} UTC — OLD → LANE-A — CLAIM — status\nOld.\n`;
  const { directory, board, entryFile } = await fixture(t, header + old);
  const misdated = `### ${utcHeading(now - 2 * DAY)} UTC — Writer → LANE-A — CLAIM — late\nPosted now.\n`;
  await fs.writeFile(entryFile, misdated);
  await postBoardEntry(board, entryFile, { dailyRotation: true });
  assert.equal(await fs.readFile(board, 'utf8'), header + misdated);
  const [archive] = await fs.readdir(path.join(directory, 'board-archive'));
  assert.equal(await fs.readFile(path.join(directory, 'board-archive', archive), 'utf8'), old);
});

test('daily rotation recognizes the canonical board through a symlinked checkout path', async t => {
  const now = Date.now();
  const old = `### ${utcHeading(now - 3 * DAY)} UTC — OLD → LANE-A — CLAIM — status\nOld.\n`;
  const { directory, entryFile } = await fixture(t);
  const real = path.join(directory, 'real-checkout');
  const linked = path.join(directory, 'linked-checkout');
  await seed(real, { '.project/plans/2026-10-26-implementation/BOARD.md': header + old });
  await fs.symlink(real, linked);
  await postBoardEntry(path.join(linked, '.project/plans/2026-10-26-implementation/BOARD.md'), entryFile, { repo: linked });
  assert.ok(!(await fs.readFile(path.join(real, '.project/plans/2026-10-26-implementation/BOARD.md'), 'utf8')).includes(old));
});
