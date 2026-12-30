import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { renderWithBoundAccountSettings } from '@/dev/testkit/harness/renderWithBoundAccountSettings';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { renderHook, renderScreen, renderSettingsView, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { useSettingActionWriter } from './useSettingActionWriter';
import { getPreferredLanguage, setPreferredLanguageFromSettings } from '@/text/i18n';
import { t } from '@/text';
import { Modal } from '@/modal';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const settingsRoute = vi.hoisted(() => ({ pathname: '/settings', params: {} as Record<string, string> }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: () => settingsRoute.pathname,
    params: () => settingsRoute.params,
}).module);
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
// Expo's native OTA/reload API is a platform boundary; the language and Settings owners stay real.
vi.mock('expo-updates', async () => (await import('@/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { LanguageSettingsScreen } = await import('@/app/(app)/settings/language');
const { WorkspaceRouteBody: FeaturesSettingsScreen } = await import('@/app/(app)/settings/features');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { SettingsView } = await import('@/components/settings/SettingsView');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { useResolvedSettingsPageCatalog } = await import('./runtime/useResolvedSettingsPageCatalog');
const { default: DevScreen } = await import('@/app/(app)/dev');
const { HomesDeviceScreen } = await import('@/components/settings/server/collection/HomesDeviceScreen');
const { HomesCollectionProvider } = await import('@/components/settings/server/collection/HomesCollection');
const { AccountSecuritySettingsScreen } = await import('@/components/settings/account/AccountSecuritySettingsScreen');
const originalState = storage.getState();
afterEach(() => { standardCleanup(); storage.setState(originalState, true); setPreferredLanguageFromSettings('en'); vi.unstubAllGlobals(); });

const choices = [
    { anchor: 'settings.developerMode', value: true, read: () => storage.getState().localSettings.devModeEnabled },
    { anchor: 'diagnosis.debugMode', value: true, read: () => storage.getState().localSettings.debugMode },
    { anchor: 'servers.standardOnly', value: true, read: () => storage.getState().localSettings.homeApplicationCarrierEligibility === 'standard_only' },
] as const;

describe('remaining preference Action ingress', () => {
    it('omits Debug Mode from search when Developer Tools is unavailable', async () => {
        vi.stubGlobal('__DEV__', false);
        vi.stubEnv('EXPO_PUBLIC_DEBUG', '');
        const account = await createSecretSettingsTestHarness({ mode: 'e2ee' });
        try {
            const catalog = await renderHook(() => useResolvedSettingsPageCatalog(), {
                wrapper: ({ children }) => <InjectedAuthProvider credentials={account.credentials}>{children}</InjectedAuthProvider>,
            });
            try {
                await vi.waitFor(() => expect(catalog.getCurrent().search('Copy diagnosis report')
                    .some(item => item.setting?.anchor === 'diagnosis.copyReport')).toBe(true));
                expect(catalog.getCurrent().search('Debug')
                    .some(item => item.setting?.anchor === 'diagnosis.debugMode')).toBe(false);
            } finally {
                await catalog.unmount();
            }
        } finally {
            await account.dispose();
            vi.unstubAllEnvs();
        }
    });

    it('opens the mounted Debug Mode toggle from the settings search result', async () => {
        vi.stubGlobal('__DEV__', true);
        const account = await createSecretSettingsTestHarness({ mode: 'e2ee' });
        try {
            const catalog = await renderHook(() => useResolvedSettingsPageCatalog(), {
                wrapper: ({ children }) => <InjectedAuthProvider credentials={account.credentials}>{children}</InjectedAuthProvider>,
            });
            const result = () => catalog.getCurrent().search('Debug')
                .find(item => item.setting?.anchor === 'diagnosis.debugMode');
            let destination: URL;
            try {
                await vi.waitFor(() => expect(result()).toBeDefined());
                destination = new URL(result()!.route, 'https://app.example.test');
            } finally {
                await catalog.unmount();
            }
            expect(destination.pathname).toBe('/dev');

            // Apply the clicked result at the navigation boundary.
            settingsRoute.pathname = destination.pathname;
            settingsRoute.params = Object.fromEntries(destination.searchParams);
            const screen = await renderSettingsView(<InjectedAuthProvider credentials={account.credentials}>
                <DevScreen />
            </InjectedAuthProvider>);
            expect(screen.findByTestId('setting-reveal.diagnosis.debugMode')).not.toBeNull();
            expect(screen.findRowByTitle('Debug Mode')).not.toBeNull();
        } finally {
            standardCleanup();
            settingsRoute.pathname = '/settings';
            settingsRoute.params = {};
            await account.dispose();
        }
    });

    it.each(choices)('the mounted $anchor control uses its declared preference ingress', async choice => {
        const baseline = settingsParse({ actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } } });
        const account = await createSecretSettingsTestHarness({ mode: 'e2ee', settings: baseline });
        storage.getState().applyLocalSettings({ devModeEnabled: false, debugMode: false, homeApplicationCarrierEligibility: 'automatic' });
        try {
            const screen = await renderWithBoundAccountSettings(renderSettingsView,
                choice.anchor === 'settings.developerMode' ? <SettingsView />
                    : choice.anchor === 'diagnosis.debugMode' ? <DevScreen />
                        : <HomesCollectionProvider><HomesDeviceScreen /></HomesCollectionProvider>,
                account,
            );
            const change = async () => {
                if (choice.anchor === 'settings.developerMode') {
                    await vi.waitFor(() => expect(screen.tree.findAll(node => node.props.setting?.anchor === 'settings.version'
                        && typeof node.props.onPress === 'function').length).toBeGreaterThan(0));
                    for (let click = 0; click < 10; click++) {
                        await act(async () => { screen.tree.findAll(node => node.props.setting?.anchor === 'settings.version'
                            && typeof node.props.onPress === 'function')[0]!.props.onPress(); });
                    }
                } else if (choice.anchor === 'diagnosis.debugMode') {
                    await act(async () => { screen.tree.findAll(node => node.props.title === 'Debug Mode'
                        && node.props.rightElement)[0]!.props.rightElement.props.onValueChange(true); });
                } else {
                    await act(async () => { screen.tree.findAll(node => node.props.testID === 'settings.server.standardOnly.switch'
                        && typeof node.props.onValueChange === 'function')[0]!.props.onValueChange(true); });
                }
            };
            vi.mocked(Modal.alert).mockClear();
            await change();
            expect(choice.read()).toBe(false);
            if (choice.anchor === 'servers.standardOnly') {
                await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledWith(
                    expect.any(String),
                    t('actionConfirmations.turnedOffMessage'),
                    expect.arrayContaining([expect.objectContaining({ text: t('actionConfirmations.openActionSettings') })]),
                ));
                expect(screen.findByTestId('settings.server.standardOnly.switch')?.props.value).toBe(false);
            }
            await act(async () => { account.replaceSettings(settingsParse({ ...baseline,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
            })); });
            await change();
            await vi.waitFor(() => expect(choice.read()).toBe(true));
            if (choice.anchor === 'settings.developerMode') expect(screen.tree.findAll(node =>
                node.props.setting?.anchor === 'settings.supportUs')).toHaveLength(0);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it.each(choices)('$anchor obeys Off, Ask reject/approve and Allowed through real Settings wiring', async choice => {
        const baseline = settingsParse({ actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } } });
        const account = await createSecretSettingsTestHarness({ settings: baseline });
        storage.getState().applyLocalSettings({ devModeEnabled: false, debugMode: false, homeApplicationCarrierEligibility: 'automatic', uiFontScale: 1 });
        try {
            const hook = await renderHook(() => useSettingActionWriter());
            const write = () => hook.getCurrent()({ anchor: choice.anchor }, choice.value);
            await act(async () => { expect(await write()).toMatchObject({ ok: false }); });
            expect(choice.read()).toBe(false);
            await act(async () => { account.replaceSettings(settingsParse({ ...baseline,
                actionsSettingsV1: { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } },
            })); });
            const declined = holdNativeConfirmation();
            await act(async () => { void write(); });
            await vi.waitFor(() => expect(declined.presented).toHaveLength(1));
            expect(choice.read()).toBe(false);
            await act(async () => { declined.settle(false); });
            expect(choice.read()).toBe(false);
            const approved = holdNativeConfirmation();
            await act(async () => { void write(); });
            await vi.waitFor(() => expect(approved.presented).toHaveLength(1));
            await act(async () => { approved.settle(true); });
            await vi.waitFor(() => expect(choice.read()).toBe(true));
            // The person's own control asks in place; it leaves no Inbox item behind.
            expect(account.artifacts.list()).toHaveLength(0);
            expect(storage.getState().localSettings.uiFontScale).toBe(1);
            await act(async () => { account.replaceSettings(settingsParse({ ...baseline,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui', 'agent', 'mcp'] } },
            })); });
            await act(async () => { expect(await hook.getCurrent()({ anchor: choice.anchor }, false)).toMatchObject({ ok: true }); });
            expect(choice.read()).toBe(false);
            await act(async () => { expect(await hook.getCurrent()({ anchor: choice.anchor }, 'true')).toMatchObject({ ok: false }); });
            expect(choice.read()).toBe(false);
            const executor = createDefaultActionExecutor({ resolveServerIdForSessionId: () => null });
            for (const surface of ['agent', 'mcp'] as const) {
                const value = surface === 'agent';
                await act(async () => { expect(await executor.execute('settings.set', { anchor: choice.anchor, value }, {
                    surface, serverId: account.scope.serverId, authority: 'account_automation', actionCaller: { kind: 'host' },
                })).toMatchObject({ ok: true }); });
                expect(choice.read()).toBe(value);
            }
            expect(account.settingsWrites).toEqual([]);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('lets an Account opt out of the suggestions offered by its Home', async () => {
        // The Account control also ships in production builds, without the Dev diagnostics panel.
        vi.stubGlobal('__DEV__', false);
        const account = await createSecretSettingsTestHarness({
            settings: settingsParse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } } }),
            features: createRootLayoutFeaturesResponse({
                features: { happierCloud: { suggest: { enabled: true }, publishToCommunity: { enabled: true } } },
            }),
        });
        try {
            const screen = await renderWithBoundAccountSettings(renderScreen, <FeaturesSettingsScreen />, account);
            const suggestionSwitch = () => screen.tree.findAll(node =>
                node.props.testID === 'settings-feature-toggle-happierCloud.suggest'
                && typeof node.props.onValueChange === 'function')[0];
            await vi.waitFor(() => expect(suggestionSwitch()?.props.value).toBe(true));
            await act(async () => { await suggestionSwitch()!.props.onValueChange(false); });
            await vi.waitFor(() => expect(account.persistedSettings.featureToggles['happierCloud.suggest']).toBe(false));
            expect(suggestionSwitch()?.props.value).toBe(false);
            expect(screen.tree.findAll(node => node.props.testID === 'settings-feature-toggle-happierCloud.publishToCommunity')).toHaveLength(0);
        } finally { standardCleanup(); await account.dispose(); }
    });

    it.each(['language', 'experiments', 'feature'] as const)('mounted %s control retains state until admission and applies the real preference', async control => {
        const baseline = settingsParse({ preferredLanguage: 'en', experiments: false, featureToggles: { voice: false },
            actionsSettingsV1: { v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } } },
        });
        const account = await createSecretSettingsTestHarness({ settings: baseline,
            features: createRootLayoutFeaturesResponse({ features: { voice: { enabled: true } } }) });
        try {
            const screen = await renderWithBoundAccountSettings(
                renderScreen, control === 'language' ? <LanguageSettingsScreen /> : <FeaturesSettingsScreen />, account,
            );
            const id = control === 'language' ? 'settings-language-option-fr'
                : control === 'experiments' ? 'settings-feature-experiments-toggle' : 'settings-feature-toggle-voice';
            const change = () => {
                const node = screen.tree.findAll(node => node.props.testID === id &&
                    typeof node.props[control === 'language' ? 'onPress' : 'onValueChange'] === 'function')[0]!;
                return control === 'language' ? node.props.onPress() : node.props.onValueChange(true);
            };
            const read = () => control === 'language' ? account.persistedSettings.preferredLanguage
                : control === 'experiments' ? account.persistedSettings.experiments : account.persistedSettings.featureToggles.voice ?? false;
            const before = control === 'language' ? 'en' : false;
            const after = control === 'language' ? 'fr' : true;
            await act(async () => { await change(); });
            expect(read()).toBe(before);
            expect(getPreferredLanguage()).toBe('en');
            await act(async () => { account.replaceSettings(settingsParse({ ...baseline,
                actionsSettingsV1: { v: 1, actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } } },
            })); });
            const declined = holdNativeConfirmation();
            await act(async () => { void change(); });
            await vi.waitFor(() => expect(declined.presented).toHaveLength(1));
            expect(read()).toBe(before);
            await act(async () => { declined.settle(false); });
            expect(read()).toBe(before);
            const approved = holdNativeConfirmation();
            await act(async () => { void change(); });
            await vi.waitFor(() => expect(approved.presented).toHaveLength(1));
            await act(async () => { approved.settle(true); });
            await vi.waitFor(() => expect(read()).toBe(after));
            if (control === 'language') await vi.waitFor(() => expect(getPreferredLanguage()).toBe('fr'));
            expect(account.persistedSettings.memoryUseInNewSessions).toBe(baseline.memoryUseInNewSessions);
            await act(async () => { account.replaceSettings(settingsParse({ ...baseline,
                actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
            })); });
            await act(async () => { await change(); });
            await vi.waitFor(() => expect(read()).toBe(after));
            // Standard default-on Subagents has no Experiments-owned stored choice (1174c0aa03).
            if (control === 'experiments') expect(account.persistedSettings.featureToggles).not.toHaveProperty('execution.runs');
        } finally { standardCleanup(); await account.dispose(); }
    });

    it('writes the encrypted-only notification choice from Sign-in & security', async () => {
        const account = await createSecretSettingsTestHarness({
            settings: settingsParse({ actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } } }),
        });
        const renderSecurity = async () => {
            const screen = await renderWithBoundAccountSettings(renderScreen, <AccountSecuritySettingsScreen />, account);
            // The page body is mounted for this Account: its Backup section answers in some state.
            await vi.waitFor(() => expect(screen.tree.findAll(node => typeof node.props.testID === 'string'
                && node.props.testID.startsWith('settings-account-recovery-key')).length).toBeGreaterThan(0));
            return screen;
        };
        try {
            const screen = await renderSecurity();
            const encryptedOnlySwitch = () => screen.tree.findAll(node =>
                node.props.testID === 'settings-account-encrypted-notifications-only' && node.props.rightElement)[0]?.props.rightElement;
            expect(encryptedOnlySwitch()?.props.value).toBe(false);
            await act(async () => { await encryptedOnlySwitch()!.props.onValueChange(true); });
            await vi.waitFor(() => expect(account.persistedSettings.attentionDeliveryPolicyV1.privacy.encryptedContentOnly).toBe(true));
            // The switch writes its own choice only; each delivery event keeps its own preview default.
            expect(account.persistedSettings.attentionDeliveryPolicyV1.privacy.defaultPreviewBehavior).toBeUndefined();
            await vi.waitFor(() => expect(encryptedOnlySwitch()?.props.value).toBe(true));
        } finally { standardCleanup(); await account.dispose(); }
    });
});
