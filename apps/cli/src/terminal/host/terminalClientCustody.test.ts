import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';
import { describe, expect, it, vi } from 'vitest';

import { readTerminalHostAttachmentState } from '@/terminal/attachment/terminalAttachmentInfo';
import { executeTerminalHostDisposition } from '@/terminal/attachment/terminalHostDisposition';
import { withTempDir } from '@/testkit/fs/tempDir';
import { spawnInlineNodeParentWithChild, waitForProcessExit } from '@/testkit/process/spawn';
import { proveTerminalClientCustody, readTerminalClientProcessState, retireTerminalClientProcess } from './terminalClientCustody';

const { unreadable, portableProbeUnavailable, replacement } = vi.hoisted(() => ({
  unreadable: { value: false },
  portableProbeUnavailable: { pid: 0 },
  replacement: { pid: 0, observedOriginal: false, observedLaterSecond: false },
}));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawnSync: (...args: Parameters<typeof actual.spawnSync>) => {
    if (args[0] === 'ps' && portableProbeUnavailable.pid && Array.isArray(args[1])
      && args[1].includes(String(portableProbeUnavailable.pid)) && args[1].includes('lstart=')) {
      return { status: 1, signal: null, stdout: '' };
    }
    if (args[0] === 'ps' && replacement.pid && Array.isArray(args[1])
      && args[1].includes(String(replacement.pid)) && args[1].includes('lstart=')) {
      const current = replacement.observedLaterSecond ? 'Mon Dec  8 12:00:01 2025' : 'Mon Dec  8 12:00:00 2025';
      replacement.observedOriginal = true;
      return { status: 0, signal: null, stdout: current };
    }
    return Reflect.apply(actual.spawnSync, actual, args);
  } };
});
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, readdir: (path: Parameters<typeof actual.readdir>[0], ...args: unknown[]) => {
    if (unreadable.value && String(path) === '/proc') return Promise.reject(Object.assign(new Error('unreadable process table'), { code: 'EACCES' }));
    return Reflect.apply(actual.readdir, actual, [path, ...args]);
  } };
});
vi.mock('@happier-dev/cli-common/process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/process')>();
  return { ...actual, execFileWithDeadline: async (...args: Parameters<typeof actual.execFileWithDeadline>) => {
    if (unreadable.value && args[1]?.[0] === 'process-census') throw new Error('unreadable native process table');
    if (replacement.pid && args[1]?.[0] === 'process-census') {
      const principal = { kind: 'uid', value: String(process.getuid?.() ?? 1) };
      const row = { ppid: 1, principal, name: 'test process', memory: null, cpuTimeUs: null, state: 'sleeping' };
      const epoch = 1_765_195_200_000;
      // Start times in the same millisecond can still name different native generations.
      const native = replacement.observedOriginal ? 'test-start-123457' : 'test-start-123456';
      return { stdout: JSON.stringify({ v: 1, capturedAtMs: epoch, logicalCpus: 1, rows: [
        { ...row, pid: process.pid, start: { startTimeMs: epoch, native: 'test-self-start' } },
        { ...row, pid: replacement.pid, start: { startTimeMs: epoch, native } },
      ] }), stderr: '' };
    }
    return await actual.execFileWithDeadline(...args);
  } };
});

