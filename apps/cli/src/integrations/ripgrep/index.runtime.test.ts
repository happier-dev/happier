import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';

const { spawnMock, requireJavaScriptRuntimeExecutableMock, terminateProcessTreeMock, runtimeFiles } = vi.hoisted(() => ({
  runtimeFiles: new Set<string>(),
  spawnMock: vi.fn(),
  requireJavaScriptRuntimeExecutableMock: vi.fn(async (): Promise<string> => process.execPath),
  terminateProcessTreeMock: vi.fn(async (_proc: unknown, _opts?: unknown) => {}),
}));

// Only the packaged rg executable is present in the fixture; process launches are also stubbed.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    accessSync: (path: Parameters<typeof actual.accessSync>[0], mode?: number) => {
      if (typeof path === 'string' && runtimeFiles.has(path)) return;
      actual.accessSync(path, mode);
    },
    existsSync: (path: Parameters<typeof actual.existsSync>[0]) => (
      (typeof path === 'string' && runtimeFiles.has(path)) || actual.existsSync(path)
    ),
  };
});

vi.mock('child_process', () => ({
  spawn: spawnMock,
}));

vi.mock('@/packagedRuntime/js/requireJavaScriptRuntimeExecutable', () => ({
  requireJavaScriptRuntimeExecutable: requireJavaScriptRuntimeExecutableMock,
}));

// The process-tree helper is the OS boundary owner; its cross-platform process
// semantics have their own focused suite. This wrapper test proves ripgrep
// delegates cancellation to that owner instead of settling only its RPC promise.
vi.mock('@/processes/terminate/terminateProcessTree', () => ({
  terminateProcessTree: (proc: unknown, opts?: unknown) => terminateProcessTreeMock(proc, opts),
}));

function mockSpawn(child: EventEmitter) {
  const stdin = new PassThrough();
  spawnMock.mockReturnValue(Object.assign(child, { stdin }));
  return stdin;
}

