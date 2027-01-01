/** @vitest-environment jsdom */
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { getCurrentAuth, setCurrentAuth } from '@/auth/context/currentAuth';
import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import type { NativeCaptureShortcutSnapshot } from '@/desktop/capture/nativeCapture';
import { renderSettingsView, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createDesktopSecureStorageBoundary } from '@/dev/testkit/mocks/desktopSecureStorage';
import { Modal } from '@/modal';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/settings/desktop' }).module);
// The desktop shell's event registration is the native boundary.
let publish: (snapshot: NativeCaptureShortcutSnapshot) => void = () => {};
vi.mock('@tauri-apps/api/event', () => ({ listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
    if (name === 'desktopCapture://shortcuts') publish = payload => handler({ payload });
    return () => {};
} }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { MainWindowShortcutSection } = await import('./MainWindowShortcutSection');
const originalState = storage.getState();
const originalAuth = getCurrentAuth();
let account: SecretSettingsTestHarness;
let secureStorage: ReturnType<typeof createDesktopSecureStorageBoundary>;

type Binding = NativeCaptureShortcutSnapshot['bindings'][number];
const snapshot = (value: Partial<NativeCaptureShortcutSnapshot> = {}, binding: Partial<Binding> = {}): NativeCaptureShortcutSnapshot => ({
    backend: 'native', availability: 'ready', configureSupported: false, editing: false,
    mainWindowEnabled: false, mainWindowShortcut: null,
    bindings: [{ key: 'mainWindowShortcut', requested: null, active: null, failure: null, ...binding }],
    ...value,
});

const SWITCH = 'settings-desktop-main-window-enabled';
const KEYS = 'settings-desktop-main-window-shortcut';
const RECORD = 'settings-desktop-main-window-record';

/** The native record: each write answers with the next snapshot, which the shell also announces. */
async function open(initial: NativeCaptureShortcutSnapshot, write?: (args: Record<string, unknown>) => NativeCaptureShortcutSnapshot) {
    let current = initial;
    const writes: Record<string, unknown>[] = [];
    const commands: string[] = [];
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string, args: Record<string, unknown> = {}) => {
        commands.push(command);
        if (command === 'desktop_capture_set_shortcut') {
            writes.push(args);
            current = write!(args);
            publish(current);
        }
        if (command === 'desktop_capture_shortcuts' || command === 'desktop_capture_set_shortcut' || command === 'desktop_capture_configure_shortcuts') return current;
        return command === 'desktop_capture_shortcut_editing' ? null : secureStorage.invoke(command, args);
    } });
    const screen = await renderSettingsView(<InjectedAuthProvider credentials={account.credentials}><MainWindowShortcutSection /></InjectedAuthProvider>);
    await vi.waitFor(() => expect(screen.getTextContent()).not.toContain(t('common.loading')));
    const toggle = () => screen.findRow(SWITCH)!.props.rightElement.props;
    return { screen, writes, commands, toggle, words: () => screen.getTextContent(),
        turn: (on: boolean) => act(async () => { toggle().onValueChange(on); }) };
}
const answerRecorder = (keys: string | null) => vi.mocked(Modal.show).mockImplementation(((config: { props: { onResolve: (value: string | null) => void } }) => {
    queueMicrotask(() => config.props.onResolve(keys));
    return 'recorder';
}) as never);

beforeEach(async () => {
    secureStorage = createDesktopSecureStorageBoundary();
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: secureStorage.invoke });
    account = await createSecretSettingsTestHarness({ settings: settingsParse({}) });
});
afterEach(async () => {
    standardCleanup();
    await account?.dispose();
    vi.unstubAllGlobals();
    vi.mocked(Modal.show).mockReset();
    vi.mocked(Modal.alert).mockReset();
    setCurrentAuth(originalAuth);
    storage.setState(originalState, true);
});

