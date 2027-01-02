import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { hashProcessCommand } from '@happier-dev/cli-common/processInstance';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { setTimeout } from 'node:timers';

import { createManagedServiceDurabilityOwner, observeManagedServiceProcessStartIdentity } from '@/plugins/runtime/invocation/services/managedServiceDurability';
import { probeSessionRunnerPresence as readRunnerPresence } from '../sessions/isSessionRunnerActive';

import { readProcessIdentityByPid } from '../processIdentity';
import { resolveExistingSessionAttachContext } from '../sessionEncryption/resolveExistingSessionAttachContext';
import axios from '@/api/client/credentialAxios';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { fetchSessionByIdCompat } from '@/session/transport/http/sessionsHttp';
import type { TrackedSession } from '../types';
import { serializeWindowsCommandLine } from '../platform/windows/windowsCommandLine';
import { configuration } from '@/configuration';
import { captureSessionLaunchControlMetadata, createSessionMetadata } from '@/agent/runtime/createSessionMetadata';
import { createOnHappySessionWebhook } from '../sessions/onHappySessionWebhook';
import { waitForSessionWebhook } from './waitForSessionWebhook';
import { awaitTrackedRunnerAgentSessionOpen } from '../agentRuntime/runnerAgentSessionOpenAttestation';
import { createSessionStartupProjectSpawn } from '@/session/actions/lifecycle/sessionStartupProjectOperation';
import { refreshTrackedSessionsRuntimeSnapshot } from '../sessions/runtimeSnapshot/respawn';
import type { SpawnSessionResult } from '@/session/shared/spawnSessionContract';
import { createDeferred } from '@/testkit/async/deferred';
import { createDisconnectedTerminalHostResumeLifecycle } from '../startup/disconnectedTerminalHostResumeLifecycle';
import { reconcileAgentRuntimeRestartDisposition } from '../sessions/reconcileAgentRuntimeRestartDisposition';

vi.mock('@/session/transport/http/sessionsHttp', () => ({ fetchSessionByIdCompat: vi.fn() }));

import { resolveExistingSessionSpawnPreGate } from './resolveExistingSessionSpawnPreGate';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

