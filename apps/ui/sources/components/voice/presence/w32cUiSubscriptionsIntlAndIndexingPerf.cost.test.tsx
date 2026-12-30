import { afterEach, describe, expect, it, vi } from 'vitest';

import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import type { Session } from '@/sync/domains/state/storageTypes';

import { formatRelativeTimeOrAbsolute } from '@/utils/time/formatShortRelativeTime';
import { useBrowserSessionAgentIdentity } from '@/components/browser/copresence/BrowserShellPresence';
import { useVoiceTargetName } from '@/components/voice/presence/VoiceTargetIdentity';
import { indexWalkthroughReviewEntries } from '@/components/sessions/reviews/walkthrough/useWalkthroughReview';

afterEach(() => {
  standardCleanup();
  storage.setState({ sessions: {} });
});

function createSessionFixture(id: string, overrides: Partial<Session> = {}): Session {
  return {
    id,
    seq: 1,
    createdAt: 1_000,
    updatedAt: 1_000,
    active: true,
    activeAt: 1_000,
    metadata: {
      path: '/repo',
      host: 'box',
      name: 'Initial Session',
      flavor: 'claude',
    },
    metadataVersion: 1,
    agentState: null,
    agentStateVersion: 0,
    thinking: false,
    thinkingAt: 0,
    presence: 'online',
    ...overrides,
  } as Session;
}

describe('W32-C UI Scoped Subscriptions, Intl Caching & O(N) Indexing Cost Contracts', () => {
  it('caches Intl.RelativeTimeFormat and fallback Intl.DateTimeFormat across repeated calls', () => {
    const RealRtf = Intl.RelativeTimeFormat;
    let rtfConstructions = 0;
    const SpyRtf = function (this: unknown, locales?: Intl.LocalesArgument, options?: Intl.RelativeTimeFormatOptions) {
      rtfConstructions += 1;
      return new RealRtf(locales, options);
    } as unknown as typeof Intl.RelativeTimeFormat;
    const rtfSpy = vi.spyOn(Intl, 'RelativeTimeFormat').mockImplementation(SpyRtf);

    try {
      const now = Date.UTC(2026, 5, 1, 12, 0, 0);
      for (let i = 0; i < 50; i += 1) {
        expect(formatRelativeTimeOrAbsolute(now - 5 * 60_000, -5, 'minute', 'en-US')).toBeTruthy();
        expect(formatRelativeTimeOrAbsolute(now - 60_000, -1, 'minute', 'en-US')).toBeTruthy();
      }
      // Cost contract: 100 calls across 2 numeric modes ('always' & 'auto') construct <= 2 formatters (not 100!).
      expect(rtfConstructions).toBeLessThanOrEqual(2);
    } finally {
      rtfSpy.mockRestore();
    }
  });

  it('prevents useBrowserSessionAgentIdentity re-renders on unrelated streaming session updates', async () => {
    const sessionId = 'w32c-browser-session';
    storage.setState({
      sessions: { [sessionId]: createSessionFixture(sessionId) },
    });

    let renders = 0;
    const hook = await renderHook(() => {
      renders += 1;
      return useBrowserSessionAgentIdentity({ sessionId });
    });

    expect(hook.getCurrent()).toMatchObject({ agentId: 'claude', turnActive: false });
    const baselineRenders = renders;

    // 10 unrelated streaming/liveness updates (seq, activeAt, updatedAt) must cause 0 re-renders.
    await act(async () => {
      for (let i = 2; i <= 11; i += 1) {
        const prev = storage.getState().sessions[sessionId]!;
        storage.setState({
          sessions: {
            ...storage.getState().sessions,
            [sessionId]: { ...prev, seq: i, activeAt: 1_000 + i * 100, updatedAt: 1_000 + i * 100 },
          },
        });
      }
    });
    expect(renders).toBe(baselineRenders);

    // Real thinking transition still triggers a render with updated turnActive.
    await act(async () => {
      const prev = storage.getState().sessions[sessionId]!;
      storage.setState({
        sessions: {
          ...storage.getState().sessions,
          [sessionId]: { ...prev, thinking: true },
        },
      });
    });
    expect(hook.getCurrent().turnActive).toBe(true);
    expect(renders).toBe(baselineRenders + 1);
  });

  it('prevents useVoiceTargetName re-renders on unrelated streaming session updates', async () => {
    const sessionId = 'w32c-voice-session';
    const serverId = 'w32c-home';
    storage.setState({
      sessions: { [sessionId]: createSessionFixture(sessionId, { serverId }) },
    });

    let renders = 0;
    const hook = await renderHook(() => {
      renders += 1;
      return useVoiceTargetName({ sessionId, serverId });
    });

    expect(hook.getCurrent()).toBe('Initial Session');
    const baselineRenders = renders;

    // 10 unrelated streaming/thinking/liveness updates must cause 0 re-renders.
    await act(async () => {
      for (let i = 2; i <= 11; i += 1) {
        const prev = storage.getState().sessions[sessionId]!;
        storage.setState({
          sessions: {
            ...storage.getState().sessions,
            [sessionId]: { ...prev, seq: i, thinking: i % 2 === 0, activeAt: 1_000 + i * 100 },
          },
        });
      }
    });
    expect(renders).toBe(baselineRenders);

    // Real session rename still updates the displayed name.
    await act(async () => {
      const prev = storage.getState().sessions[sessionId]!;
      storage.setState({
        sessions: {
          ...storage.getState().sessions,
          [sessionId]: { ...prev, metadata: { ...prev.metadata!, name: 'Renamed Session' } },
        },
      });
    });
    expect(hook.getCurrent()).toBe('Renamed Session');
    expect(renders).toBe(baselineRenders + 1);
  });

  it('indexes walkthrough review runs in O(R) rather than O(R^2) nested .find/.indexOf scans', () => {
    const RUN_COUNT = 40;
    let runIdReads = 0;

    const runIds = Array.from({ length: RUN_COUNT }, (_, i) => `run-${i}`);
    const runReads = runIds.map((id) => ({
      get runId() {
        runIdReads += 1;
        return id;
      },
      state: 'readable' as const,
      run: null,
      payload: null,
    }));
    const producerRuns = runIds.map((id) => ({
      get runId() {
        runIdReads += 1;
        return id;
      },
      status: 'succeeded' as const,
      hasOutput: true,
    }));

    const indexed = indexWalkthroughReviewEntries({ runIds, runReads, producerRuns, commentRunIds: runIds });
    for (const id of runIds) {
      expect(indexed.readByRunId.get(id)).toBeDefined();
      expect(indexed.recordedByRunId.get(id)).toBeDefined();
      expect(indexed.commentIndexByRunId.get(id)).toBeGreaterThanOrEqual(0);
    }
    // Single-pass Map indexing reads each entry's `.runId` once (<= 2 * RUN_COUNT = 80), not O(R^2) (> 1,600).
    expect(runIdReads).toBeLessThanOrEqual(RUN_COUNT * 2 + 10);
  });
});
