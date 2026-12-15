import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir, readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { CoreStore, defaultRoot, makeEvent, writeEvent } from './eventStore';
import type { SessionState, SourceConfig } from './types';

const source: SourceConfig = { id: 'code', name: 'Code', color: '#FF8800', adapter: 'claude-code', enabled: true };
const roots: string[] = [];

async function fixture(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'happier-external-source-'));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of roots.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('external source CoreStore', () => {
  it('persists source configuration and rejects invalid edits without replacing it', async () => {
    const dir = await fixture();
    const store = new CoreStore(dir);
    await store.saveSources([source]);
    expect(await new CoreStore(dir).loadSources()).toEqual([source]);
    await expect(store.saveSources([{ ...source, color: 'bad' }])).rejects.toThrow();
    expect(await store.loadSources()).toEqual([source]);
    await store.saveSources([]);
    expect(await store.loadSources()).toEqual([]);
  });

  it('isolates sources, rejects duplicate and old sequence events, and survives restart', async () => {
    const dir = await fixture();
    const store = new CoreStore(dir);
    const other = { ...source, id: 'other' };
    const first = makeEvent({ sourceId: 'code', sessionId: 'same', runId: 'r', sequence: 1, kind: 'started', occurredAt: 1 });
    await writeEvent(dir, first);
    await writeEvent(dir, makeEvent({ sourceId: 'other', sessionId: 'same', runId: 'r', sequence: 1, kind: 'started', occurredAt: 1 }));
    await store.consumeEvents([source, other]);
    await writeEvent(dir, makeEvent({ sourceId: 'code', sessionId: 'same', runId: 'r', sequence: 3, kind: 'completed', occurredAt: 3 }));
    await store.consumeEvents([source, other]);
    await writeEvent(dir, first);
    await writeEvent(dir, makeEvent({ sourceId: 'code', sessionId: 'same', runId: 'r', sequence: 2, kind: 'waiting', occurredAt: 2 }));
    const sessions = await new CoreStore(dir).consumeEvents([source, other]);
    expect(sessions).toHaveLength(2);
    expect(sessions.find((session) => session.sourceId === 'code')?.kind).toBe('completed');
    expect(sessions.find((session) => session.sourceId === 'other')?.kind).toBe('started');
  });

  it('preserves a new run terminal delivered before its start across restart', async () => {
    const dir = await fixture();
    const store = new CoreStore(dir);
    await writeEvent(dir, makeEvent({ sourceId: 'code', sessionId: 's', runId: 'old', sequence: 1, kind: 'started', occurredAt: 1 }));
    await store.consumeEvents([source]);
    await writeEvent(dir, makeEvent({ sourceId: 'code', sessionId: 's', runId: 'new', sequence: 2, kind: 'completed', occurredAt: 3 }));
    await store.consumeEvents([source]);
    await writeEvent(dir, makeEvent({ sourceId: 'code', sessionId: 's', runId: 'new', sequence: 1, kind: 'started', occurredAt: 2 }));
    const restored = new CoreStore(dir);
    await restored.consumeEvents([source]);
    expect(restored.sessions[0]?.runId).toBe('new');
    expect(restored.sessions[0]?.kind).toBe('completed');
    await writeEvent(dir, makeEvent({ sourceId: 'code', sessionId: 's', runId: 'old', sequence: 2, kind: 'failed', occurredAt: 4 }));
    await restored.consumeEvents([source]);
    expect(restored.sessions[0]?.kind).toBe('completed');
  });

  it('keeps invalid or disabled events from blocking valid events or deleting directories', async () => {
    const dir = await fixture();
    const store = new CoreStore(dir);
    await mkdir(path.join(dir, 'inbox', 'folder.json'), { recursive: true });
    await writeFile(path.join(dir, 'inbox', 'folder.json', 'keep'), 'keep');
    await writeFile(path.join(dir, 'inbox', 'bad.json'), 'oops');
    await writeFile(path.join(dir, 'inbox', 'large.json'), 'x'.repeat(65537));
    await writeEvent(dir, makeEvent({ sourceId: 'unknown', sessionId: 's', runId: 'r', sequence: 1, kind: 'started' }));
    await writeEvent(dir, makeEvent({ sourceId: 'code', sessionId: 's', runId: 'r', sequence: 1, kind: 'started' }));
    const states = await store.consumeEvents([source]);
    expect(states).toHaveLength(1);
    expect(await readFile(path.join(dir, 'inbox', 'folder.json', 'keep'), 'utf8')).toBe('keep');
    expect(store.rejectedEvents).toBeGreaterThanOrEqual(3);
  });

  it('normalizes legacy numeric and ISO snapshot dates and rejects dates outside JavaScript range', async () => {
    const dir = await fixture();
    await writeFile(
      path.join(dir, 'sessions.json'),
      JSON.stringify([{ sourceId: 'code', sessionId: 's', runId: 'r', sequence: 1, kind: 'started', updatedAt: '2026-01-01T00:00:00Z', retiredRuns: [], eventIds: [] }]),
    );
    const store = new CoreStore(dir);
    await store.consumeEvents([source]);
    expect(store.sessions[0]?.updatedAt).toBe(1767225600);
    expect(store.sessions[0]?.id).toBe('code\0s');

    const invalidDir = await fixture();
    expect(() => makeEvent({ sourceId: 'code', sessionId: 's', runId: 'r', sequence: 1, kind: 'started', occurredAt: 1e100 })).toThrow();
    await mkdir(path.join(invalidDir, 'inbox'));
    await writeFile(
      path.join(invalidDir, 'inbox', 'invalid-date.json'),
      JSON.stringify({ protocolVersion: 1, eventId: 'bad-date', sourceId: 'code', sessionId: 's', runId: 'r', sequence: 1, kind: 'started', occurredAt: 1e100 }),
    );
    const invalidStore = new CoreStore(invalidDir);
    expect(await invalidStore.consumeEvents([source])).toEqual([]);
    expect(invalidStore.rejectedEvents).toBe(1);
  });

  it('uses platform-specific default data roots', () => {
    expect(defaultRoot('win32', 'C:\\Users\\Demo', { APPDATA: 'C:\\Users\\Demo\\AppData\\Roaming' })).toBe(
      'C:\\Users\\Demo\\AppData\\Roaming\\SourcePet Desktop',
    );
    expect(defaultRoot('darwin', '/Users/demo', {})).toBe('/Users/demo/Library/Application Support/SourcePet Desktop');
  });

  it('retains pending events for temporarily disabled sources and rejects future snapshot versions untouched', async () => {
    const dir = await fixture();
    const store = new CoreStore(dir);
    await writeEvent(dir, makeEvent({ sourceId: source.id, sessionId: 's', runId: 'r', sequence: 2, kind: 'completed', occurredAt: 2 }));
    await store.consumeEvents([source]);
    await store.consumeEvents([{ ...source, enabled: false }]);
    await writeEvent(dir, makeEvent({ sourceId: source.id, sessionId: 's', runId: 'r', sequence: 1, kind: 'started', occurredAt: 1 }));
    const restored = new CoreStore(dir);
    await restored.consumeEvents([source]);
    expect(restored.sessions[0]?.kind).toBe('completed');

    const futureDir = await fixture();
    const file = path.join(futureDir, 'sessions.json');
    const raw = JSON.stringify({ version: 2, sessions: [], pending: [], future: 'retain' });
    await writeFile(file, raw);
    await writeEvent(futureDir, makeEvent({ sourceId: source.id, sessionId: 's', runId: 'r', sequence: 1, kind: 'started', occurredAt: 1 }));
    await expect(new CoreStore(futureDir).consumeEvents([source])).rejects.toThrow(/version/i);
    expect(await readFile(file, 'utf8')).toBe(raw);
    expect(await readdir(path.join(futureDir, 'inbox'))).toHaveLength(1);
  });

  it('persists terminal notification transitions across restart and acknowledges only observed entries', async () => {
    const dir = await fixture();
    const store = new CoreStore(dir);
    const event = (runId: string, sequence: number, kind: 'started' | 'completed', occurredAt: number) =>
      makeEvent({ sourceId: source.id, sessionId: 's', runId, sequence, kind, occurredAt });
    for (const entry of [event('r1', 1, 'started', 1), event('r1', 2, 'completed', 2), event('r2', 1, 'started', 3)]) {
      await writeEvent(dir, entry);
    }
    await store.consumeEvents([source]);
    const restored = new CoreStore(dir);
    await restored.consumeEvents([source]);
    expect(restored.notificationTransitions.map((session: SessionState) => [session.runId, session.kind])).toEqual([['r1', 'completed']]);
    const acknowledged = structuredClone(restored.notificationTransitions);
    for (const entry of [event('r2', 2, 'completed', 4), event('r3', 1, 'started', 5)]) {
      await writeEvent(dir, entry);
    }
    await restored.consumeEvents([source]);
    await restored.acknowledgeNotificationTransitions(acknowledged);
    const final = new CoreStore(dir);
    await final.consumeEvents([source]);
    expect(final.notificationTransitions.map((session) => session.runId)).toEqual(['r2']);
  });

  it('backpressures new inbox events when the bounded notification outbox is full', async () => {
    const dir = await fixture();
    const store = new CoreStore(dir, 1);
    const event = (runId: string, sequence: number, kind: 'started' | 'completed', occurredAt: number) =>
      makeEvent({ sourceId: source.id, sessionId: 's', runId, sequence, kind, occurredAt });
    for (const entry of [event('r1', 1, 'started', 1), event('r1', 2, 'completed', 2)]) {
      await writeEvent(dir, entry);
    }
    await store.consumeEvents([source]);
    for (const entry of [event('r2', 1, 'started', 3), event('r2', 2, 'completed', 4)]) {
      await writeEvent(dir, entry);
    }
    await expect(store.consumeEvents([source])).rejects.toThrow(/outbox/i);
    expect(store.sessions[0]?.runId).toBe('r1');
    expect(await readdir(path.join(dir, 'inbox'))).toHaveLength(2);
    await store.acknowledgeNotificationTransitions(store.notificationTransitions);
    await store.consumeEvents([source]);
    expect(store.sessions[0]?.runId).toBe('r2');
  });
});
