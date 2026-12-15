import { test } from 'vitest';
import assert from 'node:assert/strict';

import { bridgeInvocation, createOpenCodeV1Hooks, createOpenCodeV2LocationFilter, createOpenCodeV2Mapper } from './opencodePlugins';

test('v1 isolates sessions, sequences runs, and never forwards text', async () => {
  const events: unknown[] = [];
  const hooks = createOpenCodeV1Hooks((event) => { events.push(event); });
  await hooks['chat.message']({ sessionID: 'a' }, { message: { text: 'private' } });
  await hooks['chat.message']({ sessionID: 'b' });
  await hooks.event({ event: { type: 'permission.asked', properties: { sessionID: 'a' } } });
  await hooks.event({ event: { type: 'permission.replied', properties: { sessionID: 'a' } } });
  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'a' } } });
  const typed = events as Array<{ sessionId: string; runId: string; sequence: number; kind: string }>;
  assert.deepEqual(typed.filter((event) => event.sessionId === 'a').map((event) => event.kind), ['started', 'waiting', 'resumed', 'completed']);
  assert.deepEqual(typed.filter((event) => event.sessionId === 'a').map((event) => event.sequence), [1, 2, 3, 4]);
  assert.equal(typed.filter((event) => event.sessionId === 'b').length, 1);
  assert.ok(!JSON.stringify(events).includes('private'));
  const oldRun = typed[0]?.runId;
  await hooks['chat.message']({ sessionID: 'a' });
  assert.notEqual(typed.at(-1)?.runId, oldRun);
});

test('v1 does not invent completion for an unknown idle session and distinguishes abort', async () => {
  const events: unknown[] = [];
  const hooks = createOpenCodeV1Hooks((event) => { events.push(event); });
  await hooks.event({ event: { type: 'session.idle', properties: { sessionID: 'unknown' } } });
  assert.equal(events.length, 0);
  await hooks['chat.message']({ sessionID: 'a' });
  await hooks.event({ event: { type: 'session.error', properties: { sessionID: 'a', error: { name: 'MessageAbortedError' } } } });
  assert.equal((events.at(-1) as { kind: string }).kind, 'cancelled');
});

test('v1 resumes only after every permission request is replied', async () => {
  const events: Array<{ kind: string; sequence: number }> = [];
  const hooks = createOpenCodeV1Hooks((event) => { events.push(event); });
  const permission = (type: string, properties: Record<string, unknown>) => hooks.event({
    event: { type, properties: { sessionID: 'a', ...properties } },
  });
  await hooks['chat.message']({ sessionID: 'a' });
  await permission('permission.asked', { id: 'p1' });
  await permission('permission.asked', { id: 'p2' });
  await permission('permission.replied', { requestID: 'unknown' });
  await permission('permission.replied', { requestID: 'p1' });
  await permission('permission.replied', { requestID: 'p1' });
  assert.deepEqual(events.map((event) => event.kind), ['started', 'waiting', 'waiting']);
  await permission('permission.replied', { requestID: 'p2' });
  assert.deepEqual(events.map((event) => event.kind), ['started', 'waiting', 'waiting', 'resumed']);
  assert.deepEqual(events.map((event) => event.sequence), [1, 2, 3, 4]);
});

test('v1 bridge invocation keeps packaged prefix args separate', () => {
  const event = { sessionId: 's', runId: 'r', sequence: 1, kind: 'started' as const };
  const path = process.platform === 'win32' ? 'C:\\Apps\\SourcePet Desktop.exe' : '/Apps/SourcePet Desktop';
  const invocation = bridgeInvocation({ bridge: path, bridgeArgs: ['--bridge'], source: 'opencode', root: '/state' }, event);
  assert.equal(invocation.file, path);
  assert.deepEqual(invocation.args.slice(0, 4), ['--bridge', 'emit', '--source', 'opencode']);
});

test('v2 execution lifecycle isolates two sessions and ignores standalone shells', async () => {
  const sent: Array<{ sessionId: string; runId: string; sequence: number; kind: string }> = [];
  const handle = createOpenCodeV2Mapper((event) => { sent.push(event); });
  const event = (type: string, sessionID: string, id: string) => ({ type, id, data: { sessionID, text: 'DO_NOT_FORWARD' } });
  await handle(event('session.created', 'a', 'created'));
  await handle(event('session.shell.started', 'a', 'shell'));
  await handle(event('session.execution.started', 'a', 'run-a'));
  await handle(event('session.execution.started', 'b', 'run-b'));
  await handle({ type: 'permission.asked', id: 'ask', data: { sessionID: 'a', id: 'p1' } });
  await handle({ type: 'permission.replied', id: 'reply', data: { sessionID: 'a', requestID: 'p1' } });
  await handle(event('session.execution.succeeded', 'a', 'end-a'));
  await handle(event('session.execution.failed', 'b', 'end-b'));
  assert.deepEqual(sent.filter((entry) => entry.sessionId === 'a').map((entry) => entry.kind), ['started', 'waiting', 'resumed', 'completed']);
  assert.deepEqual(sent.filter((entry) => entry.sessionId === 'a').map((entry) => entry.sequence), [1, 2, 3, 4]);
  assert.equal(sent.at(-1)?.kind, 'failed');
  assert.notEqual(sent[0]?.runId, sent[1]?.runId);
  assert.ok(!JSON.stringify(sent).includes('DO_NOT_FORWARD'));
});

test('v2 duplicate event IDs do not restart or finish another run', async () => {
  const sent: Array<{ kind: string; sequence: number }> = [];
  const handle = createOpenCodeV2Mapper((event) => { sent.push(event); });
  const event = (type: string, id: string) => ({ type, id, data: { sessionID: 'a' } });
  await handle(event('session.execution.succeeded', 'unknown'));
  await handle(event('session.execution.started', 'r1'));
  await handle(event('session.execution.started', 'r1'));
  await handle(event('session.execution.interrupted', 'stop'));
  await handle(event('session.execution.interrupted', 'stop'));
  await handle(event('session.execution.started', 'r2'));
  assert.deepEqual(sent.map((entry) => entry.kind), ['started', 'cancelled', 'started']);
  assert.equal(sent.at(-1)?.sequence, 1);
});

test('v2 location filter resolves session metadata once and rejects other locations', async () => {
  let calls = 0;
  const filter = createOpenCodeV2LocationFilter('/tmp/sourcepet-project', async () => {
    calls += 1;
    return { data: { location: { directory: '/tmp/sourcepet-project' } } };
  });
  assert.equal(await filter({ type: 'session.execution.started', id: 'r', data: { sessionID: 'a' } }), true);
  assert.equal(await filter({ type: 'session.execution.failed', id: 'f', data: { sessionID: 'a' } }), true);
  assert.equal(calls, 1);
  assert.equal(await filter({
    type: 'session.execution.started',
    id: 'rb',
    data: { sessionID: 'b' },
    location: { directory: '/tmp/other-project' },
  }), false);
});
