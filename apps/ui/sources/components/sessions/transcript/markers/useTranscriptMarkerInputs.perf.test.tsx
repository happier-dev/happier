import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, standardCleanup } from '@/dev/testkit';
import type { Session } from '@/sync/domains/state/storageTypes';

const getSessionTargetWindowState = vi.fn(() => ({
  isWindowMode: false,
  windowMinSeq: null,
  windowMaxSeq: null,
}));

vi.mock('@/sync/sync', () => ({
  sync: {
    getSessionTargetWindowState: (...args: unknown[]) => getSessionTargetWindowState(...args),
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
    const turnEnds = [{ turnId: 'turn-1', endSeq: 5, durationMs: 1200 }] as const;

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
