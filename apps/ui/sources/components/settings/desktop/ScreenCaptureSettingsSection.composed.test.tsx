/** @vitest-environment jsdom */
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/settings/desktop' }).module);
// The desktop shell's event registration is the native boundary.
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => {} }));

vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const { Modal } = await import('@/modal');
const { ScreenCaptureSettingsSection } = await import('./ScreenCaptureSettingsSection');
const originalState = storage.getState();
afterEach(() => {
    standardCleanup();
    vi.unstubAllGlobals();
    storage.setState(originalState, true);
});

it.each([true, false])('uses desktop shortcut settings for Capture and Recording on Wayland (portal configuration available: %s)', async (configureSupported) => {
    const snapshot = {
        backend: 'portal', availability: 'ready', configureSupported, editing: false,
        bindings: ['captureShortcut', 'recordingShortcut', 'voiceShortcut']
            .map(key => ({ key, requested: null, active: null, failure: null })),
    };
    const invoke = vi.fn(async (command: string) =>
        command === 'desktop_capture_shortcuts' || command === 'desktop_capture_configure_shortcuts' ? snapshot : null);
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    const screen = await renderScreen(<ScreenCaptureSettingsSection />);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('screenCapture.settings.notOnWayland')));
    const button = (key: string) => `settings-capture-record-${key}`;
    expect(screen.findByTestId(button('instantWindowShortcut'))).toBeNull();

    if (configureSupported) {
        for (const key of ['captureShortcut', 'recordingShortcut', 'voiceShortcut']) {
            screen.pressByTestId(button(key));
        }
        await vi.waitFor(() => expect(invoke.mock.calls.filter(([command]) =>
            command === 'desktop_capture_configure_shortcuts')).toHaveLength(3));
        expect(invoke.mock.calls.some(([command]) => command === 'desktop_capture_shortcut_editing')).toBe(false);
    } else {
        for (const key of ['captureShortcut', 'recordingShortcut', 'voiceShortcut']) {
            expect(screen.findByTestId(button(key))).toBeNull();
        }
        expect(screen.getTextContent()).toContain(t('screenCapture.settings.voiceShortcutSystemSettings'));
    }
});

it('records a shortcut through the existing desktop editor on a native backend', async () => {
    const snapshot = {
        backend: 'native', availability: 'ready', configureSupported: false, editing: false,
        bindings: [{ key: 'captureShortcut', requested: null, active: null, failure: null }],
    };
    const invoke = vi.fn(async (command: string, _args?: unknown) =>
        command === 'desktop_capture_shortcuts' ? snapshot : null);
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
    vi.mocked(Modal.show).mockClear();
    const screen = await renderScreen(<ScreenCaptureSettingsSection />);
    await vi.waitFor(() => expect(screen.findByTestId('settings-capture-record-captureShortcut')).not.toBeNull());

    screen.pressByTestId('settings-capture-record-captureShortcut');
    await vi.waitFor(() => expect(Modal.show).toHaveBeenCalledTimes(1));
    const nativeCalls = () => invoke.mock.calls.map(([command, args]) => [command, args]);
    expect(nativeCalls()).toContainEqual(['desktop_capture_shortcut_editing', { editing: true }]);
    vi.mocked(Modal.show).mock.calls[0]![0].onRequestClose?.();
    await vi.waitFor(() => expect(nativeCalls()).toContainEqual(['desktop_capture_shortcut_editing', { editing: false }]));
    expect(invoke.mock.calls.some(([command]) => command === 'desktop_capture_configure_shortcuts')).toBe(false);
});

it.each([
    ['cannot hold', 'happier.voice.elevenlabs/realtime-elevenlabs', false],
    ['can hold', 'happier.voice.openai/realtime-openai', true],
] as const)('says beside the Voice shortcut whether the chosen service answers it (%s)', async (_name, providerId, holds) => {
    const bindings = ['captureShortcut', 'instantWindowShortcut', 'recordingShortcut', 'voiceShortcut']
        .map(key => ({ key, requested: 'Ctrl+Shift+5', active: 'Ctrl+Shift+5', failure: null }));
    vi.stubGlobal('isTauri', true);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke: async (command: string) => command === 'desktop_capture_shortcuts'
        ? { backend: 'native', availability: 'ready', configureSupported: false, editing: false, bindings } : null });
    storage.setState(state => ({ settings: { ...state.settings, voice: voiceSettingsParse({ providerId }) } }));
    const screen = await renderScreen(<ScreenCaptureSettingsSection />);
    const words = () => screen.getTextContent();
    const hold = t('screenCapture.settings.voiceShortcutHold');
    if (holds) return void await vi.waitFor(() => expect(words()).toContain(hold));
    await vi.waitFor(() => expect(words()).toContain(t('voicePresence.holdToTalkUnavailable', { service: t('settingsVoice.mode.byo') })));
    expect(words()).not.toContain(hold);
});
