import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { renderHook, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { Session } from '@/sync/domains/state/storageTypes';
import { actionOperationStore } from '@/sync/domains/actionOperations/actionOperationStore';

const getSessionTargetWindowState = vi.fn(() => ({
  isWindowMode: false,
  windowMinSeq: null,
  windowMaxSeq: null,
}));

vi.mock('@/sync/sync', () => ({
  sync: {
    getSessionTargetWindowState: () => getSessionTargetWindowState(),
  },
}));

vi.mock('@/components/sessions/transcript/source/SessionTranscriptSourceContext', () => ({
  useSessionTranscriptSource: () => ({ kind: 'app' }),
}));

vi.mock('@/components/sessions/shell/sessionSurfacePresence', () => ({
  useOptionalSessionSurfacePresenceSignal: () => null,
}));

import { storage } from '@/sync/domains/state/storage';
import { useTranscriptMarkerInputs } from './useTranscriptMarkerInputs';

describe('useTranscriptMarkerInputs performance contracts', () => {
  afterEach(() => {
    getSessionTargetWindowState.mockClear();
    vi.restoreAllMocks();
    standardCleanup();
    actionOperationStore.reset();
  });

  it('publishes the retained ready marker only when creation settles, without rendering active progress pushes', async () => {
    const session = createSessionFixture({ id: 'creation-destination', seq: 0 });
    const viewer = { serverId: 'creation-home', accountId: 'requester' };
    const turnEnds = Object.freeze([]);
    storage.setState(state => ({ sessions: { ...state.sessions, [session.id]: session } }));
    const snapshot = ActionOperationSnapshotV1Schema.parse({
      version: 1, operationId: 'creation-spawn', revision: 1,
      actionId: 'session.spawn_new', state: 'running',
      scope: { accountId: viewer.accountId, machineId: 'controller' },
      domainRef: { kind: 'spawnAttempt', id: 'creation-attempt', destinationSessionId: session.id, firstTurnLocalId: 'creation-first-turn' },
      title: 'Start Session', createdAt: 1000, startedAt: 1000, cancellation: 'supported',
      progress: { kind: 'phase', phase: 'setup', label: 'Set up', steps: [
        { id: 'machines.managed.acquire', label: 'Create', state: 'succeeded', startedAt: 1000, settledAt: 5000 },
        { id: 'setup', label: 'Set up', state: 'running', startedAt: 5000 },
      ] },
    });
    actionOperationStore.mergeSnapshots({ serverId: viewer.serverId, snapshots: [snapshot] });
    let renders = 0;
    const hook = await renderHook(() => {
      renders += 1;
      return useTranscriptMarkerInputs(session, true, viewer, turnEnds);
    });
    expect(hook.getCurrent().creationReady).toBeNull();
    const initialRenders = renders;
    for (const [index, label] of ['Install tools', 'Configure project', 'Start agent'].entries()) {
      await act(async () => actionOperationStore.mergeSnapshots({ serverId: viewer.serverId, snapshots: [
        ActionOperationSnapshotV1Schema.parse({ ...snapshot, revision: index + 2,
          progress: { ...snapshot.progress, label } }),
      ] }));
    }
    expect(hook.getCurrent().creationReady).toBeNull();
    const rendersAfterProgress = renders;
    await act(async () => actionOperationStore.mergeSnapshots({ serverId: viewer.serverId, snapshots: [
      ActionOperationSnapshotV1Schema.parse({ ...snapshot, revision: 5, state: 'succeeded', settledAt: 42000 }),
    ] }));
    expect(hook.getCurrent().creationReady).toMatchObject({
      operationId: snapshot.operationId, firstTurnLocalId: 'creation-first-turn', durationMs: 41000,
    });
    expect(renders).toBeGreaterThan(rendersAfterProgress);
    expect(rendersAfterProgress).toBe(initialRenders);
  });

  it('does not re-run committed coverage layout effect across 20 re-renders while sessionTurns is pending, and still defers late-settled turns', async () => {
    storage.setState((state) => ({
      ...state,
      sessions: {
        ...state.sessions,
        'session-perf-1': { id: 'session-perf-1', seq: 10 } as unknown as Session,
      },
      sessionMessages: {
        ...state.sessionMessages,
        'session-perf-1': {
          messagesById: {
            'm-1': { id: 'm-1', seq: 5 },
          },
          latestNonRenderableMessageSeq: null,
        } as any,
      },
    }));

    const pendingSession = {
      id: 'session-perf-1',
      seq: 10,
      sessionTurns: null,
    } as unknown as Session;
    const settledSession = {
      id: 'session-perf-1',
      seq: 10,
      sessionTurns: [{ turnId: 'turn-1' }],
    } as unknown as Session;
    const turnEnds = [{ turnId: 'turn-1', startSeq: null, promptSeqs: [], nextTurnStartSeq: null, outcome: 'worked', endSeq: 5, durationMs: 1200, startedAtMs: 0, endedAtMs: 1200 }] as const;

    const hook = await renderHook(
      (props: { session: Session; tick: number }) => {
        void props.tick;
        return useTranscriptMarkerInputs(props.session, true, null, turnEnds);
      },
      { initialProps: { session: pendingSession, tick: 0 } },
    );

    // Initial mount captures committed coverage once while sessionTurns == null
    expect(getSessionTargetWindowState).toHaveBeenCalledTimes(1);
    getSessionTargetWindowState.mockClear();

    // 20 re-renders with identical pending state should NOT re-run the layout effect
    for (let i = 1; i <= 20; i += 1) {
      await hook.rerender({ session: pendingSession, tick: i });
    }
    expect(getSessionTargetWindowState).toHaveBeenCalledTimes(0);

    // When sessionTurns arrives, turn-1 (already in messagesById at seq 5) is still deferred as late-settled
    await hook.rerender({ session: settledSession, tick: 21 });
    expect(hook.getCurrent().turnEnds).toHaveLength(0);
  });
});
