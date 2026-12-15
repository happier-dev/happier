import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
const testRoots: string[] = [];
afterEach(async () => { for (const root of testRoots.splice(0)) await rm(root, { recursive: true, force: true }); });
import path from 'node:path';
import os from 'node:os';
import { NotificationLedger, defaultNotifications, validateNotifications } from './notifications';
import type { Notice, NotificationPreferences } from './notifications';
import { defaultMonitoring, withManualEnd } from './monitoring';
import type { SessionState, SourceConfig } from './types';

const source: SourceConfig = { id: 'a', name: 'Source A', color: '#123456', adapter: 'test', enabled: true };
const session = (overrides: Partial<SessionState> = {}): SessionState => ({ id: 'a\0same', sourceId: 'a', sessionId: 'same', runId: 'r1', sequence: 1, updatedAt: 1000, kind: 'started', retiredRuns: [], eventIds: ['e1'], ...overrides });
const enabled: NotificationPreferences = { enabled: true, attention: true, terminal: true, showTitles: false };
const input = (sessions: SessionState[] = [], preferences = enabled) => ({ sources: [source], sessions, monitoring: defaultMonitoring(), preferences, nowSec: 1001 });
async function fixture(_t?: unknown) {
 const root = await mkdtemp(path.join(os.tmpdir(), 'sourcepet-notices-'));
 testRoots.push(root);
 const file = path.join(root, 'notices.json');
 const notices: Notice[] = [];
 const deliver = async (notice: Notice) => { notices.push(notice); return true; };
 return { root, file, ledger: new NotificationLedger(file), notices, deliver };
}

test('preferences default old empty settings and reject nonboolean values', () => {
 assert.deepEqual(defaultNotifications(), { enabled: false, attention: true, terminal: true, showTitles: false });
 assert.deepEqual(validateNotifications({}), defaultNotifications());
 assert.deepEqual(validateNotifications({ enabled: true, attention: false }), { enabled: true, attention: false, terminal: true, showTitles: false });
 for (const value of [undefined, null, [], true, 'true', { enabled: 1 }, { attention: 'false' }, { terminal: null }, { showTitles: undefined }, new Date()]) assert.throws(() => validateNotifications(value));
});

test('first observation and explicit baseline reserve current state without historical delivery', async t => {
 const f = await fixture(t);
 const completed = session({ kind: 'completed', sequence: 4 });
 assert.deepEqual(await f.ledger.observe(input([completed]), f.deliver), { attempted: 0, failed: 0, storageError: false });
 assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')), { version: 1, keys: ['["a","same","r1","completed"]'] });
 await f.ledger.observe(input([completed]), f.deliver);
 await f.ledger.observe({ ...input([session({ runId: 'r2', kind: 'failed' })]), baseline: true }, f.deliver);
 assert.deepEqual(f.notices, []);
});

test('terminal deduplication survives changed sequence, replay and process restart', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 const completed = session({ kind: 'completed', sequence: 4 });
 assert.deepEqual(await f.ledger.observe(input([completed]), async notice => {
  assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')).keys, ['["a","same","r1","completed"]']);
  return f.deliver(notice);
 }), { attempted: 1, failed: 0, storageError: false });
 await f.ledger.observe(input([session({ kind: 'completed', sequence: 99 })]), f.deliver);
 const restarted = new NotificationLedger(f.file);
 await restarted.observe(input([completed]), f.deliver);
 await restarted.observe({ ...input([completed]), transitions: [completed] }, f.deliver);
 assert.deepEqual(f.notices, [{ key: '["a","same","r1","completed"]', sourceId: 'a', sessionId: 'same', sessionKey: 'a\0same', runId: 'r1', kind: 'completed', sequence: 4, sourceName: 'Source A' }]);
});

test('waiting and derived unconfirmed use sequence keys and do not repeat on ticks', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 const waiting = session({ kind: 'waiting', sequence: 2 });
 await f.ledger.observe(input([waiting]), f.deliver);
 await f.ledger.observe(input([waiting]), f.deliver);
 await f.ledger.observe({ ...input([waiting]), nowSec: 1120 }, f.deliver);
 await f.ledger.observe({ ...input([waiting]), nowSec: 9900 }, f.deliver);
 await f.ledger.observe(input([session({ kind: 'waiting', sequence: 3, updatedAt: 9900 })]), f.deliver);
 assert.deepEqual(f.notices.map(n => n.key), ['["a","same","r1","waiting",2]', '["a","same","r1","unconfirmed",2]', '["a","same","r1","unconfirmed",3]']);
 assert.equal(waiting.kind, 'waiting');
});

