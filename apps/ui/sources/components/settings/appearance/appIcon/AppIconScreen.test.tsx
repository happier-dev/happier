import '@/dev/testkit/harness/syncSingletonLoader';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { createDeferred, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

const readNativeIconName = vi.hoisted(() => vi.fn(() => null));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('expo-modules-core', async importOriginal => ({
    ...await importOriginal<typeof import('expo-modules-core')>(),
    requireOptionalNativeModule: (name: string) => name === 'ExpoAlternateAppIcons' ? {
        supportsAlternateIcons: true,
        getAppIconName: readNativeIconName,
        setAlternateAppIcon: async () => null,
    } : null,
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { storage } = await import('@/sync/domains/state/storage');
const { AppIconScreen } = await import('./AppIconScreen');
const { resolveAppIconHost } = await import('./appIconHost');

it('keeps the free icons without rereading the device when unavailable plan features finish loading', async () => {
    const accountId = 'icon-test-account';
    const serverId = await homes.addHome({
        name: 'Icon Home', serverUrl: 'https://icons.example.test', accountId,
        accountEncryptionMode: 'plain', currentAccount: true, active: true,
    });
    const previousServer = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    const { profileScope, settingsScope } = storage.getState();
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId }, settingsScope: { serverId, accountId } });
    const features = createRootLayoutFeaturesResponse({
        features: { plans: { enabled: false }, supporter: { enabled: false } },
    });
    const reply = createDeferred<void>();
    const respond = async () => {
        await reply.promise;
        return { body: features };
    };
    homes.answer(serverId, '/v1/features', { select: respond });
    homes.answer(serverId, '/v1/features/authenticated', { select: respond });
    const screen = await renderScreen(<AppIconScreen host={resolveAppIconHost()!} />);
    try {
        await vi.waitFor(() => expect(screen.findByTestId('settings-app-icon:default')).not.toBeNull());
        expect(readNativeIconName).toHaveBeenCalledTimes(1);
        await act(async () => reply.resolve());
        expect(screen.findByTestId('settings-app-icon:default')).not.toBeNull();
        expect(screen.findByTestId('settings-app-icon:gold')).toBeNull();
        expect(readNativeIconName).toHaveBeenCalledTimes(1);
        await act(async () => primeServerFeaturesSnapshot({ serverId, snapshot: {
            status: 'ready', features: createRootLayoutFeaturesResponse({ features: { supporter: { enabled: true } } }),
        } }));
        await vi.waitFor(() => expect(screen.findByTestId('settings-app-icon:gold')).not.toBeNull());
        expect(readNativeIconName).toHaveBeenCalledTimes(2);
    } finally {
        reply.resolve();
        await screen.unmount();
        storage.setState({ profileScope, settingsScope });
        publishAppliedActiveServerSnapshot(previousServer, previousAvailable);
        await homes.reset();
    }
});
