import { afterEach, describe, expect, it, vi } from 'vitest';

import type { TerminalHostAdapter } from '@/integrations/terminalHost/_types';
import type { Credentials } from '@/persistence';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import type { BorrowedTerminalAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';

import { proveStrandedBorrowedRunnerExit, recoverStrandedTerminalControlServiceability } from './recoverStrandedTerminalControlServiceability';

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
  afterEach(() => vi.restoreAllMocks());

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
    await expect(proveStrandedBorrowedRunnerExit({
      credentials, currentMachineId: 'machine-current', sessionId: 'session-1', attachmentInfo,
      fetchSession: async () => createRawSession(createMetadata({ hostPid: exitedRunnerPid, terminal: {
        ...terminal,
        ...(projection ? { controlServiceabilityV1: { v: 1, attachmentId: projection, state: 'servable', observedAt: 100 } } : {}),
      } })),
    })).resolves.toBe(projection !== 'replacement');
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
        expectedAttachmentId,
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
      expectedAttachmentId: 'attachment-1',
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
      expectedAttachmentId: 'attachment-local',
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
