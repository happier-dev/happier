import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';
import { renderScreen } from '@/dev/testkit';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { CurtainProbe, startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import type { SessionRouteHydrationState } from '@/sync/domains/session/sessionRouteHydrationState';
import { getActiveServerSnapshot, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());

const backgroundUrl = 'https://background.example';
const runtime = installSessionPaneRuntimeTestHarness({ additionalRequestOrigins: [backgroundUrl] });
const { SessionView } = await import('./SessionView');

it('shows the addressed Home’s access denial while the focused Home needs sign-in', async () => {
    const background = await upsertServerProfile({ serverUrl: backgroundUrl, name: 'Background Home', source: 'manual' });
    const focused = getActiveServerSnapshot().serverId;
    expect(background.id).not.toBe(focused);
    const id = 'denied-session';
    const credentials = await TokenStorage.setCredentialsForServerUrlWithRollback(backgroundUrl, { serverId: background.id }, {
        token: createAccountTokenForTests('background-account'),
    });
    if (!credentials) throw new Error('Background Home credentials were refused');
    storage.getState().applySessions([createSessionFixture({ id, serverId: background.id, active: true })]);
    storage.setState({ isDataReady: true, endpointStatus: 'auth_failed' });
    const tree = (serverId: string, cause?: 'forbidden' | 'unauthorized') => <runtime.Wrapper>
        <DestinationInstanceHost tabId={id} ref={{ kind: 'session', params: { id, serverId } }}
            pathname={`/session/${id}`} focused visible
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionView id={id} routeServerId={serverId}
                routeHydrationState={cause ? { kind: 'missing', sessionId: id, serverId, cause }
                    : { kind: 'available', sessionId: id, serverId }} />
        </DestinationInstanceHost>
    </runtime.Wrapper>;
    const screen = await renderScreen(tree(background.id, 'forbidden'));
    try {
        expect(screen.findByTestId('session-access-denied')).not.toBeNull();
        expect(screen.findByTestId('session-composer-input')).toBeNull();
        expect(screen.findByTestId('session-auth-required-fallback')).toBeNull();

        await screen.update(tree(background.id));
        expect(screen.findByTestId('session-composer-input')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain(t('session.accountSignedOut.status'));
        expect(screen.findByTestId('session-auth-required-fallback')).toBeNull();

        await screen.update(tree(background.id, 'unauthorized'));
        expect(screen.findByTestId('session-auth-required-fallback')).not.toBeNull();

        await screen.update(tree(focused, 'forbidden'));
        expect(screen.findByTestId('session-auth-required-fallback')).not.toBeNull();
        expect(getActiveServerSnapshot().serverId).toBe(focused);
    } finally {
        await screen.unmount();
        await credentials.rollback();
    }
});

it('releases a settled Session route even while the Account data fallback is still showing', async () => {
    const id = 'missing-curtain-session';
    storage.setState({ isDataReady: false });
    const tree = (state: SessionRouteHydrationState) => <runtime.Wrapper>
        <DestinationInstanceHost tabId={id} ref={{ kind: 'session', params: { id, serverId: runtime.serverId } }}
            pathname={`/session/${id}`} focused visible
            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}>
            <SessionView id={id} routeServerId={runtime.serverId} routeHydrationState={state} />
        </DestinationInstanceHost>
        <CurtainProbe />
    </runtime.Wrapper>;
    const launch = startTestLaunchCurtain();
    const address = { sessionId: id, serverId: runtime.serverId };
    const screen = await renderScreen(tree({ ...address, kind: 'loading', reason: 'cold' }));
    const curtain = () => screen.root.findByType('CurtainProbe').props.state;
    try {
        expect(screen.findByTestId('session-route-loading')).not.toBeNull();
        launch.releaseShell();
        await launch.paint();
        expect(curtain()).toBe('up');

        await screen.update(tree({ ...address, kind: 'missing', cause: 'not_found' }));
        expect(screen.findByTestId('session-route-loading')).not.toBeNull();
        await launch.paint();
        expect(curtain()).toBe('leaving');
        await act(async () => { launch.finish(); });
        expect(curtain()).toBe('gone');
        await act(async () => { storage.setState({ isDataReady: true }); });
        expect(screen.findByTestId('session-root-unavailable')).not.toBeNull();
    } finally {
        await screen.unmount();
        launch.dispose();
    }
});
