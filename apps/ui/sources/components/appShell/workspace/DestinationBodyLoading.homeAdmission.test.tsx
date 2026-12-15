import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { CurtainProbe, startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { SERVER_UNREACHABLE_ERROR_CODE } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import type { HomeAdmissionVerdict } from '@/sync/runtime/connectivity/homeAdmissionReadiness';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const initialStorageState = storage.getState();

afterEach(async () => {
    standardCleanup();
    await homes.reset();
    storage.setState(initialStorageState, true);
});

it('lets the launch curtain go once the cold restore says the route\'s Home cannot be reached', async () => {
    // A retained Session tab draws its loading rows behind the cold recovery card. No runtime is applied yet, so only
    // the restore's own verdict says the Home does not answer: the loading must not keep the curtain over the card.
    await homes.addHome({ name: 'Studio', serverUrl: 'https://studio.example.test', accountId: 'curtain-account' });
    const requested = getActiveServerSnapshot();
    const target = { serverId: requested.serverId, serverUrl: requested.serverUrl, generation: requested.generation };
    const admit = (verdict: HomeAdmissionVerdict) => storage.setState({ homeAdmission: { target, verdict } });
    admit({ kind: 'connecting' });
    const { DestinationBodyLoading } = await import('./DestinationBodyLoading');
    const launch = startTestLaunchCurtain();
    const screen = await renderScreen(<>
        <DestinationBodyLoading routeServerId={requested.serverId} />
        <CurtainProbe />
    </>);
    const curtain = () => screen.root.findByType('CurtainProbe').props.state;
    try {
        launch.releaseShell();
        await launch.paint();
        // Still reaching the Home: its loading keeps the curtain up.
        expect(curtain()).toBe('up');
        await act(async () => { admit({ kind: 'offline', code: SERVER_UNREACHABLE_ERROR_CODE, retryable: true }); });
        await launch.paint();
        expect(curtain()).toBe('leaving');
    } finally {
        await screen.unmount();
        launch.dispose();
    }
});
