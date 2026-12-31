import { mkdtempSync, rmSync } from 'node:fs';
import { rename, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { readExistingDeviceLocalSecretStorage, readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { withCustomAcpEngine } from './acp';
import { withCodexEngine } from './codex';
import { startRun } from './host';

const disk = await vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  return { opened: [] as string[], writeDelayMs: 0, failCheckpoint: false, failedWrites: 0, checkpointProbe: new AsyncLocalStorage<true>() };
});

// The real files, counted at the disk. A protected write can be made as slow as it is on Windows.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const path = String(args[0]);
    if (!disk.checkpointProbe.getStore()) disk.opened.push(path);
    if (basename(path).startsWith('state-') && path.endsWith('.tmp')) {
      if (disk.failCheckpoint) {
        disk.failedWrites++;
        throw Object.assign(new Error('Cannot write the Run checkpoint'), { code: 'EIO' });
      }
      if (disk.writeDelayMs) await new Promise(resolve => setTimeout(resolve, disk.writeDelayMs));
    }
    return actual.open(...args);
  } };
});
let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'happier-run-access-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  reloadConfiguration();
  disk.opened.length = 0;
  disk.failedWrites = 0;
});
afterEach(() => {
  disk.writeDelayMs = 0;
  disk.failCheckpoint = false;
  vi.unstubAllEnvs();
  reloadConfiguration();
  rmSync(home, { recursive: true, force: true });
});

const count = (prefix: string, kind: 'read' | 'write') => disk.opened
  .filter(path => basename(path).startsWith(prefix) && path.endsWith('.tmp') === (kind === 'write')).length;

it('opens an existing device key once and reads a replacement without creating a missing key', async () => {
  const path = join(home, 'device-local-secret-key.json');
  await expect(readExistingDeviceLocalSecretStorage(path)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });

  const publishKey = async (value: number) => {
    const incoming = join(home, 'incoming-key.json');
    await readOrCreateDeviceLocalSecretStorage({ path: incoming, randomBytes: length => Buffer.alloc(length, value) });
    await rename(incoming, path);
  };
  await publishKey(1);
  const first = await readExistingDeviceLocalSecretStorage(path);
  const ciphertext = first.sealJson({ purpose: 'execution_run_state', value: 'old key' });
  for (let read = 0; read < 2; read += 1) {
    const storage = await readExistingDeviceLocalSecretStorage(path);
    expect(storage.openJson({ purpose: 'execution_run_state', ciphertext })).toBe('old key');
  }
  expect(count('device-local-secret-key', 'read')).toBe(1);

  await publishKey(2);
  const replaced = await readExistingDeviceLocalSecretStorage(path);
  expect(replaced.openJson({ purpose: 'execution_run_state', ciphertext })).toBeNull();
  expect(count('device-local-secret-key', 'read')).toBe(2);
});

it.each([
  // Seven checkpoints differ. While one is being written, the later ones become a single write.
  { disk: 'a fast disk', writeDelayMs: 0, stateWrites: 7 },
  { disk: 'slow protected writes', writeDelayMs: 150, stateWrites: 6 },
])('a background Run with one message reads neither its key nor its own state back, on $disk', async ({ writeDelayMs, stateWrites }) => {
  disk.writeDelayMs = writeDelayMs;
  await withCodexEngine(async engine => {
    const conversation = await startRun(engine, 'First message');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await engine.vendor.say('Hello');
      await engine.vendor.finishTurn();
      expect((await conversation.outcome()).status).toBe('completed');
      // Verify the retained answer without attributing this explicit observation to the host.
      const { readRetainedExecutionRunRecord } = await import('@/daemon/executionRunRegistry');
      const runId = JSON.parse(conversation.shown())[1].runId;
      await disk.checkpointProbe.run(true, () => vi.waitFor(async () => {
        expect((await readRetainedExecutionRunRecord(runId))?.state.summary).toBe('Hello');
      }, { timeout: 5_000 }));
      // The first use of a Home creates its key.
      expect(count('device-local-secret-key', 'write') + count('device-local-secret-key', 'read')).toBe(1);
      expect(count('state-', 'read')).toBe(0);
      expect(count('state-', 'write')).toBeLessThanOrEqual(stateWrites);
    } finally { await conversation.dispose(); }
  });
});

it.each([
  { name: 'retains the configured ACP answer before Get reports the Run idle', failCheckpoint: false },
  { name: 'keeps the configured ACP answer visible when its checkpoint cannot be written', failCheckpoint: true },
])('$name', async ({ failCheckpoint }) => {
  const expected = { error: 'lint finding' };
  await withCustomAcpEngine(async engine => {
    const run = await startRun(engine, 'Inspect the sample file.', {
      resultContract: { kind: 'json', schema: { type: 'object',
        properties: { error: { type: 'string' } }, required: ['error'], additionalProperties: false } },
    });
    try {
      await vi.waitFor(() => expect({
        prompts: engine.vendor.prompts.length, error: run.readRun()?.error?.message,
      }).toEqual({ prompts: 1, error: undefined }), { timeout: 15_000 });
      disk.failCheckpoint = failCheckpoint;
      disk.writeDelayMs = failCheckpoint ? 0 : 150;
      await engine.vendor.say(JSON.stringify(expected));
      await engine.vendor.finishTurn();
      const completed = {
        status: 'running',
        inputTurns: { last: { state: 'completed', inputIds: ['input-1'] } },
        turnInFlight: false,
      };
      await vi.waitFor(async () => expect(await run.readAppRun('input-1')).toMatchObject({
        run: completed, latestToolResult: expected,
      }));

      if (failCheckpoint) {
        expect(disk.failedWrites).toBeGreaterThan(0);
      } else {
        const { readRetainedExecutionRunRecord } = await import('@/daemon/executionRunRegistry');
        const runId = run.readRun()!.runId;
        expect((await readRetainedExecutionRunRecord(runId))?.state).toMatchObject({
          ...completed, latestToolResult: expected,
        });
      }
    } finally { await run.dispose(); }
  });
});
