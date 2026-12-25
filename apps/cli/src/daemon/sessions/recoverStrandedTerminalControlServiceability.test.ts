import { afterEach, describe, expect, it, vi } from 'vitest';
import { acquireSessionRunnerLock } from '../sessionRunnerLock';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TerminalAttachmentId, TerminalHostAdapter } from '@happier-dev/agents';
import axios from 'axios';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import { SessionMetadataTuplePatchV1Schema, SessionSystemSessionV1Schema } from '@happier-dev/protocol';
import { retireExactTerminalControlServiceability } from './retireTerminalControlServiceability';
import { createStopSession } from './stopSession';
import { retireObservedSessionRunnerMetadata } from './plainRunnerRetirement';

import { createHerdrCoreTerminalHostAdapter } from '@/integrations/herdrCore/adapter';
import { managedHerdrCoreTerminal, withHerdrCoreApi } from '@/integrations/herdrCore/herdrCoreApi.testkit';
import { readTerminalHostAttachmentInfo, writeTerminalAttachmentInfo, writeTerminalHostAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';

import { recoverStrandedTerminalControlServiceability } from './recoverStrandedTerminalControlServiceability';

function adapter(evaluateLiveness: TerminalHostAdapter['evaluateLiveness']): TerminalHostAdapter {
  return {
    kind: 'tmux',
    createOrAttachHost: vi.fn(),
    injectUserPrompt: vi.fn(),
    interruptTurn: vi.fn(),
    evaluateLiveness,
    dispose: vi.fn(),
  };
}

function metadata(machineId = 'machine-current'): Record<string, unknown> {
  return {
    machineId,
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
  };
}

function params(input: Readonly<{
  evaluateLiveness: TerminalHostAdapter['evaluateLiveness'];
  metadata?: Record<string, unknown>;
  retire?: () => Promise<'retired' | 'superseded'>;
  expectedAttachmentId?: string;
}>) {
  return {
    credentials: { token: 'token', encryption: null },
    currentMachineId: 'machine-current',
    sessionId: 'session-1',
    ...(input.expectedAttachmentId ? { expectedAttachmentId: input.expectedAttachmentId } : {}),
    loadTerminalHostAdapters: async () => ({ tmux: adapter(input.evaluateLiveness) }),
    fetchSession: async () => createSessionRecordFixture({
      id: 'session-1',
      encryptionMode: 'plain',
      metadataLayoutVersion: 0,
      metadata: JSON.stringify(input.metadata ?? metadata()),
    }),
    resolveAccountEncryptionMode: async () => 'plain' as const,
    retireExactTerminalControlServiceability: vi.fn(input.retire ?? (async () => 'retired' as const)),
  };
}

describe('recoverStrandedTerminalControlServiceability', () => {
  afterEach(() => vi.restoreAllMocks());

  it('waits for the Account authorization before reading the encryption mode', async () => {
    const http = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200,
      data: { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } });
    const { resolveAccountEncryptionMode: _injected, ...input } = params({
      evaluateLiveness: async () => ({ paneAlive: false, observedAt: 1 }),
    });
    const recover = (headers: Record<string, string> | null) => recoverStrandedTerminalControlServiceability({
      ...input, fetchSession: async () => null, resolveAuthorizationHeaders: async () => headers,
    });

    await recover({ Authorization: 'Bearer stop-requester' });
    expect(http.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer stop-requester' });
    await expect(recover(null)).rejects.toThrow('Terminal recovery Account authorization unavailable');
  });

  it.each(['retired', 'unproven', 'unproven-plain', 'unproven-replacement', 'replacement', 'replacement observation', 'failed-start', 'archived-failed-start', 'inactive-live-runner'] as const)(
    'settles Stop from current plain runner evidence (%s)', async state => {
      await withConfiguredDaemonTestHome({ prefix: 'stop-topology-' }, async ({ homeDir }) => {
        const failedStart = state === 'failed-start' || state === 'archived-failed-start';
        const unrecorded = state === 'unproven' || state === 'unproven-plain' || state === 'unproven-replacement';
        const base = { ...createTestMetadata({ machineId: 'machine-current' }),
          systemSessionV1: SessionSystemSessionV1Schema.parse({ v: 1, key: 'voice_conversation', hidden: true }),
          ...(state === 'unproven-plain' ? { terminal: { mode: 'plain' } } : {}),
        };
        const metadata = state === 'inactive-live-runner' ? { ...base, hostPid: process.pid }
          : unrecorded || failedStart ? base : await retireObservedSessionRunnerMetadata({
          metadata: { ...base, hostPid: 999_123_456, hostProcessStartTimeMs: 1, lifecycleState: 'running' },
          expectedRunner: { pid: 999_123_456, startTimeMs: 1 },
          trackedSession: { trackingKey: legacyPidSessionTrackingKey(999_123_456), pid: 999_123_456, startedBy: 'daemon' }, sessionId: 'session-1', happyHomeDir: homeDir,
        });
        const input = params({ evaluateLiveness: async () => ({ paneAlive: false, observedAt: 1 }), metadata });
        const raw = await input.fetchSession();
        raw.active = unrecorded;
        raw.archivedAt = state === 'archived-failed-start' ? 200 : null;
        // The real owner detail retains its explicit recipient role across migration.
        raw.share = null;
        // Home HTTP is the boundary. Stop, recovery, owner-envelope opening,
        // currentness and the fenced retirement writer remain real.
        vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
          data: String(url).includes('/v2/sessions/') ? { session: state === 'replacement' || state === 'unproven-replacement'
            ? { ...raw, metadata: JSON.stringify({ machineId: 'machine-current', hostPid: 1234,
                terminal: { mode: 'plain' } }) }
            : state === 'replacement observation' ? { ...raw, metadata: JSON.stringify({ machineId: 'machine-current',
                terminal: { mode: 'plain', controlServiceabilityV1: { v: 1, state: 'unknown', retired: true, observedAt: 101 } } }) }
            : raw }
            : { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
        }));
        const patch = vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
          const request = SessionMetadataTuplePatchV1Schema.parse(body);
          if (request.mode === 'owner_migration') {
            raw.metadataLayoutVersion = 1;
            raw.metadata = request.target.sharedMetadata.ciphertext;
            raw.metadataVersion += 1;
            raw.ownerMetadata = request.target.ownerMetadata;
            raw.agentState = request.target.agentState.ciphertext;
            raw.agentStateVersion = raw.agentStateVersion! + 1;
            if (request.target.displayProjectionV1 === null) delete raw.displayProjectionV1;
            else if (request.target.displayProjectionV1 !== undefined) raw.displayProjectionV1 = request.target.displayProjectionV1;
          } else if (request.mode === 'owner') {
            raw.ownerMetadata = request.ownerMetadata;
            raw.agentState = request.agentState.ciphertext;
            raw.agentStateVersion = raw.agentStateVersion! + 1;
          } else throw new Error(`Unexpected retirement patch: ${request.mode}`);
          return { status: 200, data: { success: true, metadataLayoutVersion: 1,
            sharedMetadata: { version: raw.metadataVersion }, agentState: { version: raw.agentStateVersion } } };
        });
        let retirementFailure = '';
        const stop = createStopSession({ trackedSessionsByKey: new Map(),
          recoverStrandedTerminalControlServiceability: recovery => recoverStrandedTerminalControlServiceability({
            ...input, ...recovery, fetchSession: async () => raw,
            retireExactTerminalControlServiceability: retirement => retireExactTerminalControlServiceability({
              ...input, ...retirement,
            }).catch(error => {
              retirementFailure = error instanceof Error ? error.message : String(error);
              throw error;
            }),
          }),
        });
        const stopped = await stop('session-1');
        const settles = state === 'retired' || state === 'unproven' || state === 'unproven-plain' || failedStart;
        expect(stopped, retirementFailure).toEqual(settles ? { status: 'stopped' }
          : { status: 'incomplete', reason: state === 'inactive-live-runner' ? 'tracked_runner_absent' : 'attachment_mismatch' });
        if (settles) {
          expect(tryDecryptSessionOwnerMetadataView({ credentials: input.credentials,
            accountEncryptionMode: 'plain', rawSession: raw })).toMatchObject({ lifecycleState: 'stopped' });
          const writes = patch.mock.calls.length;
          expect(await stop('session-1'), retirementFailure).toEqual({ status: 'stopped' });
          expect(patch).toHaveBeenCalledTimes(writes);
        } else {
          expect(patch).not.toHaveBeenCalled();
          if (failedStart) expect(await stop('session-1')).toEqual({ status: 'stopped' });
        }
      });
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
      credentials: { token: 'token', encryption: null },
      resolveAccountEncryptionMode: async () => 'plain' as const,
      fetchSession: async () => createSessionRecordFixture({ id: 'session-1', encryptionMode: 'plain', metadataLayoutVersion: 0, metadata: JSON.stringify(sessionMetadata) }),
      currentMachineId: 'machine-current',
      sessionId: 'session-1',
      loadTerminalHostAdapters: async () => ({}),
      retireExactTerminalControlServiceability: retire,
    })).resolves.toEqual(expected);
    expect(retire).not.toHaveBeenCalled();
  });

  it('settles a repeated Stop of a stopped hosted Session while its shared host keeps running', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'stop-hosted-repeat-' }, async () => {
      // The session host outlives each hosted Session, so the retained hostPid stays live.
      const hostPid = process.pid;
      const input = params({ evaluateLiveness: async () => ({ paneAlive: false, observedAt: 1 }),
        metadata: { ...createTestMetadata({ machineId: 'machine-current' }), hostPid,
          hostProcessStartTimeMs: 1, lifecycleState: 'running', terminal: { mode: 'plain' } } });
      const raw = await input.fetchSession();
      raw.active = true;
      raw.share = null;
      vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
        data: String(url).includes('/v2/sessions/') ? { session: raw }
          : { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } }));
      const patch = vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
        const request = SessionMetadataTuplePatchV1Schema.parse(body);
        if (request.mode === 'owner_migration') {
          raw.metadataLayoutVersion = 1;
          raw.metadata = request.target.sharedMetadata.ciphertext;
          raw.metadataVersion += 1;
          raw.ownerMetadata = request.target.ownerMetadata;
          raw.agentState = request.target.agentState.ciphertext;
          raw.agentStateVersion = raw.agentStateVersion! + 1;
        } else if (request.mode === 'owner') {
          raw.ownerMetadata = request.ownerMetadata;
          raw.agentState = request.agentState.ciphertext;
          raw.agentStateVersion = raw.agentStateVersion! + 1;
        } else throw new Error(`Unexpected retirement patch: ${request.mode}`);
        return { status: 200, data: { success: true, metadataLayoutVersion: 1,
          sharedMetadata: { version: raw.metadataVersion }, agentState: { version: raw.agentStateVersion } } };
      });
      // First Stop: the host's per-Session end report retires this hosted Session.
      await expect(retireExactTerminalControlServiceability({ ...input, stoppedAt: 50, terminalMode: 'plain',
        expectedRunner: { pid: hostPid, startTimeMs: 1, hostedSessionEndReported: Promise.resolve(true) } })).resolves.toBe('retired');
      raw.active = false;
      expect(tryDecryptSessionOwnerMetadataView({ credentials: input.credentials, accountEncryptionMode: 'plain',
        rawSession: raw })).toMatchObject({ hostPid, lifecycleState: 'stopped' });
      const writes = patch.mock.calls.length;

      const stop = createStopSession({ trackedSessionsByKey: new Map(),
        recoverStrandedTerminalControlServiceability: recovery => recoverStrandedTerminalControlServiceability({
          ...input, ...recovery, fetchSession: async () => raw,
          retireExactTerminalControlServiceability: retirement => retireExactTerminalControlServiceability({ ...input, ...retirement }),
        }),
      });
      await expect(stop('session-1')).resolves.toEqual({ status: 'stopped' });
      expect(patch).toHaveBeenCalledTimes(writes);
    });
  });

  it('does not probe a remote, malformed, or attachment-bound plain runner', async () => {
    const probe = vi.spyOn(process, 'kill');
    for (const [machineId, pid, active, expectedAttachmentId, expected] of [
      ['machine-other', 4321, false, undefined, null],
      ['machine-current', undefined, true, undefined, { status: 'stopped' }],
      ['machine-current', 0, false, undefined, { status: 'incomplete', reason: 'missing_topology_proof' }],
      ['machine-current', '4321', false, undefined, { status: 'incomplete', reason: 'missing_topology_proof' }],
      ['machine-current', 4321, false, 'attachment-old', { status: 'incomplete', reason: 'attachment_mismatch' }],
    ] as const) {
      const sessionMetadata = { machineId, hostPid: pid, terminal: { mode: 'plain' } };
      await expect(recoverStrandedTerminalControlServiceability({
      credentials: { token: 'token', encryption: null },
      resolveAccountEncryptionMode: async () => 'plain' as const,
      fetchSession: async () => createSessionRecordFixture({ id: 'session-1', active, encryptionMode: 'plain', metadataLayoutVersion: 0, metadata: JSON.stringify(sessionMetadata) }),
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
    const input = params({ evaluateLiveness: async () => ({ paneAlive: false, paneDead: true, observedAt: 200 }) });
    await expect(recoverStrandedTerminalControlServiceability(input)).resolves.toEqual({ status: 'stopped' });
    expect(input.retireExactTerminalControlServiceability).toHaveBeenCalledWith({
      sessionId: 'session-1',
      attachmentId: 'attachment-1',
      terminalMode: 'tmux',
    });
  });

  it.skipIf(process.platform === 'win32').each(['exact', 'missing', 'replaced', 'different_socket'] as const)(
    'recovers stranded Core serviceability with the exact local descriptor (%s)', async (evidence) => {
      await withConfiguredDaemonTestHome({ prefix: 'stop-core-stranded-' }, async ({ homeDir }) => {
        await withHerdrCoreApi(async (api) => {
          const sessionId = 'session-1';
          const attachmentId = 'attachment-1' as TerminalAttachmentId;
          const identity = { sessionName: 'managed-session', socketPath: api.socketPath, terminalId: 't1' };
          api.addTerminal({ address: identity.terminalId, ...managedHerdrCoreTerminal(identity.sessionName), state: 'finished' });
          if (evidence !== 'missing') {
            await writeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId,
              handle: {
                ...identity,
                ...(evidence === 'replaced' ? {} : { attachmentId }),
                kind: 'herdr_core', paneId: identity.terminalId,
                attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine' },
              },
            });
          }
          const adapter = createHerdrCoreTerminalHostAdapter({ socketPath: null, actionTimeoutMs: 200 });
          const adapters = { herdr_core: adapter };
          const input = {
            ...params({
              evaluateLiveness: async () => ({ paneAlive: false, observedAt: 1 }),
              expectedAttachmentId: attachmentId,
              metadata: { machineId: 'machine-current', terminal: {
                mode: 'herdr_core',
                herdrCore: evidence === 'different_socket' ? { ...identity, socketPath: `${identity.socketPath}.other` } : identity,
                controlServiceabilityV1: {
                  v: 1, attachmentId, state: 'recoverable_unservable', observedAt: 100,
                },
              } },
            }),
            loadTerminalHostAdapters: async () => adapters,
          };
          if (evidence === 'exact') {
            const stop = createStopSession({ trackedSessionsByKey: new Map(), terminalHostAdapters: adapters,
              recoverStrandedTerminalControlServiceability: recovery => recoverStrandedTerminalControlServiceability({ ...input, ...recovery }),
            });
            await expect(stop(sessionId)).resolves.toEqual({ status: 'stopped' });
            await expect(readTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId })).resolves.toBeNull();
            expect(api.terminals.has(identity.terminalId)).toBe(false);
            expect(input.retireExactTerminalControlServiceability).toHaveBeenCalledWith(expect.objectContaining({
              sessionId, attachmentId, terminalMode: 'herdr_core',
            }));
          } else {
            await expect(recoverStrandedTerminalControlServiceability(input)).resolves.toEqual({
              status: 'incomplete', reason: evidence === 'missing' ? 'missing_topology_proof' : 'attachment_mismatch',
            });
            expect(api.requests).toEqual([]);
            expect(input.retireExactTerminalControlServiceability).not.toHaveBeenCalled();
          }
        });
      });
    });

  it('resolves an exact stranded Agent Manager descriptor before reporting the unavailable adapter', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'stop-agent-manager-stranded-' }, async ({ homeDir }) => {
      const sessionId = 'session-1';
      const attachmentId = 'attachment-1' as TerminalAttachmentId;
      const identity = {
        terminalId: '0123abcd', sessionName: 'am_0123abcd', paneId: '@1', socketPath: '/tmp/agentmgr',
      };
      const input = {
        ...params({
          evaluateLiveness: async () => ({ paneAlive: false, observedAt: 1 }),
          expectedAttachmentId: attachmentId,
          metadata: { machineId: 'machine-current', terminal: {
            mode: 'agent_manager', agentManager: identity,
            controlServiceabilityV1: {
              v: 1, attachmentId, state: 'recoverable_unservable', observedAt: 100,
            },
          } },
        }),
        loadTerminalHostAdapters: async () => ({}),
      };
      await expect(recoverStrandedTerminalControlServiceability(input)).resolves.toEqual({
        status: 'incomplete', reason: 'missing_topology_proof',
      });
      await writeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId,
        handle: {
          ...identity, attachmentId, kind: 'agent_manager',
          attachMetadata: { attachStrategy: 'terminal_host', topology: 'exclusive', locality: 'same_machine' },
        },
      });
      await expect(recoverStrandedTerminalControlServiceability(input)).resolves.toEqual({
        status: 'incomplete', reason: 'terminal_host_adapter_unavailable',
      });
      expect(input.retireExactTerminalControlServiceability).not.toHaveBeenCalled();
    });
  });

  it.each(['matching', 'replacement', 'already released', 'already released, runner locked'] as const)(
    'handles the %s borrowed descriptor after an observed runner exit', async (descriptor) => {
    await withConfiguredDaemonTestHome({ prefix: 'stop-borrowed-runner-exited-' }, async ({ homeDir }) => {
      const sessionId = 'session-1';
      const attachmentId = 'attachment-1' as TerminalAttachmentId;
      const identity = { sessionName: 'user-terminal', socketPath: '/private/herdr.test', terminalId: 't1', paneId: 'w1:p2' };
      const localAttachmentId = descriptor === 'matching' ? attachmentId : 'attachment-replacement' as TerminalAttachmentId;
      // The client ended first: its release already removed the descriptor, then the runner died.
      const alreadyReleased = descriptor.startsWith('already released');
      await writeTerminalAttachmentInfo({ happyHomeDir: homeDir, sessionId, terminal: { mode: 'herdr', herdr: identity } });
      if (!alreadyReleased) await writeTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId, lifecycle: 'borrowed',
        handle: { ...identity, attachmentId: localAttachmentId, kind: 'herdr',
          attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine' } },
      });
      const lock = descriptor === 'already released, runner locked'
        ? await acquireSessionRunnerLock({ happyHomeDir: homeDir, sessionId }) : null;
      const input = params({
        evaluateLiveness: async () => ({ paneAlive: true, observedAt: 200 }),
        metadata: {
          ...createTestMetadata({ machineId: 'machine-current' }), startedBy: 'terminal',
          ...(alreadyReleased ? { lifecycleState: 'running' } : { lifecycleState: 'stopped', lifecycleStateSince: 100 }),
          terminal: { mode: 'herdr', herdr: identity, controlServiceabilityV1: {
            v: 1, attachmentId, state: 'unknown', reason: 'attachment_retired', observedAt: 100, retired: true,
          } },
        },
      });
      const raw = await input.fetchSession();
      raw.active = false;
      raw.share = null;
      vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
        data: String(url).includes('/v2/sessions/') ? { session: raw }
          : { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      }));
      const patch = vi.spyOn(axios, 'patch').mockImplementation(async (_url, body) => {
        const request = SessionMetadataTuplePatchV1Schema.parse(body);
        if (request.mode === 'owner_migration') {
          raw.metadataLayoutVersion = 1;
          raw.metadata = request.target.sharedMetadata.ciphertext;
          raw.metadataVersion += 1;
          raw.ownerMetadata = request.target.ownerMetadata;
          raw.agentState = request.target.agentState.ciphertext;
          raw.agentStateVersion = raw.agentStateVersion! + 1;
          if (request.target.displayProjectionV1 === null) delete raw.displayProjectionV1;
          else if (request.target.displayProjectionV1 !== undefined) raw.displayProjectionV1 = request.target.displayProjectionV1;
        } else if (request.mode === 'owner') {
          raw.ownerMetadata = request.ownerMetadata;
          raw.agentState = request.agentState.ciphertext;
          raw.agentStateVersion = raw.agentStateVersion! + 1;
        } else throw new Error(`Unexpected retirement patch: ${request.mode}`);
        return { status: 200, data: { success: true, metadataLayoutVersion: 1,
          sharedMetadata: { version: raw.metadataVersion }, agentState: { version: raw.agentStateVersion } } };
      });
      // The pane is a live external terminal. Stop releases the local association only.
      const borrowedPane = { ...adapter(async () => ({ paneAlive: true, observedAt: 200 })), kind: 'herdr' as const };
      const loadTerminalHostAdapters = async () => ({ herdr: borrowedPane });
      const stop = createStopSession({ trackedSessionsByKey: new Map(), loadTerminalHostAdapters,
        recoverStrandedTerminalControlServiceability: recovery => recoverStrandedTerminalControlServiceability({
          ...input, ...recovery, fetchSession: async () => raw, loadTerminalHostAdapters,
          retireExactTerminalControlServiceability: retirement => retireExactTerminalControlServiceability({
            ...input, ...retirement,
          }),
        }),
      });
      const readLocalAttachment = () => readTerminalHostAttachmentInfo({ happyHomeDir: homeDir, sessionId });
      if (descriptor === 'replacement') {
        await expect(stop(sessionId)).resolves.toEqual({ status: 'incomplete', reason: 'attachment_mismatch' });
        await expect(readLocalAttachment()).resolves.toMatchObject({ attachmentId: localAttachmentId });
        expect(patch).not.toHaveBeenCalled();
      } else if (lock) {
        if (!lock.ok) throw new Error('Expected to hold the runner lock');
        await expect(stop(sessionId)).resolves.toEqual({ status: 'incomplete', reason: 'tracked_runner_absent' });
        expect(patch).not.toHaveBeenCalled();
        await lock.release();
      } else {
        await expect(stop(sessionId)).resolves.toEqual({ status: 'stopped' });
        await expect(readLocalAttachment()).resolves.toBeNull();
        expect(tryDecryptSessionOwnerMetadataView({ credentials: input.credentials, accountEncryptionMode: 'plain',
          rawSession: raw })).toMatchObject({ lifecycleState: 'stopped' });
      }
      expect(borrowedPane.dispose).not.toHaveBeenCalled();
    });
  });

  it.each([
    [{ paneAlive: true, observedAt: 200 }, 'tracked_runner_absent'],
    [{ paneAlive: false, probeInconclusive: true, observedAt: 200 }, 'missing_topology_proof'],
  ] as const)('preserves the owned-host probe on explicit Stop without a descriptor (%j)', async (liveness, reason) => {
    await withConfiguredDaemonTestHome({ prefix: 'stop-owned-no-descriptor-' }, async () => {
      const restored = metadata();
      const terminal = restored.terminal as { controlServiceabilityV1: Record<string, unknown> };
      terminal.controlServiceabilityV1 = { ...terminal.controlServiceabilityV1,
        state: 'unknown', reason: 'attachment_retired', retired: true };
      const input = params({ evaluateLiveness: async () => liveness, metadata: { ...restored,
        lifecycleState: 'stopped', lifecycleStateSince: 100 } });
      const raw = await input.fetchSession();
      raw.active = false;
      raw.share = null;
      vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200,
        data: String(url).includes('/v2/sessions/') ? { session: raw }
          : { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 },
      }));
      const stop = createStopSession({ trackedSessionsByKey: new Map(),
        recoverStrandedTerminalControlServiceability: recovery => recoverStrandedTerminalControlServiceability({
          ...input, ...recovery, fetchSession: async () => raw,
          retireExactTerminalControlServiceability: retirement => retireExactTerminalControlServiceability({
            ...input, ...retirement,
          }),
        }),
      });
      await expect(stop('session-1')).resolves.toEqual({ status: 'incomplete', reason });
    });
  });

  it('fails closed for alive, inconclusive, remote, or superseded terminal evidence', async () => {
    await expect(recoverStrandedTerminalControlServiceability(params({
      evaluateLiveness: async () => ({ paneAlive: true, observedAt: 200 }),
    }))).resolves.toEqual({ status: 'incomplete', reason: 'tracked_runner_absent' });
    await expect(recoverStrandedTerminalControlServiceability(params({
      evaluateLiveness: async () => ({ paneAlive: false, probeInconclusive: true, observedAt: 200 }),
    }))).resolves.toEqual({ status: 'incomplete', reason: 'missing_topology_proof' });
    await expect(recoverStrandedTerminalControlServiceability(params({
      evaluateLiveness: async () => ({ paneAlive: false, paneDead: true, observedAt: 200 }),
      metadata: metadata('machine-other'),
    }))).resolves.toBeNull();
    await expect(recoverStrandedTerminalControlServiceability(params({
      evaluateLiveness: async () => ({ paneAlive: false, paneDead: true, observedAt: 200 }),
      retire: async () => 'superseded',
    }))).resolves.toEqual({ status: 'incomplete', reason: 'attachment_mismatch' });
  });

  it('does not manufacture a probe identity for current Dev zellij or Windows metadata', async () => {
    for (const terminal of [
      { mode: 'zellij' },
      { mode: 'windows_console', windows: { host: 'console' } },
    ]) {
      await expect(recoverStrandedTerminalControlServiceability(params({
        evaluateLiveness: async () => ({ paneAlive: false, paneDead: true, observedAt: 200 }),
        metadata: {
          machineId: 'machine-current',
          terminal: {
            ...terminal,
            controlServiceabilityV1: {
              v: 1,
              attachmentId: 'attachment-1',
              state: 'recoverable_unservable',
              observedAt: 100,
            },
          },
        },
      }))).resolves.toEqual({ status: 'incomplete', reason: 'missing_topology_proof' });
    }
  });

  it('reproves a pinned dead host so local cleanup can retry after server retirement', async () => {
    const retiredMetadata = metadata();
    const terminal = retiredMetadata.terminal as { controlServiceabilityV1: Record<string, unknown> };
    terminal.controlServiceabilityV1.retired = true;
    const input = params({
      evaluateLiveness: async () => ({ paneAlive: false, paneDead: true, observedAt: 200 }),
      metadata: retiredMetadata,
      expectedAttachmentId: 'attachment-1',
    });

    await expect(recoverStrandedTerminalControlServiceability(input))
      .resolves.toEqual({ status: 'stopped' });
    expect(input.retireExactTerminalControlServiceability).not.toHaveBeenCalled();
  });

  it.each([
    [{ paneAlive: false, paneDead: true, observedAt: 200 }, { status: 'stopped' }],
    [{ paneAlive: true, observedAt: 200 }, { status: 'incomplete', reason: 'tracked_runner_absent' }],
    [{ paneAlive: false, probeInconclusive: true, observedAt: 200 }, { status: 'incomplete', reason: 'missing_topology_proof' }],
  ] as const)('reproves a retired host for repeated Stop after tracked-runner settlement (%j)', async (liveness, expected) => {
    const retiredMetadata = metadata();
    const terminal = retiredMetadata.terminal as { controlServiceabilityV1: Record<string, unknown> };
    // The real retirement producer leaves the exact tmux target but clears serviceability.
    terminal.controlServiceabilityV1 = { ...terminal.controlServiceabilityV1,
      state: 'unknown', reason: 'attachment_retired', retired: true };
    const evaluateLiveness = vi.fn(async () => liveness);
    const input = params({ evaluateLiveness, metadata: retiredMetadata });

    await expect(recoverStrandedTerminalControlServiceability(input)).resolves.toEqual(expected);
    expect(evaluateLiveness).toHaveBeenCalled();
    expect(input.retireExactTerminalControlServiceability).not.toHaveBeenCalled();
  });

  it('does not probe or retire a replacement attachment', async () => {
    const evaluateLiveness = vi.fn(async () => ({ paneAlive: false, paneDead: true, observedAt: 200 }));
    const input = params({ evaluateLiveness, expectedAttachmentId: 'attachment-local' });

    await expect(recoverStrandedTerminalControlServiceability(input))
      .resolves.toEqual({ status: 'incomplete', reason: 'attachment_mismatch' });
    expect(evaluateLiveness).not.toHaveBeenCalled();
    expect(input.retireExactTerminalControlServiceability).not.toHaveBeenCalled();
  });
});
