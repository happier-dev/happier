import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// Expo decodes the route's search params into a new object on every render.
const route = vi.hoisted(() => ({
    goBack: vi.fn(),
    back: vi.fn(),
    replace: vi.fn(),
}));
vi.mock('expo-router', async () => ({
    ...(await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        params: () => ({ draftId: 'cold-draft' }),
        router: { back: route.back, replace: route.replace },
        navigation: { goBack: route.goBack, canGoBack: () => true },
    }).module,
    useLocalSearchParams: () => ({ draftId: 'cold-draft' }),
}));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/sync/domains/state/browserRecordStorage', async () => (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { renderScreen, standardCleanup } = await import('@/dev/testkit');
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { NewSessionShellHostProvider, useNewSessionShellHost } = await import('@/components/sessions/new/navigation/newSessionEntry');
const { default: NewRoute } = await import('@/app/(app)/new/index');

// The real stack pops the route after its first back, so a handoff that repeats is a bug, not a loop to wait out.
// safeRouterBack answers a failed back with `replace`, which is where the repeated handoff is stopped.
route.goBack.mockImplementation(() => { if (route.goBack.mock.calls.length > 3) throw new Error('goBack repeated'); });
route.replace.mockImplementation(() => { throw new Error('/new left the route more than three times'); });

afterEach(async () => { await standardCleanup(); route.goBack.mockClear(); route.back.mockClear(); route.replace.mockClear(); });

describe('/new route while the Docked composer owns New Session', () => {
    it('hands the entry to the dock and leaves the route once, however often the route re-renders', async () => {
        const { act } = await import('react-test-renderer');
        let shell: ReturnType<typeof useNewSessionShellHost> = null;
        function ShellProbe() { shell = useNewSessionShellHost(); return null; }
        const tree = (tick: number) => React.createElement(NewSessionShellHostProvider, null,
            React.createElement(ShellProbe), React.createElement(NewRoute, { key: 'route', tick } as never));
        await act(async () => { getStorage().getState().applySettingsLocal({ newSessionPresentationModeV1: 'docked' }); });
        const screen = await renderScreen(tree(0));
        for (let tick = 1; tick <= 3; tick += 1) await screen.update(tree(tick));
        await act(async () => { shell?.open(undefined, true); });
        for (let tick = 4; tick <= 6; tick += 1) await screen.update(tree(tick));
        expect(route.goBack.mock.calls.length + route.back.mock.calls.length).toBe(1);
    });
});
