import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TrackedSession } from '../types';
import { requestPlannedRunnerRestart } from './requestPlannedRunnerRestart';
import { requestConnectedServiceSessionRestartSignal } from '../connectedServices/sessionAuthSwitch/requestConnectedServiceSessionRestartSignal';
import { createSessionLiveWorkProducer } from '../lifecycle/sessionLiveWorkProducer';
import { endRunnerForItsPerson } from './endRunnerForItsPerson';
import { endRunnersWithoutTheirSignIn, restartStaleRunnersAfterDaemonStart } from './restartStaleRunnersAfterDaemonStart';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

describe('startup stale-runner refresh', () => {
  afterEach(() => vi.restoreAllMocks());
  function fixture() {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const runners: TrackedSession[] = [
      { trackingKey: legacyPidSessionTrackingKey(401), pid: 401, happySessionId: 'idle', startedBy: 'daemon', processCommandHash: 'hash-401', processStartTimeMs: 100,
        processCommand: 'node /tmp/versions/0.2.10/package-dist/index.mjs claude --happy-starting-mode remote --started-by daemon',
        spawnOptions: { directory: '/tmp/project', backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' }, resume: 'thread-idle' } },
    ];
    const base = runners[0]!;
    runners.push({ ...base, trackingKey: legacyPidSessionTrackingKey(402), pid: 402, happySessionId: 'active', activeTurnId: 'turn-active' },
      { ...base, trackingKey: legacyPidSessionTrackingKey(403), pid: 403, happySessionId: 'reattached-active', reattachedInterruptedTurnId: 'turn-reattached' },
      { ...base, trackingKey: legacyPidSessionTrackingKey(404), pid: 404, happySessionId: 'current', processCommand: base.processCommand!.replace('0.2.10', '0.2.11') });
    const tracked = new Map(runners.map(runner => [runner.trackingKey, runner]));
    const reservations = new Set<SessionTrackingKey>();
    const logWarn = vi.fn();
    const input: Parameters<typeof restartStaleRunnersAfterDaemonStart>[0] = {
      readSettings: async () => ({ restartSessionRunnersOnUpdate: true }), isShuttingDown: () => false,
      restart: () => ({ trackedSessions: runners,
        currentIdentity: { status: 'known', source: 'launch_spec', comparableId: 'version:0.2.11', entrypointVersion: '0.2.11' },
        requestRestart: async request => requestPlannedRunnerRestart({ ...request, deferral: { kind: 'none' },
          restartRequestedSessions: reservations, trackedSessionsByKey: tracked,
          isProcessSafeToSignal: async () => true,
          requestSignal: signal => requestConnectedServiceSessionRestartSignal({ pid: signal.tracked.pid,
            delayMs: 0, shouldSignal: signal.shouldSignal, onSignalFailure: signal.onSignalFailure }),
        }),
      }), logDebug: () => {}, logWarn,
      liveWork: createSessionLiveWorkProducer({ readSessions: () => [], readActivity: async () => ({ session: 'unknown', input: 'unknown' }) }),
    };
    return { input, runners, kill, logWarn };
  }
  it('refreshes only stale runners without known active custody through the shared restart path', async () => {
    const { input, kill } = fixture();
    const outcome = await restartStaleRunnersAfterDaemonStart(input);
    expect(outcome).toMatchObject({ status: 'completed', result: { restartedCount: 1, skippedCount: 3 } });
    if (outcome.status !== 'completed') throw new Error('startup pass did not complete');
    expect(outcome.result.results.map(entry => [entry.sessionId, entry.status, entry.reasonCode])).toEqual([
      ['idle', 'restarted', undefined], ['active', 'busy', 'turn_in_progress'],
      ['reattached-active', 'busy', 'turn_in_progress'], ['current', 'already_current', undefined],
    ]);
    expect(kill.mock.calls).toEqual([[401, 'SIGTERM']]);
  });
  describe.each(['the owner', 'a guest'] as const)('a runner of %s that was working when it was asked', person => {
    const idle = { session: 'settled', input: 'settled', agents: 'settled', attention: 'settled', nativeRuntimeActivity: 'settled', settledAt: 1 } as const;
    const working = { ...idle, input: 'active', settledAt: undefined } as const;
    async function workingRunner() {
      const { input, runners } = fixture();
      const runner: TrackedSession = { ...runners[0]!, ...(person === 'a guest' ? { scopedSessionRequester: { homeServerIdentityId: 'home',
        attribution: { accountId: 'guest', serverId: 'home', machineId: 'machine', installationId: 'installation' } } } : {}) };
      const tracked = [runner];
      // What the runner itself says at this moment, and what it has pushed to the daemon.
      const state: { work: typeof idle | typeof working } = { work: working };
      const asks: string[] = [];
      const stops: number[] = [];
      let revision = 0;
      const liveWork = createSessionLiveWorkProducer({ readSessions: () => tracked, readActivity: async () => state.work });
      const report = async (work: typeof idle | typeof working) => {
        state.work = work;
        liveWork.notifySessionChanged('idle', { runnerPid: runner.pid, revision: ++revision, activity: work });
        await new Promise(resolve => setTimeout(resolve, 5));
      };
      await restartStaleRunnersAfterDaemonStart({ ...input, liveWork,
        readSettings: async () => ({ restartSessionRunnersOnUpdate: person === 'the owner' }),
        restart: () => ({ ...input.restart(), trackedSessions: [...tracked], requestRestart: async request => {
          asks.push(request.sessionId);
          return await endRunnerForItsPerson({ ...request, readLiveWork: async () => state.work,
            stopSession: async (_sessionId, options) => {
              if (await options.beforeSignalExactTrackedRunner?.(runner) === false) return { status: 'incomplete', reason: 'runner_signal_incomplete' };
              stops.push(runner.pid);
              tracked.length = 0;
              return { status: 'stopped' };
            } });
        } }) });
      await new Promise(resolve => setTimeout(resolve, 5));
      return { asks, stops, report, state, liveWork };
    }
    it('moves once it reports that it is idle', async () => {
      const { asks, stops, report } = await workingRunner();
      expect([asks.length, stops]).toEqual([1, []]);
      await report(idle);
      expect([asks.length, stops]).toEqual([2, [401]]);
      await report(idle);
      expect(asks).toHaveLength(2);
    });
    it('stays while a message has just arrived, and moves after its answer', async () => {
      const { asks, stops, report, state, liveWork } = await workingRunner();
      // The report says idle; the message reaches the runner before the daemon looks once more.
      state.work = working;
      liveWork.notifySessionChanged('idle', { runnerPid: 401, revision: 50, activity: idle });
      await new Promise(resolve => setTimeout(resolve, 5));
      expect([asks.length, stops]).toEqual([2, []]);
      state.work = idle;
      liveWork.notifySessionChanged('idle', { runnerPid: 401, revision: 51, activity: working });
      liveWork.notifySessionChanged('idle', { runnerPid: 401, revision: 52, activity: idle });
      await new Promise(resolve => setTimeout(resolve, 5));
      expect([asks.length, stops]).toEqual([3, [401]]);
      await report(idle);
      expect(asks).toHaveLength(3);
    });
    it('is not asked while it only reports more work', async () => {
      const { asks, report } = await workingRunner();
      await report(working);
      await report({ ...working });
      expect(asks).toHaveLength(1);
    });
  });
  it.each([undefined, false])('is disabled unless the setting is explicitly true (%s)', async enabled => {
    const { input, kill } = fixture();
    expect(await restartStaleRunnersAfterDaemonStart({ ...input, readSettings: async () => ({ restartSessionRunnersOnUpdate: enabled }) })).toEqual({ status: 'disabled' });
    expect(kill).not.toHaveBeenCalled();
  });
  it('still moves a Session only its person can start, and no other runner, while the setting is off', async () => {
    const { input, runners, kill } = fixture();
    const asked: string[] = [];
    runners.push({ ...runners[0]!, trackingKey: legacyPidSessionTrackingKey(405), pid: 405, happySessionId: 'guest', scopedSessionRequester: {
      homeServerIdentityId: 'home', attribution: { accountId: 'guest', serverId: 'home', machineId: 'machine', installationId: 'installation' } } });
    const outcome = await restartStaleRunnersAfterDaemonStart({ ...input, readSettings: async () => ({ restartSessionRunnersOnUpdate: false }),
      restart: () => ({ ...input.restart(), requestRestart: async ({ sessionId }) => {
        asked.push(sessionId);
        return { signaled: true, completion: { ok: true } };
      } }) });
    expect(outcome).toMatchObject({ status: 'completed', result: { requestedCount: 1, restartedCount: 1 } });
    expect(asked).toEqual(['guest']);
    expect(kill).not.toHaveBeenCalled();
  });
  it('opens runners outside the Session host anew when the Account key has arrived, also at the current version', async () => {
    const { input, runners, kill } = fixture();
    const current = { ...runners[3]!, reattachedFromDiskMarker: true };
    const add = (pid: number, happySessionId: string, facts: Partial<TrackedSession>): TrackedSession =>
      ({ ...current, trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId, ...facts });
    runners.splice(0, runners.length,
      add(501, 'own-process', {}),
      add(502, 'started-with-the-key', { reattachedFromDiskMarker: undefined }),
      add(503, 'stopped-by-its-person', { stopRequestedAtMs: 1 }),
      add(504, 'guest', { scopedSessionRequester: { homeServerIdentityId: 'home',
        attribution: { accountId: 'guest', serverId: 'home', machineId: 'machine', installationId: 'installation' } } }),
      add(505, 'in-the-session-host', { hostedSession: {} as NonNullable<TrackedSession['hostedSession']> }),
      add(506, 'started-in-a-terminal', { startedBy: 'happy directly - likely by user from terminal' }));
    const asked: string[] = [];
    await restartStaleRunnersAfterDaemonStart({ ...input, accountKeyReceived: true,
      readSettings: async () => ({ restartSessionRunnersOnUpdate: false }),
      restart: () => ({ ...input.restart(), requestRestart: async ({ sessionId }) => {
        asked.push(sessionId);
        return { signaled: true, completion: { ok: true } };
      } }) });
    expect(asked).toEqual(['own-process']);
    expect(kill).not.toHaveBeenCalled();
  });
  it('ends the runners at rest that go on without the sign-in their person started them with, and one at work when it is idle', async () => {
    const { input, runners, kill } = fixture();
    const requester = (sealsRequesterSignIn?: true, accountId = 'guest') => ({ homeServerIdentityId: 'home',
      attribution: { accountId, serverId: 'home', machineId: 'machine', installationId: 'installation' },
      start: { v: 1 as const, token: 'signed', binding: { sealsRequesterSignIn } } } as unknown as TrackedSession['scopedSessionRequester']);
    const current = runners[3]!;
    const add = (pid: number, happySessionId: string, facts: Partial<TrackedSession>): TrackedSession =>
      ({ ...current, trackingKey: legacyPidSessionTrackingKey(pid), pid, happySessionId, ...facts });
    runners.splice(0, runners.length,
      add(601, 'own', {}),
      add(602, 'without', { scopedSessionRequester: requester(true) }),
      add(603, 'at-work', { scopedSessionRequester: requester(true) }),
      add(604, 'with-its-sign-in', { scopedSessionRequester: requester(true),
        requesterSessionRuntimeContext: {} as NonNullable<TrackedSession['requesterSessionRuntimeContext']> }),
      add(605, 'started-restricted', { scopedSessionRequester: requester() }),
      add(606, 'stopped-by-its-person', { scopedSessionRequester: requester(true), stopRequestedAtMs: 1 }),
      add(607, 'still-restricted', { scopedSessionRequester: requester(true, 'bob') }));
    const idle = { session: 'settled', input: 'settled', agents: 'settled', attention: 'settled', nativeRuntimeActivity: 'settled', settledAt: 1 } as const;
    let work: typeof idle | (Omit<typeof idle, 'input' | 'settledAt'> & { input: 'active'; settledAt: undefined }) = { ...idle, input: 'active', settledAt: undefined };
    const liveWork = createSessionLiveWorkProducer({ readSessions: () => runners, readActivity: async tracked => tracked.happySessionId === 'at-work' ? work : idle });
    const asked: string[] = [];
    const move: Parameters<typeof endRunnersWithoutTheirSignIn>[0] = { ...input, liveWork, restart: () => ({ ...input.restart(), requestRestart: async ({ sessionId }) => {
      asked.push(sessionId);
      return sessionId === 'at-work' && work.input === 'active' ? { signaled: false, notSignaledReason: 'turn_in_progress' } : { signaled: true, completion: { ok: true } };
    } }) };
    // Carol's access changes while Bob's stays Restricted.
    await endRunnersWithoutTheirSignIn(move, async () => new Set(['carol']));
    await endRunnersWithoutTheirSignIn(move, async () => new Set());
    expect(asked).toEqual([]);
    await endRunnersWithoutTheirSignIn(move, async () => new Set(['guest', 'carol']));
    expect(asked).toEqual(['without', 'at-work']);
    work = idle;
    liveWork.notifySessionChanged('at-work', { runnerPid: 603, revision: 1, activity: idle });
    await vi.waitFor(() => expect(asked).toEqual(['without', 'at-work', 'at-work']));
    expect(kill).not.toHaveBeenCalled();
  });
  it('contains a settings failure and leaves the daemon running with an observable warning', async () => {
    const { input, kill, logWarn } = fixture();
    expect(await restartStaleRunnersAfterDaemonStart({ ...input, readSettings: async () => { throw new Error('settings unavailable'); } })).toEqual({ status: 'failed' });
    expect(kill).not.toHaveBeenCalled();
    expect(logWarn).toHaveBeenCalledWith(expect.any(String), { error: 'settings unavailable' });
  });
  it('does no work if shutdown begins during the settings read', async () => {
    const { input, kill } = fixture();
    expect(await restartStaleRunnersAfterDaemonStart({ ...input, isShuttingDown: () => true })).toEqual({ status: 'shutting_down' });
    expect(kill).not.toHaveBeenCalled();
  });
});