test('concurrent observations reserve an event exactly once', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 let release!: () => void;
 const gate = new Promise<void>(resolve => { release = resolve; });
 const first = f.ledger.observe(input([session({ kind: 'failed' })]), async notice => { await gate; return f.deliver(notice); });
 const second = f.ledger.observe(input([session({ kind: 'failed' })]), f.deliver);
 release();
 assert.deepEqual(await Promise.all([first, second]), [{ attempted: 1, failed: 0, storageError: false }, { attempted: 0, failed: 0, storageError: false }]);
 assert.equal(f.notices.length, 1);
});

test('off to on and delivery mode changes baseline snapshots without replay', async t => {
 const f = await fixture(t);
 const off = { ...enabled, enabled: false };
 await f.ledger.observe(input([session({ kind: 'completed' })], off), f.deliver);
 await f.ledger.observe(input([session({ kind: 'failed', runId: 'r2' })], off), f.deliver);
 await assert.rejects(readFile(f.file), { code: 'ENOENT' });
 await f.ledger.observe(input([session({ kind: 'failed', runId: 'r2' })]), f.deliver);
 await f.ledger.observe(input([session({ kind: 'completed', runId: 'r3' })], { ...enabled, terminal: false }), f.deliver);
 await f.ledger.observe(input([session({ kind: 'completed', runId: 'r3' })]), f.deliver);
 assert.equal(f.notices.length, 0);
 await f.ledger.observe(input([session({ kind: 'cancelled', runId: 'r4' })]), f.deliver);
 assert.equal(f.notices[0].runId, 'r4');
});

test('mode filters reserve terminal and attention outcomes independently', async t => {
 const f = await fixture(t);
 const terminalOnly = { ...enabled, attention: false };
 await f.ledger.observe(input([], terminalOnly), f.deliver);
 await f.ledger.observe(input([session({ kind: 'waiting' }), session({ id: 'a\0done', sessionId: 'done', kind: 'failed' })], terminalOnly), f.deliver);
 assert.deepEqual(f.notices.map(n => n.kind), ['failed']);
});

test('disabled sources and matching manual runs are silent without affecting other sessions', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 const a = session({ kind: 'completed' });
 const b = session({ id: 'b\0same', sourceId: 'b', kind: 'waiting' });
 const c = session({ id: 'c\0same', sourceId: 'c', kind: 'failed' });
 const monitoring = withManualEnd(defaultMonitoring(), a, 1001);
 await f.ledger.observe({ ...input([a, b, c]), monitoring, sources: [source, { ...source, id: 'b', name: 'B' }, { ...source, id: 'c', enabled: false }] }, f.deliver);
 assert.deepEqual(f.notices.map(n => n.sourceId), ['b']);
 await f.ledger.observe({ ...input([session({ kind: 'completed', runId: 'r2' })]), monitoring }, f.deliver);
 assert.equal(f.notices[1].runId, 'r2');
});

test('directory failures derive local unconfirmed while retaining real terminal outcomes', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 const active = session();
 const terminal = session({ id: 'b\0same', sourceId: 'b', kind: 'completed' });
 await f.ledger.observe({ ...input([active, terminal]), sources: [source, { ...source, id: 'b' }], connections: { a: { directoryError: true }, b: { directoryError: true } } }, f.deliver);
 assert.deepEqual(f.notices.map(n => [n.sourceId, n.kind]), [['b', 'completed'], ['a', 'unconfirmed']]);
 assert.equal(active.kind, 'started');
 assert.equal(terminal.kind, 'completed');
});

test('accepted transitions retain fast terminal runs omitted by the latest snapshot', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 const completed = session({ kind: 'completed', sequence: 2 });
 const next = session({ runId: 'r2', kind: 'started', sequence: 1 });
 await f.ledger.observe({ ...input([next]), transitions: [completed, next] }, f.deliver);
 await f.ledger.observe({ ...input([next]), transitions: [completed, next] }, f.deliver);
 assert.deepEqual(f.notices.map(n => [n.runId, n.kind]), [['r1', 'completed']]);
});

