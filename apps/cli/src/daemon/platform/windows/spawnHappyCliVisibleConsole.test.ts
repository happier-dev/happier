import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';

vi.mock('node:child_process', () => {
  return {
    execFile: vi.fn(),
    spawn: vi.fn(),
  };
});

import { spawn } from 'node:child_process';
import { startHappySessionInVisibleWindowsConsole } from './spawnHappyCliVisibleConsole';

type SpawnMockChild = EventEmitter & {
  stdout: EventEmitter;
  stderr: EventEmitter;
};

function createFakeChildProcess(): SpawnMockChild {
  const child = new EventEmitter() as SpawnMockChild;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  return child;
}

describe('startHappySessionInVisibleWindowsConsole', () => {
  it('preserves resource failures on the existing failed launch result', async () => {
    const child = createFakeChildProcess();
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);
    const pending = startHappySessionInVisibleWindowsConsole({ workingDirectory: 'C:\\repo', env: {}, filePath: 'agent.exe', args: [] });
    child.emit('error', Object.assign(new Error('spawn failed'), { code: 'EMFILE', syscall: 'spawn' }));
    await expect(pending).resolves.toMatchObject({ ok: false, spawnFailure: { reason: 'too_many_open_files', errno: 'EMFILE' }, errorMessage: expect.stringContaining("can't open more files") });
  });
  const originalAmbientOnly = process.env.HAPPIER_VISIBLE_CONSOLE_AMBIENT_ONLY_TEST;

  afterEach(() => {
    vi.clearAllMocks();
    if (originalAmbientOnly === undefined) {
      delete process.env.HAPPIER_VISIBLE_CONSOLE_AMBIENT_ONLY_TEST;
    } else {
      process.env.HAPPIER_VISIBLE_CONSOLE_AMBIENT_ONLY_TEST = originalAmbientOnly;
    }
  });

  it('returns pid when powershell prints it', async () => {
    const child = createFakeChildProcess();
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);

    const p = startHappySessionInVisibleWindowsConsole({
      workingDirectory: 'C:\\repo',
      env: { FOO: 'bar' },
      filePath: 'C:\\node\\node.exe',
      args: ['--version'],
    });

    child.stdout.emit(
      'data',
      Buffer.from('HAPPIER_LAUNCH:12345:1717171717000\r\n'),
    );
    child.emit('close', 0);

    await expect(p).resolves.toEqual(expect.objectContaining({
      ok: true,
      pid: 12_345,
      processStartTimeMs: 1_717_171_717_000,
      cancel: expect.any(Function),
    }));
    expect(spawn).toHaveBeenCalled();
  });

  it('uses the provided launch env as the complete PowerShell environment', async () => {
    process.env.HAPPIER_VISIBLE_CONSOLE_AMBIENT_ONLY_TEST = 'ambient-only';
    const child = createFakeChildProcess();
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);

    const p = startHappySessionInVisibleWindowsConsole({
      workingDirectory: 'C:\\repo',
      env: {
        HAPPIER_VISIBLE_CONSOLE_DAEMON_ONLY_TEST: 'daemon-only',
        HAPPIER_VISIBLE_CONSOLE_SHARED_TEST: 'daemon',
      },
      filePath: 'C:\\node\\node.exe',
      args: ['--version'],
    });

    child.stdout.emit(
      'data',
      Buffer.from('HAPPIER_LAUNCH:12345:1717171717000\r\n'),
    );
    child.emit('close', 0);

    await expect(p).resolves.toEqual(expect.objectContaining({
      ok: true,
      pid: 12_345,
      processStartTimeMs: 1_717_171_717_000,
      cancel: expect.any(Function),
    }));
    const spawnOptions = vi.mocked(spawn).mock.calls[0]?.[2];
    expect(spawnOptions?.env).toMatchObject({
      HAPPIER_VISIBLE_CONSOLE_DAEMON_ONLY_TEST: 'daemon-only',
      HAPPIER_VISIBLE_CONSOLE_SHARED_TEST: 'daemon',
    });
    expect(spawnOptions?.env?.HAPPIER_VISIBLE_CONSOLE_AMBIENT_ONLY_TEST).toBeUndefined();
  });

  it('reports the missing identity without PowerShell output', async () => {
    const child = createFakeChildProcess();
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);

    const p = startHappySessionInVisibleWindowsConsole({
      workingDirectory: 'C:\\repo',
      env: {},
      filePath: 'C:\\node\\node.exe',
      args: ['--version'],
    });

    child.stdout.emit('data', Buffer.from('example-private-argument\r\n'));
    child.emit('close', 0);

    const result = await p;
    expect(result).toMatchObject({ ok: false, errorMessage: expect.stringContaining('identity') });
    expect(JSON.stringify(result)).not.toContain('example-private-argument');
  });

  it('returns error when pid is not a positive integer', async () => {
    const child = createFakeChildProcess();
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);

    const p = startHappySessionInVisibleWindowsConsole({
      workingDirectory: 'C:\\repo',
      env: {},
      filePath: 'C:\\node\\node.exe',
      args: ['--version'],
    });

    child.stdout.emit('data', Buffer.from('0\r\n'));
    child.emit('close', 0);

    const result = await p;
    expect(result.ok).toBe(false);
  });

  it.each(['stdout', 'stderr'] as const)('reports a nonzero exit without PowerShell %s', async (stream) => {
    const child = createFakeChildProcess();
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>);

    const p = startHappySessionInVisibleWindowsConsole({
      workingDirectory: 'C:\\repo',
      env: {},
      filePath: 'C:\\node\\node.exe',
      args: ['--version'],
    });

    child[stream].emit('data', Buffer.from('example-private-argument'));
    child.emit('close', 1);

    const result = await p;
    expect(result).toMatchObject({ ok: false, errorMessage: expect.stringContaining('PowerShell exit 1') });
    expect(JSON.stringify(result)).not.toContain('example-private-argument');
  });
});
