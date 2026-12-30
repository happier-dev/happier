import { describe, expect, it } from 'vitest';

import { legacyPidSessionTrackingKey } from '../sessions/sessionTrackingKey';
import type { TrackedSession } from '../types';
import { requestPlannedRunnerRestart } from './requestPlannedRunnerRestart';
import type { RestartSessionRunnerCompletion } from './restartSessionRunnerOnCurrentRuntime';
import { createVersionRuntimeRefreshAttemptHandoff } from './versionRuntimeRefreshAttemptHandoff';

describe('runner-originated full refresh', () => {
  it.each([false, true])('acknowledges an actual signal before retirement, callback throws: %s', async throws => {
    const tracked: TrackedSession = {
      trackingKey: legacyPidSessionTrackingKey(4242), pid: 4242, happySessionId: 'sess-1',
      startedBy: 'daemon', processStartTimeMs: 12_345, processCommandHash: 'hash-1',
    };
    const cancelled = { ok: false, status: 'partial_failure' } as const;
    const handoff = createVersionRuntimeRefreshAttemptHandoff<RestartSessionRunnerCompletion>({
      timeoutMs: null, timeoutCompletion: cancelled, supersededCompletion: cancelled, cancelledCompletion: cancelled,
    });
    const target = { sessionId: 'sess-1', previousPid: tracked.pid, tracked };
    const successor = { ok: true, next: { pid: 4343 } } as const;
    let observeSignal!: () => void;
    const signaled = new Promise<void>(resolve => { observeSignal = resolve; });
    let signalRequested = false;
    const acknowledgements: boolean[] = [];
    let completed = false;
    const refresh = requestPlannedRunnerRestart({
      sessionId: target.sessionId, tracked, deferral: { kind: 'none' },
      trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
      restartRequestedSessions: new Set(),
      isProcessSafeToSignal: async () => true,
      completion: {
        hasPending: () => handoff.hasPending(), join: () => handoff.join(target), create: () => handoff.create(target),
      },
      requestSignal: async input => {
        if (!await input.shouldSignal()) return { status: 'skipped_stale_owner' };
        signalRequested = true;
        observeSignal();
        return { status: 'requested' };
      },
      onSignaled: () => {
        acknowledgements.push(signalRequested);
        if (throws) throw new Error('proposal observer failed');
      },
    }).then(result => {
      completed = true;
      return result;
    });
    try {
      await signaled;
      await new Promise<void>(resolve => { setImmediate(resolve); });
      expect(acknowledgements).toEqual([true]);
      expect(completed).toBe(false);
    } finally {
      handoff.settle(target.sessionId, target.previousPid, successor);
      await expect(refresh).resolves.toEqual({ signaled: true, completion: successor });
    }
  });

  it.each(['skipped_stale_owner', 'process_already_missing'] as const)(
    'does not acknowledge an unsent signal: %s',
    async status => {
      const tracked: TrackedSession = {
        trackingKey: legacyPidSessionTrackingKey(4242), pid: 4242, happySessionId: 'sess-1',
        startedBy: 'daemon', processStartTimeMs: 12_345, processCommandHash: 'hash-1',
      };
      let acknowledgements = 0;
      const result = await requestPlannedRunnerRestart({
        sessionId: 'sess-1', tracked, deferral: { kind: 'none' },
        trackedSessionsByKey: new Map([[tracked.trackingKey, tracked]]),
        restartRequestedSessions: new Set(),
        isProcessSafeToSignal: async () => true,
        canSignal: () => status === 'skipped_stale_owner' ? 'runner_identity_changed' : true,
        requestSignal: async input => {
          expect(await input.shouldSignal()).toBe(status === 'process_already_missing');
          return { status };
        },
        onSignaled: () => { acknowledgements++; },
      });
      expect(acknowledgements).toBe(0);
      if (status === 'skipped_stale_owner') {
        expect(result).toEqual({ signaled: false, notSignaledReason: 'runner_identity_changed' });
      } else {
        expect(result).toEqual({ signaled: true });
      }
    },
  );
});
