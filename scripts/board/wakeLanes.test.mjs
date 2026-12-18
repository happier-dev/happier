// @happier-test-preparation source
import assert from 'node:assert/strict';
import test from 'node:test';
import { deliverWake, parseRoster, serve, scheduleHeartbeat } from './wakeLanes.mjs';
import fs from 'node:fs/promises';
import { watch } from 'node:fs';
import { once } from 'node:events';
import path from 'node:path';
import { tmpdir } from 'node:os';

const eligible = { ioMode: 'request_response', runClass: 'long_lived', permissionMode: 'yolo' };

test('busy lanes keep the whole batch until idle and send an accepted wake only once', async () => {
  const turns = [true, false, true];
  const sent = [];
  const run = async (op, id, ...args) => {
    assert.equal(id, 'run_parent');
    if (op === 'get') return { run: { ...eligible, runId: id, status: 'running', turnInFlight: turns.shift() } };
    assert.equal(op, 'send');
    sent.push(args);
    return { sent: true };
  };
  const pending = new Set(['first heading', 'second heading', 'Run run_child finished with failed']);
  const wake = () => deliverWake({ run, runId: 'run_parent', pending });
  assert.equal(await wake(), 'busy');
  assert.deepEqual(sent, []);
  assert.equal(await wake(), 'sent');
  assert.deepEqual(sent, [[[...pending].join('\n')]]);
  assert.deepEqual(turns, []);
});

test('only idle work in progress gets a heartbeat and a missed activity observation does not resend', async () => {
  const calls = [];
  const run = async (op, runId, ...args) => {
    calls.push([op, ...args]);
    return op === 'get' ? { run: { ...eligible, runId, status: 'running', turnInFlight: false } } : { sent: true };
  };
  const input = { run, runId: 'run_parent', pending: new Set() };
  assert.equal(await deliverWake(input), 'quiet');
  assert.deepEqual(calls, []);
  assert.equal(await deliverWake({ ...input, liveness: true }), 'unconfirmed');
  assert.deepEqual(calls.map(c => c[0]), ['get', 'send', 'get']);
  assert.match(calls[1][1], /liveness/i);
});

test('missing activity or a terminal run cannot authorize a send', async () => {
  for (const state of [{ status: 'running' }, { status: 'succeeded', turnInFlight: false }, { status: 'running', turnInFlight: false, permissionMode: 'default' }]) {
    const run = async (op, runId) => {
      assert.equal(op, 'get');
      return { run: { ...eligible, runId, ...state } };
    };
    assert.equal(await deliverWake({ run, runId: 'r', pending: new Set(['act']) }), 'unavailable');
  }
});

test('a failed activity check after acceptance cannot make the delivery retryable', async () => {
  let reads = 0;
  const run = async (op, runId) => {
    if (op === 'send') return { sent: true };
    if (reads++ > 0) throw new Error('transport disconnected after acceptance');
    return { run: { ...eligible, runId, status: 'running', turnInFlight: false } };
  };
  assert.equal(await deliverWake({ run, runId: 'r', pending: new Set(['act']) }), 'unconfirmed');
});

const parent = 'run_11111111-2222-3333-4444-555555555555';
const child = 'run_22222222-2222-3333-4444-555555555555';

test('only explicit live rows select targets and abbreviated IDs cannot route a wake', () => {
  const row = `| Lane A | ${parent} | wip | ${child} | reports |`;
  assert.deepEqual(parseRoster(`## Live lanes (owned)\n${row}\n- archived | ${child} | done | text\n## History\n${row}`),
    [{ lane: 'Lane A', runId: parent, wip: true, children: [child], reports: 'reports' }]);
  assert.deepEqual(parseRoster('## Live lanes\n- Lane A | run_11111111 | idle |'), []);
  assert.throws(() => parseRoster(`## Live lanes\n${row}\n${row}`), /duplicate/i);
});

test('the existing P03 ledger binds prose sessions and unique living hosted runs', () => {
  const ledger = [
    '## Live lanes (P03-hosted, rebuilt 2026-12-15)',
    '- PERF-ADJUDICATOR-1216 | run_11111111 (Sol high, replaces run_44444444) | wip, restarted | retained work',
    '- DONE-LANE | run_22222222 | done, stopped | archived work',
    '- AMBIGUOUS-LANE | run_33333333 | idle | retained work',
    '## History',
    '- RETIRED — Happier session cmxql78012qxlm2spsflhxcou',
    '## Live lanes',
    '- FIXER-3 CONTROLLER-OVERHEAD-1216 — Happier session cmxqeilcqeezvm23ymi5u14wd (Codex), started 17:25Z',
    '- MTLS-0.3-1216 — existing Happier session cmxojg4l1gpb1m2oo3lg4czkt (Codex), assigned 17:52Z',
    '- PQ-HANDOVER PARKED AGAIN | PQ-LEAD | stopped run_44444444',
  ].join('\n');
  const id = 'run_33333333-2222-3333-4444-555555555555';
  const collision = 'run_33333333-2222-3333-4444-666666666666';
  assert.deepEqual(parseRoster(ledger, [parent, child, id, collision]), [
    { lane: 'PERF-ADJUDICATOR-1216', runId: parent, wip: true, children: [], reports: '' },
    { lane: 'FIXER-3 CONTROLLER-OVERHEAD-1216', sessionId: 'cmxqeilcqeezvm23ymi5u14wd', wip: false, children: [], reports: '' },
    { lane: 'MTLS-0.3-1216', sessionId: 'cmxojg4l1gpb1m2oo3lg4czkt', wip: false, children: [], reports: '' },
  ]);
});

