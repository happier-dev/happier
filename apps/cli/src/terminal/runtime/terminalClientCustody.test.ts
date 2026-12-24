import { afterEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { basename, join } from 'node:path';
import { readFileSync } from 'node:fs';

import { resolveWindowsCommandInvocation } from '@happier-dev/cli-common/process';
import { readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';
import { createTerminalAttachmentId, readTerminalAttachmentInfo, withBorrowedTerminalClientCustody, writeTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { executeTerminalHostDisposition } from '@/terminal/attachment/terminalHostDisposition';
import { withTempDir } from '@/testkit/fs/tempDir';

const os = vi.hoisted(() => ({
  initialCreationDate: '2026-10-02T12:00:00.0000000Z',
  census: vi.fn(async () => [{ pid: process.pid, ppid: process.ppid, name: 'launcher', cmd: '' },
    { pid: process.pid + 1, ppid: process.pid, name: 'native', cmd: '' }]),
  creationDate: '2026-10-02T12:00:00.0000000Z',
  processCreationDates: new Map<number, string | null>(),
}));

// Windows OS census and CIM output are unavailable on the Linux test host;
// keep run-state, fingerprint parsing/matching and custody policy real.
vi.mock('ps-list', () => ({ default: os.census }));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawnSync: vi.fn((command: string, args: string[]) => {
    if (command !== 'powershell.exe') throw new Error('Unexpected process-instance OS probe');
    const pid = Number(/ProcessId=(\d+)/.exec(args.join(' '))?.[1]);
    const creationDate = os.processCreationDates.has(pid) ? os.processCreationDates.get(pid) : os.creationDate;
    return { pid: 1, status: creationDate ? 0 : 3, signal: null, output: [null, creationDate ?? '', ''],
      stdout: creationDate ?? '', stderr: '' };
  }),
}));

import { proveTerminalClientCustody, retireTerminalClientProcess } from './terminalClientCustody';
import { logger } from '@/ui/logger';

const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;