beforeEach(() => {
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    expect(url).toMatch(/\/v1\/account\/encryption\/currentness$/u);
    return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function observeRunnerPresence(sessionId: string, present: boolean) {
  return await readRunnerPresence({
    sessionId, trackedSessions: [],
    readSessionRunnerLockStatus: async () => present
      ? { ok: true, lock: { sessionId, pid: 91234, acquiredAtMs: 1 } }
      : { ok: false, reason: 'not_found' },
    readProcessRunState: async () => 'servable',
  });
}

function serializeLogCalls(calls: readonly unknown[][]): string {
  return JSON.stringify(calls, (_key, value) => value instanceof Error
    ? { name: value.name, message: value.message, stack: value.stack }
    : value);
}

describe('resolveExistingSessionSpawnPreGate', () => {
  it.each([false, true])('ends the server a killed runner left before a new runner starts (runner still there: %s)', async (present) => {
    const rootDir = await mkdtemp(join(tmpdir(), 'left-behind-server-'));
    const server = spawn(process.execPath, ['-e', "process.stdout.write('up'); setInterval(() => {}, 1000)"],
      { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const exited = once(server, 'exit');
    onTestFinished(async () => { server.kill('SIGKILL'); await exited; await rm(rootDir, { recursive: true, force: true }); });
    await once(server.stdout, 'data');
    const owner = createManagedServiceDurabilityOwner({ rootDir, observeProcessStartIdentity: observeManagedServiceProcessStartIdentity });
    await owner.publishEndpointProjection({
      sessionId: 'sess-crashed', pluginId: 'opencode', contributionId: 'opencode/agent', serverId: 'opencode-server',
      instanceId: 'left-behind', sourceCustody: { kind: 'managed', immutableGenerationId: 'generation-a', installSource: 'npm' },
      custodyOwner: 'sessionRunner', mode: 'managedSpawn',
      endpoint: { baseUrl: 'http://127.0.0.1:4096', host: '127.0.0.1', port: 4096 },
      process: { pid: server.pid!, startIdentity: (await observeManagedServiceProcessStartIdentity(server.pid!))! }, createdAtMs: 1,
    });

    const { shortCircuitResult } = await resolveExistingSessionSpawnPreGate({
      existingSessionId: 'sess-crashed', trackedSessionsByKey: new Map(),
      probeSessionRunnerPresence: async sessionId => await observeRunnerPresence(sessionId, present),
      waitForExitTimeoutMs: 0, waitForExitPollIntervalMs: 1, logDebug: () => {}, logWarn: () => {},
      onAlreadyRunning: async () => ({ action: 'use_existing' }),
      onRunnerAbsent: async (sessionId) => { await owner.retireSessionRunnerOwnedProjections({ sessionId }); },
    });

    expect(shortCircuitResult?.type).toBe(present ? 'success' : undefined);
    // Two servers would write one conversation.
    if (present) expect(server.signalCode ?? server.exitCode).toBeNull();
    else await vi.waitFor(() => expect(server.signalCode ?? server.exitCode).not.toBeNull());
  });

  it.each(['resume-first', 'exit-first'] as const)('fences a restart survivor until retirement (%s)', async order => {
    const sessionId = 'sess-restart-unavailable';
    const trackingKey = legacyPidSessionTrackingKey(85855);
    const probeSessionRunnerPresence = vi.fn(async (id: string) => await observeRunnerPresence(id, false));
    const onAlreadyRunning = vi.fn(async () => ({ action: 'use_existing' as const }));
    const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>([[trackingKey, {
      trackingKey, pid: 85855, startedBy: 'daemon', happySessionId: sessionId, reattachedFromDiskMarker: true,
      agentRuntimeRunnerRestartDisposition: 'runner_authority_unavailable',
    }]]);
    const resolveExisting = () => resolveExistingSessionSpawnPreGate({
      existingSessionId: sessionId, trackedSessionsByKey, probeSessionRunnerPresence, onAlreadyRunning,
      waitForExitTimeoutMs: 0, waitForExitPollIntervalMs: 50, logDebug: vi.fn(), logWarn: vi.fn(),
    });

    await expect(resolveExisting()).resolves.toMatchObject({ shortCircuitResult: {
      type: 'error', errorMessage: expect.stringContaining('restart'), runtimeFailureReason: 'runner_authority_unavailable',
    } });
    expect(probeSessionRunnerPresence).not.toHaveBeenCalled();

    const processExited = createDeferred<void>();
    const cleanupFinished = createDeferred<void>();
    const lifecycle = createDisconnectedTerminalHostResumeLifecycle({
      unresolvedTerminalHostSessionIds: new Set(), clearUnresolvedTerminalHostSession: () => {},
      findDisconnectedCandidate: () => null, resolveResumeGateForCandidate: async () => ({ action: 'fence', reason: 'control_descriptor_missing' }),
      retireCandidate: () => {},
    });
    const retirement = reconcileAgentRuntimeRestartDisposition({
      trackedSessions: trackedSessionsByKey.values(),
      retireSession: id => {
        lifecycle.registerPhysicalStopEffect(id, cleanupFinished.promise);
        return lifecycle.runStop(id, async () => {
          await processExited.promise;
          trackedSessionsByKey.delete(trackingKey);
          return { stopResult: { status: 'stopped' } };
        }, cleanupFinished.promise);
      },
    });
    const resume = async () => {
      await lifecycle.waitForStop(sessionId);
      expect(await lifecycle.resolveResumePreGate(sessionId)).toBeNull();
      return await resolveExisting();
    };
    const earlyResume = order === 'resume-first' ? resume() : undefined;
    try {
      await Promise.resolve();
      expect(probeSessionRunnerPresence).not.toHaveBeenCalled();
      processExited.resolve();
      await expect(retirement).resolves.toEqual([{ sessionId, result: { status: 'stopped' } }]);
      // The process has ended, but Resume still owes the physical Stop cleanup.
      expect(probeSessionRunnerPresence).not.toHaveBeenCalled();
    } finally {
      processExited.resolve();
      cleanupFinished.resolve();
    }
    await expect(earlyResume ?? resume()).resolves.toEqual({ shortCircuitResult: null });
    expect(probeSessionRunnerPresence).toHaveBeenCalledExactlyOnceWith(sessionId);
    expect(onAlreadyRunning).not.toHaveBeenCalled();
  });

  it('returns the already-running existing session before spawning a new attach process', async () => {
    const probeSessionRunnerPresence = vi.fn(async (sessionId: string) => await observeRunnerPresence(sessionId, true));
    const logDebug = vi.fn();
    const onAlreadyRunning = vi.fn(async () => {});
    const privateSessionId = 'private-existing-session-sentinel';

    const resolved = await resolveExistingSessionSpawnPreGate({
      existingSessionId: privateSessionId,
      trackedSessionsByKey: new Map(),
      probeSessionRunnerPresence,
      waitForExitTimeoutMs: 0,
      waitForExitPollIntervalMs: 50,
      logDebug, logWarn: logDebug,
      onAlreadyRunning,
    });

    expect(resolved).toEqual({
      shortCircuitResult: {
        type: 'success',
        sessionId: privateSessionId,
      },
    });
    expect(probeSessionRunnerPresence).toHaveBeenCalledWith(privateSessionId);
    expect(onAlreadyRunning).toHaveBeenCalledWith(privateSessionId);
    expect(serializeLogCalls(logDebug.mock.calls)).not.toContain(privateSessionId);
  });

  it.each(['adopted', 'pending'] as const)('settles native startup according to the pre-gate disposition (%s)', async (mode) => {
    const sessionId = 'sess-live';
    const trackingKey = legacyPidSessionTrackingKey(91234);
    const tracked: TrackedSession = { trackingKey, pid: 91234, startedBy: 'daemon', happySessionId: sessionId };
    const trackedSessionsByKey = new Map([[trackingKey, tracked]]);
    const resume = createSessionStartupProjectSpawn({
      context: undefined,
      spawnSession: async ({ existingSessionId }) => {
        const { shortCircuitResult } = await resolveExistingSessionSpawnPreGate({
          existingSessionId, trackedSessionsByKey,
          probeSessionRunnerPresence: async (id) => await observeRunnerPresence(id, true),
          waitForExitTimeoutMs: 0, waitForExitPollIntervalMs: 50,
          logDebug: vi.fn(), logWarn: vi.fn(),
          onAlreadyRunning: async () => ({ action: 'use_existing' }),
          pendingSessionStartup: {
            spawnAwaiterByKey: mode === 'pending' ? new Map([[trackingKey, {}]]) : new Map(),
            machineId: 'owner', happyHomeDir: '/home/owner', readSessionMetadata: async () => null,
          },
        });
        if (!shortCircuitResult) throw new Error('Expected the existing runner to be reused');
        return shortCircuitResult;
      },
      stopSession: async () => { throw new Error('Resume must not stop the existing runner'); },
      awaitAgentSessionOpen: (request) => awaitTrackedRunnerAgentSessionOpen({
        ...request, timeoutMs: 0, getTrackedSessions: () => [tracked], subscribeChanges: () => () => {},
      }),
    });
    const result = resume({ directory: '/tmp/project', existingSessionId: sessionId });
    if (mode === 'pending') {
      await expect(result).resolves.toMatchObject({
        type: 'error', errorDetail: { kind: 'launch_error', code: 'SESSION_WEBHOOK_TIMEOUT' },
      });
    } else {
      await expect(result).resolves.toEqual({ type: 'success', sessionId });
    }
  });

  it.each(['ready', 'pending', 'terminal'] as const)('only adopts a runner with the required workspace (%s)', async (mode) => {
    const sessionId = 'existing-workspace';
    const trackingKey = legacyPidSessionTrackingKey(91234);
    const directory = '/tmp/actual workspace ';
    const reportedDirectory = `${directory}/`;
    const tracked: TrackedSession = {
      trackingKey, pid: 91234, startedBy: mode === 'terminal' ? 'terminal' : 'daemon', happySessionId: sessionId,
      ...(mode === 'terminal' ? {
        happySessionMetadataFromLocalWebhook: createSessionMetadata({
          directory: reportedDirectory,
          flavor: 'codex',
          machineId: 'owner',
          startedBy: 'terminal',
          launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }),
        }).metadata,
      } : {
        spawnOptions: { directory, existingSessionId: sessionId },
      }),
    };
    const admit = (requiredWorkspaceDirectory: string) => resolveExistingSessionSpawnPreGate({
      existingSessionId: sessionId,
      trackedSessionsByKey: new Map([[trackingKey, tracked]]),
      probeSessionRunnerPresence: async () => ({ state: 'runner_present' }),
      waitForExitTimeoutMs: 0,
      waitForExitPollIntervalMs: 50,
      logDebug: vi.fn(), logWarn: vi.fn(),
      ...(mode === 'pending' ? { pendingSessionStartup: {
        spawnAwaiterByKey: new Map([[trackingKey, {}]]), machineId: 'owner', happyHomeDir: '/home/owner',
        readSessionMetadata: async () => null,
      } } : {}),
      ...(mode === 'terminal' ? {
        onAlreadyRunning: async () => {
          await refreshTrackedSessionsRuntimeSnapshot({
            sessionId,
            incomingOptions: { directory: requiredWorkspaceDirectory, approvedNewDirectoryCreation: false },
            trackedSessions: [tracked],
            readPersistedSessionMetadata: async () => ({ path: '/saved workspace' }),
          });
        },
      } : {}),
      requiredWorkspaceDirectory,
    });
    await expect(admit('/tmp/actual workspace')).resolves.toMatchObject({ shortCircuitResult: {
      type: 'error', errorCode: 'SPAWN_VALIDATION_FAILED', errorDetail: { kind: 'launch_error', code: 'intent_changed' },
    } });
    await expect(admit(directory)).resolves.toEqual({ shortCircuitResult: { type: 'success', sessionId } });
    if (mode === 'terminal') {
      expect(tracked.spawnOptions).toMatchObject({ directory: reportedDirectory, approvedNewDirectoryCreation: undefined });
    }
    await expect(admit(reportedDirectory)).resolves.toEqual({ shortCircuitResult: { type: 'success', sessionId } });
  });

  it('fences unavailable process evidence without logging private probe details', async () => {
    const privateSessionId = 'private-probe-session-sentinel';
    const privateProbeError = 'private-probe-error-sentinel';
    const logDebug = vi.fn();

    const resolved = await resolveExistingSessionSpawnPreGate({
      existingSessionId: privateSessionId,
      trackedSessionsByKey: new Map(),
      probeSessionRunnerPresence: async () => await readRunnerPresence({
        sessionId: privateSessionId, trackedSessions: [],
        readSessionRunnerLockStatus: async () => { throw new Error(privateProbeError); },
      }),
      waitForExitTimeoutMs: 0,
      waitForExitPollIntervalMs: 50,
      logDebug, logWarn: logDebug,
    });

    expect(resolved.shortCircuitResult).toMatchObject({ type: 'error' });
    const serializedLogs = serializeLogCalls(logDebug.mock.calls);
    expect(serializedLogs).not.toContain(privateSessionId);
    expect(serializedLogs).not.toContain(privateProbeError);
  });

  it('continues to replacement spawn when the already-running hook reports an unservable runner', async () => {
    const activeStates = [true, true, false];
    const probeSessionRunnerPresence = vi.fn(async (sessionId: string) => await observeRunnerPresence(sessionId, activeStates.shift() ?? false));
    const logDebug = vi.fn();
    const onAlreadyRunning = vi.fn(async () => ({
      action: 'wait_for_exit' as const,
      timeoutResult: {
        type: 'error' as const,
        errorCode: 'UNEXPECTED' as const,
        errorMessage: 'runner remained unresponsive',
      },
    }));

    const resolved = await resolveExistingSessionSpawnPreGate({
      existingSessionId: 'sess-live',
      trackedSessionsByKey: new Map(),
      probeSessionRunnerPresence,
      waitForExitTimeoutMs: 100,
      waitForExitPollIntervalMs: 1,
      logDebug, logWarn: logDebug,
      onAlreadyRunning,
    });

    expect(resolved).toEqual({ shortCircuitResult: null, waitedForRunnerExit: true });
    expect(onAlreadyRunning).toHaveBeenCalledWith('sess-live');
    expect(probeSessionRunnerPresence).toHaveBeenCalledTimes(3);
  });

  it('keeps fencing when an unresponsive runner remains alive through the canonical wait budget', async () => {
    const timeoutResult = {
      type: 'error' as const,
      errorCode: 'UNEXPECTED' as const,
      errorMessage: 'runner remained unresponsive',
    };

    const resolved = await resolveExistingSessionSpawnPreGate({
      existingSessionId: 'sess-live',
      trackedSessionsByKey: new Map(),
      probeSessionRunnerPresence: vi.fn(async (sessionId: string) => await observeRunnerPresence(sessionId, true)),
      waitForExitTimeoutMs: 0,
      waitForExitPollIntervalMs: 1,
      logDebug: vi.fn(), logWarn: vi.fn(),
      onAlreadyRunning: vi.fn(async () => ({ action: 'wait_for_exit' as const, timeoutResult })),
    });

    expect(resolved).toEqual({ shortCircuitResult: timeoutResult });
  });
});


describe('reopening a Session of a person whose sign-in this Machine does not hold', () => {
  const sessionId = 'guest-session';
  const reopen = async (tracked: Partial<TrackedSession>, onAlreadyRunning = vi.fn(async () => ({ action: 'use_existing' as const }))) => {
    const runner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    onTestFinished(() => { runner.kill('SIGKILL'); });
    const pid = runner.pid!;
    const identity = await readProcessIdentityByPid(pid);
    if (!identity) throw new Error('The test runner has no process identity');
    const trackingKey = legacyPidSessionTrackingKey(pid);
    const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>([[trackingKey, { trackingKey, pid, startedBy: 'daemon',
      happySessionId: sessionId, childProcess: runner, processStartTimeMs: identity.processStartTimeMs,
      processCommandHash: hashProcessCommand(identity.command), ...tracked }]]);
    const readSessionMetadata = vi.fn(async () => { throw new Error('This Machine cannot read that Session'); });
    const result = resolveExistingSessionSpawnPreGate({
      existingSessionId: undefined, scopedSessionReopen: { sessionId }, trackedSessionsByKey, onAlreadyRunning,
      pendingSessionStartup: { spawnAwaiterByKey: new Map(), machineId: 'machine', happyHomeDir: configuration.happyHomeDir, readSessionMetadata },
      probeSessionRunnerPresence: id => readRunnerPresence({ sessionId: id, trackedSessions: trackedSessionsByKey.values(),
        readSessionRunnerLockStatus: async () => ({ ok: false, reason: 'not_found' }) }),
      waitForExitTimeoutMs: 20_000, waitForExitPollIntervalMs: 20, logDebug: vi.fn(), logWarn: vi.fn(),
    });
    return { runner, result, onAlreadyRunning, readSessionMetadata };
  };

  it('leaves a living runner alone without asking whether this Machine can reach that Session', async () => {
    const { runner, result, onAlreadyRunning, readSessionMetadata } = await reopen({});
    expect(await result).toEqual({ shortCircuitResult: { type: 'success', sessionId } });
    expect(onAlreadyRunning).not.toHaveBeenCalled();
    expect(readSessionMetadata).not.toHaveBeenCalled();
    expect(runner.exitCode ?? runner.signalCode).toBeNull();
  });

  it('starts once a runner has ended that its person or the Guard is stopping, not beside it', async () => {
    const { runner, result } = await reopen({ stopRequestedAtMs: Date.now() });
    let settled = false;
    void result.then(() => { settled = true; });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(settled).toBe(false);
    runner.kill('SIGKILL');
    expect(await result).toEqual({ shortCircuitResult: null, waitedForRunnerExit: true });
  });
});

describe('existing-session process evidence admission', () => {
  it('fences Resume when an existing runner lock cannot establish process presence', async () => {
    const sessionId = 'sess-unproven-runner';
    const processEvidence = {
      sessionId, trackedSessions: [],
      readSessionRunnerLockStatus: async () => ({
        ok: true as const, lock: { sessionId, pid: 91234, acquiredAtMs: 1 },
      }),
      readProcessRunState: async () => { throw new Error('OS process evidence unavailable'); },
    };
    const admission = {
      existingSessionId: sessionId, trackedSessionsByKey: new Map(),
      probeSessionRunnerPresence: async () => await readRunnerPresence(processEvidence),
      waitForExitTimeoutMs: 0, waitForExitPollIntervalMs: 1, logDebug: vi.fn(), logWarn: vi.fn(),
    };
    const result = await resolveExistingSessionSpawnPreGate(admission);
    expect(result.shortCircuitResult).toMatchObject({ type: 'error' });
  });
});


describe('pending fresh runner admission before its webhook', () => {
  it('rejoins repeated Resume before the first webhook and completes only the original startup waiter', async () => {
    const sessionId = 'sess-fresh-retry-before-report';
    const identity = await readProcessIdentityByPid(process.pid);
    if (identity?.processStartTimeMs === undefined) throw new Error('Test requires OS generation evidence');
    const metadata = createSessionMetadata({
      flavor: 'test-agent', machineId: 'machine-fresh-startup', startedBy: 'daemon',
      hostProcessStartTimeMs: identity.processStartTimeMs,
      launchControlMetadata: captureSessionLaunchControlMetadata({ processEnvironment: {} }),
    }).metadata;
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid, startedBy: 'daemon', happySessionId: `PID-${process.pid}`,
      spawnOptions: { directory: metadata.path, spawnNonce: 'original-fresh-launch' },
      processStartTimeMs: identity.processStartTimeMs,
    };
    const sessions = new Map([[tracked.trackingKey, tracked]]);
    const awaiters = new Map<SessionTrackingKey, (session: TrackedSession) => void>();
    const resolvers = new Map<SessionTrackingKey, (result: SpawnSessionResult) => void>();
    const timeouts: Parameters<typeof waitForSessionWebhook>[0]['spawnWebhookTimeoutByKey'] = new Map();
    const completion = waitForSessionWebhook({
      trackingKey: tracked.trackingKey, pid: process.pid, trackedSessionsByKey: sessions, spawnAwaiterByKey: awaiters,
      spawnResultResolverByKey: resolvers, spawnWebhookTimeoutByKey: timeouts,
      timeoutErrorMessage: 'Fixture webhook timeout',
    });
    const originalAwaiter = awaiters.get(tracked.trackingKey);
    vi.mocked(fetchSessionByIdCompat).mockResolvedValue(createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify(metadata), dataEncryptionKey: null,
    }));
    try {
      const admission = {
        existingSessionId: sessionId, trackedSessionsByKey: sessions,
        probeSessionRunnerPresence: async (id: string) => await readRunnerPresence({
          sessionId: id, trackedSessions: sessions.values(), readProcessIdentityByPid,
          readSessionRunnerLockStatus: async () => ({ ok: false as const, reason: 'not_found' as const }),
        }),
        pendingSessionStartup: {
          spawnAwaiterByKey: awaiters, machineId: 'machine-fresh-startup', happyHomeDir: configuration.happyHomeDir,
          readSessionMetadata: async (id: string) => {
            const context = await resolveExistingSessionAttachContext({ token: 'test', sessionId: id, credentials: null });
            if (!context.ok) throw new Error(context.reason);
            return context.metadata;
          },
        },
        waitForExitTimeoutMs: 0, waitForExitPollIntervalMs: 1, logDebug: vi.fn(), logWarn: vi.fn(),
      };
      for (let retry = 0; retry < 2; retry++) {
        await expect(resolveExistingSessionSpawnPreGate(admission)).resolves.toMatchObject({
          shortCircuitResult: { type: 'success', sessionId },
        });
        expect(sessions.size).toBe(1);
        expect(awaiters.get(tracked.trackingKey)).toBe(originalAwaiter);
        expect(completion.isPending()).toBe(true);
        expect(tracked.happySessionMetadataFromLocalWebhook).toBeUndefined();
        expect(tracked.spawnStartupCanonicalSessionId).toBeUndefined();
      }
      const report = createOnHappySessionWebhook({
        trackedSessionsByKey: sessions, spawnAwaiterByKey: awaiters,
        readProcessIdentityByPidFn: readProcessIdentityByPid,
        writeSessionMarkerFn: async () => {}, listSessionMarkersFn: async () => [], readCredentialsFn: async () => null,
      });
      await report(sessionId, metadata);
      await expect(completion).resolves.toMatchObject({ type: 'success', sessionId });
      expect(awaiters.size).toBe(0);
      expect(tracked.happySessionMetadataFromLocalWebhook).toEqual(metadata);
    } finally {
      completion.settleFailure({ type: 'error', errorCode: 'UNEXPECTED', errorMessage: 'Fixture cleanup' });
      await Promise.allSettled([completion, tracked.reportMarkerCustody?.pending]);
      for (const timeout of timeouts.values()) clearTimeout(timeout);
    }
  });

  it.each(['current', 'stale', 'legacy', 'other_machine', 'other_home', 'unknown', 'stopped', 'dead', 'retired'] as const)('uses %s generation evidence without completing startup readiness', async (generation) => {
    const sessionId = 'sess-published-before-webhook';
    const identity = await readProcessIdentityByPid(process.pid);
    if (identity?.processStartTimeMs === undefined) throw new Error('Test requires OS generation evidence');
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid, startedBy: 'daemon',
      processStartTimeMs: identity.processStartTimeMs,
      spawnOptions: { directory: '/tmp' },
    };
    const trackedSessions = new Map([[tracked.trackingKey, tracked]]);
    const waiter = vi.fn();
    const awaiters = new Map([[tracked.trackingKey, waiter]]);
    const readProcessRunState = async () => {
      if (generation === 'unknown') throw new Error('OS evidence unavailable');
      if (generation === 'stopped') return 'stopped' as const;
      if (generation === 'dead') return 'dead' as const;
      return 'servable' as const;
    };
    const evidence = {
      sessionId, trackedSessions: trackedSessions.values(), readProcessRunState,
      readSessionRunnerLockStatus: async () => ({ ok: false as const, reason: 'not_found' as const }),
    };
    const metadata = {
      path: '/tmp', hostPid: process.pid, machineId: generation === 'other_machine' ? 'other-machine' : 'machine-startup',
      startedBy: 'daemon', happyHomeDir: generation === 'other_home' ? '/other-home' : '/tmp/startup-home',
      ...(generation === 'legacy' ? {} : {
        hostProcessStartTimeMs: identity.processStartTimeMs + (generation === 'stale' ? 1 : 0),
      }),
    };
    vi.mocked(fetchSessionByIdCompat).mockResolvedValue(createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', metadata: JSON.stringify(metadata), dataEncryptionKey: null,
    }));
    const admission = {
      existingSessionId: sessionId, trackedSessionsByKey: trackedSessions,
      probeSessionRunnerPresence: async () => await readRunnerPresence({ ...evidence, trackedSessions: trackedSessions.values() }),
      waitForExitTimeoutMs: 0, waitForExitPollIntervalMs: 1, logDebug: vi.fn(), logWarn: vi.fn(),
      pendingSessionStartup: {
        spawnAwaiterByKey: awaiters, machineId: 'machine-startup', happyHomeDir: '/tmp/startup-home',
        readProcessRunState, readProcessIdentityByPid,
        readSessionMetadata: async (id: string) => {
          const context = await resolveExistingSessionAttachContext({ token: 'test', sessionId: id, credentials: null });
          if (!context.ok) throw new Error(context.reason);
          if (generation === 'retired') trackedSessions.delete(tracked.trackingKey);
          return context.metadata;
        },
      },
    };
    const result = await resolveExistingSessionSpawnPreGate(admission);
    if (generation === 'current') {
      expect(result.shortCircuitResult).toMatchObject({ type: 'success', sessionId });
      expect(tracked.happySessionId).toBe(sessionId);
    } else if (generation === 'legacy' || generation === 'unknown' || generation === 'stopped') {
      expect(result.shortCircuitResult).toMatchObject({ type: 'error' });
      expect(tracked.happySessionId).toBeUndefined();
    } else {
      expect(result.shortCircuitResult).toBeNull();
      expect(tracked.happySessionId).toBeUndefined();
    }
    expect(awaiters.has(tracked.trackingKey)).toBe(true);
    expect(waiter).not.toHaveBeenCalled();
    expect(tracked.spawnStartupCanonicalSessionId).toBeUndefined();
  });
});


