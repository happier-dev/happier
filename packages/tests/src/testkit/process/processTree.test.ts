import * as childProcess from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { waitFor } from '../timing';
import {
  collectDescendantPids,
  collectDescendantPidsAsync,
  isProcessAlive,
  terminateProcessTreeByPid,
} from './processTree';
import { spawnDetachedTestProcess } from './testSpawn';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof childProcess>();
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) };
});

async function writeProcFixture(
  procRoot: string,
  pid: number,
  params: Readonly<{
    comm?: string;
    ppid?: number;
    pgid?: number;
    tasks: Readonly<Record<string, readonly number[]>>;
  }>,
): Promise<void> {
  const pidDir = join(procRoot, String(pid));
  await mkdir(pidDir, { recursive: true });
  const comm = params.comm ?? 'node (worker)';
  const ppid = params.ppid ?? 1;
  const pgid = params.pgid ?? pid;
  await writeFile(join(pidDir, 'stat'), `${pid} (${comm}) S ${ppid} ${pgid} ${pgid} 0 -1 0\n`, 'utf8');
  for (const [tid, children] of Object.entries(params.tasks)) {
    const taskDir = join(pidDir, 'task', tid);
    await mkdir(taskDir, { recursive: true });
    await writeFile(join(taskDir, 'children'), children.join(' '), 'utf8');
  }
}

describe('collectDescendantPids', () => {
  it('collects a Windows descendant tree through the process-list system boundary', () => {
    const spawnProcessList = vi.fn(() => ({
      status: 0,
      stdout: JSON.stringify([
        { ProcessId: 101, ParentProcessId: 1 },
        { ProcessId: 202, ParentProcessId: 101 },
        { ProcessId: 303, ParentProcessId: 202 },
        { ProcessId: 404, ParentProcessId: 1 },
      ]),
    }));

    expect(collectDescendantPids(101, {
      platform: 'win32',
      spawnProcessList,
    })).toEqual([202, 303]);
    expect(spawnProcessList).toHaveBeenCalledOnce();
  });

  it('walks Linux /proc/<pid>/task/*/children without invoking ps or scanning unrelated processes', async () => {
    const procRoot = await mkdtemp(join(tmpdir(), 'happier-proc-tree-'));
    const spawnSyncSpy = vi.mocked(childProcess.spawnSync);
    spawnSyncSpy.mockClear();

    try {
      await writeProcFixture(procRoot, 100, {
        comm: 'root (main)',
        tasks: { '100': [200], '101': [201] },
      });
      await writeProcFixture(procRoot, 200, {
        comm: 'child a',
        ppid: 100,
        pgid: 100,
        tasks: { '200': [300] },
      });
      await writeProcFixture(procRoot, 201, {
        comm: 'child (detached)',
        ppid: 100,
        pgid: 201,
        tasks: { '201': [] },
      });
      await writeProcFixture(procRoot, 300, {
        comm: 'grandchild',
        ppid: 200,
        pgid: 100,
        tasks: { '300': [] },
      });
      // Unrelated process with no task directory readable; root traversal must never inspect it.
      await writeProcFixture(procRoot, 999, {
        comm: 'unrelated',
        ppid: 1,
        pgid: 999,
        tasks: { '999': [1000] },
      });

      const syncDescendants = collectDescendantPids(100, { platform: 'linux', procRoot });
      const asyncDescendants = await collectDescendantPidsAsync(100, { platform: 'linux', procRoot });

      expect(syncDescendants.sort((a, b) => a - b)).toEqual([200, 201, 300]);
      expect(asyncDescendants.sort((a, b) => a - b)).toEqual([200, 201, 300]);
      expect(spawnSyncSpy).not.toHaveBeenCalled();
    } finally {
      await rm(procRoot, { recursive: true, force: true });
    }
  });

  it('uses asynchronous ps on macOS without blocking via spawnSync', async () => {
    const spawnSyncSpy = vi.mocked(childProcess.spawnSync);
    spawnSyncSpy.mockClear();
    const spawnProcessListAsync = vi.fn(async () => ({
      status: 0,
      stdout: [
        '101 1 101',
        '202 101 101',
        '303 202 303',
        '404 1 404',
      ].join('\n'),
    }));

    const descendants = await collectDescendantPidsAsync(101, {
      platform: 'darwin',
      spawnProcessListAsync,
    });

    expect(descendants).toEqual([202, 303]);
    expect(spawnProcessListAsync).toHaveBeenCalledOnce();
    expect(spawnSyncSpy).not.toHaveBeenCalled();
  });
});

