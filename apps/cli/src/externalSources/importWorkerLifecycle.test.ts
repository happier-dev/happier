import { test } from 'vitest';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

import { waitForInboxWorker, type InboxWorker } from './importInbox';

class Worker extends EventEmitter implements InboxWorker {
  kills = 0;
  kill(): void {
    this.kills++;
  }
}

const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

for (const ok of [true, false]) {
  test(`worker ${ok ? 'result' : 'failure'} stays pending until exit releases its cwd`, async () => {
    const worker = new Worker();
    let settled = false;
    const result = waitForInboxWorker(worker, { timeoutMs: 1000, exitGraceMs: 1000 }).then(
      (value) => {
        settled = true;
        return value;
      },
      (error) => {
        settled = true;
        throw error;
      },
    );
    void result.catch(() => {});
    worker.emit('message', ok ? { ok: true, result: { imported: 1, rejected: 0 } } : { ok: false });
    await turn();
    assert.equal(worker.kills, 1);
    assert.equal(settled, false, 'kill request is not proof that cwd is released');
    worker.emit('exit', 0);
    if (ok) assert.deepEqual(await result, { imported: 1, rejected: 0 });
    else await assert.rejects(result, /import failed/);
    assert.equal(settled, true);
  });
}

test('worker error waits for exit and handles failed-spawn close without an exit event', async () => {
  for (const last of ['exit', 'close']) {
    const worker = new Worker();
    let settled = false;
    const result = waitForInboxWorker(worker, { timeoutMs: 1000, exitGraceMs: 1000 }).catch((error) => {
      settled = true;
      throw error;
    });
    void result.catch(() => {});
    worker.emit('error', new Error('synthetic process error'));
    await turn();
    assert.equal(settled, false);
    worker.emit(last, 1);
    await assert.rejects(result, /unavailable/);
  }
});

test('worker exits without a response rejects instead of inventing an import result', async () => {
  const worker = new Worker();
  const result = waitForInboxWorker(worker, { timeoutMs: 1000 });
  worker.emit('exit', 1);
  await assert.rejects(result, /stopped/);
});

test('worker timeout and missing exit remain bounded while a normal timeout exit settles immediately', async () => {
  const stuck = new Worker();
  const started = Date.now();
  await assert.rejects(waitForInboxWorker(stuck, { timeoutMs: 10, exitGraceMs: 10 }), /timed out/);
  assert.equal(stuck.kills, 1);
  assert.ok(Date.now() - started < 1000);
  const worker = new Worker();
  let settled = false;
  const result = waitForInboxWorker(worker, { timeoutMs: 10, exitGraceMs: 1000 }).catch((error) => {
    settled = true;
    throw error;
  });
  void result.catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(worker.kills, 1);
  assert.equal(settled, false);
  worker.emit('exit', 0);
  await assert.rejects(result, /timed out/);
});

test('successful worker that never exits rejects within cleanup grace instead of resolving while cwd is locked', async () => {
  const worker = new Worker();
  const result = waitForInboxWorker(worker, { timeoutMs: 1000, exitGraceMs: 10 });
  worker.emit('message', { ok: true, result: { imported: 1, rejected: 0 } });
  await assert.rejects(result, /timed out/);
  assert.equal(worker.kills, 1);
});