describe('ripgrep runtime resolution', () => {
  const binaryPath = resolveCliRuntimeAssetPath('tools', 'unpacked', process.platform === 'win32' ? 'rg.exe' : 'rg');

  beforeEach(() => {
    runtimeFiles.add(binaryPath);
  });

  afterEach(() => {
    runtimeFiles.clear();
    vi.restoreAllMocks();
    terminateProcessTreeMock.mockReset();
    requireJavaScriptRuntimeExecutableMock.mockReset();
    requireJavaScriptRuntimeExecutableMock.mockResolvedValue(process.execPath);
  });

  it('invokes the native rg binary directly without spawning a JavaScript runtime for single-launch queries', async () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
    };
    child.stdout = stdout;
    child.stderr = stderr;

    mockSpawn(child);
    requireJavaScriptRuntimeExecutableMock.mockRejectedValue(new Error('should not resolve JS runtime'));

    const { run } = await import('./index');
    const promise = run(['describe', 'needle']);
    await vi.waitFor(() => {
      expect(spawnMock).toHaveBeenCalledTimes(1);
    });

    stdout.emit('data', Buffer.from('ok'));
    stderr.emit('data', Buffer.from(''));
    child.emit('close', 0);

    await expect(promise).resolves.toEqual({
      exitCode: 0,
      stdout: 'ok',
      stderr: '',
    });

    expect(requireJavaScriptRuntimeExecutableMock).not.toHaveBeenCalled();
    expect(spawnMock).toHaveBeenCalledWith(
      expect.stringMatching(/(?:^|[\\/])rg(?:\.exe)?$/),
      ['describe', 'needle'],
      expect.objectContaining({
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }),
    );
  });

  it('uses the ensured JavaScript runtime instead of process.execPath when multi-batch launcher fallback is required', async () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const child = new EventEmitter() as EventEmitter & {
      stdout: EventEmitter;
      stderr: EventEmitter;
    };
    child.stdout = stdout;
    child.stderr = stderr;

    const stdin = mockSpawn(child);
    requireJavaScriptRuntimeExecutableMock.mockResolvedValue('/managed/js-runtime');
    const hugePaths = Array.from({ length: 400 }, (_, i) => `/admitted/${'r'.repeat(120)}/file-${i}.jsonl`);

    const { run } = await import('./index');
    const promise = run(['describe', 'needle'], { paths: hugePaths });
    await vi.waitFor(() => {
      expect(spawnMock).toHaveBeenCalledTimes(1);
    });

    stdout.emit('data', Buffer.from('ok'));
    stderr.emit('data', Buffer.from(''));
    child.emit('close', 0);

    await expect(promise).resolves.toEqual({
      exitCode: 0,
      stdout: 'ok',
      stderr: '',
    });

    expect(spawnMock).toHaveBeenCalledWith(
      '/managed/js-runtime',
      [expect.stringContaining('ripgrep_launcher.cjs'), '--stdin'],
      expect.objectContaining({
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }),
    );
    expect(JSON.parse(stdin.read().toString())).toEqual({ args: ['describe', 'needle'], paths: hugePaths, binaryPath });
  });

  it('fails closed when multi-batch launcher fallback needs a JavaScript runtime and none is available', async () => {
    requireJavaScriptRuntimeExecutableMock.mockRejectedValue(new ReferenceError('Set HAPPIER_JS_RUNTIME_PATH'));
    const hugePaths = Array.from({ length: 400 }, (_, i) => `/admitted/${'r'.repeat(120)}/file-${i}.jsonl`);

    const { run } = await import('./index');

    await expect(run(['describe', 'needle'], { paths: hugePaths })).rejects.toThrow(/HAPPIER_JS_RUNTIME_PATH/);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('terminates the launcher process tree when its caller cancels', async () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const child = new EventEmitter() as EventEmitter & {
      pid: number;
      stdout: EventEmitter;
      stderr: EventEmitter;
    };
    child.pid = 4242;
    child.stdout = stdout;
    child.stderr = stderr;
    mockSpawn(child);
    const controller = new AbortController();

    const { run } = await import('./index');
    const pending = (run as unknown as (
      args: string[],
      options: Readonly<{ signal: AbortSignal }>,
    ) => Promise<unknown>)(['--files'], { signal: controller.signal });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(1));

    controller.abort();

    const settled = await Promise.race([
      pending.then(
        () => ({ status: 'resolved' as const }),
        (error: unknown) => ({ status: 'rejected' as const, error }),
      ),
      new Promise<{ status: 'pending' }>((resolve) => setTimeout(() => resolve({ status: 'pending' }), 50)),
    ]);
    expect(settled).toMatchObject({
      status: 'rejected',
      error: { name: 'AbortError', code: 'RIPGREP_ABORTED' },
    });
    expect(terminateProcessTreeMock).toHaveBeenCalledWith(child, undefined);
  });

  it('bounds captured output and terminates the process tree when the stdout limit is exceeded', async () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    const child = new EventEmitter() as EventEmitter & {
      pid: number;
      stdout: EventEmitter;
      stderr: EventEmitter;
    };
    child.pid = 4243;
    child.stdout = stdout;
    child.stderr = stderr;
    mockSpawn(child);

    const { run } = await import('./index');
    const pending = run(['--files'], {
      maxStdoutBytes: 4,
      maxStderrBytes: 3,
      terminateOnStdoutLimit: true,
    });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(1));

    stdout.emit('data', Buffer.from('abcdef'));
    stderr.emit('data', Buffer.from('warning'));
    child.emit('close', 143);

    await expect(pending).resolves.toEqual({
      exitCode: 143,
      stdout: 'abcd',
      stderr: 'war',
      stdoutTruncated: true,
      stderrTruncated: true,
    });
    expect(terminateProcessTreeMock).toHaveBeenCalledWith(child, undefined);
  });

  it('delivers complete UTF-8 records across chunks and stops at the consumer boundary without buffering stdout', async () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), stderr: new EventEmitter(), pid: 4244,
    });
    mockSpawn(child);
    const records: string[] = [];
    const { run } = await import('./index');
    const pending = run(['--json'], {
      collectStdout: false,
      onStdoutLine: (line: string) => { records.push(line); return records.length < 2; },
    });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(1));
    const bytes = Buffer.from('é first\nsecond\nignored\n');
    child.stdout.emit('data', bytes.subarray(0, 1));
    child.stdout.emit('data', bytes.subarray(1));
    child.emit('close', 143);
    await expect(pending).resolves.toMatchObject({ stdout: '', stoppedEarly: true });
    expect(records).toEqual(['é first', 'second']);
    expect(terminateProcessTreeMock).toHaveBeenCalledWith(child, undefined);
  });

  it('preserves bounded output when the supplied deadline expires but rejects explicit cancellation', async () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), stderr: new EventEmitter(), pid: 4246,
    });
    mockSpawn(child);
    const { run } = await import('./index');
    const pending = run(['--files', '--line-buffered'], {
      deadlineAtMs: Date.now() + 100,
      maxStdoutBytes: 100,
      maxStderrBytes: 100,
    });
    await vi.waitFor(() => expect(spawnMock).toHaveBeenCalledTimes(1));
    child.stdout.emit('data', Buffer.from('hit.txt\nunfinished'));
    await expect(pending).resolves.toMatchObject({
      stdout: 'hit.txt\nunfinished', stdoutTruncated: true, stoppedEarly: true,
    });
    expect(terminateProcessTreeMock).toHaveBeenCalledWith(child, undefined);
    child.emit('close', 143);

    const controller = new AbortController();
    const cancelled = run(['--files'], { signal: controller.signal, deadlineAtMs: Date.now() + 100 });
    const rejection = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    controller.abort();
    await rejection;
  });
});