test('false and throwing deliveries are counted without retries or source mutation', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 const failed = session({ kind: 'failed' });
 const completed = session({ id: 'a\0other', sessionId: 'other', kind: 'completed' });
 assert.deepEqual(await f.ledger.observe(input([failed, completed]), async notice => {
  if (notice.kind === 'failed') return false;
  throw new Error('desktop unavailable');
 }), { attempted: 2, failed: 2, storageError: false });
 await f.ledger.observe(input([failed, completed]), f.deliver);
 assert.deepEqual(f.notices, []);
 assert.equal(completed.kind, 'completed');
});

test('baseline and event write failures prevent delivery and retain retryable safe state', async t => {
 const f = await fixture(t);
 await mkdir(f.file);
 assert.deepEqual(await f.ledger.observe(input(), f.deliver), { attempted: 0, failed: 0, storageError: true });
 assert.deepEqual(await f.ledger.observe(input([session({ kind: 'completed' })]), f.deliver), { attempted: 0, failed: 0, storageError: true });
 assert.deepEqual(f.notices, []);
 const second = path.join(f.root, 'second.json');
 const ledger = new NotificationLedger(second);
 await ledger.observe(input(), f.deliver);
 await rm(second);
 await mkdir(second);
 assert.deepEqual(await ledger.observe(input([session({ kind: 'completed' })]), f.deliver), { attempted: 0, failed: 0, storageError: true });
 assert.deepEqual(f.notices, []);
});

test('unknown and corrupt journals fail closed without being overwritten', async t => {
 const f = await fixture(t);
 const contents = ['{bad', '{"version":2,"keys":[]}', '{"version":1,"keys":["bad"]}', '{"version":1,"keys":[],"title":"body"}', '{"version":1,"keys":["[\\"a\\",\\"same\\",\\"r1\\",\\"waiting\\"]"]}'];
 for (const content of contents) {
  await writeFile(f.file, content);
  const ledger = new NotificationLedger(f.file);
  assert.equal((await ledger.observe(input(), f.deliver)).storageError, true);
  assert.equal((await ledger.observe(input([session({ kind: 'completed' })]), f.deliver)).storageError, true);
  assert.equal(await readFile(f.file, 'utf8'), content);
 }
 assert.deepEqual(f.notices, []);
});

test('ledger limit never evicts history and blocks both baseline and new delivery on overflow', async t => {
 const f = await fixture(t);
 const ledger = new NotificationLedger(f.file, 1);
 await ledger.observe(input(), f.deliver);
 await ledger.observe(input([session({ kind: 'completed' })]), f.deliver);
 assert.equal((await ledger.observe(input([session({ kind: 'failed', runId: 'r2' })]), f.deliver)).storageError, true);
 assert.equal((await ledger.observe(input([session({ kind: 'completed', sequence: 99 })]), f.deliver)).attempted, 0);
 assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')).keys, ['["a","same","r1","completed"]']);
 assert.equal(f.notices.length, 1);
 const overflow = new NotificationLedger(path.join(f.root, 'overflow.json'), 1);
 assert.equal((await overflow.observe(input([session({ kind: 'completed' }), session({ id: 'a\0other', sessionId: 'other', kind: 'failed' })]), f.deliver)).storageError, true);
 assert.throws(() => new NotificationLedger(f.file, 0));
});

test('titles require explicit opt in and valid alias or metadata, and never enter the journal', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 const metadata = session({ kind: 'waiting', title: 'Explicit metadata' });
 await f.ledger.observe({ ...input([metadata]), aliases: { 'a\0same': 'Local alias' } }, f.deliver);
 assert.equal(Object.hasOwn(f.notices[0], 'title'), false);
 await f.ledger.observe({ ...input([session({ kind: 'completed', title: 'Explicit metadata' })], { ...enabled, showTitles: true }), aliases: { 'a\0same': '  Local alias  ' } }, f.deliver);
 assert.equal(f.notices[1].title, 'Local alias');
 await f.ledger.observe({ ...input([session({ kind: 'failed', runId: 'r2', title: 'Safe metadata' })], { ...enabled, showTitles: true }), aliases: { 'a\0same': 'Invalid\nAlias' } }, f.deliver);
 assert.equal(f.notices[2].title, 'Safe metadata');
 await f.ledger.observe(input([session({ kind: 'cancelled', runId: 'r3', title: 'secret\nbody' })], { ...enabled, showTitles: true }), f.deliver);
 assert.equal(Object.hasOwn(f.notices[3], 'title'), false);
 const journal = await readFile(f.file, 'utf8');
 for (const sensitive of ['Explicit', 'alias', 'metadata', 'secret', 'Source A']) assert.equal(journal.includes(sensitive), false);
 assert.deepEqual(Object.keys(JSON.parse(journal)), ['version', 'keys']);
});