describe('pending Windows Terminal runner admission after dispatcher exit', () => {
  it.each(['current', 'stale', 'unknown', 'stopped', 'dead'] as const)('uses exact %s runner evidence rather than the closed dispatcher', async (caseName) => {
    const sessionId = 'sess-windows-before-webhook';
    const hostPid = 681001;
    const runnerPid = 681002;
    const executablePath = 'C:\\Program Files\\Happier\\happier.exe';
    const correlation = 'ab'.repeat(16);
    const argv = ['codex', '--happy-terminal-mode', 'windows_terminal', '--happy-terminal-launch-correlation', correlation];
    const terminal = {
      mode: 'windows_terminal' as const, requested: 'windows_terminal' as const,
      windows: { host: 'windows_terminal' as const, pid: hostPid, windowId: 'happier-test', title: 'Happier test' },
    };
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(hostPid), pid: hostPid, startedBy: 'daemon', happySessionId: 'PID-' + hostPid,
      spawnOptions: { directory: '/tmp' }, hostedTerminal: terminal,
      windowsTerminalLaunchCustody: { executablePath, argv, correlation },
    };
    const sessions = new Map([[tracked.trackingKey, tracked]]);
    const waiter = vi.fn();
    const awaiters = new Map([[tracked.trackingKey, waiter]]);
    const fact = {
      pid: runnerPid, executablePath, command: serializeWindowsCommandLine([executablePath, ...argv]),
      processStartTimeMs: caseName === 'stale' ? 3_000 : 2_000,
    };
    const readIdentity = async (pid: number) => pid === runnerPid ? fact : null;
    const readState = async (pid: number) => {
      if (pid === hostPid || caseName === 'dead') return 'dead' as const;
      if (caseName === 'unknown') throw new Error('OS unavailable');
      if (caseName === 'stopped') return 'stopped' as const;
      return 'servable' as const;
    };
    vi.mocked(fetchSessionByIdCompat).mockResolvedValue(createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', dataEncryptionKey: null,
      metadata: JSON.stringify({
        path: '/tmp', hostPid: runnerPid, hostProcessStartTimeMs: 2_000,
        machineId: 'machine-windows', happyHomeDir: '/tmp/windows-home', startedBy: 'daemon', terminal,
      }),
    }));
    const result = await resolveExistingSessionSpawnPreGate({
      existingSessionId: sessionId, trackedSessionsByKey: sessions,
      probeSessionRunnerPresence: async () => await readRunnerPresence({
        sessionId, trackedSessions: sessions.values(), readProcessRunState: readState,
        readProcessIdentityByPid: readIdentity,
        readSessionRunnerLockStatus: async () => ({ ok: false, reason: 'not_found' }),
      }),
      waitForExitTimeoutMs: 0, waitForExitPollIntervalMs: 1, logDebug: vi.fn(), logWarn: vi.fn(),
      pendingSessionStartup: {
        spawnAwaiterByKey: awaiters, machineId: 'machine-windows', happyHomeDir: '/tmp/windows-home',
        readProcessRunState: readState, readProcessIdentityByPid: readIdentity,
        readAllWindowsProcessFactsFn: async () => new Map([[runnerPid, fact]]),
        readSessionMetadata: async (id) => {
          const context = await resolveExistingSessionAttachContext({ token: 'test', sessionId: id, credentials: null });
          if (!context.ok) throw new Error(context.reason);
          return context.metadata;
        },
      },
    });
    if (caseName === 'current') {
      expect(result.shortCircuitResult).toMatchObject({ type: 'success', sessionId });
      expect(tracked.happySessionId).toBe(sessionId);
    } else if (caseName === 'unknown' || caseName === 'stopped') {
      expect(result.shortCircuitResult).toMatchObject({ type: 'error' });
      expect(tracked.happySessionId).toBe('PID-' + hostPid);
    } else {
      expect(result.shortCircuitResult).toBeNull();
      expect(tracked.happySessionId).toBe('PID-' + hostPid);
    }
    expect(tracked.pid).toBe(hostPid);
    expect(sessions.get(tracked.trackingKey)).toBe(tracked);
    expect(waiter).not.toHaveBeenCalled();
    expect(awaiters.has(tracked.trackingKey)).toBe(true);
    expect(tracked.spawnStartupCanonicalSessionId).toBeUndefined();
  });
});


