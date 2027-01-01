import { hostedSessionFixture } from '@/daemon/testkit/hostedSession.testkit';
import { describe, expect, it } from 'vitest';
import { createSessionRunnerRespawnManager } from '../processSupervision/sessionRunnerRespawn';
import type { TrackedSession } from '../types';
import { createSessionProcessActionLifecycle } from './sessionProcessActionLifecycle';
import { createStopSession } from './stopSession';
import { createOnChildExited } from './onChildExited';
import { createSessionStopOperationBarrier } from './sessionStopOperationBarrier';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

function fixture(prepareStopIntent: (sessionId: string) => Promise<void> = async () => {}) {
  const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(300), pid: 300, startedBy: 'daemon', happySessionId: 'session-a',
    processStartTimeMs: 100, vendorResumeId: 'vendor-a', spawnOptions: { directory: '/repo' } };
  const peer: TrackedSession = { ...tracked, trackingKey: legacyPidSessionTrackingKey(301), pid: 301, happySessionId: 'session-b' };
  const sessions = new Map([[tracked.trackingKey, tracked], [peer.trackingKey, peer]]);
  let spawned = 0;
  const endedStarts: string[] = [];
  const respawn = createSessionRunnerRespawnManager({ enabled: true, maxRestarts: 2,
    baseDelayMs: 0, maxDelayMs: 0, jitterMs: 0, random: () => 0,
    isSessionAlreadyRunning: () => false, spawnSession: async () => { spawned++; return { type: 'success' }; },
    logDebug: () => {}, logWarn: () => {} });
  const lifecycle = createSessionProcessActionLifecycle({ trackedSessionsByKey: sessions,
    markStopRequested: respawn.markStopRequested,
    registerPhysicalStopEffect: createSessionStopOperationBarrier().registerPhysicalStopEffect,
    prepareStopIntent,
    endWaitingStart: async sessionId => { endedStarts.push(sessionId); },
    stopSession: createStopSession({ trackedSessionsByKey: sessions,
      // Physical exit is an OS boundary; hosted Stop must settle from its own end report instead.
      waitForTrackedRunnersExit: async () => { throw new Error('Hosted Stop must not wait for its shared host process to exit'); } }) });
  return { tracked, peer, sessions, lifecycle, respawn, endedStarts, spawned: () => spawned };
}

