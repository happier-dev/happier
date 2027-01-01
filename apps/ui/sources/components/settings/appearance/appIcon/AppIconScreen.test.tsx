import '@/dev/testkit/harness/syncSingletonLoader';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { createDeferred, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { alwaysOnAccountPlanFixture } from '@/dev/testkit/fixtures/alwaysOnAccountPlan';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { t } from '@/text';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

const readNativeIconName = vi.hoisted(() => vi.fn(() => null));
const setNativeIcon = vi.hoisted(() => vi.fn(async (): Promise<string | null> => null));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('expo-modules-core', async importOriginal => ({
    ...await importOriginal<typeof import('expo-modules-core')>(),
    requireOptionalNativeModule: (name: string) => name === 'ExpoAlternateAppIcons' ? {
        supportsAlternateIcons: true,
        getAppIconName: readNativeIconName,
        setAlternateAppIcon: setNativeIcon,
    } : null,
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { storage } = await import('@/sync/domains/state/storage');
const { AppIconScreen } = await import('./AppIconScreen');
const { resolveAppIconHost } = await import('./appIconHost');
const { invalidateAccountPlan } = await import('@/sync/domains/plans/accountPlanResource');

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
        expect(screen.getTextContent()).toContain(t('settingsAppearance.appIcon.noteIos'));
        setNativeIcon.mockRejectedValueOnce(new Error('refused'));
        await screen.pressByTestIdAsync('settings-app-icon:night');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('settingsAppearance.appIcon.failed')));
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

it('unlocks the Supporter icons of an open page after support started on another device', async () => {
    const accountId = 'icon-supporter-account';
    const serverId = await homes.addHome({
        name: 'Supporter Home', serverUrl: 'https://supporter-icons.example.test', accountId,
        accountEncryptionMode: 'plain', currentAccount: true, active: true,
    });
    const previousServer = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    const { profileScope, settingsScope } = storage.getState();
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId }, settingsScope: { serverId, accountId } });
    const features = createRootLayoutFeaturesResponse({ features: { supporter: { enabled: true } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
    let supporter = false;
    const plan = alwaysOnAccountPlanFixture('free');
    homes.answer(serverId, '/v1/account/plan', { select: () => ({ body: { ...plan, supporter: { ...plan.supporter, active: supporter } } }) });
    const screen = await renderScreen(<AppIconScreen host={resolveAppIconHost()!} />);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('settingsAppearance.appIcon.supporterTag')));
        // The Home's hint about a changed plan, as it arrives when support starts elsewhere.
        supporter = true;
        await act(async () => invalidateAccountPlan(serverId));
        await vi.waitFor(() => expect(screen.getTextContent()).not.toContain(t('settingsAppearance.appIcon.supporterTag')));
    } finally {
        await screen.unmount();
        storage.setState({ profileScope, settingsScope });
        publishAppliedActiveServerSnapshot(previousServer, previousAvailable);
        await homes.reset();
    }
});