describe('terminateProcessTreeByPid', () => {
  it('terminates a Linux process tree and exited-root process-group orphan without invoking ps', async () => {
    if (process.platform !== 'linux') return;

    const rootDir = await mkdtemp(join(tmpdir(), 'happier-proc-terminate-linux-'));
    const markerPath = join(rootDir, 'marker.json');
    const fakeBinDir = join(rootDir, 'bin');
    const spawnSyncSpy = vi.mocked(childProcess.spawnSync);
    const originalPath = process.env.PATH ?? '';
    await mkdir(fakeBinDir, { recursive: true });
    await writeFile(join(fakeBinDir, 'ps'), '#!/bin/sh\nexit 127\n', 'utf8');
    await chmod(join(fakeBinDir, 'ps'), 0o755);

    const childScript = [
      "const { spawn } = require('node:child_process');",
      "const { writeFileSync } = require('node:fs');",
      // Non-detached grandchild shares child's process group (pgid === child.pid) and survives child exit.
      "const groupOrphan = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
      'groupOrphan.unref();',
      // Detached grandchild gets its own pgid and is tracked via additionalPids.
      "const detached = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });",
      'detached.unref();',
      `writeFileSync(${JSON.stringify(markerPath)}, JSON.stringify({ childPid: process.pid, groupOrphanPid: groupOrphan.pid, detachedPid: detached.pid }), 'utf8');`,
      'setTimeout(() => process.exit(0), 50);',
    ].join('\n');

    let groupOrphanPid = 0;
    let detachedPid = 0;
    try {
      const child = spawnDetachedTestProcess(process.execPath, ['-e', childScript], {
        stdio: 'ignore',
      });

      await waitFor(async () => {
        try {
          const parsed = JSON.parse(await readFile(markerPath, 'utf8')) as {
            groupOrphanPid?: number;
            detachedPid?: number;
          };
          if (parsed.groupOrphanPid && parsed.detachedPid) {
            groupOrphanPid = parsed.groupOrphanPid;
            detachedPid = parsed.detachedPid;
            return true;
          }
        } catch {
          // keep waiting
        }
        return false;
      }, { timeoutMs: 10_000, intervalMs: 25, context: 'linux terminate marker' });

      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) resolve();
        else child.once('exit', () => resolve());
      });

      expect(isProcessAlive(groupOrphanPid)).toBe(true);
      expect(isProcessAlive(detachedPid)).toBe(true);

      process.env.PATH = `${fakeBinDir}:${originalPath}`;
      spawnSyncSpy.mockClear();

      await terminateProcessTreeByPid(child.pid!, {
        graceMs: 2_000,
        pollMs: 25,
        skipAliveCheck: true,
        additionalPids: [detachedPid],
      });

      expect(isProcessAlive(groupOrphanPid)).toBe(false);
      expect(isProcessAlive(detachedPid)).toBe(false);
      expect(spawnSyncSpy).not.toHaveBeenCalled();
    } finally {
      process.env.PATH = originalPath;
      if (groupOrphanPid > 1) {
        try { process.kill(groupOrphanPid, 'SIGKILL'); } catch { /* ignore */ }
      }
      if (detachedPid > 1) {
        try { process.kill(detachedPid, 'SIGKILL'); } catch { /* ignore */ }
      }
      await rm(rootDir, { recursive: true, force: true });
    }
  }, 15_000);

  it('uses asynchronous ps without spawnSync when terminating on macOS', async () => {
    if (process.platform === 'win32') return;

    const spawnSyncSpy = vi.mocked(childProcess.spawnSync);
    spawnSyncSpy.mockClear();
    const child = spawnDetachedTestProcess(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      stdio: 'ignore',
    });
    const childPid = child.pid!;
    const spawnProcessListAsync = vi.fn(async () => ({
      status: 0,
      stdout: `${childPid} ${process.pid} ${childPid}\n`,
    }));

    try {
      await terminateProcessTreeByPid(childPid, {
        platform: 'darwin',
        graceMs: 2_000,
        pollMs: 25,
        spawnProcessListAsync,
      });

      expect(isProcessAlive(childPid)).toBe(false);
      expect(spawnProcessListAsync).toHaveBeenCalled();
      expect(spawnSyncSpy).not.toHaveBeenCalled();
    } finally {
      if (isProcessAlive(childPid)) {
        try { process.kill(childPid, 'SIGKILL'); } catch { /* ignore */ }
      }
    }
  }, 15_000);
});