describe('Session process Action lifecycle', () => {
  it('records every hosted Session affected by a physical host kill', async () => {
    const stopped: string[] = [];
    const f = fixture(async sessionId => { stopped.push(sessionId); });
    f.peer.pid = f.tracked.pid;
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 100 } }] });
    expect(await stamp?.()).toBe(true);
    expect(stopped).toEqual(['session-a', 'session-b']);
    expect(f.peer.stopRequestedReason).toBe('user_process_kill');
    expect(f.respawn.handleUnexpectedExit(f.peer, { reason: 'process-exited', code: null, signal: 'SIGKILL' })).toBe('ignored');
  });

  it('keeps physical-stop verification valid while admitted hosted Sessions retire separately', async () => {
    const f = fixture();
    f.peer.pid = f.tracked.pid;
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 100 } }] });
    expect(await stamp?.()).toBe(true);
    f.sessions.delete(f.tracked.trackingKey);
    expect(await stamp?.()).toBe(true);
    f.sessions.set(f.tracked.trackingKey, { ...f.tracked, processStartTimeMs: 101 });
    expect(await stamp?.()).toBe(false);
  });

  it('stops the named hosted Session when another Session shares its pid', async () => {
    const stopped: string[] = [];
    const f = fixture(async sessionId => { stopped.push(sessionId); });
    f.peer.pid = f.tracked.pid;
    f.peer.hostedSession = hostedSessionFixture({
      observed: Promise.resolve(),
      hasReportedCommandEnd: () => !f.sessions.has(f.peer.trackingKey),
      end: async () => {
        f.sessions.delete(f.peer.trackingKey);
        return { status: 'termination_requested' } as const;
      },
    });
    const result = await f.lifecycle.stopExactSession({ sessionId: 'session-b', pid: 300, start: { startTimeMs: 100 } });
    expect(result.status).toBe('stopped');
    expect(stopped).toEqual(['session-b']);
    // This Stop writes no hold, so an earlier Resume that still waits ends with it.
    expect(f.endedStarts).toEqual(['session-b']);
    expect(f.sessions.get(f.tracked.trackingKey)).toBe(f.tracked);
    expect(f.tracked.stopRequestedAtMs).toBeUndefined();
  });

  it.each([
    ['the owner of the computer', { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }, true],
    ['the Guard', { surface: 'rpc', authority: 'account_automation', actionCaller: { kind: 'host' } }, undefined],
  ] as const)("tells a guest's Session whether a person ends it: %s", async (_label, actionContext, stoppedByPerson) => {
    const f = fixture();
    f.peer.requesterWorkAttributionV1 = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installed' };
    const ends: unknown[] = [];
    f.peer.hostedSession = hostedSessionFixture({
      hasReportedCommandEnd: () => !f.sessions.has(f.peer.trackingKey),
      end: async (...told) => {
        ends.push(told);
        f.sessions.delete(f.peer.trackingKey);
        return { status: 'termination_requested' } as const;
      },
    });
    await expect(f.lifecycle.stopExactSession({ sessionId: 'session-b', pid: 301, start: { startTimeMs: 100 }, actionContext,
      rpcContext: { signal: new AbortController().signal,
        machineAdmission: { actorAccountId: 'custodian', custodianAccountId: 'custodian', machineId: 'machine',
          installationId: 'installed', role: 'manage', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true } })).resolves.toMatchObject({ status: 'stopped' });
    expect(ends).toEqual([[stoppedByPerson ? { stoppedByPerson } : {}, expect.any(AbortSignal)]]);
  });

  it('keeps automatic Guard cleanup physical without authoring a person Stop hold', async () => {
    const f = fixture(async () => { throw new Error('Guard cleanup must not write person Stop custody'); });
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 100 } }],
      actionContext: { surface: 'rpc', authority: 'account_automation', actionCaller: { kind: 'host' } },
    });
    expect(await stamp?.()).toBe(true);
    expect(f.tracked.stopRequestedAtMs).toEqual(expect.any(Number));
    expect(f.tracked.stopRequestedReason).toBeUndefined();
    // Nobody asked for this end: a message that waits still starts the Session.
    expect(f.endedStarts).toEqual([]);
    expect(f.respawn.handleUnexpectedExit(f.tracked, { reason: 'process-exited', code: null, signal: 'SIGKILL' })).toBe('ignored');
  });

  it('keeps custodian cleanup of a guest runner physical without borrowing the guest Account for Stop metadata', async () => {
    const stopped: string[] = [];
    const f = fixture(async sessionId => { stopped.push(sessionId); });
    f.peer.pid = f.tracked.pid;
    f.tracked.requesterWorkAttributionV1 = { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'installed' };
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 100 } }],
      actionContext: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
      rpcContext: { signal: new AbortController().signal,
        machineAdmission: { actorAccountId: 'custodian', custodianAccountId: 'custodian', machineId: 'machine',
          installationId: 'installed', role: 'manage', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true,
      },
    });
    expect(await stamp?.()).toBe(true);
    expect(f.tracked.stopRequestedAtMs).toEqual(expect.any(Number));
    expect(f.tracked.stopRequestedReason).toBeUndefined();
    expect(stopped).toEqual(['session-b']);
    // The owner's own Session keeps its message under the recorded hold.
    expect(f.endedStarts).toEqual(['session-a']);
    expect(f.peer.stopRequestedReason).toBe('user_process_kill');
    expect(f.respawn.handleUnexpectedExit(f.tracked, { reason: 'process-exited', code: null, signal: 'SIGKILL' })).toBe('ignored');
  });

  it('refuses a process kill when explicit Stop intent cannot be persisted', async () => {
    const f = fixture(async () => { throw new Error('metadata unavailable'); });
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 100 } }] });
    expect(await stamp?.()).toBe(false);
    expect(f.tracked.stopRequestedAtMs).toBeUndefined();
    expect(f.respawn.prepareAutomaticResumeAdmission('session-a')()).toBe(true);
  });

  it('stamps only the exact runner in a tree before kill and prevents its actual respawn owner restarting it', async () => {
    const f = fixture();
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 299, start: { startTimeMs: 99 } },
      { pid: 300, start: { startTimeMs: 100 } }] });
    expect(f.tracked.stopRequestedAtMs).toBeUndefined();
    expect(await stamp?.()).toBe(true);
    expect(f.tracked.stopRequestedAtMs).toEqual(expect.any(Number));
    expect(f.tracked.stopRequestedReason).toBe('user_process_kill');
    expect(f.peer.stopRequestedAtMs).toBeUndefined();
    expect(f.respawn.handleUnexpectedExit(f.tracked, { reason: 'process-exited', code: null, signal: 'SIGKILL' })).toBe('ignored');
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(f.spawned()).toBe(0);
  });

  it('refuses a recycled PID, replacement tracked generation, or local cancellation without stamping either owner', async () => {
    const f = fixture();
    expect(await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 101 } }] })).toBeNull();
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 100 } }] });
    const replacement = { ...f.tracked };
    f.sessions.set(replacement.trackingKey, replacement);
    expect(await stamp?.()).toBe(false);
    expect(f.tracked.stopRequestedAtMs).toBeUndefined();
    expect(replacement.stopRequestedAtMs).toBeUndefined();
    const controller = new AbortController(); controller.abort();
    expect(await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 100 } }],
      signal: controller.signal })).toBeNull();
  });

  it('retains local cancellation and preserves the first intentional-kill timestamp', async () => {
    const f = fixture();
    const controller = new AbortController();
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 100 } }],
      signal: controller.signal });
    expect(await stamp?.()).toBe(true);
    const first = f.tracked.stopRequestedAtMs;
    expect(await stamp?.()).toBe(true);
    expect(f.tracked.stopRequestedAtMs).toBe(first);
    controller.abort();
    expect(await stamp?.()).toBe(false);
  });

  it('does not lend an earlier kill preparation to a newly adopted runner', async () => {
    const f = fixture();
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 302, start: { startTimeMs: 100 } }] });
    const adopted = { ...f.peer, trackingKey: legacyPidSessionTrackingKey(302), pid: 302 };
    f.sessions.set(adopted.trackingKey, adopted);
    expect(await stamp?.()).toBe(false);
    expect(adopted.stopRequestedAtMs).toBeUndefined();
  });

  it('refuses same-object PID promotion during the Stop metadata transport', async () => {
    const f = fixture(async () => {
      // The Session keeps its key; only its hosting pid moves.
      f.tracked.pid = 302;
    });
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 100 } }] });
    expect(await stamp?.()).toBe(false);
    expect(f.tracked.stopRequestedAtMs).toBeUndefined();
  });

  it('keeps final verification valid after actual exit retirement, but refuses a resumed generation', async () => {
    const f = fixture();
    f.tracked.happySessionId = 'PID-300';
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 100 } }] });
    expect(await stamp?.()).toBe(true);
    const exit = createOnChildExited({ trackedSessionsByKey: f.sessions,
      spawnResourceCleanupByKey: new Map(), sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null, removeSessionMarkerFn: async () => undefined });
    await exit(300, { reason: 'process-exited', code: null, signal: 'SIGKILL' });
    expect(f.sessions.has(f.tracked.trackingKey)).toBe(false);
    expect(await stamp?.()).toBe(true);
    f.sessions.set(legacyPidSessionTrackingKey(302), { ...f.tracked, trackingKey: legacyPidSessionTrackingKey(302), pid: 302, processStartTimeMs: 101, stopRequestedAtMs: undefined,
      stopRequestedReason: undefined });
    expect(await stamp?.()).toBe(false);
  });

  it('refuses cancellation at the existing Action signal boundary without stamping intent', async () => {
    const f = fixture();
    const controller = new AbortController();
    const stamp = await f.lifecycle.prepareKill({ targets: [{ pid: 300, start: { startTimeMs: 100 } }], signal: controller.signal });
    controller.abort();
    expect(await stamp?.()).toBe(false);
    expect(f.tracked.stopRequestedAtMs).toBeUndefined();
  });
});
