import { describe, expect, it, vi } from 'vitest';

import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import { readSessionMarker, writeSessionMarker } from '../sessionRegistry';
import { resolveTrackedSessionRunnerActivity } from '../sessionRunnerRuntime/resolveRuntimeState';
import type { TrackedSession } from '../types';
import { applyTrackedSessionTurnLifecycle } from './applyTrackedSessionTurnLifecycle';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

function tracked(overrides: Partial<TrackedSession> = {}): TrackedSession {
  return {
    trackingKey: legacyPidSessionTrackingKey(41), pid: 41,
    sessionRunnerPid: 42,
    startedBy: 'daemon',
    happySessionId: 'session-1',
    ...overrides,
  };
}

describe('applyTrackedSessionTurnLifecycle', () => {
  it.each(['write_error', 'missing', 'newer'] as const)('settles an exact end with marker %s', async fault => {
    await withConfiguredDaemonTestHome({ prefix: 'terminal-marker-' }, async () => {
      const current = tracked({ activeTurnId: 'ending', agentRuntimeDaemonServiceAdmittedTurnId: 'ending' });
      if (fault === 'newer') {
        await writeSessionMarker({ trackingKey: current.trackingKey, pid: current.pid, startedBy: 'daemon',
          happySessionId: 'session-1', activeTurnId: 'newer' });
      }
      const result = await applyTrackedSessionTurnLifecycle({
        trackedSessions: [current], sessionId: 'session-1', event: 'assistant_message_end', turnId: 'ending',
        ...(fault === 'write_error' ? { updateSessionMarkerActiveTurn: async () => { throw new Error('marker write failed'); } } : {}),
      });
      if (fault === 'newer') {
        expect(result).toEqual({ status: 'ignored_marker_not_updated', activeTurnId: 'ending' });
        expect(current.activeTurnId).toBe('ending');
        expect((await readSessionMarker(current.trackingKey))?.activeTurnId).toBe('newer');
        expect(resolveTrackedSessionRunnerActivity(current)).toMatchObject({ reasonCode: 'turn_in_progress' });
      } else {
        expect(result).toEqual({ status: 'recorded', activeTurnId: null });
        expect(current.activeTurnId).toBeUndefined();
        expect(current.agentRuntimeDaemonServiceAdmittedTurnId).toBeUndefined();
        expect(resolveTrackedSessionRunnerActivity(current)).toBeNull();
      }
    });
  });

  it.each(['assistant_message_end', 'turn_cancelled', 'idle_snapshot'] as const)(
    'preserves the live native input across %s while clearing only Queue turn admission', async terminal => {
      const native = { admission: { admissionId: 'native-input', occurrenceId: 'realtime-occurrence', attemptId: 'realtime-attempt' },
        runner: { pid: 42, processStartTimeMs: 123, processCommandHash: '5'.repeat(64), snapshotIdentity: 'snapshot:runner' },
        sourceCustody: { kind: 'managed' as const, immutableGenerationId: 'source-generation', installSource: 'localPath' as const } };
      const current = tracked({ agentRuntimeDaemonServiceNativeRealtimeAdmission: native,
        agentRuntimeDaemonServiceAdmittedTurnId: 'provider-turn-1', agentRuntimeDaemonServiceAdmittedInputId: 'previous-queue-input',
        agentRuntimeDaemonServiceAdmittedUserMessageSeq: 1, agentRuntimeDaemonServiceAdmittedUserMessageSeqs: [1] });
      // Marker persistence is the boundary; the real lifecycle and admission cleanup stay active.
      const updateSessionMarkerActiveTurn = vi.fn(async () => true);
      const apply = (event: Parameters<typeof applyTrackedSessionTurnLifecycle>[0]['event'], turnId?: string,
        activeTurnIdWitness?: null) => applyTrackedSessionTurnLifecycle({ trackedSessions: [current], sessionId: 'session-1',
        event, ...(turnId ? { turnId } : {}), ...(activeTurnIdWitness === null ? { activeTurnIdWitness } : {}), updateSessionMarkerActiveTurn });
      expect(await apply('task_started', 'provider-turn-1')).toEqual({ status: 'recorded', activeTurnId: 'provider-turn-1' });
      expect(current.agentRuntimeDaemonServiceNativeRealtimeAdmission).toBe(native);
      expect(await (terminal === 'idle_snapshot' ? apply('prompt_or_steer', undefined, null) : apply(terminal, 'provider-turn-1')))
        .toEqual({ status: 'recorded', activeTurnId: null });
      expect(current.agentRuntimeDaemonServiceAdmittedTurnId).toBeUndefined();
      expect(current.agentRuntimeDaemonServiceAdmittedInputId).toBeUndefined();
      expect(current.agentRuntimeDaemonServiceAdmittedUserMessageSeq).toBeUndefined();
      expect(current.agentRuntimeDaemonServiceAdmittedUserMessageSeqs).toBeUndefined();
      expect(current.agentRuntimeDaemonServiceNativeRealtimeAdmission).toBe(native);
      expect(await apply('task_started', 'provider-turn-2')).toEqual({ status: 'recorded', activeTurnId: 'provider-turn-2' });
      expect(current.agentRuntimeDaemonServiceNativeRealtimeAdmission).toBe(native);
    });
  it.each(['completed', 'waiting'] as const)('reconciles an exact reattached %s turn so retained marker custody does not keep the runner busy', async latestTurnStatus => {
    const current = tracked({
      reattachedInterruptedTurnId: 'settled-turn',
      agentRuntimeDaemonServiceAdmittedTurnId: 'settled-turn',
      agentRuntimeDaemonServiceAdmittedInputId: 'settled-input',
    });
    const updateSessionMarkerActiveTurn = vi.fn(async () => true);
    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current], sessionId: 'session-1', event: 'reconcile_reattached',
      readReattachedTurnSnapshot: async () => ({ id: 'session-1', latestTurnId: 'settled-turn', latestTurnStatus }),
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({ status: 'recorded', activeTurnId: null });
    expect(current.reattachedInterruptedTurnId).toBeUndefined();
    expect(current.agentRuntimeDaemonServiceAdmittedTurnId).toBeUndefined();
    expect(updateSessionMarkerActiveTurn).toHaveBeenCalledWith(expect.objectContaining({
      trackingKey: legacyPidSessionTrackingKey(41), sessionId: 'session-1', activeTurnId: null, expectedActiveTurnId: 'settled-turn',
    }));
  });

  it.each([
    { id: 'session-1', latestTurnId: 'settled-turn', latestTurnStatus: 'in_progress' },
    { id: 'session-1', latestTurnId: 'other-turn', latestTurnStatus: 'completed' },
    { id: 'other-session', latestTurnId: 'settled-turn', latestTurnStatus: 'completed' },
    null,
  ] as const)('retains the reattached witness without an exact terminal snapshot (%j)', async snapshot => {
    const current = tracked({ reattachedInterruptedTurnId: 'settled-turn' });
    const updateSessionMarkerActiveTurn = vi.fn(async () => true);
    await applyTrackedSessionTurnLifecycle({
      trackedSessions: [current], sessionId: 'session-1', event: 'reconcile_reattached',
      readReattachedTurnSnapshot: async () => snapshot, updateSessionMarkerActiveTurn,
    });
    expect(current.reattachedInterruptedTurnId).toBe('settled-turn');
    expect(updateSessionMarkerActiveTurn).not.toHaveBeenCalled();
  });

  it('does not clear a fresh turn that arrives during recovered terminal observation', async () => {
    const current = tracked({ reattachedInterruptedTurnId: 'settled-turn' });
    const updateSessionMarkerActiveTurn = vi.fn(async () => true);
    await applyTrackedSessionTurnLifecycle({
      trackedSessions: [current], sessionId: 'session-1', event: 'reconcile_reattached',
      readReattachedTurnSnapshot: async () => {
        current.activeTurnId = 'fresh-turn';
        return { id: 'session-1', latestTurnId: 'settled-turn', latestTurnStatus: 'completed' };
      }, updateSessionMarkerActiveTurn,
    });
    expect(current.activeTurnId).toBe('fresh-turn');
    expect(updateSessionMarkerActiveTurn).not.toHaveBeenCalled();
  });
  it('records one exact open turn and clears it only for the matching terminal event', async () => {
    const current = tracked();
    const updateSessionMarkerActiveTurn = vi.fn(async () => true);

    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current],
      sessionId: 'session-1',
      event: 'task_started',
      turnId: 'session-turn:exact-1',
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({ status: 'recorded', activeTurnId: 'session-turn:exact-1' });
    expect(current.activeTurnId).toBe('session-turn:exact-1');
    expect(updateSessionMarkerActiveTurn).toHaveBeenLastCalledWith({
      trackingKey: legacyPidSessionTrackingKey(41),
      sessionId: 'session-1',
      activeTurnId: 'session-turn:exact-1',
    });

    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current],
      sessionId: 'session-1',
      event: 'assistant_message_end',
      turnId: 'session-turn:other',
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({ status: 'ignored_turn_mismatch', activeTurnId: 'session-turn:exact-1' });
    expect(current.activeTurnId).toBe('session-turn:exact-1');

    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current],
      sessionId: 'session-1',
      event: 'assistant_message_end',
      turnId: 'session-turn:exact-1',
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({ status: 'recorded', activeTurnId: null });
    expect(current.activeTurnId).toBeUndefined();
  });

  it('leaves the turn admitted meanwhile alone when the end of the turn before is reported', async () => {
    const current = tracked({ activeTurnId: 'by-itself', agentRuntimeDaemonServiceAdmittedTurnId: 'by-itself' });
    const admitted = { activeTurnId: 'message', agentRuntimeDaemonServiceAdmittedTurnId: 'message', agentRuntimeDaemonServiceAdmittedInputId: 'message',
      agentRuntimeDaemonServiceAdmittedUserMessageSeq: 7, agentRuntimeDaemonServiceAdmittedUserMessageSeqs: [7] };
    const updateSessionMarkerActiveTurn = vi.fn(async (_marker: unknown) => { Object.assign(current, admitted); return true; });
    await expect(applyTrackedSessionTurnLifecycle({ trackedSessions: [current], sessionId: 'session-1',
      event: 'assistant_message_end', turnId: 'by-itself', updateSessionMarkerActiveTurn,
    })).resolves.toEqual({ status: 'ignored_turn_mismatch', activeTurnId: 'message' });
    expect(current).toMatchObject(admitted);
    expect(updateSessionMarkerActiveTurn.mock.calls[0]![0], 'the stored turn').toMatchObject({ activeTurnId: null, expectedActiveTurnId: 'by-itself' });
  });

  it('settles only the exact turn retained across daemon reattachment', async () => {
    const current = tracked({
      reattachedInterruptedTurnId: 'session-turn:reattached',
    });
    const updateSessionMarkerActiveTurn = vi.fn(async () => true);

    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current],
      sessionId: 'session-1',
      event: 'assistant_message_end',
      turnId: 'session-turn:other',
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({
      status: 'ignored_turn_mismatch',
      activeTurnId: null,
    });
    expect(current.reattachedInterruptedTurnId)
      .toBe('session-turn:reattached');

    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current],
      sessionId: 'session-1',
      event: 'assistant_message_end',
      turnId: 'session-turn:reattached',
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({
      status: 'recorded',
      activeTurnId: null,
    });
    expect(current.reattachedInterruptedTurnId).toBeUndefined();
    expect(updateSessionMarkerActiveTurn).toHaveBeenCalledOnce();
  });

  it('reconciles an exact runner-local prompt witness before source-cutover admission', async () => {
    const current = tracked({
      reattachedInterruptedTurnId: 'session-turn:reattached',
      agentRuntimeDaemonServiceAdmittedTurnId:
        'session-turn:reattached',
      agentRuntimeDaemonServiceAdmittedInputId: 'input:reattached',
      agentRuntimeDaemonServiceAdmittedUserMessageSeq: 7,
      agentRuntimeDaemonServiceAdmittedUserMessageSeqs: [7],
    });
    const updateSessionMarkerActiveTurn = vi.fn(async () => true);

    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current],
      sessionId: 'session-1',
      event: 'prompt_or_steer',
      activeTurnIdWitness: 'session-turn:other',
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({
      status: 'ignored_turn_mismatch',
      activeTurnId: null,
    });
    expect(current.reattachedInterruptedTurnId)
      .toBe('session-turn:reattached');

    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current],
      sessionId: 'session-1',
      event: 'prompt_or_steer',
      activeTurnIdWitness: 'session-turn:reattached',
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({
      status: 'recorded',
      activeTurnId: 'session-turn:reattached',
    });
    expect(current.activeTurnId)
      .toBe('session-turn:reattached');
    expect(current.reattachedInterruptedTurnId).toBeUndefined();

    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current],
      sessionId: 'session-1',
      event: 'prompt_or_steer',
      activeTurnIdWitness: null,
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({
      status: 'recorded',
      activeTurnId: null,
    });
    expect(current.activeTurnId).toBeUndefined();
    expect(current.agentRuntimeDaemonServiceAdmittedTurnId)
      .toBeUndefined();
    expect(current.agentRuntimeDaemonServiceAdmittedInputId)
      .toBeUndefined();
    expect(current.agentRuntimeDaemonServiceAdmittedUserMessageSeq)
      .toBeUndefined();
    expect(current.agentRuntimeDaemonServiceAdmittedUserMessageSeqs)
      .toBeUndefined();
    expect(updateSessionMarkerActiveTurn).toHaveBeenLastCalledWith({
      trackingKey: legacyPidSessionTrackingKey(41),
      sessionId: 'session-1',
      activeTurnId: null,
    });
  });

  it('fails closed for missing exact identity, ambiguous sessions, and marker failure', async () => {
    const current = tracked({ activeTurnId: 'session-turn:existing' });
    const duplicate = tracked({ pid: 43, sessionRunnerPid: 44, activeTurnId: 'session-turn:other' });
    const updateSessionMarkerActiveTurn = vi.fn(async () => false);

    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current],
      sessionId: 'session-1',
      event: 'assistant_message_end',
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({ status: 'ignored_missing_exact_turn', activeTurnId: 'session-turn:existing' });
    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current, duplicate],
      sessionId: 'session-1',
      event: 'task_started',
      turnId: 'session-turn:replacement',
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({ status: 'ignored_session_ambiguous', activeTurnId: null });
    await expect(applyTrackedSessionTurnLifecycle({
      trackedSessions: [current],
      sessionId: 'session-1',
      event: 'task_started',
      turnId: 'session-turn:replacement',
      updateSessionMarkerActiveTurn,
    })).resolves.toEqual({ status: 'ignored_marker_not_updated', activeTurnId: 'session-turn:existing' });
    expect(current.activeTurnId).toBe('session-turn:existing');
    expect(updateSessionMarkerActiveTurn).toHaveBeenCalledTimes(1);
  });
});
