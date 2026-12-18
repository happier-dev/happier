import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { readAccountNotificationPreference, updateAccountNotificationPreference } from '@happier-dev/protocol/actions/settings/notificationPreferenceMutations';

import { flushHookEffects, renderScreen } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { settingsDefaults, settingsParse } from '@/sync/domains/settings/settings';
import { Modal } from '@/modal';
import { clearDeclinedPushPermissionPriming } from './pushPermissionPrimingRecord';
import { PushNotificationPermissionPrimingRuntime } from './PushNotificationPermissionPrimingRuntime';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('expo-notifications', () => ({
    getPermissionsAsync: vi.fn(async () => ({ status: 'undetermined', granted: false, canAskAgain: true })),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios' } });
});

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

describe('PushNotificationPermissionPrimingRuntime', () => {
    beforeEach(async () => {
        getPersistenceStorage().clearAll();
        clearDeclinedPushPermissionPriming();
        vi.mocked(Modal.confirm).mockClear();
        await storage.getState().activateSettingsScope({ serverId: 'push-home', accountId: 'push-account' });
        storage.getState().applySettings(settingsDefaults, 1);
        storage.setState({ isDataReady: true });
    });

    it('asks once after account data is ready', async () => {
        await renderScreen(<PushNotificationPermissionPrimingRuntime />);
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
    });

    it('waits for hydrated account data before asking', async () => {
        storage.setState({ isDataReady: false });
        const commits = vi.fn<React.ProfilerOnRenderCallback>();
        await renderScreen(
            <React.Profiler id="push-priming-wait" onRender={commits}>
                <PushNotificationPermissionPrimingRuntime />
            </React.Profiler>,
        );
        await flushHookEffects({ cycles: 10 });

        const baseline = commits.mock.calls.length;
        expect(baseline).toBeGreaterThan(0);
        const policy = storage.getState().settings.attentionDeliveryPolicyV1;
        const encryptedOnly = readAccountNotificationPreference(policy, 'encryptedContentOnly') !== true;
        await act(async () => {
            storage.getState().applySettingsLocal({
                attentionDeliveryPolicyV1: updateAccountNotificationPreference(policy, 'encryptedContentOnly', encryptedOnly),
            });
        });
        expect(readAccountNotificationPreference(storage.getState().settings.attentionDeliveryPolicyV1, 'encryptedContentOnly')).toBe(encryptedOnly);
        expect(Modal.confirm).not.toHaveBeenCalled();
        expect(commits).toHaveBeenCalledTimes(baseline);
        await act(async () => { storage.getState().applyReady(); });
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
    });

    it('does not ask when the account disabled push notifications', async () => {
        storage.getState().applySettings(settingsParse({ notificationsSettingsV1: { v: 1, pushEnabled: false } }), 2);
        await renderScreen(<PushNotificationPermissionPrimingRuntime />);
        await flushHookEffects({ cycles: 10 });

        expect(Modal.confirm).not.toHaveBeenCalled();
    });

    it('waits for a known Account settings snapshot when the ready shell has no settings version', async () => {
        await storage.getState().activateSettingsScope({ serverId: 'push-delayed-home', accountId: 'push-delayed-account' });
        expect(storage.getState().settingsVersion).toBeNull();
        await renderScreen(<PushNotificationPermissionPrimingRuntime />);
        await flushHookEffects({ cycles: 10 });
        expect(Modal.confirm).not.toHaveBeenCalled();
        await act(async () => { storage.getState().applySettings(settingsDefaults, 1); });
        await vi.waitFor(() => expect(Modal.confirm).toHaveBeenCalledTimes(1));
    });

    it('ignores unrelated settings and leaves later Enable permission intent to its admitted Action', async () => {
        const policy = settingsDefaults.attentionDeliveryPolicyV1;
        storage.getState().applySettingsLocal({
            attentionDeliveryPolicyV1: { ...policy, channels: { ...policy.channels, expo_push: { ...policy.channels.expo_push, enabled: false } } },
        });
        const commits = vi.fn();
        await renderScreen(
            <React.Profiler id="push-priming" onRender={commits}>
                <PushNotificationPermissionPrimingRuntime />
            </React.Profiler>,
        );
        const baseline = commits.mock.calls.length;
        await act(async () => {
            storage.getState().applySettings(settingsParse({ ...storage.getState().settings, favoriteDirectories: ['~/code'] }), 2);
        });
        expect(commits.mock.calls.length).toBe(baseline);
        await act(async () => {
            storage.getState().applySettingsLocal({ attentionDeliveryPolicyV1: policy });
        });
        await flushHookEffects({ cycles: 10 });
        expect(commits.mock.calls.length).toBe(baseline);
        expect(Modal.confirm).not.toHaveBeenCalled();
    });
});
