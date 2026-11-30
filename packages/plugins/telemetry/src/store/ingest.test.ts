import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits } from '@happier-dev/plugin-sdk/storage';
import { describe, expect, it } from 'vitest';
import { OTLP_HTTP_DEFAULT_MAXIMUM_REQUEST_BYTES } from '../otlp/types.js';
import { createCaptureIngest } from './ingest.js';
import { captureMigrations, createCaptureStore } from './capture.js';
import { createCaptureSqliteFixture } from '../testing/sqlite.js';

async function fixture() {
 const f = createCaptureSqliteFixture();
 for (const migration of captureMigrations) await migration.up(f.db);
 return { ...f, store: createCaptureStore(f.db, () => {}) };
}

describe('capture single in-flight writer', () => {
 it('commits three offers in two SQLite batches when the first commit is held', async () => {
  const f = await fixture(), held = f.holdNextCommit();
  const published: (readonly string[])[] = [];
  const store = createCaptureStore(f.db, partitions => { published.push(partitions); });
  const writer = createCaptureIngest(store.write);
  try {
   const row = { id: 'first', worktree: 'selected', kind: 'query' as const, source: 'wire' as const, at: 1 };
   expect(writer.offer([row])).toBe(true);
   await held.entered;
   const accepted = ['second', 'third'].map(id => writer.offer([{ ...row, id }]));
   const settled = writer.settled();
   held.release();
   await settled;
   expect((await store.list({ worktree: 'selected', kind: 'query', limit: 10 })).map(row => row.id).sort())
    .toEqual(['first', 'second', 'third']);
   expect(accepted).toEqual([true, true]);
   expect(writer.coverage()).toEqual({ lostObservations: 0, reason: null });
   expect(published).toEqual([['selected'], ['selected']]);
  } finally { held.release(); await writer.settled(); f.close(); }
 });
 it('keeps offers after a queued Clear on its far side without clearing the neighboring Worktree', async () => {
  const f = await fixture(), held = f.holdNextCommit();
  const writer = createCaptureIngest(f.store.write);
  const row = { id: 'before', worktree: 'selected', kind: 'query' as const, source: 'wire' as const, at: 1 };
  try {
   writer.offer([row]);
   await held.entered;
   writer.offer([{ ...row, id: 'earlier-batch' }, { ...row, id: 'neighbor', worktree: 'neighbor' }]);
   const clearing = writer.exclusive(() => f.store.clear('selected'));
   expect(writer.offer([{ ...row, id: 'after' }])).toBe(true);
   held.release();
   await clearing;
   await writer.settled();
   expect((await f.store.list({ worktree: 'neighbor', kind: 'query', limit: 10 })).map(row => row.id)).toEqual(['neighbor']);
   expect(writer.coverage('selected')).toEqual({ lostObservations: 0, reason: null });
   expect((await f.store.list({ worktree: 'selected', kind: 'query', limit: 10 })).map(row => row.id)).toEqual(['after']);
  } finally { held.release(); await writer.settled(); f.close(); }
 });
 it('retains observations past the SQL row limit and reports overflow at the Capture payload budget', async () => {
  const f = await fixture(), held = f.holdNextCommit();
  const changes: (readonly string[])[] = [];
  const writer = createCaptureIngest(f.store.write, partitions => { changes.push(partitions); });
  const row = { id: 'first', worktree: 'selected', kind: 'query' as const, source: 'wire' as const, at: 1 };
  try {
   writer.offer([row]);
   await held.entered;
   const compact = Array.from({ length: limits.maximumAffectedRows + 1 }, (_, index) => ({ ...row, id: `buffered-${index}` }));
   expect(writer.offer(compact)).toBe(true);
   const bytes = (event: object) => Buffer.byteLength(JSON.stringify(event));
   const last = { ...row, id: 'last-buffered', detail: '' };
   const filler = { ...row, id: 'repeated', detail: 'x'.repeat(8_192) };
   const remaining = OTLP_HTTP_DEFAULT_MAXIMUM_REQUEST_BYTES - compact.reduce((sum, event) => sum + bytes(event), 0) - bytes(last);
   const fillerCount = Math.floor(remaining / bytes(filler));
   expect(writer.offer(Array.from({ length: fillerCount }, () => filler))).toBe(true);
   expect(writer.offer([{ ...last, detail: 'x'.repeat(remaining % bytes(filler)) }])).toBe(true);
   const clearing = writer.exclusive(() => f.store.clear('neighbor'));
   expect(writer.offer([{ ...row, id: 'overflow', worktree: 'neighbor' }])).toBe(false);
   held.release();
   await clearing;
   await writer.settled();
   expect(writer.coverage('selected')).toEqual({ lostObservations: 0, reason: null });
   expect(writer.coverage('neighbor')).toEqual({ lostObservations: 1, reason: 'next_batch_overflow' });
   expect(changes).toEqual([['neighbor']]);
   expect(await f.store.list({ worktree: 'selected', kind: 'query', limit: 1_010 })).toHaveLength(compact.length + 3);
   expect(await f.store.detail('selected', 'last-buffered')).not.toBeNull();
   expect(await f.store.detail('neighbor', 'coverage')).toEqual({ lostObservations: 1, reason: 'next_batch_overflow' });
   expect(await f.store.list({ worktree: 'neighbor', kind: 'query', limit: 10 })).toEqual([]);
  } finally { held.release(); await writer.settled(); f.close(); }
 });
 it('persists loss snapshots on the next successful batch without forgetting newer loss during its commit', async () => {
  const f = createCaptureSqliteFixture();
  try {
   for (const migration of captureMigrations) await migration.up(f.db);
   const store = createCaptureStore(f.db, () => {});
   const writer = createCaptureIngest(store.write);
   const row = { id: 'first', worktree: 'admitted', kind: 'query' as const, source: 'wire' as const, at: 1 };
   const first = f.holdNextCommit();
   writer.offer([row]); await first.entered;
   writer.recordLoss('a', 'unknown_message');
   writer.recordLoss('b', 'unsupported_statement');
   first.release(); await writer.settled();
   expect(await store.detail('a', 'coverage')).toBeNull();
   const second = f.holdNextCommit();
   writer.offer([{ ...row, id: 'second' }]); await second.entered;
   writer.recordLoss('a', 'unknown_message');
   second.release(); await writer.settled();
   expect(await store.detail('a', 'coverage')).toEqual({ lostObservations: 1, reason: 'unknown_message' });
   expect(await store.detail('b', 'coverage')).toEqual({ lostObservations: 1, reason: 'unsupported_statement' });
   writer.offer([{ ...row, id: 'third' }]); await writer.settled();
   expect(await store.detail('a', 'coverage')).toEqual({ lostObservations: 2, reason: 'unknown_message' });
   expect(await store.list({ worktree: 'a', kind: 'coverage', limit: 10 })).toEqual([expect.objectContaining({ id: 'coverage', source: 'capture' })]);
   expect(await store.detail('admitted', 'coverage')).toBeNull();
  } finally { f.close(); }
 });
 it('acknowledges only cleared loss and keeps new loss arriving during the SQLite clear', async () => {
  const f = createCaptureSqliteFixture();
  try {
   for (const migration of captureMigrations) await migration.up(f.db);
   const store = createCaptureStore(f.db, () => {}), writer = createCaptureIngest(store.write);
   const row = { id: 'first', worktree: 'admitted', kind: 'query' as const, source: 'wire' as const, at: 1 };
   writer.recordLoss('a', 'unknown_message');
   await writer.exclusive(async () => { const previous = writer.coverage('a').lostObservations; await store.clear('a'); writer.clearCoverage('a', previous); });
   writer.offer([row]); await writer.settled();
   expect(await store.detail('a', 'coverage')).toBeNull();
   expect(writer.coverage('a')).toEqual({ lostObservations: 0, reason: null });
   writer.recordLoss('a', 'unknown_message', 2); writer.recordLoss('b', 'unknown_message');
   writer.offer([{ ...row, id: 'second' }]); await writer.settled();
   const held = f.holdNextCommit();
   const clearing = writer.exclusive(async () => { const previous = writer.coverage('a').lostObservations; await store.clear('a'); writer.clearCoverage('a', previous); });
   await held.entered;
   writer.recordLoss('a', 'unknown_message');
   held.release(); await clearing; await writer.settled();
   expect(writer.coverage('a')).toEqual({ lostObservations: 1, reason: 'unknown_message' });
   expect(writer.coverage()).toEqual({ lostObservations: 2, reason: 'unknown_message' });
   writer.offer([{ ...row, id: 'third' }]); await writer.settled();
   expect(await store.detail('a', 'coverage')).toEqual({ lostObservations: 1, reason: 'unknown_message' });
   expect(await store.detail('b', 'coverage')).toEqual({ lostObservations: 1, reason: 'unknown_message' });
  } finally { f.close(); }
 });
 it('reports a typed failed SQLite batch and retains the next batch on a different partition', async () => {
  const f = await fixture(), writer = createCaptureIngest(f.store.write);
  const row = { id: 'failed', worktree: 'local', kind: 'query', source: 'wire', at: 1 } as const;
  try {
   await f.db.execute(`
    CREATE TEMP TRIGGER refuse_capture_write BEFORE INSERT ON captureSummaries
    WHEN NEW.id = 'failed' BEGIN SELECT RAISE(ABORT, 'capture write refused'); END
   `);
   expect(await writer.exclusive(() => writer.write([row]))).toEqual({ accepted: false, code: 'ERR_SQLITE_ERROR' });
   expect(writer.coverage('local')).toEqual({ lostObservations: 1, reason: 'ERR_SQLITE_ERROR' });
   expect(writer.offer([{ ...row, id: 'recovered', worktree: 'environment:healthy' }])).toBe(true);
   await writer.settled();
   expect(await f.store.list({ worktree: 'environment:healthy', kind: 'query', limit: 10 }))
    .toEqual([expect.objectContaining({ id: 'recovered' })]);
   expect(writer.coverage('environment:healthy')).toEqual({ lostObservations: 0, reason: null });
   expect(await f.store.detail('local', 'coverage')).toEqual({ lostObservations: 1, reason: 'ERR_SQLITE_ERROR' });
  } finally { await writer.settled(); f.close(); }
 });
});
