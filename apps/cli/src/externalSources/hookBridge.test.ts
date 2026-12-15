import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, mkdir, writeFile, utimes, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { decodeHookMetadata, handleHook, runBridge } from './hookBridge';

const testRoots: string[] = [];
afterEach(async () => {
  for (const root of testRoots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'sourcepet-hook-bridge-'));
  testRoots.push(root);
  return root;
}
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');

test('metadata decoding preserves allowlisted fields and rejects body, malformed encoding and invalid types', () => {
  const data = { session_id: 'own-session', hook_event_name: 'UserPromptSubmit', turn_id: 'turn', agent_id: null };
  assert.deepEqual(JSON.parse(decodeHookMetadata(encode(data)).toString()), data);
  for (const invalid of [
    { ...data, prompt: 'must-not-pass' },
    { ...data, agent_id: { nested: 'subagent' } },
    { ...data, session_id: 123 },
    { ...data, session_id: 'x'.repeat(1025) },
    { ...data, hook_event_name: null },
  ]) {
    assert.throws(() => decodeHookMetadata(encode(invalid)));
  }
  for (const invalid of ['', 'not-base64!', 'x'.repeat(8193), Buffer.from('not json').toString('base64')]) {
    assert.throws(() => decodeHookMetadata(invalid));
  }
});

test('bridge metadata argument takes priority over empty GUI stdin and never persists payload body', async () => {
  const root = await fixture();
  const metadata = encode({ session_id: 'own-session', hook_event_name: 'UserPromptSubmit' });
  await runBridge(['hook', '--source', 'code', '--root', root, '--hook-metadata', metadata], Buffer.alloc(0));
  const files = await readdir(path.join(root, 'inbox'));
  assert.equal(files.length, 1);
  assert.equal(JSON.parse(await readFile(path.join(root, 'inbox', files[0]!), 'utf8')).kind, 'started');
  await assert.rejects(
    runBridge(
      ['hook', '--source', 'code', '--root', root, '--hook-metadata', encode({ session_id: 'own-session', hook_event_name: 'Stop', tool_input: { secret: 'no' } })],
      Buffer.alloc(0),
    ),
  );
});

test('concurrent hook processes share one run and preserve sequence ordering', async () => {
  const root = await fixture();
  await mkdir(path.join(root, 'bridge.lock'));
  await writeFile(path.join(root, 'bridge.lock', 'owner.json'), JSON.stringify({ pid: 2147483647, token: 'dead-test' }));
  const call = (event: string) => runBridge(
    ['hook', '--root', root, '--source', 'code'],
    Buffer.from(JSON.stringify({ session_id: 'concurrent-test', hook_event_name: event, prompt: 'do-not-persist' })),
  );
  await call('UserPromptSubmit');
  await Promise.all(Array.from({ length: 16 }, () => call('PostToolUse')));
  await call('Stop');
  const events = await Promise.all((await readdir(path.join(root, 'inbox'))).map(async (file) => (
    JSON.parse(await readFile(path.join(root, 'inbox', file), 'utf8'))
  )));
  assert.equal(new Set(events.map((event) => event.runId)).size, 1);
  assert.deepEqual(events.map((event) => event.sequence).sort((a, b) => a - b), Array.from({ length: 18 }, (_, i) => i + 1));
});

test('stale leases are reclaimed while fresh leases block duplicate publication', async () => {
  const root = await fixture();
  const lockPath = path.join(root, 'bridge-lease.lock');
  await mkdir(lockPath);
  const stale = new Date(Date.now() - 20_000);
  await utimes(lockPath, stale, stale);
  await handleHook(root, 'code', Buffer.from(JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit' })));
  assert.equal((await readdir(path.join(root, 'inbox'))).length, 1);
  assert.ok(!(await readdir(root)).includes('bridge-lease.lock'));

  const freshRoot = await fixture();
  await mkdir(path.join(freshRoot, 'bridge-lease.lock'));
  await assert.rejects(
    handleHook(freshRoot, 'code', Buffer.from(JSON.stringify({ session_id: 's', hook_event_name: 'UserPromptSubmit' }))),
    /lease busy/i,
  );
  assert.equal((await stat(path.join(freshRoot, 'bridge-lease.lock'))).isDirectory(), true);
});

test('Claude subagent hooks and wrong entrypoints do not become separate capsules', async () => {
  const root = await fixture();
  await handleHook(root, 'claude-code', Buffer.from(JSON.stringify({
    session_id: 's',
    hook_event_name: 'UserPromptSubmit',
    agent_id: 'subagent-1',
  })));
  await handleHook(root, 'claude-cowork', Buffer.from(JSON.stringify({
    session_id: 's',
    hook_event_name: 'UserPromptSubmit',
  })), 'claude-cowork', 'claude-desktop');
  await assert.rejects(() => readdir(path.join(root, 'inbox')));
});
