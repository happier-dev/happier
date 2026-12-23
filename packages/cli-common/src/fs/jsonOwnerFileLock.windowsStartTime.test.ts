import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, it, vi } from 'vitest';

const windows = vi.hoisted(() => ({ asked: 0 }));

// Only the Windows program that reads a process's start time is simulated.
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: () => {
    windows.asked += 1;
    // The first answer fails, as when the program doesn't answer in time.
    return windows.asked === 1
      ? { status: 1, signal: null, stdout: '', stderr: '' }
      : { status: 0, signal: null, stdout: '2026-07-22T23:34:56.1234560Z\r\n', stderr: '' };
  },
}));

it('asks Windows once when this process started, however many locks it takes', async () => {
  // The test setup has loaded the lock's process module before the simulated program was in place.
  vi.resetModules();
  const { withJsonOwnerFileLock } = await import('./jsonOwnerFileLock.js');
  const root = await mkdtemp(join(tmpdir(), 'happier-json-owner-lock-start-'));
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  try {
    const take = async (name: string) => await withJsonOwnerFileLock({
      lockPath: join(root, name), timeoutMs: 1_000, errorCode: 'json_owner_lock_timeout',
    }, async () => 'taken');
    await expect(take('unanswered')).rejects.toThrow('json_owner_lock_timeout_identity_unavailable');
    await expect(take('first')).resolves.toBe('taken');
    await expect(take('second')).resolves.toBe('taken');
    expect(windows.asked).toBe(2);
  } finally {
    platform.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
