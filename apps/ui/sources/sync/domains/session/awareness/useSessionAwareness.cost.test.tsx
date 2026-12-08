import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createSessionFixture, renderHook, standardCleanup } from '@/dev/testkit';
import { sessionListRuntimeClock } from '@/hooks/session/sessionListRuntimeClock';
import { SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS } from '@/sync/domains/session/attention/runtimePresentation';
import { useSessionAwareness } from './useSessionAwareness';

describe('useSessionAwareness cost contract', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));
    });

    afterEach(() => {
        standardCleanup();
        vi.useRealTimers();
    });

    it('emits 0 idle clock renders over 5 minutes and 0 renders on unrelated session clock wakes for a settled session', async () => {
        const now = Date.now();
        const settledSession = createSessionFixture({
            id: 'settled-1',
            serverId: 'srv-1',
            encryptionMode: 'plain',
            active: true,
            presence: 'online',
            updatedAt: now - 120_000,
            activeAt: now - 120_000,
            thinking: false,
            thinkingAt: 0,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: now - 120_000,
        });

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useSessionAwareness('settled-1', 'srv-1', settledSession);
        });
        const initialRenders = renders;
        const initialResult = hook.getCurrent();

        // Trigger 10 unrelated wakes from other sessions on the shared runtime clock
        const foreignToken = {};
        for (let i = 1; i <= 10; i += 1) {
            await act(async () => {
                sessionListRuntimeClock.requestWake(foreignToken, Date.now() + 1_000);
                vi.advanceTimersByTime(1_000);
            });
        }
        sessionListRuntimeClock.clearWake(foreignToken);

        // Advance 5 full idle minutes (300,000 ms)
        await act(async () => {
            vi.advanceTimersByTime(300_000);
        });

        // A settled session with no freshness deadlines must wake 0 times at idle and 0 times for unrelated wakes
        expect(renders - initialRenders).toBe(0);
        expect(hook.getCurrent()).toBe(initialResult);
        await hook.unmount();
    });

    it('still wakes at its exact freshness expiry boundary when thinking becomes stale', async () => {
        const now = Date.now();
        const thinkingSession = createSessionFixture({
            id: 'thinking-1',
            serverId: 'srv-1',
            encryptionMode: 'plain',
            active: true,
            presence: 'online',
            updatedAt: now,
            activeAt: now,
            thinking: true,
            thinkingAt: now,
            latestTurnStatus: undefined,
        });

        const hook = await renderHook(() => useSessionAwareness('thinking-1', 'srv-1', thinkingSession));
        expect(hook.getCurrent().awareness.runtime).toBe('working');

        // Advance past the exact freshness expiry boundary
        await act(async () => {
            vi.advanceTimersByTime(SESSION_RUNTIME_STATUS_STALE_SIGNAL_MS + 100);
        });

        expect(hook.getCurrent().awareness.runtime).toBe('idle');
        await hook.unmount();
    });
});
