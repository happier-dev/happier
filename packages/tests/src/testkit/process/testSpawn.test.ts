import { once } from 'node:events';

import { describe, expect, it, vi } from 'vitest';

import { isProcessAlive, terminateProcessTreeByPid } from './processTree';
import { spawnDetachedInlineNodeTestProcess, spawnDetachedTestProcess, spawnTestProcess } from './testSpawn';
import { resolveTsxImportHookSpecifier } from './tsxImportHook';
import { repoRootDir } from '../paths';

describe('testSpawn', () => {
  it('spawns a child process and exposes its pid', async () => {
    const child = spawnTestProcess(process.execPath, ['-e', 'process.exit(0)'], {
      stdio: 'ignore',
    });

    expect(child.pid).toBeTypeOf('number');

    await new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => {
        expect(code).toBe(0);
        resolve();
      });
    });
  });

  it('spawns detached inline node processes', async () => {
    const child = spawnDetachedInlineNodeTestProcess('setInterval(() => {}, 1000)');
    const pid = child.pid;

    expect(pid).toBeTypeOf('number');
    expect(isProcessAlive(pid!)).toBe(true);

    await terminateProcessTreeByPid(pid!, { graceMs: 0, pollMs: 25 }).catch(() => {});
    expect(isProcessAlive(pid!)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('requests graceful shutdown once for a detached process group', async () => {
    const child = spawnDetachedInlineNodeTestProcess(
      "process.once('SIGTERM', () => process.exit(0)); process.send('ready'); setInterval(() => {}, 1000);",
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] },
    );
    const exited = once(child, 'exit');
    const kill = vi.spyOn(process, 'kill');

    try {
      await once(child, 'message');
      const pid = child.pid!;
      await terminateProcessTreeByPid(pid);
      expect(await exited).toEqual([0, null]);
      // A detached group includes its leader. A second signal can interrupt the first drain.
      const gracefulRequests = kill.mock.calls.filter(([target, signal]) =>
        (target === pid || target === -pid) && signal === 'SIGTERM');
      expect(gracefulRequests).toEqual([[-pid, 'SIGTERM']]);
    } finally {
      kill.mockRestore();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  });

  it('terminateProcessTreeByPid does not SIGTERM the caller when the target shares its process group', async () => {
    const tsxHookSpecifier = resolveTsxImportHookSpecifier();
    if (!tsxHookSpecifier) {
      throw new Error('tsx import hook is required for processTree regression coverage but could not be resolved');
    }

    const child = spawnDetachedTestProcess(
      process.execPath,
      [
        '--import',
        tsxHookSpecifier,
        '--input-type=module',
        '-e',
        [
          "import { spawn } from 'node:child_process';",
          "import { terminateProcessTreeByPid } from './packages/tests/src/testkit/process/processTree.ts';",
          "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
          "if (!child.pid) throw new Error('Failed to spawn child process');",
          'await terminateProcessTreeByPid(child.pid, { graceMs: 0, pollMs: 25 });',
          'process.exit(0);',
          '',
        ].join('\n'),
      ],
      {
        cwd: repoRootDir(),
        stdio: ['ignore', 'ignore', 'ignore'],
      },
    );

    try {
      const [code, signal] = await Promise.race([
        once(child, 'exit') as Promise<[number | null, NodeJS.Signals | null]>,
        new Promise<[number | null, NodeJS.Signals | null]>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out waiting for detached processTree fixture to exit')), 20_000),
        ),
      ]);
      expect(code).toBe(0);
      expect(signal).toBeNull();
    } finally {
      try {
        if (typeof child.pid === 'number') {
          process.kill(-child.pid, 'SIGKILL');
        }
      } catch {
        // ignore
      }
    }
  });
});