test('a failed explicit baseline remains silent after storage recovers', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 await rm(f.file);
 await mkdir(f.file);
 const completed = session({ kind: 'completed' });
 assert.equal((await f.ledger.observe({ ...input([completed]), baseline: true }, f.deliver)).storageError, true);
 await rm(f.file, { recursive: true });
 assert.deepEqual(await f.ledger.observe(input([completed]), f.deliver), { attempted: 0, failed: 0, storageError: false });
 await f.ledger.observe(input([session({ kind: 'completed', runId: 'r2' })]), f.deliver);
 assert.deepEqual(f.notices.map(n => n.runId), ['r2']);
});

test('attention reservations survive restart and a new waiting sequence can alert', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 const waiting = session({ kind: 'waiting', sequence: 2 });
 await f.ledger.observe(input([waiting]), f.deliver);
 await f.ledger.observe({ ...input([waiting]), nowSec: 1120 }, f.deliver);
 const restarted = new NotificationLedger(f.file);
 await restarted.observe({ ...input([waiting]), nowSec: 1121 }, f.deliver);
 await restarted.observe({ ...input([waiting]), nowSec: 1122 }, f.deliver);
 await restarted.observe({ ...input([session({ kind: 'waiting', sequence: 3, updatedAt: 1122 })]), nowSec: 1123 }, f.deliver);
 assert.deepEqual(f.notices.map(n => n.key), ['["a","same","r1","waiting",2]', '["a","same","r1","unconfirmed",2]', '["a","same","r1","waiting",3]']);
});

test('a failed event reservation can recover without retrying previously delivered events', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 const completed = session({ kind: 'completed' });
 await f.ledger.observe(input([completed]), f.deliver);
 await rm(f.file);
 await mkdir(f.file);
 const next = session({ kind: 'failed', runId: 'r2' });
 assert.equal((await f.ledger.observe(input([next]), f.deliver)).storageError, true);
 await rm(f.file, { recursive: true });
 assert.deepEqual(await f.ledger.observe(input([completed, next]), f.deliver), { attempted: 1, failed: 0, storageError: false });
 assert.deepEqual(f.notices.map(n => n.runId), ['r1', 'r2']);
 assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')).keys, ['["a","same","r1","completed"]', '["a","same","r2","failed"]']);
});

test('baseline reserves intermediate terminal outbox entries so delayed ack cannot replay history', async t => {
 const f = await fixture(t);
 const completed = session({ kind: 'completed', sequence: 2 });
 const next = session({ runId: 'r2', kind: 'started' });
 const observation = { ...input([next]), transitions: [completed] };
 await f.ledger.observe({ ...observation, baseline: true }, f.deliver);
 await f.ledger.observe(observation, f.deliver);
 assert.deepEqual(f.notices, []);
 assert.deepEqual(JSON.parse(await readFile(f.file, 'utf8')).keys, ['["a","same","r1","completed"]']);
});

test('normal restart with an existing journal delivers unacknowledged terminal outbox after crash', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 const completed = session({ kind: 'completed', sequence: 2 });
 const next = session({ runId: 'r2', kind: 'started' });
 const observation = { ...input([next]), transitions: [completed] };
 const restarted = new NotificationLedger(f.file);
 assert.deepEqual(await restarted.observe(observation, f.deliver), { attempted: 1, failed: 0, storageError: false });
 await new NotificationLedger(f.file).observe(observation, f.deliver);
 assert.deepEqual(f.notices.map(n => [n.runId,n.kind]), [['r1','completed']]);
});

test('normal restart recovers terminal outbox even when it is also the latest session snapshot', async t => {
 const f = await fixture(t);
 await f.ledger.observe(input(), f.deliver);
 const completed = session({ kind: 'completed', sequence: 2 });
 await new NotificationLedger(f.file).observe({ ...input([completed]), transitions: [completed] }, f.deliver);
 assert.deepEqual(f.notices.map(n => n.kind), ['completed']);
});