describe.skipIf(process.platform !== 'linux' && process.platform !== 'darwin')('terminal native client census custody', () => {
  it.each([
    { scenario: 'verified child', ancestryUnverified: false, reusedLauncherPid: false, observeChildDuringStop: false },
    { scenario: 'unverified child', ancestryUnverified: true, reusedLauncherPid: false, observeChildDuringStop: false },
    { scenario: 'verified child with the old launcher PID', ancestryUnverified: false, reusedLauncherPid: true, observeChildDuringStop: false },
    { scenario: 'unverified child with the old launcher PID', ancestryUnverified: true, reusedLauncherPid: true, observeChildDuringStop: false },
    { scenario: 'child whose birth was unreadable', ancestryUnverified: false, birthUnreadable: true, reusedLauncherPid: true, observeChildDuringStop: false },
    { scenario: 'first observation of a child with the old launcher PID', ancestryUnverified: false, reusedLauncherPid: true, observeChildDuringStop: true },
    { scenario: 'first observation of a child with an unreadable portable birth', ancestryUnverified: false, reusedLauncherPid: false, observeChildDuringStop: true },
  ])('settles a predecessor attachment with a $scenario', async ({ ancestryUnverified, birthUnreadable, reusedLauncherPid, observeChildDuringStop }) => {
    await withTempDir('native-predecessor-retry-', async happyHomeDir => {
      const { parent, childPid } = await spawnInlineNodeParentWithChild();
      const leaf = { pid: childPid, processInstanceFingerprint: readProcessInstanceFingerprintSync(childPid)! };
      const parentIdentity = { pid: parent.pid!, processInstanceFingerprint: readProcessInstanceFingerprintSync(parent.pid!)! };
      const root = reusedLauncherPid
        ? { pid: childPid, processInstanceFingerprint: process.platform === 'linux' ? 'linux-proc:1' : 'darwin-ps:Mon Dec  8 12:00:00 2025' }
        : parentIdentity;
      try {
        expect(root.processInstanceFingerprint).toBeTruthy();
        expect(leaf.processInstanceFingerprint).toBeTruthy();
        const sessionId = 'imported-borrowed';
        const attachmentId = 'previous-attachment';
        const handle = { kind: 'tmux', attachmentId, sessionName: 'user', paneId: 'shell', socketDir: happyHomeDir,
          attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine' } };
        const descendant = observeChildDuringStop ? parentIdentity
          : birthUnreadable ? { pid: childPid, processInstanceFingerprint: null }
            : { ...leaf, ...(ancestryUnverified ? { ancestryUnverified: true } : {}) };
        const sessionsDir = join(happyHomeDir, 'terminal', 'sessions');
        await mkdir(sessionsDir, { recursive: true });
        await writeFile(join(sessionsDir, `${sessionId}.json`), JSON.stringify({
          version: reusedLauncherPid ? 4 : 3, lifecycle: 'borrowed', sessionId, attachmentId, handle, updatedAt: 1,
          terminal: { mode: 'tmux', tmux: { target: 'user:shell', tmpDir: happyHomeDir } },
          nativeClientProcess: root,
          ...(!observeChildDuringStop || reusedLauncherPid ? { nativeClientDescendants: [descendant] } : {}),
        }));
        const target = { happyHomeDir, sessionId };
        const stop = { ...target, expectedAttachmentId: attachmentId,
          intent: { kind: 'release_borrowed_host', reason: 'explicit_user_stop' } } as const;
        if (observeChildDuringStop) {
          expect(parentIdentity.processInstanceFingerprint).toBeTruthy();
          const realKill = process.kill.bind(process);
          const denyChildSignals = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
            if (pid === childPid && signal && signal !== '0') {
              throw Object.assign(new Error('child signal denied'), { code: 'EPERM' });
            }
            return realKill(pid, signal);
          });
          if (!reusedLauncherPid) portableProbeUnavailable.pid = childPid;
          try {
            await expect(executeTerminalHostDisposition(stop)).resolves.toMatchObject({ status: 'parked' });
            await expect(readTerminalHostAttachmentState(target)).resolves.toMatchObject({
              status: 'present', info: { nativeClientDescendants: expect.arrayContaining([
                expect.objectContaining({ pid: childPid, start: expect.objectContaining({ startTimeMs: expect.any(Number) }) }),
              ]) },
            });
          } finally {
            denyChildSignals.mockRestore();
          }
          await waitForProcessExit(parent.pid!);
        } else {
          parent.kill('SIGKILL');
          await waitForProcessExit(parent.pid!);
        }
        if (ancestryUnverified || birthUnreadable) {
          await expect(executeTerminalHostDisposition(stop)).resolves.toMatchObject({ status: 'parked' });
          await expect(readTerminalClientProcessState(leaf)).resolves.toBe('alive');
          await expect(readTerminalHostAttachmentState(target)).resolves.toMatchObject({ status: 'present' });
          process.kill(childPid, 'SIGKILL');
          await waitForProcessExit(childPid);
        }
        await expect(executeTerminalHostDisposition(stop)).resolves.toMatchObject({ status: 'retired' });
        await expect(readTerminalClientProcessState(leaf)).resolves.toBe('dead');
        await expect(readTerminalHostAttachmentState(target)).resolves.toMatchObject({ status: 'absent' });
      } finally {
        portableProbeUnavailable.pid = 0;
        if (await readTerminalClientProcessState(leaf) === 'alive') process.kill(childPid, 'SIGKILL');
        parent.kill();
        await waitForProcessExit(childPid);
        await waitForProcessExit(parent.pid!);
      }
    });
  });

  it('requires a readable ancestry snapshot, even when foreground arguments match', async () => {
    const source = 'setInterval(() => {}, 1000)';
    const { parent, childPid } = await spawnInlineNodeParentWithChild(source);
    const fingerprint = readProcessInstanceFingerprintSync(parent.pid!);
    expect(fingerprint).toBeTruthy();
    const input = {
      launcher: { pid: parent.pid!, processInstanceFingerprint: fingerprint! },
      processes: {
        shellPid: process.pid,
        foregroundProcesses: [
          { pid: parent.pid!, argv: [process.execPath, 'terminal_launch_spec_runner.cjs'] },
          { pid: childPid, argv: [process.execPath, '-e', source] },
        ],
      },
      invocation: { command: process.execPath, args: ['-e', source] },
    };
    try {
      await expect(proveTerminalClientCustody(input)).resolves.toBe(true);
      // The OS process-table read is the boundary. Fingerprint and domain logic stay real.
      unreadable.value = true;
      try {
        await expect(proveTerminalClientCustody(input)).resolves.toBe(false);
      } finally {
        unreadable.value = false;
      }
    } finally {
      process.kill(childPid, 'SIGTERM');
      parent.kill();
      await waitForProcessExit(childPid);
      await waitForProcessExit(parent.pid!);
    }
  });
});

it.skipIf(process.platform !== 'darwin')('does not terminate a process that replaced the native client during census', async () => {
  const pid = 123_456_789;
  const signalTarget = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
    if (target !== pid) return true;
    if (signal) throw Object.assign(new Error('successor must be left intact'), { code: 'EPERM' });
    return true;
  });
  replacement.pid = pid;
  try {
    await expect(retireTerminalClientProcess({
      pid, processInstanceFingerprint: 'darwin-ps:Mon Dec  8 12:00:00 2025',
    })).rejects.toMatchObject({
      result: { outcomes: [expect.objectContaining({ pid, outcome: 'refused', reason: 'identity_changed' })] },
    });
    expect(signalTarget.mock.calls.filter(([target, signal]) => target === pid && signal !== 0)).toEqual([]);
    replacement.observedLaterSecond = true;
    await expect(retireTerminalClientProcess({
      pid, processInstanceFingerprint: 'darwin-ps:Mon Dec  8 12:00:00 2025',
    })).resolves.toBeUndefined();
  } finally {
    replacement.pid = 0;
    replacement.observedOriginal = false;
    replacement.observedLaterSecond = false;
    signalTarget.mockRestore();
  }
});
