import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TerminalHostAdapter } from '@/integrations/terminalHost/_types';
import type { Credentials } from '@/persistence';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { acquireSessionRunnerLock, sessionRunnerLockPathForSessionId } from '@/daemon/sessionRunnerLock';
import { hashProcessCommand } from '@/daemon/sessionRegistry';
import {
  type BorrowedTerminalAttachmentInfo,
  readTerminalAttachmentState,
  removeTerminalAttachmentInfo,
  writeTerminalAttachmentInfo,
} from '@/terminal/attachment/terminalAttachmentInfo';

import { recoverStrandedTerminalControlServiceability } from './recoverStrandedTerminalControlServiceability';
import { createStopSession } from './stopSession';

// `ps` state is an OS boundary: a SIGSTOPped process cannot be produced portably in-process, so the
// run-state reader reports `stopped` for one chosen pid and stays real for every other pid.
const processRunStateBoundary = vi.hoisted(() => ({ stoppedPid: null as number | null, servablePid: null as number | null }));
vi.mock('@/daemon/processRunState', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/processRunState')>();
  return {
    ...actual,
    readProcessRunState: async (pid: number, deps?: Parameters<typeof actual.readProcessRunState>[1]) =>
      pid === processRunStateBoundary.stoppedPid ? 'stopped'
        : pid === processRunStateBoundary.servablePid ? 'servable' : await actual.readProcessRunState(pid, deps),
  };
});
// The OS process listing is the same boundary: it reports the suspended pid as a Happier runner.
vi.mock('@/daemon/doctor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/daemon/doctor')>();
  return {
    ...actual,
    classifyProcessByPid: async (pid: number) => pid === processRunStateBoundary.stoppedPid
      ? { kind: 'happy', process: { pid, command: SUSPENDED_RUNNER_COMMAND, type: 'session-runner' } } as Awaited<ReturnType<typeof actual.classifyProcessByPid>>
      : await actual.classifyProcessByPid(pid),
  };
});
const SUSPENDED_RUNNER_COMMAND = 'happier claude --started-by terminal';

const credentials: Credentials = {
  token: 'token',
  encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
};

function createAdapter(
  evaluateLiveness: TerminalHostAdapter['evaluateLiveness'],
): TerminalHostAdapter {
  return {
    kind: 'tmux',
    createOrAttachHost: async () => {
      throw new Error('not used');
    },
    injectUserPrompt: async () => ({ status: 'injected', at: 1, bytesWritten: 1 }),
    interruptTurn: async () => undefined,
    evaluateLiveness,
    dispose: async () => undefined,
  };
}

function createRawSession(metadata: Record<string, unknown>) {
  return createSessionRecordFixture({
    id: 'session-1',
    encryptionMode: 'plain',
    metadata: JSON.stringify(metadata),
  });
}

function createMetadata(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    machineId: 'machine-current',
    terminal: {
      mode: 'tmux',
      tmux: { target: 'happy-session:owned-pane' },
      controlServiceabilityV1: {
        v: 1,
        attachmentId: 'attachment-1',
        state: 'recoverable_unservable',
        observedAt: 100,
        reason: 'runner_absent',
      },
    },
    ...overrides,
  };
}