test('hosted run tables in an orchestrator roster require a current signed Run and infer no liveness', () => {
  const active = 'run_33333333-2222-3333-4444-555555555555';
  const ledger = [
    '## ORCH-RUNTIME-hosted runs (started after handover)',
    '| Lane | Run | Model | Brief |',
    `| Own lane | ${parent} | Sol high | BRIEF.md |`,
    '## Active lanes (launched by P03; ended ones replaced above)',
    '| Lane | Run | Brief / report |',
    `| Previous handle | ${child} | OLDER.md |`,
    `| Shared lane | ${active} | OTHER.md |`,
    '## Current frontier',
    `| Work mentioned elsewhere | ${child} | OLDER.md |`,
  ].join('\n');
  assert.deepEqual(parseRoster(ledger, [parent, active]), [
    { lane: 'Own lane', runId: parent, wip: false, children: [], reports: '' },
    { lane: 'Shared lane', runId: active, wip: false, children: [], reports: '' },
  ]);
});

test('one watcher batches only directed actions and waits for settled sub-run failure across both CLI timeout shapes',
  { skip: process.platform === 'win32', timeout: 30000 }, async t => {
    const root = await fs.mkdtemp(path.join(tmpdir(), 'wake-lanes-'));
    const file = name => path.join(root, name);
    const roster = file('ledger.md');
    const board = file('board.md');
    const cli = file('happier');
    const controller = new AbortController();
    const events = watch(root);
    let task;
    t.after(async () => {
      controller.abort();
      events.close();
      await task;
      await fs.rm(root, { recursive: true, force: true });
    });
    async function changed(name) {
      for (;;) {
        const [, target] = await once(events, 'change');
        if (target === name) return;
      }
    }
    const header = '### 2026-12-18 07:10 UTC — Sender → ';
    const first = header + 'Lane A (act) — ASK — first';
    const second = header + 'Other (info), Lane A (act) — CLAIM — second';
    await fs.writeFile(board, [first, second, header + 'Lane A (info) — URGENT — copy',
      header + 'Lane A — ASK — untagged', header + 'ALL leads — RULING — broadcast'].join('\n') + '\n');
    await fs.writeFile(file(parent + '.seen.jsonl'), '{"baseline":true}\n');
    await fs.writeFile(roster, `## Live lanes\n- Lane A | ${parent} | idle |\n`);
    await fs.writeFile(cli, `#!/usr/bin/env node
const fs = require('node:fs');
const file = name => require('node:path').join(__dirname, name);
const [, , session, command, op, sessionId, runId, ...args] = process.argv;
if (session !== 'session' || command !== 'run' || sessionId !== 'host' || args.pop() !== '--json') process.exit(1);
let data = { sessionId, runId };
if (op === 'send') {
  if (args.length !== 1 || runId !== '${parent}') process.exit(2);
  fs.appendFileSync(file('sent'), JSON.stringify(args[0]) + '\\n');
  fs.writeFileSync(file('active'), '');
  data.sent = true;
} else if (op === 'get') {
  const active = fs.existsSync(file('active'));
  data.run = { ...${JSON.stringify(eligible)}, runId, status: 'running', turnInFlight: active };
  if (active) {
    fs.unlinkSync(file('active'));
    fs.writeFileSync(file(fs.existsSync(file('waited')) ? 'second' : 'first'), '');
  }
} else if (op === 'wait') {
  if (runId !== '${child}' || args.join() !== '--timeout,3600') process.exit(3);
  const observations = fs.existsSync(file('waited')) ? Number(fs.readFileSync(file('waited'), 'utf8')) : 0;
  data.status = ['running', 'succeeded', 'failed'][observations];
  if (observations === 1) data.disposition = 'observation_timeout';
  fs.writeFileSync(file('waited'), String(observations + 1));
}
console.log(JSON.stringify({ok:true, kind:'session_run_' + op, data}));
`, { mode: 0o700 });
    const firstWake = changed('first');
    task = serve({ roster, board, stateDir: root, host: 'host', cli, heartbeat: 2100000, signal: controller.signal });
    await Promise.race([firstWake, task]);
    const secondWake = changed('second');
    await fs.writeFile(file('new'), `## Live lanes\n- Lane A | ${parent} | idle | ${child}\n`);
    await fs.rename(file('new'), roster);
    await Promise.race([secondWake, task]);
    assert.deepEqual((await fs.readFile(file('sent'), 'utf8')).trim().split('\n').map(line => JSON.parse(line)),
      [first + '\n' + second, 'Run ' + child + ' finished with failed']);
  });

test('one heartbeat follows the next actual lane deadline even when a lane joins late', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1 });
  const calls = [];
  const lanes = new Map();
  const arm = scheduleHeartbeat(lanes);
  const add = id => {
    const due = Date.now() + 2100000;
    lanes.set(id, { due: () => due, flush() { calls.push(id); lanes.delete(id); } });
    arm();
  };
  add('first');
  t.mock.timers.tick(600000);
  add('second');
  t.mock.timers.tick(1500000);
  assert.deepEqual(calls, ['first']);
  t.mock.timers.tick(600000);
  assert.deepEqual(calls, ['first', 'second']);
});
