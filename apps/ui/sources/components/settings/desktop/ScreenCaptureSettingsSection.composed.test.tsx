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

const { ScreenCaptureSettingsSection } = await import('./ScreenCaptureSettingsSection');
const originalState = storage.getState();
afterEach(() => {
    standardCleanup();
    vi.unstubAllGlobals();
    storage.setState(originalState, true);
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