describe('the show or hide shortcut', () => {
    it('asks for keys first when it is turned on without any, then turns it on', async () => {
        answerRecorder('Alt+Space');
        const page = await open(snapshot(), args => args.enabled === true
            ? snapshot({ mainWindowEnabled: true, mainWindowShortcut: 'Alt+Space' }, { requested: 'Alt+Space', active: 'Alt+Space' })
            : snapshot({ mainWindowShortcut: 'Alt+Space' }));
        expect(page.words()).toContain(t('screenCapture.settings.notSet'));
        await page.turn(true);
        await vi.waitFor(() => expect(page.toggle().value).toBe(true));
        expect(page.writes).toEqual([{ key: 'mainWindowShortcut', binding: 'Alt+Space' }, { key: 'mainWindowShortcut', enabled: true }]);
    });

    it('keeps showing the saved keys while it is off', async () => {
        const page = await open(snapshot({ mainWindowShortcut: 'Alt+Space' }));
        expect(page.toggle()).toMatchObject({ value: false, disabled: false });
        expect(page.words()).not.toContain(t('screenCapture.settings.notSet'));
    });

    it('asks for other keys when another app holds them, and stays off', async () => {
        const page = await open(snapshot({ mainWindowShortcut: 'Alt+Space' }), () =>
            snapshot({ mainWindowShortcut: 'Alt+Space' }, { requested: 'Alt+Space', failure: 'conflict' }));
        await page.turn(true);
        await vi.waitFor(() => expect(page.words()).toContain(t('settingsDesktop.shortcutRefusal.usedByApp')));
        expect(page.toggle().value).toBe(false);
        expect(page.words()).not.toContain(t('settingsDesktop.mainWindow.notSaved'));
        expect(page.screen.findByTestId(RECORD)).not.toBeNull();
    });

    it('names the Happier shortcut that has the keys and says the earlier ones still work', async () => {
        const on = { mainWindowEnabled: true, mainWindowShortcut: 'Alt+Space' };
        answerRecorder('Mod+Shift+2');
        const page = await open(snapshot(on, { requested: 'Alt+Space', active: 'Alt+Space' }), () =>
            snapshot(on, { requested: 'CmdOrCtrl+Shift+2', active: 'Alt+Space', failure: 'conflict', conflictingKey: 'captureShortcut' }));
        await act(async () => { page.screen.pressByTestId(RECORD); });
        await vi.waitFor(() => expect(page.words()).toContain(t('settingsDesktop.shortcutRefusal.usedByHappierKept',
            { shortcut: t('screenCapture.settings.captureShortcut') })));
        expect(page.writes).toEqual([{ key: 'mainWindowShortcut', binding: 'CmdOrCtrl+Shift+2' }]);
        expect(page.toggle().value).toBe(true);
    });

    it('says a change was not saved and clears that once the next try works', async () => {
        let broken = true;
        const page = await open(snapshot({ mainWindowShortcut: 'Alt+Space' }), () => {
            if (broken) throw new Error('disk');
            return snapshot({ mainWindowEnabled: true, mainWindowShortcut: 'Alt+Space' }, { requested: 'Alt+Space', active: 'Alt+Space' });
        });
        await page.turn(true);
        await vi.waitFor(() => expect(page.words()).toContain(t('settingsDesktop.mainWindow.notSaved')));
        expect(page.toggle().value).toBe(false);
        broken = false;
        await page.turn(true);
        await vi.waitFor(() => expect(page.toggle().value).toBe(true));
        expect(page.words()).not.toContain(t('settingsDesktop.mainWindow.notSaved'));
    });

    it('leaves the keys to a Wayland desktop and offers no switch it could not honour', async () => {
        const page = await open(snapshot({ backend: 'portal', configureSupported: true, mainWindowEnabled: true, mainWindowShortcut: 'Super+Space' },
            { requested: 'Super+Space', active: 'Super+Space' }));
        expect(page.screen.findRow(SWITCH)).toBeNull();
        expect(page.words()).toContain('Super Space');
        await act(async () => { page.screen.pressByTestId(RECORD); });
        await vi.waitFor(() => expect(page.commands).toContain('desktop_capture_configure_shortcuts'));
        expect(page.commands).not.toContain('desktop_capture_shortcut_editing');
    });

    it.each([
        ['an older desktop app', () => snapshot({ bindings: [], mainWindowEnabled: undefined }), 'settingsDesktop.mainWindow.updateApp'],
        ['a desktop that refuses system-wide shortcuts', () => snapshot({ backend: 'portal', availability: 'unavailable' }, { failure: 'unavailable' }), 'settingsDesktop.mainWindow.desktopUnavailable'],
        ['a closed shortcut service', () => snapshot({ availability: 'closed' }, { failure: 'unavailable' }), 'settingsDesktop.mainWindow.unavailable'],
    ] as const)('explains %s and offers nothing that cannot work', async (_name, answer, reason) => {
        const page = await open(answer());
        expect(page.words()).toContain(t(reason));
        expect(page.screen.findRow(KEYS)).not.toBeNull();
        expect(page.screen.findByTestId(RECORD)).toBeNull();
        const row = page.screen.findRow(SWITCH);
        if (row) expect(row.props.rightElement.props.disabled).toBe(true);
    });
});
