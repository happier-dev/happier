import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installTimerCensus } from '@/dev/testkit/performance/timerCensus';

const storageState = vi.hoisted(() => ({
    placementsJson: null as string | null,
    readCalls: 0,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios' } });
});
vi.mock('./iosHomeWidgetStorage', () => ({
    openIosHomeWidgetStorage: () => ({
        read: vi.fn(async (name: string) => {
            if (name === 'placements.json') {
                storageState.readCalls += 1;
                return storageState.placementsJson;
            }
            return null;
        }),
        list: () => [],
        replace: vi.fn(async () => {}),
        remove: vi.fn(),
        reload: vi.fn(),
    }),
}));
const emptyAccountSubjects: readonly never[] = [];
vi.mock('./useHomeWidgetAccountSubjects', () => ({
    useHomeWidgetAccountSubjects: () => emptyAccountSubjects,
}));

import { HomeWidgetPublication } from './HomeWidgetPublication';
import { homeWidgetRefreshIntervalMs } from './homeWidgetPublisher';

describe('HomeWidgetPublication', () => {
    beforeEach(() => {
        storageState.placementsJson = null;
        storageState.readCalls = 0;
    });

    afterEach(async () => {
        await standardCleanup();
        vi.useRealTimers();
    });

    it('schedules zero periodic widget refresh intervals when no iOS Home Screen widgets are pinned, and activates once a widget is pinned', async () => {
        vi.useFakeTimers();
        const census = installTimerCensus();
        const baseProps = {
            fingerprint: 'fp-1',
            enabled: true,
            appState: 'active' as const,
            subjects: [],
            pendingActions: new Map(),
            canPresentFailure: () => false,
            localSettings: {},
        };

        const screen = await renderScreen(<HomeWidgetPublication {...baseProps} />);
        try {
            // Flush dynamic import('./iosHomeWidgetStorage') and initial publish.
            await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
            const readsAfterMount = storageState.readCalls;
            expect(readsAfterMount).toBeGreaterThan(0);

            // With 0 pinned widgets, 2 hours foregrounded must fire 0 periodic intervals and 0 placement reads.
            expect(vi.getTimerCount()).toBe(0);
            const firesBeforeIdle = census.readFires();
            await act(async () => { await vi.advanceTimersByTimeAsync(homeWidgetRefreshIntervalMs * 4); });
            expect(census.readFires()).toEqual(firesBeforeIdle);
            expect(storageState.readCalls).toBe(readsAfterMount);

            // User leaves to iOS Home Screen, pins a widget, and returns to foreground -> appState transition discovers pin and activates interval.
            storageState.placementsJson = JSON.stringify({
                v: 1,
                placements: [{ id: 'w1', kind: 'sessions', entityId: 'a'.repeat(64), showSensitive: false }],
            });
            await screen.update(<HomeWidgetPublication {...baseProps} appState="background" />);
            await screen.update(<HomeWidgetPublication {...baseProps} appState="active" />);
            await act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

            expect(vi.getTimerCount()).toBe(1);
            const readsAfterPin = storageState.readCalls;
            await act(async () => { await vi.advanceTimersByTimeAsync(homeWidgetRefreshIntervalMs); });
            expect(storageState.readCalls).toBe(readsAfterPin + 1);
        } finally {
            await screen.unmount();
            census.stop();
        }
    });
});
