import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { withCommitPreparation } from './commitWriterLock.mjs';

test('publication preparation admits four packets and grants the next seat in arrival order', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'happier-commit-preparation-test-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', repo]);
  const entered = [];
  const active = Array.from({ length: 6 }, () => Promise.withResolvers());
  const waiting = Array.from({ length: 6 }, () => Promise.withResolvers());
  const release = Array.from({ length: 6 }, () => Promise.withResolvers());
  const launch = id => withCommitPreparation({ repo, onWait: waiting[id].resolve }, async () => {
    entered.push(id);
    active[id].resolve();
    await release[id].promise;
  });
  const holders = Array.from({ length: 4 }, (_, id) => launch(id));
  await Promise.all(active.slice(0, 4).map(phase => phase.promise));
  const fifth = launch(4);
  const sixth = launch(5);
  try {
    assert.equal(await Promise.race([active[4].promise.then(() => 'entered'), waiting[4].promise.then(() => 'queued')]), 'queued');
    assert.equal(await Promise.race([active[5].promise.then(() => 'entered'), waiting[5].promise.then(() => 'queued')]), 'queued');
    assert.deepEqual(entered, [0, 1, 2, 3]);
    release[1].resolve();
    await active[4].promise;
    assert.deepEqual(entered, [0, 1, 2, 3, 4]);
    release[4].resolve();
    await active[5].promise;
    assert.deepEqual(entered, [0, 1, 2, 3, 4, 5]);
  } finally {
    release.forEach(phase => phase.resolve());
    await Promise.all([...holders, fifth, sixth]);
  }
});