describe('recoverStrandedTerminalControlServiceability', () => {
  afterEach(() => {
    processRunStateBoundary.stoppedPid = null;
    processRunStateBoundary.servablePid = null;
    vi.restoreAllMocks();
  });

  it.each([undefined, 'attachment-1', 'replacement'])('proves the exact borrowed runner exit with projection %s', async (projection) => {
    // Both OS probes observe a missing runner. This PID is outside the supported allocatable range.
    const exitedRunnerPid = 2_147_483_647;
    const attachmentId = 'attachment-1' as BorrowedTerminalAttachmentInfo['attachmentId'];
    const identity = { terminalId: 't1', sessionName: 'adopted-t1-123-456', socketPath: '/tmp/test-core.sock' };
    const terminal = { mode: 'herdr_core', herdrCore: identity } as const;
    const attachmentInfo: BorrowedTerminalAttachmentInfo = {
      version: 3, lifecycle: 'borrowed', sessionId: 'session-1', attachmentId, terminal, updatedAt: 1,
      handle: { kind: 'herdr_core', ...identity, paneId: identity.terminalId, attachmentId,
        attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' } },
      nativeClientProcess: { pid: 4322, processInstanceFingerprint: 'native-fingerprint' },
    };
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-core-stranded-stop-'));
    try {
      await expect(recoverStrandedTerminalControlServiceability({
        credentials, currentMachineId: 'machine-current', sessionId: 'session-1',
        expectedAttachment: attachmentInfo,
        happyHomeDir,
        loadTerminalHostAdapters: async () => ({}),
        retireExactTerminalControlServiceability: async () => 'retired',
        fetchSession: async () => createRawSession(createMetadata({ hostPid: exitedRunnerPid, terminal: {
          ...terminal,
          ...(projection ? { controlServiceabilityV1: { v: 1, attachmentId: projection, state: 'servable', observedAt: 100 } } : {}),
        } })),
      })).resolves.toEqual(projection === 'replacement'
        ? { status: 'incomplete', reason: 'attachment_mismatch' }
        : { status: 'stopped' });
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['ESRCH', { status: 'stopped' }],
    ['EPERM', { status: 'incomplete', reason: 'tracked_runner_absent' }],
    ['EACCES', { status: 'incomplete', reason: 'tracked_runner_absent' }],
    [null, { status: 'incomplete', reason: 'tracked_runner_absent' }],
  ])('requires positive process death for a plain session (%s)', async (code, expected) => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      if (code) throw Object.assign(new Error('process probe'), { code });
      return true;
    });
    const sessionMetadata = { machineId: 'machine-current', hostPid: 4321 };
    const retire = vi.fn(async () => 'retired' as const);
    await expect(recoverStrandedTerminalControlServiceability({
      credentials,
      happyHomeDir: '/happy-home',
      fetchSession: async () => createRawSession(sessionMetadata),
      currentMachineId: 'machine-current',
      sessionId: 'session-1',
      loadTerminalHostAdapters: async () => ({}),
      retireExactTerminalControlServiceability: retire,
    })).resolves.toEqual(expected);
    expect(retire).not.toHaveBeenCalled();
  });

  it('does not probe a remote, malformed, or attachment-bound plain runner', async () => {
    const probe = vi.spyOn(process, 'kill');
    for (const [machineId, pid, expectedAttachmentId, expected] of [
      ['machine-other', 4321, undefined, null],
      ['machine-current', undefined, undefined, { status: 'incomplete', reason: 'missing_topology_proof' }],
      ['machine-current', 0, undefined, { status: 'incomplete', reason: 'missing_topology_proof' }],
      ['machine-current', '4321', undefined, { status: 'incomplete', reason: 'missing_topology_proof' }],
      ['machine-current', 4321, 'attachment-old', { status: 'incomplete', reason: 'attachment_mismatch' }],
    ] as const) {
      const sessionMetadata = { machineId, hostPid: pid, terminal: { mode: 'plain' } };
      await expect(recoverStrandedTerminalControlServiceability({
      credentials,
      happyHomeDir: '/happy-home',
      fetchSession: async () => createRawSession(sessionMetadata),
        currentMachineId: 'machine-current',
        sessionId: 'session-1',
        ...(expectedAttachmentId ? { expectedAttachment: { version: 2, attachmentId: expectedAttachmentId } } : {}),
        loadTerminalHostAdapters: async () => ({}),
        retireExactTerminalControlServiceability: async () => 'retired',
      })).resolves.toEqual(expected);
    }
    expect(probe).not.toHaveBeenCalled();
  });


  it('retires exact stranded serviceability only after the canonical host probe proves death', async () => {
    const evaluateLiveness = vi.fn(async () => ({ paneAlive: false, paneDead: true, observedAt: 200 }));
    const retireExactTerminalControlServiceability = vi.fn(async () => 'retired' as const);

    await expect(recoverStrandedTerminalControlServiceability({
      credentials,
      currentMachineId: 'machine-current',
      happyHomeDir: '/happy-home',
      sessionId: 'session-1',
      loadTerminalHostAdapters: async () => ({ tmux: createAdapter(evaluateLiveness) }),
      fetchSession: async () => createRawSession(createMetadata()),
      retireExactTerminalControlServiceability,
    })).resolves.toEqual({ status: 'stopped' });

    expect(evaluateLiveness).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'tmux',
      sessionName: 'happy-session',
      paneId: 'owned-pane',
    }));
    expect(retireExactTerminalControlServiceability).toHaveBeenCalledWith({
      sessionId: 'session-1',
      attachmentId: 'attachment-1',
      terminalMode: 'tmux',
    });
  });

  it('fails closed when the exact host is alive or its probe is inconclusive', async () => {
    const retire = vi.fn(async () => 'retired' as const);
    const run = async (evaluateLiveness: TerminalHostAdapter['evaluateLiveness']) => await recoverStrandedTerminalControlServiceability({
      credentials,
      currentMachineId: 'machine-current',
      happyHomeDir: '/happy-home',
      sessionId: 'session-1',
      loadTerminalHostAdapters: async () => ({ tmux: createAdapter(evaluateLiveness) }),
      fetchSession: async () => createRawSession(createMetadata()),
      retireExactTerminalControlServiceability: retire,
    });

    await expect(run(async () => ({ paneAlive: true, observedAt: 200 })))
      .resolves.toEqual({ status: 'incomplete', reason: 'tracked_runner_absent' });
    await expect(run(async () => ({ paneAlive: false, probeInconclusive: true, observedAt: 201 })))
      .resolves.toEqual({ status: 'incomplete', reason: 'missing_topology_proof' });
    expect(retire).not.toHaveBeenCalled();
  });

  it('does not probe or retire remote, retired, replacement, or unserviceable evidence', async () => {
    const evaluateLiveness = vi.fn(async () => ({ paneAlive: false, observedAt: 200 }));
    const retire = vi.fn(async () => 'retired' as const);
    const cases = [
      createMetadata({ machineId: 'machine-other' }),
      createMetadata({ terminal: {
        mode: 'tmux',
        tmux: { target: 'happy-session:owned-pane' },
        controlServiceabilityV1: { v: 1, attachmentId: 'attachment-1', state: 'unknown', observedAt: 100 },
      } }),
      createMetadata({ terminal: {
        mode: 'tmux',
        tmux: { target: 'happy-session:owned-pane' },
        controlServiceabilityV1: { v: 1, attachmentId: 'attachment-1', state: 'unknown', observedAt: 100, retired: true },
      } }),
      createMetadata({ terminal: {
        mode: 'plain',
        controlServiceabilityV1: { v: 1, attachmentId: 'attachment-1', state: 'recoverable_unservable', observedAt: 100 },
      } }),
    ];

    for (const metadata of cases) {
      await expect(recoverStrandedTerminalControlServiceability({
        credentials,
        currentMachineId: 'machine-current',
        happyHomeDir: '/happy-home',
        sessionId: 'session-1',
        loadTerminalHostAdapters: async () => ({ tmux: createAdapter(evaluateLiveness) }),
        fetchSession: async () => createRawSession(metadata),
        retireExactTerminalControlServiceability: retire,
      })).resolves.toEqual(
        (metadata.terminal as { mode?: string } | undefined)?.mode === 'plain'
          ? { status: 'incomplete', reason: 'missing_topology_proof' }
          : null,
      );
    }
    expect(evaluateLiveness).not.toHaveBeenCalled();
    expect(retire).not.toHaveBeenCalled();
  });

  it.each([
    ['ESRCH', { status: 'stopped' }],
    ['EPERM', { status: 'incomplete', reason: 'tracked_runner_absent' }],
    [null, { status: 'incomplete', reason: 'tracked_runner_absent' }],
  ])('stops a session whose borrowed terminal was released after its runner was lost (%s)', async (code, expected) => {
    // The person's own terminal outlives an abruptly killed runner. The daemon released the borrowed
    // attachment and retired its serviceability, so only the runner's absence can prove Stop.
    if (code !== 'ESRCH') processRunStateBoundary.servablePid = 4321;
    const probe = vi.spyOn(process, 'kill').mockImplementation(() => {
      if (code) throw Object.assign(new Error('process probe'), { code });
      return true;
    });
    const evaluateLiveness = vi.fn(async () => ({ paneAlive: true, observedAt: 200 }));
    const retire = vi.fn(async () => 'retired' as const);
    const metadata = createMetadata({
      hostPid: 4321,
      terminal: {
        mode: 'tmux',
        tmux: { target: 'happy-session:owned-pane' },
        controlServiceabilityV1: {
          v: 1, attachmentId: 'attachment-1', state: 'unknown', observedAt: 100, reason: 'attachment_retired', retired: true,
        },
      },
    });
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-retired-borrowed-stop-'));
    try {
      await expect(recoverStrandedTerminalControlServiceability({
        credentials,
        currentMachineId: 'machine-current',
        happyHomeDir,
        sessionId: 'session-1',
        loadTerminalHostAdapters: async () => ({ tmux: createAdapter(evaluateLiveness) }),
        fetchSession: async () => createRawSession(metadata),
        retireExactTerminalControlServiceability: retire,
      })).resolves.toEqual(expected);
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
    expect(probe).toHaveBeenCalledWith(4321, 0);
    expect(evaluateLiveness).not.toHaveBeenCalled();
    expect(retire).not.toHaveBeenCalled();
  });

  it.each([false, true])('recovers an exact ended borrowed pane without a runner PID (live replacement: %s)', async (replacement) => {
    const sessionId = 'session-1';
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-ended-borrowed-pane-'));
    const attachmentId = 'attachment-1' as BorrowedTerminalAttachmentInfo['attachmentId'];
    const terminal = { mode: 'tmux', tmux: { target: 'work:pane' } } as const;
    const attachment: BorrowedTerminalAttachmentInfo = {
      version: 3, lifecycle: 'borrowed', sessionId, attachmentId, terminal, updatedAt: 1,
      handle: { kind: 'tmux', sessionName: 'work', paneId: 'pane', attachmentId,
        attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' } },
    };
    const lock = replacement ? await acquireSessionRunnerLock({ sessionId, happyHomeDir }) : undefined;
    if (replacement) expect(lock?.ok).toBe(true);
    try {
      await expect(recoverStrandedTerminalControlServiceability({
        credentials, currentMachineId: 'machine-current', happyHomeDir, sessionId,
        expectedAttachment: attachment,
        loadTerminalHostAdapters: async () => ({ tmux: createAdapter(async () => ({ paneAlive: false, observedAt: 200 })) }),
        fetchSession: async () => createRawSession(createMetadata({ terminal: {
          ...terminal,
          controlServiceabilityV1: { v: 1, attachmentId, state: 'recoverable_unservable', observedAt: 100 },
        } })),
        retireExactTerminalControlServiceability: async () => 'retired',
      })).resolves.toEqual(replacement ? { status: 'incomplete', reason: 'tracked_runner_absent' } : { status: 'stopped' });
    } finally {
      if (lock?.ok) await lock.release();
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it.each(['attachment-1', 'replacement'])('checks exact borrowed custody before completing Stop (%s)', async (attachmentId) => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-borrowed-stop-'));
    const sessionId = 'session-1';
    const terminal = { mode: 'tmux', tmux: { target: 'work:pane' } } as const;
    const metadata = createMetadata({
      hostPid: 4321,
      terminal: {
        ...terminal,
        controlServiceabilityV1: {
          v: 1, attachmentId: 'attachment-1', state: 'unknown', observedAt: 100, reason: 'attachment_retired', retired: true,
        },
      },
    });
    const realKill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: number | string) => {
      if (pid === 4321) throw Object.assign(new Error('process probe'), { code: 'ESRCH' });
      return realKill(pid, signal);
    }) as typeof process.kill);
    const evaluateLiveness = vi.fn(async () => ({ paneAlive: true, observedAt: 200 }));
    const dispose = vi.fn(async () => undefined);
    const loadTerminalHostAdapters = async () => ({ tmux: { ...createAdapter(evaluateLiveness), dispose } });
    let unlinkFails = true;
    try {
      await writeTerminalAttachmentInfo({
        happyHomeDir,
        sessionId,
        attachmentId,
        lifecycle: 'borrowed',
        terminal,
        handle: {
          kind: 'tmux',
          sessionName: 'work',
          paneId: 'pane',
          attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' },
        },
      });
      const readAttachment = () => readTerminalAttachmentState({ happyHomeDir, sessionId });
      const stop = createStopSession({
        pidToTrackedSession: new Map(),
        readAttachmentState: readAttachment,
        removeAttachmentInfo: async (input) => {
          if (unlinkFails) throw Object.assign(new Error('descriptor unlink'), { code: 'EACCES' });
          return await removeTerminalAttachmentInfo({ ...input, happyHomeDir });
        },
        loadTerminalHostAdapters,
        recoverStrandedTerminalControlServiceability: async (input) => await recoverStrandedTerminalControlServiceability({
          credentials,
          currentMachineId: 'machine-current',
          happyHomeDir,
          fetchSession: async () => createRawSession(metadata),
          loadTerminalHostAdapters,
          retireExactTerminalControlServiceability: async () => 'retired',
          ...input,
        }),
        retireExactTerminalControlServiceability: async () => 'retired',
      });

      const isExact = attachmentId === 'attachment-1';
      await expect(stop(sessionId)).resolves.toEqual({
        status: 'incomplete',
        reason: isExact ? 'terminal_attachment_descriptor_retirement_failed' : 'attachment_mismatch',
      });
      await expect(readAttachment()).resolves.toMatchObject({ status: 'present', info: { attachmentId } });

      if (isExact) {
        unlinkFails = false;
        await expect(stop(sessionId)).resolves.toEqual({ status: 'stopped' });
        await expect(readAttachment()).resolves.toEqual({ status: 'absent' });
        await expect(stop(sessionId)).resolves.toEqual({ status: 'stopped' });
      }
      expect(evaluateLiveness).not.toHaveBeenCalled();
      expect(dispose).not.toHaveBeenCalled();
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('keeps Stop available when the exact borrowed native client cannot be retired', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-retained-native-stop-'));
    const sessionId = 'session-1';
    const attachmentId = 'attachment-1';
    const nativePid = 2_147_483_647;
    processRunStateBoundary.servablePid = nativePid;
    const terminal = { mode: 'tmux', tmux: { target: 'work:pane' } } as const;
    const retire = vi.fn(async () => 'retired' as const);
    const loadTerminalHostAdapters = async () => ({});
    try {
      await writeTerminalAttachmentInfo({
        happyHomeDir, sessionId, attachmentId, lifecycle: 'borrowed', terminal,
        handle: { kind: 'tmux', sessionName: 'work', paneId: 'pane',
          attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' } },
        nativeClientProcess: { pid: nativePid, processInstanceFingerprint: 'unobservable-exact-client' },
      });
      const readAttachment = () => readTerminalAttachmentState({ happyHomeDir, sessionId });
      const stop = createStopSession({
        pidToTrackedSession: new Map(),
        readAttachmentState: readAttachment,
        loadTerminalHostAdapters,
        recoverStrandedTerminalControlServiceability: async input => await recoverStrandedTerminalControlServiceability({
          credentials, currentMachineId: 'machine-current', happyHomeDir, loadTerminalHostAdapters,
          fetchSession: async () => createRawSession(createMetadata({ hostPid: nativePid - 1, terminal: {
            ...terminal,
            controlServiceabilityV1: { v: 1, attachmentId, state: 'servable', observedAt: 100 },
          } })),
          retireExactTerminalControlServiceability: retire,
          ...input,
        }),
        retireExactTerminalControlServiceability: retire,
      });

      await expect(stop(sessionId)).resolves.toEqual({ status: 'incomplete', reason: 'destroy_failed' });
      expect(retire).not.toHaveBeenCalled();
      await expect(readAttachment()).resolves.toMatchObject({ status: 'present', info: { attachmentId } });
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('distinguishes an unreadable runner lock from a live plain-session runner', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-unreadable-runner-lock-'));
    const sessionId = 'session-1';
    vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('process probe'), { code: 'ESRCH' });
    });
    try {
      const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId });
      if (!lockPath) throw new Error('test session must have a runner lock path');
      await mkdir(dirname(lockPath), { recursive: true });
      await writeFile(lockPath, '{');

      await expect(recoverStrandedTerminalControlServiceability({
        credentials,
        currentMachineId: 'machine-current',
        happyHomeDir,
        sessionId,
        loadTerminalHostAdapters: async () => ({}),
        fetchSession: async () => createRawSession({ machineId: 'machine-current', hostPid: 4321 }),
        retireExactTerminalControlServiceability: async () => 'retired',
      })).resolves.toEqual({ status: 'incomplete', reason: 'missing_topology_proof' });
    } finally {
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['plain', { machineId: 'machine-current', hostPid: 4321 }, { status: 'incomplete', reason: 'tracked_runner_absent' }],
    ['borrowed', createMetadata({
      hostPid: 4321,
      terminal: {
        mode: 'tmux',
        tmux: { target: 'happy-session:owned-pane' },
        controlServiceabilityV1: {
          v: 1, attachmentId: 'attachment-1', state: 'unknown', observedAt: 100, reason: 'attachment_retired', retired: true,
        },
      },
    }), { status: 'incomplete', reason: 'tracked_runner_absent' }],
  ])('does not stop a %s session whose replacement runner has started but not yet rewritten hostPid', async (_kind, metadata, expected) => {
    // A resumed runner claims the session runner lock before it connects or writes metadata, so
    // in that window the metadata still names the dead predecessor while the replacement is live.
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-stop-recovery-'));
    const realKill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
      if (pid === 4321) throw Object.assign(new Error('process probe'), { code: 'ESRCH' });
      return realKill(pid, signal);
    }) as typeof process.kill);
    const lock = await acquireSessionRunnerLock({ sessionId: 'session-1', happyHomeDir });
    expect(lock.ok).toBe(true);
    const retire = vi.fn(async () => 'retired' as const);
    try {
      await expect(recoverStrandedTerminalControlServiceability({
        credentials,
        currentMachineId: 'machine-current',
        happyHomeDir,
        sessionId: 'session-1',
        loadTerminalHostAdapters: async () => ({}),
        fetchSession: async () => createRawSession(metadata),
        retireExactTerminalControlServiceability: retire,
      })).resolves.toEqual(expected);
      expect(retire).not.toHaveBeenCalled();
    } finally {
      if (lock.ok) await lock.release();
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['plain', { machineId: 'machine-current', hostPid: 4321 }, { status: 'incomplete', reason: 'tracked_runner_absent' }],
    ['borrowed', createMetadata({
      hostPid: 4321,
      terminal: {
        mode: 'tmux',
        tmux: { target: 'happy-session:owned-pane' },
        controlServiceabilityV1: {
          v: 1, attachmentId: 'attachment-1', state: 'unknown', observedAt: 100, reason: 'attachment_retired', retired: true,
        },
      },
    }), { status: 'incomplete', reason: 'tracked_runner_absent' }],
  ])('does not stop a %s session whose replacement runner is suspended before rewriting hostPid', async (_kind, metadata, expected) => {
    // A SIGSTOPped replacement still holds the session runner lock and resumes on SIGCONT.
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-stop-recovery-'));
    const realKill = process.kill.bind(process);
    vi.spyOn(process, 'kill').mockImplementation(((pid: number, signal?: string | number) => {
      if (pid === 4321) throw Object.assign(new Error('process probe'), { code: 'ESRCH' });
      return realKill(pid, signal);
    }) as typeof process.kill);
    const lock = await acquireSessionRunnerLock({
      sessionId: 'session-1',
      happyHomeDir,
      getCurrentProcessCommandHash: async () => hashProcessCommand(SUSPENDED_RUNNER_COMMAND),
    });
    expect(lock.ok).toBe(true);
    processRunStateBoundary.stoppedPid = process.pid;
    try {
      await expect(recoverStrandedTerminalControlServiceability({
        credentials,
        currentMachineId: 'machine-current',
        happyHomeDir,
        sessionId: 'session-1',
        loadTerminalHostAdapters: async () => ({}),
        fetchSession: async () => createRawSession(metadata),
        retireExactTerminalControlServiceability: vi.fn(async () => 'retired' as const),
      })).resolves.toEqual(expected);
    } finally {
      processRunStateBoundary.stoppedPid = null;
      if (lock.ok) await lock.release();
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('still stops when the only runner lock is the stale one a killed predecessor left behind', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-stop-recovery-'));
    vi.spyOn(process, 'kill').mockImplementation(((pid: number) => {
      if (pid === 4321) throw Object.assign(new Error('process probe'), { code: 'ESRCH' });
      return true;
    }) as typeof process.kill);
    const stale = await acquireSessionRunnerLock({
      sessionId: 'session-1',
      happyHomeDir,
      pid: 4321,
      getCurrentProcessCommandHash: async () => null,
      getProcessInstanceFingerprint: () => null,
    });
    expect(stale.ok).toBe(true);
    try {
      await expect(recoverStrandedTerminalControlServiceability({
        credentials,
        currentMachineId: 'machine-current',
        happyHomeDir,
        sessionId: 'session-1',
        loadTerminalHostAdapters: async () => ({}),
        fetchSession: async () => createRawSession({ machineId: 'machine-current', hostPid: 4321 }),
        retireExactTerminalControlServiceability: vi.fn(async () => 'retired' as const),
      })).resolves.toEqual({ status: 'stopped' });
    } finally {
      if (stale.ok) await stale.release();
      await rm(happyHomeDir, { recursive: true, force: true });
    }
  });

  it('does not claim success when a replacement wins the exact retirement fence', async () => {
    await expect(recoverStrandedTerminalControlServiceability({
      credentials,
      currentMachineId: 'machine-current',
      happyHomeDir: '/happy-home',
      sessionId: 'session-1',
      loadTerminalHostAdapters: async () => ({
        tmux: createAdapter(async () => ({ paneAlive: false, observedAt: 200 })),
      }),
      fetchSession: async () => createRawSession(createMetadata()),
      retireExactTerminalControlServiceability: async () => 'superseded',
    })).resolves.toEqual({ status: 'incomplete', reason: 'attachment_mismatch' });
  });

  it('reproves a pinned dead host so local cleanup can retry after server retirement', async () => {
    const evaluateLiveness = vi.fn(async () => ({ paneAlive: false, paneDead: true, observedAt: 200 }));
    const retireExactTerminalControlServiceability = vi.fn(async () => 'retired' as const);
    const retiredMetadata = createMetadata({
      terminal: {
        mode: 'tmux',
        tmux: { target: 'happy-session:owned-pane' },
        controlServiceabilityV1: {
          v: 1,
          attachmentId: 'attachment-1',
          state: 'recoverable_unservable',
          observedAt: 100,
          retired: true,
        },
      },
    });

    await expect(recoverStrandedTerminalControlServiceability({
      credentials,
      currentMachineId: 'machine-current',
      happyHomeDir: '/happy-home',
      sessionId: 'session-1',
      expectedAttachment: { version: 2, attachmentId: 'attachment-1' },
      loadTerminalHostAdapters: async () => ({ tmux: createAdapter(evaluateLiveness) }),
      fetchSession: async () => createRawSession(retiredMetadata),
      retireExactTerminalControlServiceability,
    })).resolves.toEqual({ status: 'stopped' });
    expect(evaluateLiveness).toHaveBeenCalledOnce();
    expect(retireExactTerminalControlServiceability).not.toHaveBeenCalled();
  });

  it('does not probe or retire serviceability for a replacement attachment', async () => {
    const evaluateLiveness = vi.fn(async () => ({ paneAlive: false, observedAt: 200 }));
    const retireExactTerminalControlServiceability = vi.fn(async () => 'retired' as const);
    const request = {
      credentials,
      currentMachineId: 'machine-current',
      happyHomeDir: '/happy-home',
      sessionId: 'session-1',
      expectedAttachment: { version: 2 as const, attachmentId: 'attachment-local' },
      loadTerminalHostAdapters: async () => ({ tmux: createAdapter(evaluateLiveness) }),
      fetchSession: async () => createRawSession(createMetadata()),
      retireExactTerminalControlServiceability,
    };

    await expect(recoverStrandedTerminalControlServiceability(request))
      .resolves.toEqual({ status: 'incomplete', reason: 'attachment_mismatch' });
    expect(evaluateLiveness).not.toHaveBeenCalled();
    expect(retireExactTerminalControlServiceability).not.toHaveBeenCalled();
  });
});
