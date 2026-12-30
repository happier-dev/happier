/** @vitest-environment jsdom */
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { getCurrentAuth, setCurrentAuth } from '@/auth/context/currentAuth';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import { settingsParse } from '@/sync/domains/settings/settings';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { storage } from '@/sync/domains/state/storage';
import { Modal } from '@/modal';
import { act } from 'react-test-renderer';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { DesktopAppSettingsScreen } = await import('./DesktopAppSettingsScreen');
const originalState = storage.getState();
const originalAuth = getCurrentAuth();

describe('DesktopAppSettingsScreen', () => {
    let account: SecretSettingsTestHarness;
    let rejectWindowControlsRead: boolean;
    beforeEach(async () => {
        rejectWindowControlsRead = false;
        const secureStorage = createDesktopSecureStorageBoundary();
        let callbackId = 0;
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: (command: string, args?: Record<string, unknown>) => {
            if (command === 'desktop_get_window_chrome_policy') {
                return rejectWindowControlsRead ? Promise.reject(new Error('unavailable')) : Promise.resolve({
                    strategy: 'native-windows-frame', canSetNativeTitleBar: true, useNativeTitleBar: true,
                });
            }
            if (command === 'desktop_host_get_availability') return Promise.resolve({
                activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' },
            });
            if (command === 'plugin:event|listen') return Promise.resolve(++callbackId);
            return secureStorage.invoke(command, args);
        }, transformCallback: () => ++callbackId });
        vi.stubGlobal('__TAURI_EVENT_PLUGIN_INTERNALS__', { unregisterListener: () => {} });
        account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
        storage.setState({ localSettings: { ...localSettingsDefaults, desktopOverlayEnabled: true } });
    });
    afterEach(async () => {
        standardCleanup();
        await account?.dispose();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        setCurrentAuth(originalAuth);
        storage.setState(originalState, true);
    });
    const render = () => renderSettingsView(<InjectedAuthProvider credentials={account.credentials}>
        <DesktopAppSettingsScreen />
    </InjectedAuthProvider>);

    it('offers Retry after a window controls read fails and recovers the saved switch', async () => {
        rejectWindowControlsRead = true;
        const screen = await render();
        await vi.waitFor(() => {
            expect(screen.findRow('settings-desktop-native-title-bar')?.props.subtitle).toBe('common.requestFailed');
        });
        expect(screen.findByTestId('settings-desktop-native-title-bar-retry')).toBeTruthy();

        rejectWindowControlsRead = false;
        await screen.pressByTestIdAsync('settings-desktop-native-title-bar-retry');
        await vi.waitFor(() => {
            const row = screen.findRow('settings-desktop-native-title-bar');
            expect(row?.props.subtitle).toBe('settingsDesktop.nativeTitleBarSubtitle');
            expect(row?.props.rightElement.props.value).toBe(true);
        });
    });

    it('keeps native title-bar confirmation Cancel quiet with the saved value intact', async () => {
        account.replaceSettings(settingsParse({ actionsSettingsV1: { v: 1,
            actions: { 'settings.set': { approvalRequiredSurfaces: ['ui'] } },
        } }));
        const screen = await render();
        await vi.waitFor(() => expect(screen.findRow('settings-desktop-native-title-bar')).toBeTruthy());
        vi.mocked(Modal.alert).mockClear();
        vi.mocked(Modal.confirm).mockClear();
        vi.mocked(Modal.confirm).mockResolvedValue(false);
        await act(async () => {
            await screen.findRow('settings-desktop-native-title-bar')!.props.rightElement.props.onValueChange(false);
        });
        expect(Modal.confirm).toHaveBeenCalled();
        expect(Modal.alert).not.toHaveBeenCalled();
        expect(screen.findRow('settings-desktop-native-title-bar')!.props.subtitle).toBe('settingsDesktop.nativeTitleBarSubtitle');
        expect(screen.findRow('settings-desktop-native-title-bar')!.props.rightElement.props.value).toBe(true);
    });

    it('keeps capture and startup settings beside the enabled Notch controls', async () => {
        const screen = await render();
        expect(screen.findGroup('screenCapture.settings.title')).toBeTruthy();
        expect(screen.findByTestId('settings-desktop-autostart-enabled')).toBeTruthy();
        expect(screen.findRow('settings-desktop-overlay-enabled')).toBeTruthy();
        expect(screen.findRow('settings-desktop-overlay-visibility-mode')).toBeTruthy();
        expect(screen.findRow('settings-desktop-overlay-dock')).toBeTruthy();
        expect(screen.findRow('settings-desktop-overlay-display')).toBeTruthy();
        expect(screen.findRow('settings-desktop-overlay-idle')).toBeTruthy();
        expect(screen.findRow('settings-desktop-notch-conversation-presentation')).toBeTruthy();
        expect(screen.findRow('settings-desktop-overlay-compact-style')).toBeNull();
    });

    it('says where these settings live when opened outside the desktop app', async () => {
        vi.stubGlobal('__TAURI_INTERNALS__', undefined);
        const screen = await render();
        expect(screen.findRow('settings-desktop-unavailable')).toBeTruthy();
        expect(screen.findRow('settings-desktop-overlay-enabled')).toBeNull();
        expect(screen.findRow('settings-desktop-autostart-enabled')).toBeNull();
    });
});
