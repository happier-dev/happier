import React from 'react';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { useSegmentsMock, recordActionMock, screenMock } = vi.hoisted(() => ({
    useSegmentsMock: vi.fn(() => ['(app)', 'settings']),
    recordActionMock: vi.fn(),
    screenMock: vi.fn(),
}));

const trackingState = vi.hoisted(() => ({
    value: null as null | { screen: (route: string) => void },
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const expoRouterMock = createExpoRouterMock({
        segments: () => useSegmentsMock(),
    });
    return expoRouterMock.module;
});

vi.mock('@/utils/system/bugReportActionTrail', () => ({
    recordBugReportUserAction: (...args: unknown[]) => recordActionMock(...args),
}));

vi.mock('./tracking', () => ({
    get tracking() {
        return trackingState.value;
    },
}));

import { CurrentRouteLocationProvider, readCurrentRouteLocation } from '@/components/appShell/workspace/currentRouteLocation';
import { useTrackScreens } from './useTrackScreens';
import { renderScreen } from '@/dev/testkit';


(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function HookProbe() {
    useTrackScreens();
    return null;
}

describe('useTrackScreens', () => {
    beforeEach(() => {
        useSegmentsMock.mockClear();
        recordActionMock.mockClear();
        screenMock.mockClear();
        trackingState.value = null;
    });

    afterEach(() => {
        vi.clearAllMocks();
    });

    it('records screen navigation actions even when analytics tracking is unavailable', async () => {
        await renderScreen(<HookProbe />);

        expect(recordActionMock).toHaveBeenCalledWith('screen.navigate', { route: 'settings' });
        expect(screenMock).not.toHaveBeenCalled();
    });

    it('tracks and records when analytics tracking is available', async () => {
        trackingState.value = { screen: screenMock };

        await renderScreen(<HookProbe />);

        expect(screenMock).toHaveBeenCalledWith('settings');
        expect(recordActionMock).toHaveBeenCalledWith('screen.navigate', { route: 'settings' });
    });

    it('tracks the visible workspace screen even while Expo stays on the Session route', async () => {
        trackingState.value = { screen: screenMock };
        useSegmentsMock.mockReturnValue(['(app)', 'session', '[id]']);

        const renderWorkspace = (href: string, params: Record<string, string>) => <>
            <HookProbe />
            <CurrentRouteLocationProvider value={readCurrentRouteLocation(href, params)} />
        </>;
        const screen = await renderScreen(renderWorkspace('/session/private-session', { id: 'private-session' }));
        try {
            await screen.update(renderWorkspace('/machines?serverId=private-home', {}));
            await screen.update(renderWorkspace('/machines?serverId=different-home', {}));

            expect(screenMock.mock.calls).toEqual([['session/:id'], ['machines']]);
            expect(recordActionMock).toHaveBeenLastCalledWith('screen.navigate', { route: 'machines' });
        } finally {
            await screen.unmount();
        }
    });

    it('sends the root route as one home screen', async () => {
        trackingState.value = { screen: screenMock };
        useSegmentsMock.mockReturnValue(['(app)']);

        await renderScreen(<HookProbe />);

        expect(screenMock.mock.calls).toEqual([['home']]);
    });

    it('sends no screen while the router has resolved no segments', async () => {
        trackingState.value = { screen: screenMock };
        useSegmentsMock.mockReturnValue([]);

        await renderScreen(<HookProbe />);

        expect(screenMock).toHaveBeenCalledTimes(0);
    });

    it('redacts dynamic id-like segments in recorded routes', async () => {
        useSegmentsMock.mockReturnValue(['(app)', 'session', '[id]', 'file']);

        await renderScreen(<HookProbe />);

        expect(recordActionMock).toHaveBeenCalledWith('screen.navigate', { route: 'session/:id/file' });
    });

    it('redacts a named dynamic session file pattern', async () => {
        useSegmentsMock.mockReturnValue(['(app)', 'session', '[sessionId]', 'file']);

        await renderScreen(<HookProbe />);

        expect(recordActionMock).toHaveBeenCalledWith('screen.navigate', { route: 'session/:id/file' });
    });
});