afterEach(() => {
  Object.defineProperty(process, 'platform', originalPlatform);
  os.creationDate = os.initialCreationDate;
  os.processCreationDates.clear();
  os.census.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('native terminal client retirement custody', () => {
  it.each(['signal denied', 'ancestry lost', 'root exits in first census', 'new child in confirmation', 'new child after checkpoint',
    'retained child PID reused', 'unreadable child fingerprint', 'retained child fingerprint briefly unreadable'] as const)(
    'retains a surviving native descendant when %s', async failure => {
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' });
    await withTempDir('borrowed-native-retry-', async happyHomeDir => {
      const root = 123_456_789;
      const parent = root + 1;
      const leaf = parent + 1;
      const alive = new Set([root, parent, leaf]);
      let permitLeaf = false;
      let censuses = 0;
      const signals: number[] = [];
      const realKill = process.kill.bind(process);
      let witnessedBeforeSignal: boolean | undefined;
      const unreadableChild = failure === 'unreadable child fingerprint' || failure === 'retained child fingerprint briefly unreadable';
      vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
        if (pid < root || pid > leaf) return realKill(pid, signal);
        if (!alive.has(pid)) throw Object.assign(new Error('exited'), { code: 'ESRCH' });
        if (!signal) return true;
        signals.push(pid);
        if (witnessedBeforeSignal === undefined) {
          const descriptor = readFileSync(join(happyHomeDir, 'terminal', 'sessions', 'native-retry.json'), 'utf8');
          witnessedBeforeSignal = JSON.parse(descriptor).nativeClientDescendants?.some((target: { pid: number }) => target.pid === leaf) === true;
        }
        if (pid === leaf && !permitLeaf) throw Object.assign(new Error('denied'), { code: 'EPERM' });
        alive.delete(pid);
        return true;
      });
      os.census.mockImplementation(async () => {
        censuses += 1;
        if (censuses === 1 && unreadableChild) {
          os.processCreationDates.set(leaf, null);
        }
        if (censuses === 2 && (failure === 'ancestry lost' || unreadableChild)) {
          alive.delete(root);
          alive.delete(parent);
          os.processCreationDates.set(root, null);
          os.processCreationDates.set(parent, null);
        }
        if (censuses === 1 && failure === 'retained child PID reused') {
          os.processCreationDates.set(leaf, '2026-10-02T12:00:01.0000000Z');
        }
        if (censuses === 2 && failure === 'retained child PID reused') {
          alive.delete(root);
          alive.delete(parent);
          os.processCreationDates.set(root, null);
          os.processCreationDates.set(parent, null);
        }
        const rows = [
          { pid: parent, ppid: root, name: 'parent', cmd: '' },
          { pid: leaf, ppid: alive.has(parent) ? parent : 1, name: 'leaf', cmd: '' },
        ].filter(row => alive.has(row.pid));
        if ((failure === 'new child in confirmation' && censuses < 2)
          || (failure === 'new child after checkpoint' && censuses < 3)) {
          return rows.filter(row => row.pid !== leaf);
        }
        if ((failure === 'root exits in first census' && censuses === 1)
          || (failure === 'new child in confirmation' && censuses === 2)
          || (failure === 'new child after checkpoint' && censuses === 3)) {
          alive.delete(root);
          alive.delete(parent);
        }
        return rows;
      });
      const attachmentId = createTerminalAttachmentId();
      const target = { happyHomeDir, sessionId: 'native-retry' };
      await writeTerminalAttachmentInfo({ ...target, attachmentId, lifecycle: 'borrowed',
        handle: { attachmentId, kind: 'tmux', sessionName: 'user', paneId: 'shell', socketDir: happyHomeDir,
          attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine',
            maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' } },
        terminal: { mode: 'tmux', tmux: { target: 'user:shell', tmpDir: happyHomeDir } },
        nativeClientProcess: { pid: root, processInstanceFingerprint: `win32-cim:${os.creationDate}` },
      });
      const request = { ...target, expectedAttachmentId: attachmentId,
        intent: { kind: 'release_borrowed_host', reason: 'explicit_user_stop' } } as const;
      const readStoredVersion = () => JSON.parse(readFileSync(
        join(happyHomeDir, 'terminal', 'sessions', 'native-retry.json'), 'utf8',
      )).version;
      expect(readStoredVersion()).toBe(3);
      if (failure === 'retained child PID reused' || failure === 'retained child fingerprint briefly unreadable') {
        const processInstanceFingerprint = `win32-cim:${os.creationDate}`;
        await withBorrowedTerminalClientCustody({ ...target, attachmentId, identity: { pid: root, processInstanceFingerprint } },
          owner => owner.retainDescendants([{ pid: leaf, processInstanceFingerprint }]).then(() => {}));
      }
      await expect(executeTerminalHostDisposition(request)).resolves.toMatchObject({ status: 'parked' });
      expect([...alive]).toEqual([leaf]);
      await expect(executeTerminalHostDisposition(request)).resolves.toMatchObject({ status: 'parked' });
      if (failure === 'unreadable child fingerprint') {
        // A birth read on retry establishes no new ancestry for the reparented child.
        os.processCreationDates.set(leaf, os.creationDate);
        await expect(executeTerminalHostDisposition(request)).resolves.toMatchObject({ status: 'parked' });
      }
      expect(readStoredVersion()).toBe(4);
      expect((await readTerminalAttachmentInfo(target))?.version).toBe(3);
      const expectedAttachmentInfo = await readTerminalAttachmentInfo(target);
      if (expectedAttachmentInfo?.version !== 3) throw new Error('Expected retained borrowed attachment');
      expect(expectedAttachmentInfo.nativeClientDescendants).toEqual(expect.arrayContaining([
        expect.objectContaining({ pid: leaf, ...(failure === 'unreadable child fingerprint' ? { processInstanceFingerprint: null } : {}) }),
      ]));

      if (failure === 'signal denied' || failure === 'retained child fingerprint briefly unreadable') {
        if (failure === 'signal denied') expect(witnessedBeforeSignal).toBe(true);
        else os.processCreationDates.delete(leaf);
        permitLeaf = true;
      } else {
        expect(signals).toEqual([]);
        alive.delete(leaf);
      }
      await expect(executeTerminalHostDisposition(request)).resolves.toMatchObject({ status: 'retired' });
      expect(alive.size).toBe(0);
      await expect(readTerminalAttachmentInfo(target)).resolves.toBeNull();
      await expect(executeTerminalHostDisposition({ ...request, expectedAttachmentInfo })).resolves.toMatchObject({ status: 'retired' });
    });
  });

  it.each([false, true])('tracks a child that reuses the departed launcher PID (confirmed ancestry: %s)', async confirmed => {
    Object.defineProperty(process, 'platform', { ...originalPlatform, value: 'win32' });
    await withTempDir('borrowed-reused-launcher-', async happyHomeDir => {
      const target = { happyHomeDir, sessionId: 'native-reused-launcher' };
      const pid = 123_456_789;
      const parent = pid + 1;
      const processInstanceFingerprint = `win32-cim:${os.creationDate}`;
      const identity = { pid, processInstanceFingerprint };
      const replacementBirth = '2026-10-02T12:00:01.0000000Z';
      const realKill = process.kill.bind(process);
      const signals: number[] = [];
      vi.spyOn(process, 'kill').mockImplementation((targetPid, signal) => {
        if (targetPid !== pid && targetPid !== parent) return realKill(targetPid, signal);
        if (os.processCreationDates.get(targetPid) === null) throw Object.assign(new Error('exited'), { code: 'ESRCH' });
        if (signal) {
          signals.push(targetPid);
          os.processCreationDates.set(targetPid, null);
        }
        return true;
      });
      const observedChild = [{ pid, ppid: parent, name: 'leaf', cmd: '' }];
      os.census.mockResolvedValueOnce(observedChild).mockImplementation(async () => {
        if (confirmed) return observedChild;
        os.processCreationDates.set(parent, null);
        return [];
      });
      const attachmentId = createTerminalAttachmentId();
      await writeTerminalAttachmentInfo({ ...target, attachmentId, lifecycle: 'borrowed', nativeClientProcess: identity,
        handle: { attachmentId, kind: 'tmux', sessionName: 'user', paneId: 'shell', socketDir: happyHomeDir,
          attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine',
            maxClients: null, requiresLocalAttachmentInfo: true, liveProbe: 'required' } },
        terminal: { mode: 'tmux', tmux: { target: 'user:shell', tmpDir: happyHomeDir } },
      });
      await withBorrowedTerminalClientCustody({ ...target, attachmentId, identity }, async owner => {
        await owner.retainDescendants([{ pid: parent, processInstanceFingerprint }]);
      });
      os.processCreationDates.set(pid, replacementBirth);
      const request = { ...target, expectedAttachmentId: attachmentId,
        intent: { kind: 'release_borrowed_host', reason: 'explicit_user_stop' } } as const;
      if (confirmed) {
        await expect(executeTerminalHostDisposition(request)).resolves.toMatchObject({ status: 'retired' });
        expect(signals).toEqual([pid, parent]);
        await expect(readTerminalAttachmentInfo(target)).resolves.toBeNull();
        return;
      }
      await expect(executeTerminalHostDisposition(request)).resolves.toMatchObject({ status: 'parked' });
      await expect(readTerminalAttachmentInfo(target)).resolves.toMatchObject({ nativeClientProcess: identity,
        nativeClientDescendants: expect.arrayContaining([
          { pid, processInstanceFingerprint: `win32-cim:${replacementBirth}`, ancestryUnverified: true },
        ]) });
      await expect(executeTerminalHostDisposition(request)).resolves.toMatchObject({ status: 'parked' });
      expect(signals).toEqual([]);
      os.processCreationDates.set(pid, null);
      await expect(executeTerminalHostDisposition(request)).resolves.toMatchObject({ status: 'retired' });
    });
  });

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