describe('pending ordinary wrapper runner admission', () => {
  it.each(['current', 'stale', 'legacy', 'unknown'] as const)('keeps %s runner generation separate from the dead wrapper', async (caseName) => {
    const identity = await readProcessIdentityByPid(process.pid);
    if (identity?.processStartTimeMs === undefined) throw new Error('Test requires OS generation evidence');
    const wrapperPid = 683001;
    const sessionId = 'sess-wrapper-before-webhook';
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(wrapperPid), pid: wrapperPid, sessionRunnerPid: process.pid, processStartTimeMs: 1_000,
      startedBy: 'daemon', spawnOptions: { directory: '/tmp' },
    };
    const sessions = new Map([[tracked.trackingKey, tracked]]);
    const waiter = vi.fn();
    const awaiters = new Map([[tracked.trackingKey, waiter]]);
    const readState = async (pid: number) => {
      if (pid === wrapperPid) return 'dead' as const;
      if (caseName === 'unknown') throw new Error('OS evidence unavailable');
      return 'servable' as const;
    };
    vi.mocked(fetchSessionByIdCompat).mockResolvedValue(createSessionRecordFixture({
      id: sessionId, encryptionMode: 'plain', dataEncryptionKey: null,
      metadata: JSON.stringify({
        path: '/tmp', hostPid: process.pid, startedBy: 'daemon', machineId: 'machine-wrapper', happyHomeDir: '/tmp/wrapper-home',
        ...(caseName === 'legacy' ? {} : { hostProcessStartTimeMs: identity.processStartTimeMs + (caseName === 'stale' ? 1 : 0) }),
      }),
    }));
    const result = await resolveExistingSessionSpawnPreGate({
      existingSessionId: sessionId, trackedSessionsByKey: sessions,
      probeSessionRunnerPresence: async () => await readRunnerPresence({
        sessionId, trackedSessions: sessions.values(), readProcessRunState: readState, readProcessIdentityByPid,
        readSessionRunnerLockStatus: async () => ({ ok: false, reason: 'not_found' }),
      }),
      waitForExitTimeoutMs: 0, waitForExitPollIntervalMs: 1, logDebug: vi.fn(), logWarn: vi.fn(),
      pendingSessionStartup: {
        spawnAwaiterByKey: awaiters, machineId: 'machine-wrapper', happyHomeDir: '/tmp/wrapper-home',
        readProcessRunState: readState, readProcessIdentityByPid,
        readSessionMetadata: async (id) => {
          const context = await resolveExistingSessionAttachContext({ token: 'test', sessionId: id, credentials: null });
          if (!context.ok) throw new Error(context.reason);
          return context.metadata;
        },
      },
    });
    if (caseName === 'current') {
      expect(result.shortCircuitResult).toMatchObject({ type: 'success', sessionId });
      expect(tracked.happySessionId).toBe(sessionId);
    } else if (caseName === 'legacy' || caseName === 'unknown') {
      expect(result.shortCircuitResult).toMatchObject({ type: 'error' });
      expect(tracked.happySessionId).toBeUndefined();
    } else {
      expect(result.shortCircuitResult).toBeNull();
      expect(tracked.happySessionId).toBeUndefined();
    }
    expect(tracked.pid).toBe(wrapperPid);
    expect(tracked.processStartTimeMs).toBe(1_000);
    expect(awaiters.has(tracked.trackingKey)).toBe(true);
    expect(waiter).not.toHaveBeenCalled();
    expect(tracked.spawnStartupCanonicalSessionId).toBeUndefined();
  });
});


