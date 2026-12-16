import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../../../../packages/cli-common/fileChangeObserver.mjs';
import { brokerAddress, createAdmissionBroker, readAdmissionMemorySample } from './admission_broker.mjs';
import { requestAdmissionSample, watchAdmissionSamples } from './admission_client.mjs';

const linux = { skip: process.platform !== 'linux', timeout: 5000 };

async function startBroker(t, readMemory, cpuCores = 8) {
  const root = await mkdtemp(join(tmpdir(), 'admission-place-'));
  const broker = createAdmissionBroker({ root, readCpuCapacity: () => cpuCores, readCpuPressure: () => 0,
    readSlotWorkingSetKiB: () => null,
    sampleResources: ({ slots }) => readAdmissionMemorySample({ slots, readMemory, readProcesses: () => new Map() }),
  });
  await broker.start();
  t.after(async () => { await broker.close(); await rm(root, { force: true, recursive: true }); });
  return { root, broker };
}

test('capacity watch relays an armed memory recovery and broker exit', linux, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let memoryFullPressureAvg10 = 80;
  const { root, broker } = await startBroker(t,
    () => ({ availableMemoryKiB: 100, totalMemoryKiB: 100, memoryFullPressureAvg10 }));
  const watch = watchAdmissionSamples(root, { capacity: true, signal: t.signal });
  const { capacityChanged, capacityWatchId, capacityWatchSequence } = (await watch.next()).value;
  assert.equal(capacityChanged, false);
  assert.equal(typeof capacityWatchId, 'string');
  assert.equal(capacityWatchSequence, 0);

  const peer = createConnection(brokerAddress(root));
  t.after(() => peer.destroy());
  const lines = createInterface({ input: peer });
  const refused = once(lines, 'line', { signal: t.signal });
  peer.write(JSON.stringify({ kind: 'acquire', capacityWatchId, className: 'validation',
    resourceClass: 'focused-validation', floorKiB: 20, cpuCost: 1, pid: process.pid,
    repoDir: root, noWait: true, locks: [] }) + '\n');
  assert.partialDeepStrictEqual(JSON.parse((await refused)[0]), { kind: 'refused', reason: 'HSTACK_MEMORY_BUSY',
    preGrant: true, capacityWatchArmed: true, capacityReason: 'memory', capacityWatchSequence });
  const wake = watch.next();
  const blocked = await requestAdmissionSample(root);
  assert.equal(blocked.activeCount, 0);
  assert.equal(blocked.unreservedMemoryKiB, 0);
  memoryFullPressureAvg10 = 0;
  t.mock.timers.tick(DEFAULT_FILE_CHANGE_CATCH_UP_MS);
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(DEFAULT_FILE_CHANGE_CATCH_UP_MS);
  assert.deepEqual((await wake).value, { kind: 'sample', capacityChanged: true, capacityReason: 'memory',
    capacityWatchId, capacityWatchSequence: 1 });
  assert.equal((await requestAdmissionSample(root)).activeCount, 0);
  await broker.close();
  assert.deepEqual((await watch.next()).value, { kind: 'watch-disconnected' });
  await watch.return();
});
