import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { basename } from 'node:path';

import { resolveWindowsCommandInvocation } from '@happier-dev/cli-common/process';
import { readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';

const os = vi.hoisted(() => ({
  initialCreationDate: '2026-10-02T12:00:00.0000000Z',
  census: vi.fn(async () => [{ pid: process.pid, ppid: process.ppid, name: 'launcher', cmd: '' },
    { pid: process.pid + 1, ppid: process.pid, name: 'native', cmd: '' }]),
  creationDate: '2026-10-02T12:00:00.0000000Z',
}));

// Windows OS census and CIM output are unavailable on the Linux test host;
// keep run-state, fingerprint parsing/matching and custody policy real.
vi.mock('ps-list', () => ({ default: os.census }));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: vi.fn((command: string) => {
    if (command !== 'powershell.exe') throw new Error('Unexpected process-instance OS probe');
    return { pid: 1, status: 0, signal: null, output: [null, os.creationDate, ''],
      stdout: os.creationDate, stderr: '' };
  }),
}));

import { proveTerminalClientCustody, retireTerminalClientProcess } from './terminalClientCustody';
import { logger } from '@/ui/logger';

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;

afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform);
  os.creationDate = os.initialCreationDate;
  os.census.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('native terminal client retirement custody', () => {
  it.each(['discovery', 'grace'] as const)('leaves a replacement launcher untouched during %s', async (when) => {
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' });
    vi.useFakeTimers();
    const pid = 123_456_789;
    const identity = { pid, processInstanceFingerprint: `win32-cim:${os.creationDate}` };
    const successorSignals: Array<number | string> = [];
    const replaceLauncher = () => { os.creationDate = '2026-10-02T12:00:01.0000000Z'; };
    if (when === 'discovery') {
      os.census.mockImplementationOnce(async () => {
        replaceLauncher();
        return [];
      });
    }
    vi.spyOn(process, 'kill').mockImplementation((targetPid, signal) => {
      if (targetPid !== pid) throw new Error('Unexpected process target');
      if (signal && os.creationDate !== os.initialCreationDate) successorSignals.push(signal);
      if (when === 'grace' && signal === 'SIGTERM') replaceLauncher();
      return true;
    });

    await Promise.all([
      expect(retireTerminalClientProcess(identity)).resolves.toBeUndefined(),
      vi.advanceTimersByTimeAsync(1_500),
    ]);
    expect(successorSignals).toEqual([]);
  });

  it('retains the exact client for retry when termination leaves it running', async () => {
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' });
    vi.useFakeTimers();
    const pid = 123_456_789;
    const identity = { pid, processInstanceFingerprint: `win32-cim:${os.creationDate}` };
    let alive = true;
    let exitsOnSignal = false;
    vi.spyOn(process, 'kill').mockImplementation((targetPid, signal) => {
      if (targetPid !== pid) throw new Error('Unexpected process target');
      if (!alive) throw Object.assign(new Error('Process exited'), { code: 'ESRCH' });
      if (signal && exitsOnSignal) alive = false;
      return true;
    });

    await Promise.all([
      expect(retireTerminalClientProcess(identity)).rejects.toThrow('terminal_native_client_exit_unverified'),
      vi.advanceTimersByTimeAsync(1_500),
    ]);
    expect(alive).toBe(true);

    exitsOnSignal = true;
    await expect(retireTerminalClientProcess(identity)).resolves.toBeUndefined();
    expect(alive).toBe(false);
  });
});

describe('native terminal client invocation custody', () => {
  it.each(['cmd', 'bat', 'exe'] as const)('admits the actually launched Windows %s invocation and rejects a different native target', async extension => {
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' });
    const invocation = { command: `C:/provider/codex.${extension}`,
      args: ['--remote', 'tcp://127.0.0.1:65500', 'resume', 'exact-native-session'] };
    const env = { COMSPEC: 'C:/per-target/cmd.exe' };
    const actual = resolveWindowsCommandInvocation({ ...invocation, env, resolveCommandOnPath: false });
    const launcher = { pid: process.pid, processInstanceFingerprint: `win32-cim:${os.creationDate}` };
    const processes = { shellPid: process.ppid, foregroundProcesses: [
      { pid: process.pid, argv: [process.execPath, 'terminal_launch_spec_runner.cjs'] },
      { pid: process.pid + 1, argv: [actual.command, ...actual.args] },
    ] };
    expect(await proveTerminalClientCustody({ launcher, processes, invocation, env })).toBe(true);
    for (const args of [
      ['--remote', 'tcp://127.0.0.1:65501', 'resume', 'exact-native-session'],
      ['--remote', 'tcp://127.0.0.1:65500', 'resume', 'different-native-session'],
    ]) {
      // File logging is the external diagnostic output, not a custody-policy mock.
      const rejected = vi.spyOn(logger, 'infoFile');
      expect(await proveTerminalClientCustody({ launcher, processes, invocation: { ...invocation, args }, env })).toBe(false);
      expect(rejected).toHaveBeenLastCalledWith('[terminal] Native client custody refused', {
        reason: 'native_invocation_not_observed',
        launcherPid: launcher.pid, shellPid: processes.shellPid,
        expectedExecutable: extension === 'exe' ? 'codex.exe' : 'cmd.exe',
        expectedArgvLength: actual.args.length + 1,
        foreground: processes.foregroundProcesses.map(item => ({ pid: item.pid,
          executable: item.pid === launcher.pid ? basename(process.execPath) : extension === 'exe' ? 'codex.exe' : 'cmd.exe',
          argvLength: item.argv.length })),
      });
      expect(JSON.stringify(rejected.mock.calls)).not.toContain('different-native-session');
      expect(JSON.stringify(rejected.mock.calls)).not.toContain('65501');
    }
  });

  it.skipIf(process.platform !== 'linux')('preserves exact Linux executable and argv admission', async () => {
    const fingerprint = readProcessInstanceFingerprintSync(process.pid);
    if (!fingerprint) throw new Error('Test process has no OS-instance identity');
    const script = 'setInterval(() => {}, 1000)';
    const invocation = { command: process.execPath, args: ['-e', script, 'exact-native-session'] };
    const launcher = { pid: process.pid, processInstanceFingerprint: fingerprint };
    const native = spawn(invocation.command, invocation.args, { stdio: 'ignore' });
    const closed = once(native, 'close');
    try {
      if (!native.pid) throw new Error('Test provider did not start');
      const processes = { shellPid: process.ppid, foregroundProcesses: [
        { pid: process.pid, argv: [process.execPath, 'terminal_launch_spec_runner.cjs'] },
        { pid: native.pid, argv: [invocation.command, ...invocation.args] },
      ] };
      expect(await proveTerminalClientCustody({ launcher, processes, invocation, env: {} })).toBe(true);
      expect(await proveTerminalClientCustody({ launcher, processes,
        invocation: { ...invocation, args: ['-e', script, 'different-native-session'] }, env: {} })).toBe(false);
    } finally {
      native.kill();
      await closed;
    }
  });
});