describe('provider conversation spawn admission', () => {
  it.each(['reported', 'command'] as const)('blocks a live sibling entry using %s identity, ignores another target and admits a positively absent runner', async (identitySource) => {
    const backendTarget = { kind: 'backend', sourceKind: 'built_in', backendId: 'claude' } as const;
    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(91234), pid: 91234, startedBy: 'terminal', happySessionId: 'replacement',
      ...(identitySource === 'reported' ? { vendorResumeId: 'conversation' } : { processCommand: 'happier claude --resume conversation' }),
      spawnOptions: { directory: '/repo', backendTarget } };
    const probe = async (present: boolean, resumeId = 'conversation', backendId = 'claude') => {
      const input = {
        existingSessionId: 'old-entry', trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
        providerConversation: { resumeId, backendTarget: { kind: 'backend' as const, sourceKind: 'built_in' as const, backendId } },
        probeSessionRunnerPresence: async (sessionId: string) => await readRunnerPresence({
          sessionId, trackedSessions: [tracked], readProcessRunState: async () => present ? 'servable' : 'dead',
          readSessionRunnerLockStatus: async () => ({ ok: false, reason: 'not_found' }),
        }),
        waitForExitTimeoutMs: 0, waitForExitPollIntervalMs: 50, logDebug: () => {}, logWarn: () => {},
      };
      return await resolveExistingSessionSpawnPreGate(input);
    };
    expect((await probe(true)).shortCircuitResult).toMatchObject({ type: 'error', errorCode: 'INVALID_REQUEST' });
    expect((await probe(false)).shortCircuitResult).toBeNull();
    expect((await probe(true, 'another-conversation')).shortCircuitResult).toBeNull();
    expect((await probe(true, 'conversation', 'codex')).shortCircuitResult).toBeNull();
  });
});
