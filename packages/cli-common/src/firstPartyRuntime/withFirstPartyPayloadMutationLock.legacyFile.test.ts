import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdtemp, readFile, rm, unlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import { withFirstPartyPayloadMutationLock } from './withFirstPartyPayloadMutationLock.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, unlink: vi.fn(actual.unlink) };
});

const dirs: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(unlink).mockClear();
  await Promise.all(dirs.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

async function legacyLock(pid: number, content = `${JSON.stringify({ pid, token: randomUUID(), acquiredAt: Date.now() })}\n`) {
  const lockParentDir = await mkdtemp(join(tmpdir(), 'happier-legacy-payload-lock-'));
  dirs.push(lockParentDir);
  const installRoot = join(lockParentDir, 'cli');
  const lockPath = `${installRoot}.mutation.lock`;
  await writeFile(lockPath, content);
  return { installRoot, lockParentDir, lockPath };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

it.each(['running', 'permission denied', 'unreadable'] as const)('reports a fresh %s predecessor lock as held', async (holder) => {
  const fixture = await legacyLock(process.pid, holder === 'unreadable' ? '{invalid json}' : undefined);
  const before = await readFile(fixture.lockPath, 'utf8');
  if (holder === 'permission denied') {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('Permission denied'), { code: 'EPERM' });
    });
  }
  const operation = vi.fn(async () => 'installed');
  await expect(withFirstPartyPayloadMutationLock({ ...fixture, operation })).rejects.toMatchObject({
    code: 'ELOCKED',
    message: 'Another install or update on this machine is still running, or was interrupted a few minutes ago; nothing was changed. Try again in a few minutes.',
  });
  expect(operation).not.toHaveBeenCalled();
  expect(await readFile(fixture.lockPath, 'utf8')).toBe(before);
});

it.each(['reused PID', 'unreadable'] as const)('recovers a stale predecessor lock with %s', async (holder) => {
  const fixture = await legacyLock(process.pid, holder === 'unreadable' ? '{invalid json}' : undefined);
  const old = new Date(Date.now() - 11 * 60_000);
  await utimes(fixture.lockPath, old, old);
  await expect(withFirstPartyPayloadMutationLock({
    ...fixture,
    operation: async () => (await lstat(fixture.lockPath)).isDirectory(),
  })).resolves.toBe(true);
});

it('keeps the winning directory when two installers reclaim the same dead file', async () => {
  const exited = spawnSync(process.execPath, ['-e', '']);
  expect(exited.status).toBe(0);
  const fixture = await legacyLock(exited.pid);
  const firstEntered = deferred();
  const secondUnlinkStarted = deferred();
  const secondUnlinkFinished = deferred();
  const releaseFirst = deferred();
  const realFs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  vi.mocked(unlink)
    .mockImplementationOnce(async path => {
      await secondUnlinkStarted.promise;
      await realFs.unlink(path);
    })
    .mockImplementationOnce(async path => {
      secondUnlinkStarted.resolve();
      await firstEntered.promise;
      try {
        await realFs.unlink(path);
      } finally {
        secondUnlinkFinished.resolve();
      }
    });
  const sequence: string[] = [];
  const operation = async () => {
    if (sequence.length === 0) {
      sequence.push('first entered');
      firstEntered.resolve();
      await releaseFirst.promise;
      sequence.push('first left');
    } else {
      sequence.push('second entered');
    }
  };

  const contenders = Promise.allSettled([
    withFirstPartyPayloadMutationLock({ ...fixture, operation }),
    withFirstPartyPayloadMutationLock({ ...fixture, operation }),
  ]);
  try {
    await secondUnlinkFinished.promise;
    expect((await lstat(fixture.lockPath)).isDirectory()).toBe(true);
    expect(sequence).toEqual(['first entered']);
  } finally {
    releaseFirst.resolve();
  }
  expect(await contenders).toEqual([
    { status: 'fulfilled', value: undefined },
    { status: 'fulfilled', value: undefined },
  ]);
  expect(sequence).toEqual(['first entered', 'first left', 'second entered']);
});
