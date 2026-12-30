import { afterEach, expect, it, vi } from 'vitest';
import { ACTIVITY_SURFACE_HIDDEN_KIND_KEYS } from '@happier-dev/protocol/account/settings/accountSettings';

import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness,
    installProviderSettingsRpcBoundary } from '@/dev/testkit/harness/providerSettingsHarness';

const routerMock = await vi.hoisted(async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => routerMock.module);

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
const { storage } = await import('@/sync/domains/state/storage');
const pins = new Set<string>();

afterEach(async () => { standardCleanup(); await account.reset(); rpc.reset(); });

it('withdraws a Review queue pin when its Home Widget is hidden and restores the same pin when shown', async () => {
    const { settingsParse } = await import('@/sync/domains/settings/settings');
    const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const { useHomeWidgetAccountSubjects } = await import('./useHomeWidgetAccountSubjects');
    await account.restore({ serverIdentityId: 'srv_widget_review', machines: [] });
    const scope = storage.getState().settingsScope!;
    const hiddenKey = ACTIVITY_SURFACE_HIDDEN_KIND_KEYS.home_widget;
    const settings = settingsParse({});
    saveAccountSettings(scope, settings, 1);
    const localSettings = {};
    const hook = await renderHook(() => useHomeWidgetAccountSubjects(pins, localSettings, 0, true));
    const review = () => hook.getCurrent().find(subject => subject.kind === 'reviews');
    await vi.waitFor(() => expect(review()).toBeDefined());
    const original = review()?.id;
    await act(async () => saveAccountSettings(scope, { ...settings, [hiddenKey]: ['review'] }, 2));
    expect(review()).toBeUndefined();
    await act(async () => saveAccountSettings(scope, settings, 3));
    expect(review()?.id).toBe(original);
    await hook.unmount();
});
